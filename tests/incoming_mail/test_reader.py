from datetime import datetime, timezone
import re

import pytest

from stock_sync_web.incoming_mail_reader import (
    InboxBoundary,
    MailReadError,
    read_new_messages,
)


class FakeIMAP:
    def __init__(self, *, uidvalidity=b"42", uidnext=b"105", search=b"101 103"):
        self.responses = {b"UIDVALIDITY": uidvalidity, b"UIDNEXT": uidnext}
        self.search_result = search
        self.fetches = []
        self.selected = None
        self.search_args = None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        self.logout()

    def login(self, username, password):
        assert username == '"inbox@example.test"'
        assert password == "inbox@example.test"
        return "OK", []

    def select(self, mailbox, readonly=False):
        self.selected = (mailbox, readonly)
        return "OK", [b"4"]

    def response(self, code):
        return code.upper(), [self.responses[code.encode("ascii")]]

    def uid(self, command, *args):
        if command == "SEARCH":
            self.search_args = args
            return "OK", [self.search_result]
        if command == "FETCH":
            uid, query = args
            uid = uid.encode("ascii") if isinstance(uid, str) else uid
            self.fetches.append((uid, query))
            if query == "(UID INTERNALDATE RFC822.SIZE)":
                date = b'"01-Dec-2026 10:00:00 +0300"' if uid == b"101" else b'"08-Dec-2026 09:00:00 +0300"'
                size = b"150" if uid == b"101" else b"4"
                return "OK", [b"1 (UID " + uid + b" INTERNALDATE " + date + b" RFC822.SIZE " + size + b")"]
            if query.startswith("(UID BODY.PEEK[]<0."):
                return "OK", [(b"1 (BODY[]<0> {4}", b"mail"), b" UID " + uid + b")"]
        return "BAD", []

    def logout(self):
        pass


@pytest.fixture
def account():
    from stock_sync_web.mail_accounts import MailAccount

    return MailAccount("account-1", "company-1", 7, "inbox@example.test", "yandex", b"encrypted", 1)


def test_boundary_selects_inbox_read_only_and_returns_server_boundary(account, monkeypatch):
    from stock_sync_web import incoming_mail_reader as reader

    imap = FakeIMAP()
    monkeypatch.setattr(reader, "account_password", lambda _account: "inbox@example.test")
    monkeypatch.setattr(reader, "_open_imap", lambda _account: imap)

    boundary = reader.establish_boundary(account)

    assert boundary == InboxBoundary(uidvalidity=42, uidnext=105)
    assert imap.selected == ("INBOX", True)


def test_batch_reads_explicit_new_uid_range_without_marking_seen(account, monkeypatch):
    from stock_sync_web import incoming_mail_reader as reader

    imap = FakeIMAP()
    monkeypatch.setattr(reader, "account_password", lambda _account: "inbox@example.test")
    monkeypatch.setattr(reader, "_open_imap", lambda _account: imap)
    enabled_at = datetime(2026, 12, 8, 5, tzinfo=timezone.utc)

    batch = read_new_messages(
        account,
        expected_uidvalidity=42,
        start_uid=100,
        enabled_at=enabled_at,
    )

    assert [message.uid for message in batch.messages] == [103]
    assert [item.uid for item in batch.skipped] == [101]
    assert batch.skipped[0].reason == "delivered_before_enable"
    assert batch.next_uid == 105
    assert imap.selected == ("INBOX", True)
    assert imap.search_args == (None, "UID", "100:104")
    assert imap.fetches == [
        (b"101", "(UID INTERNALDATE RFC822.SIZE)"),
        (b"103", "(UID INTERNALDATE RFC822.SIZE)"),
        (b"103", "(UID BODY.PEEK[]<0.5>)"),
    ]


