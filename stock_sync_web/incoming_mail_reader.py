"""Bounded, read-only IMAP access for the incoming-mail pilot."""

from __future__ import annotations

import imaplib
import re
import ssl
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from io import BytesIO
from typing import Iterator

from stock_sync_web.incoming_mail_extraction import MAX_MESSAGE_BYTES
from stock_sync_web.mail_accounts import PROVIDERS, TIMEOUT, MailAccount, account_password


DEFAULT_MAX_MESSAGE_BYTES = MAX_MESSAGE_BYTES
DEFAULT_MAX_BATCH_BYTES = MAX_MESSAGE_BYTES
_FETCH_CHUNK_BYTES = 1024 * 1024
MAX_UIDS_PER_BATCH = 100
_MAX_UID = 2**32 - 1
_UIDVALIDITY_PATTERN = re.compile(rb"^[0-9]{1,10}$")
_UIDNEXT_PATTERN = re.compile(rb"^[0-9]{1,10}$")
_INTERNALDATE_PATTERN = re.compile(rb'\bINTERNALDATE\s+"([^"]+)"', re.IGNORECASE)
_SIZE_PATTERN = re.compile(rb"\bRFC822\.SIZE\s+([0-9]{1,12})", re.IGNORECASE)
_FETCH_UID_PATTERN = re.compile(rb"\bUID\s+([0-9]{1,10})", re.IGNORECASE)
_BODY_LITERAL_PATTERN = re.compile(rb"BODY\[\](?:<([0-9]{1,12})>)?\s+\{([0-9]{1,12})\}", re.IGNORECASE)
_INTERNALDATE_VALUE_PATTERN = re.compile(
    rb"^([0-9]{1,2})-([A-Za-z]{3})-([0-9]{4}) "
    rb"([0-9]{2}):([0-9]{2}):([0-9]{2}) ([+-])([0-9]{2})([0-9]{2})$"
)
_MONTHS = {
    b"jan": 1, b"feb": 2, b"mar": 3, b"apr": 4, b"may": 5, b"jun": 6,
    b"jul": 7, b"aug": 8, b"sep": 9, b"oct": 10, b"nov": 11, b"dec": 12,
}