def test_large_message_is_fetched_in_ordered_byte_ranges(account, monkeypatch):
    from stock_sync_web import incoming_mail_reader as reader

    # Bytes at each chunk boundary differ so repeated or missing chunks are visible.
    original = b"".join(bytes([n]) * (1024 * 1024) for n in range(11))
    messages = {"103": original, "104": b"next"}

    class Mailbox(FakeIMAP):
        def uid(self, command, *args):
            if command != "FETCH":
                return super().uid(command, *args)
            uid, query = args
            raw = messages[uid]
            if query == "(UID INTERNALDATE RFC822.SIZE)":
                header = f'1 (UID {uid} INTERNALDATE "08-Dec-2026 09:00:00 +0300" RFC822.SIZE {len(raw)})'
                return "OK", [header.encode()]
            match = re.fullmatch(r"\(UID BODY\.PEEK\[\]<([0-9]+)\.([0-9]+)>\)", query)
            offset, length = map(int, match.groups())
            assert length <= 1024 * 1024 + 1
            part = raw[offset:offset + length]
            header = f"1 (UID {uid} BODY[]<{offset}> {{{len(part)}}}"
            return "OK", [(header.encode(), part), b")"]

    imap = Mailbox(search=b"103 104")
    monkeypatch.setattr(reader, "_open_imap", lambda account: imap)
    batch = read_new_messages(account, 42, 103, datetime(2026, 12, 8, 5, tzinfo=timezone.utc))
    assert [(row.uid, row.raw) for row in batch.messages] == [(103, original), (104, b"next")]
    assert batch.next_uid == 105 and batch.skipped == ()


def test_metadata_size_limit_skips_body_but_advances_window(account, monkeypatch):
    from stock_sync_web import incoming_mail_reader as reader

    class Oversized(FakeIMAP):
        def uid(self, command, *args):
            if command == "SEARCH":
                return "OK", [b"103"]
            if command == "FETCH" and args[1] == "(UID INTERNALDATE RFC822.SIZE)":
                uid = args[0].encode("ascii") if isinstance(args[0], str) else args[0]
                return "OK", [b"1 (UID " + uid + b" INTERNALDATE \"08-Dec-2026 09:00:00 +0300\" RFC822.SIZE 5000)"]
            return super().uid(command, *args)

    imap = Oversized()
    monkeypatch.setattr(reader, "account_password", lambda _account: "inbox@example.test")
    monkeypatch.setattr(reader, "_open_imap", lambda _account: imap)
    batch = read_new_messages(account, 42, 100, datetime(2026, 12, 8, 5, tzinfo=timezone.utc), max_message_bytes=1000)

    assert batch.messages == ()
    assert batch.skipped[0].reason == "message_too_large"
    assert batch.next_uid == 105
    assert not any(query.startswith("(UID BODY.PEEK[]") for _uid, query in imap.fetches)


def test_uidvalidity_change_is_distinct_and_never_searches(account, monkeypatch):
    from stock_sync_web import incoming_mail_reader as reader

    imap = FakeIMAP(uidvalidity=b"43")
    monkeypatch.setattr(reader, "account_password", lambda _account: "inbox@example.test")
    monkeypatch.setattr(reader, "_open_imap", lambda _account: imap)

    with pytest.raises(MailReadError) as error:
        read_new_messages(account, 42, 100, datetime(2026, 12, 8, 5, tzinfo=timezone.utc))

    assert error.value.code == "uidvalidity_changed"
    assert not imap.fetches


def test_temporary_transport_failure_is_redacted_and_does_not_return_cursor(account, monkeypatch):
    from stock_sync_web import incoming_mail_reader as reader

    class Broken(FakeIMAP):
        def uid(self, command, *args):
            if command == "SEARCH":
                raise OSError("inbox@example.test private message body")
            return super().uid(command, *args)

    monkeypatch.setattr(reader, "account_password", lambda _account: "inbox@example.test")
    monkeypatch.setattr(reader, "_open_imap", lambda _account: Broken())

    with pytest.raises(MailReadError) as error:
        read_new_messages(account, 42, 100, datetime(2026, 12, 8, 5, tzinfo=timezone.utc))

    assert error.value.code == "temporary_failure"
    assert "inbox@example.test" not in str(error.value)
    assert "private message body" not in str(error.value)


def test_rejects_untrusted_uid_window_without_imap_call(account, monkeypatch):
    from stock_sync_web import incoming_mail_reader as reader

    def unexpected(_account):
        raise AssertionError("invalid input must not open IMAP")

    monkeypatch.setattr(reader, "_open_imap", unexpected)

    with pytest.raises(MailReadError) as error:
        read_new_messages(account, 42, 2**64, datetime(2026, 12, 8, 5, tzinfo=timezone.utc))

    assert error.value.code == "invalid_request"


def test_later_poll_uses_current_uidnext_with_saved_cursor(account, monkeypatch):
    from stock_sync_web import incoming_mail_reader as reader

    imap = FakeIMAP(uidnext=b"108", search=b"107")
    monkeypatch.setattr(reader, "account_password", lambda _account: "inbox@example.test")
    monkeypatch.setattr(reader, "_open_imap", lambda _account: imap)

    batch = read_new_messages(account, 42, 105, datetime(2026, 12, 8, 5, tzinfo=timezone.utc))

    assert [message.uid for message in batch.messages] == [107]
    assert batch.next_uid == 108
    assert imap.search_args == (None, "UID", "105:107")


def test_validates_uidvalidity_even_when_current_uidnext_has_no_new_messages(account, monkeypatch):
    from stock_sync_web import incoming_mail_reader as reader

    imap = FakeIMAP(uidvalidity=b"43", uidnext=b"100", search=b"")
    monkeypatch.setattr(reader, "account_password", lambda _account: "inbox@example.test")
    monkeypatch.setattr(reader, "_open_imap", lambda _account: imap)

    with pytest.raises(MailReadError) as error:
        read_new_messages(account, 42, 100, datetime(2026, 12, 8, 5, tzinfo=timezone.utc))

    assert error.value.code == "uidvalidity_changed"
    assert not imap.fetches


def test_batch_byte_limit_returns_cursor_at_first_unread_uid(account, monkeypatch):
    from stock_sync_web import incoming_mail_reader as reader

    imap = FakeIMAP(uidnext=b"105", search=b"103 104")
    monkeypatch.setattr(reader, "account_password", lambda _account: "inbox@example.test")
    monkeypatch.setattr(reader, "_open_imap", lambda _account: imap)

    batch = read_new_messages(
        account, 42, 103, datetime(2026, 12, 8, 5, tzinfo=timezone.utc),
        max_message_bytes=4, max_batch_bytes=5,
    )

    assert [message.uid for message in batch.messages] == [103]
    assert sum(len(message.raw) for message in batch.messages) <= 5
    assert batch.next_uid == 104
    assert not any(uid == b"104" and query.startswith("(UID BODY.PEEK[]") for uid, query in imap.fetches)


@pytest.mark.parametrize("bad_metadata", [False, True])
def test_invalid_single_uid_fetch_skips_only_that_message(account, monkeypatch, bad_metadata):
    from stock_sync_web import incoming_mail_reader as reader

    class Truncated(FakeIMAP):
        def uid(self, command, *args):
            if command == "SEARCH":
                self.search_args = args
                return "OK", [b"103 104"]
            if command == "FETCH" and args[0] == "103" and args[1] == "(UID INTERNALDATE RFC822.SIZE)":
                if bad_metadata:
                    return "OK", [b'1 (UID 103 INTERNALDATE "08-Xyz-2026 09:00:00 +0300" RFC822.SIZE 4)']
                return "OK", [b'1 (UID 103 INTERNALDATE "08-Dec-2026 09:00:00 +0300" RFC822.SIZE 4)']
            if command == "FETCH" and args[0] == "103":
                return "OK", [(b"1 (UID 103 BODY[]<0> {3}", b"mai")]
            return super().uid(command, *args)

    imap = Truncated()
    monkeypatch.setattr(reader, "account_password", lambda _account: "inbox@example.test")
    monkeypatch.setattr(reader, "_open_imap", lambda _account: imap)

    batch = read_new_messages(account, 42, 103, datetime(2026, 12, 8, 5, tzinfo=timezone.utc), max_message_bytes=100)
    assert [(row.uid, row.raw) for row in batch.messages] == [(104, b"mail")]
    assert [(row.uid, row.reason) for row in batch.skipped] == [(103, "invalid_message_response")]
    assert (batch.skipped[0].internal_date is None) == bad_metadata
    assert batch.next_uid == 105


def test_wrong_uid_cannot_advance_cursor(account, monkeypatch):
    from stock_sync_web import incoming_mail_reader as reader

    class WrongMessage(FakeIMAP):
        def uid(self, command, *args):
            if command == "FETCH" and args[1].startswith("(UID BODY.PEEK"):
                return "OK", [(b"1 (UID 107 BODY[]<0> {4}", b"mail")]
            return super().uid(command, *args)

    imap = WrongMessage(search=b"103")
    monkeypatch.setattr(reader, "_open_imap", lambda account: imap)
    with pytest.raises(MailReadError) as error:
        read_new_messages(account, 42, 103, datetime(2026, 12, 8, 5, tzinfo=timezone.utc))
    assert error.value.code == "invalid_response"