class MailReadError(Exception):
    """Sanitized failure code suitable for internal retry decisions."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class InboxBoundary:
    uidvalidity: int
    uidnext: int


@dataclass(frozen=True)
class ReceivedMessage:
    uid: int
    internal_date: datetime
    raw: bytes


@dataclass(frozen=True)
class SkippedMessage:
    uid: int
    reason: str
    internal_date: datetime | None = None


@dataclass(frozen=True)
class InboxBatch:
    uidvalidity: int
    messages: tuple[ReceivedMessage, ...]
    skipped: tuple[SkippedMessage, ...]
    next_uid: int


@contextmanager
def _open_imap(account: MailAccount) -> Iterator[imaplib.IMAP4_SSL]:
    provider = PROVIDERS.get(account.provider)
    if provider is None:
        raise MailReadError("invalid_request")
    connection = imaplib.IMAP4_SSL(
        provider.imap_host,
        993,
        ssl_context=ssl.create_default_context(),
        timeout=TIMEOUT,
    )
    try:
        status, _ = connection.login(f'"{account.address}"', account_password(account))
        if status != "OK":
            raise MailReadError("temporary_failure")
        yield connection
    finally:
        try:
            connection.logout()
        except (OSError, EOFError, imaplib.IMAP4.error):
            pass


def _read_error(exc: Exception) -> MailReadError:
    if isinstance(exc, MailReadError):
        return exc
    if isinstance(exc, (imaplib.IMAP4.abort, OSError, EOFError, TimeoutError, ssl.SSLError)):
        return MailReadError("temporary_failure")
    if isinstance(exc, imaplib.IMAP4.error):
        return MailReadError("temporary_failure")
    return MailReadError("invalid_response")


def _select_inbox(connection) -> None:
    status, _ = connection.select("INBOX", readonly=True)
    if status != "OK":
        raise MailReadError("temporary_failure")


def _response_number(connection, name: str, pattern: re.Pattern[bytes]) -> int:
    response_type, values = connection.response(name)
    if response_type != name.upper() or not values or not isinstance(values[0], bytes):
        raise MailReadError("invalid_response")
    value = values[0].strip()
    if not pattern.fullmatch(value):
        raise MailReadError("invalid_response")
    number = int(value)
    if not 1 <= number <= _MAX_UID:
        raise MailReadError("invalid_response")
    return number


def establish_boundary(account: MailAccount) -> InboxBoundary:
    """Read the selected INBOX UIDVALIDITY and UIDNEXT without changing mailbox state."""
    try:
        with _open_imap(account) as connection:
            _select_inbox(connection)
            return InboxBoundary(
                uidvalidity=_response_number(connection, "UIDVALIDITY", _UIDVALIDITY_PATTERN),
                uidnext=_response_number(connection, "UIDNEXT", _UIDNEXT_PATTERN),
            )
    except Exception as exc:
        raise _read_error(exc) from None


def _search_uids(connection, start_uid: int, end_uid: int) -> list[int]:
    status, response = connection.uid("SEARCH", None, "UID", f"{start_uid}:{end_uid}")
    if status != "OK" or not response or not isinstance(response[0], bytes):
        raise MailReadError("temporary_failure")
    raw = response[0].strip()
    if not raw:
        return []
    tokens = raw.split()
    if any(not token.isdigit() or len(token) > 10 for token in tokens):
        raise MailReadError("invalid_response")
    uids = [int(token) for token in tokens]
    if any(uid < start_uid or uid > end_uid or uid > _MAX_UID for uid in uids):
        raise MailReadError("invalid_response")
    if uids != sorted(set(uids)):
        raise MailReadError("invalid_response")
    return uids


def _fetch_metadata(connection, uid: int) -> tuple[datetime, int]:
    status, response = connection.uid("FETCH", str(uid), "(UID INTERNALDATE RFC822.SIZE)")
    if status != "OK":
        raise MailReadError("temporary_failure")
    rows = [item for item in response or () if isinstance(item, bytes)]
    if len(rows) != 1:
        raise MailReadError("invalid_response")
    header = rows[0]
    returned_uids = _FETCH_UID_PATTERN.findall(header)
    raw_date = _INTERNALDATE_PATTERN.search(header)
    raw_size = _SIZE_PATTERN.search(header)
    if len(returned_uids) != 1 or int(returned_uids[0]) != uid:
        raise MailReadError("invalid_response")
    if raw_date is None or raw_size is None:
        raise MailReadError("invalid_message_response")
    try:
        internal_date = _parse_internal_date(raw_date[1])
    except (KeyError, UnicodeError, ValueError, OverflowError, MailReadError):
        raise MailReadError("invalid_message_response") from None
    size = int(raw_size[1])
    return internal_date, size


def _parse_internal_date(value: bytes) -> datetime:
    match = _INTERNALDATE_VALUE_PATTERN.fullmatch(value)
    if match is None:
        raise ValueError
    day, month, year, hour, minute, second, sign, zone_hour, zone_minute = match.groups()
    offset_hour = int(zone_hour)
    offset_minute = int(zone_minute)
    if offset_hour > 23 or offset_minute > 59:
        raise ValueError
    offset = timedelta(hours=offset_hour, minutes=offset_minute)
    if sign == b"-":
        offset = -offset
    return datetime(
        int(year),
        _MONTHS[month.lower()],
        int(day),
        int(hour),
        int(minute),
        int(second),
        tzinfo=timezone(offset),
    )


def _fetch_part(connection, uid: int, offset: int, count: int) -> bytes:
    query = f"(UID BODY.PEEK[]<{offset}.{count}>)"
    status, response = connection.uid("FETCH", str(uid), query)
    if status != "OK":
        raise MailReadError("temporary_failure")
    records = list(response or ())
    literals = [item for item in records if isinstance(item, tuple) and len(item) == 2]
    trailing = [item for item in records if isinstance(item, bytes)]
    if (
        len(literals) != 1
        or not isinstance(literals[0][0], bytes)
        or not isinstance(literals[0][1], bytes)
        or len(trailing) > 1
    ):
        raise MailReadError("invalid_response")
    header, raw = literals[0]
    metadata = b" ".join([header, *trailing])
    returned_uids = _FETCH_UID_PATTERN.findall(metadata)
    literal = _BODY_LITERAL_PATTERN.search(header)
    if len(returned_uids) != 1 or int(returned_uids[0]) != uid:
        raise MailReadError("invalid_response")
    if literal is None or int(literal[1] or 0) != offset or int(literal[2]) != len(raw):
        raise MailReadError("invalid_message_response")
    return raw


def _fetch_message(connection, uid: int, declared_size: int, max_message_bytes: int) -> bytes:
    buffer = BytesIO()
    while True:
        offset = buffer.tell()
        remaining = declared_size - offset
        # The final extra byte detects providers that understated RFC822.SIZE.
        count = remaining + 1 if remaining <= _FETCH_CHUNK_BYTES else _FETCH_CHUNK_BYTES
        part = _fetch_part(connection, uid, offset, count)
        if offset + len(part) > max_message_bytes:
            raise MailReadError("message_too_large")
        if len(part) != min(remaining, _FETCH_CHUNK_BYTES):
            raise MailReadError("invalid_message_response")
        if offset == 0 and len(part) == remaining:
            return part
        buffer.write(part)
        if len(part) == remaining:
            return buffer.getvalue()


def read_new_messages(
    account: MailAccount,
    expected_uidvalidity: int,
    start_uid: int,
    enabled_at: datetime,
    *,
    max_message_bytes: int = DEFAULT_MAX_MESSAGE_BYTES,
    max_uids: int = MAX_UIDS_PER_BATCH,
    max_batch_bytes: int = DEFAULT_MAX_BATCH_BYTES,
) -> InboxBatch:
    """Read a bounded UID window from the current mailbox and return a replay-safe cursor."""
    if (
        not 1 <= expected_uidvalidity <= _MAX_UID
        or not 1 <= start_uid <= _MAX_UID
        or not 1 <= max_message_bytes <= DEFAULT_MAX_MESSAGE_BYTES
        or not 1 <= max_uids <= MAX_UIDS_PER_BATCH
        or not max_message_bytes <= max_batch_bytes <= DEFAULT_MAX_BATCH_BYTES
        or enabled_at.tzinfo is None
        or enabled_at.utcoffset() is None
    ):
        raise MailReadError("invalid_request")
    try:
        with _open_imap(account) as connection:
            _select_inbox(connection)
            current_uidvalidity = _response_number(connection, "UIDVALIDITY", _UIDVALIDITY_PATTERN)
            current_uidnext = _response_number(connection, "UIDNEXT", _UIDNEXT_PATTERN)
            if current_uidvalidity != expected_uidvalidity:
                raise MailReadError("uidvalidity_changed")
            if start_uid >= current_uidnext:
                return InboxBatch(current_uidvalidity, (), (), start_uid)

            end_uid = min(current_uidnext - 1, start_uid + max_uids - 1)
            messages = []
            skipped = []
            total_bytes = 0
            next_uid = end_uid + 1
            for uid in _search_uids(connection, start_uid, end_uid):
                internal_date = None
                try:
                    internal_date, declared_size = _fetch_metadata(connection, uid)
                    if internal_date <= enabled_at:
                        skipped.append(SkippedMessage(uid, "delivered_before_enable"))
                        continue
                    if declared_size > max_message_bytes:
                        skipped.append(SkippedMessage(uid, "message_too_large", internal_date))
                        continue
                    if total_bytes + declared_size > max_batch_bytes:
                        next_uid = uid
                        break
                    raw = _fetch_message(connection, uid, declared_size, max_message_bytes)
                except MailReadError as exc:
                    if exc.code not in {"invalid_message_response", "message_too_large"}:
                        raise
                    skipped.append(SkippedMessage(uid, exc.code, internal_date))
                    continue
                messages.append(ReceivedMessage(uid, internal_date, raw))
                total_bytes += len(raw)

            return InboxBatch(
                uidvalidity=current_uidvalidity,
                messages=tuple(messages),
                skipped=tuple(skipped),
                next_uid=next_uid,
            )
    except Exception as exc:
        raise _read_error(exc) from None
