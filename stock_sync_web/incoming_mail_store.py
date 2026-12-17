"""SQLite storage and authorization boundary for the incoming-mail pilot."""

from __future__ import annotations

import json
import os
import re
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from hashlib import sha256
from secrets import token_hex
from typing import Any
from uuid import NAMESPACE_URL, uuid4, uuid5

from pydantic import ValidationError

from stock_sync_desktop.database import utc_now
from stock_sync_web.bank_parser import normalize_inn
from stock_sync_web.company_context import CompanyAccessDenied, CompanyRegistry
from stock_sync_web import incoming_mail_excel as draft_excel
from stock_sync_web.incoming_mail_extraction import unreadable_mail
from stock_sync_web.incoming_mail_matching import ClientMatch, resolve_incoming_client
from stock_sync_web.mail_accounts import MailAccount, get_owned_account
from stock_sync_web.request_board import CreateRequest, RequestBoard
from stock_sync_web.request_lines import MAX_BATCH, RequestLineInput, RequestLines


PILOT_USER_ENV = "SM_TECHNO_INCOMING_MAIL_PILOT_USER_ID"
MAX_MAILBOXES = 1
MAX_DRAFTS = 100
MAX_ITEMS = 300
UNSET = object()

_SCHEMA = (
    """CREATE TABLE IF NOT EXISTS incoming_mail_configuration (
        id INTEGER PRIMARY KEY CHECK(id=1), owner_user_id INTEGER NOT NULL,
        enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), generation TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS incoming_mail_selected (
        mailbox_id TEXT PRIMARY KEY NOT NULL, company_id TEXT NOT NULL,
        owner_user_id INTEGER NOT NULL, activation_id TEXT NOT NULL, enabled_at TEXT NOT NULL,
        uidvalidity INTEGER NOT NULL CHECK(uidvalidity>0), start_uid INTEGER NOT NULL CHECK(start_uid>0),
        UNIQUE(company_id,owner_user_id)
    )""",
    """CREATE TABLE IF NOT EXISTS incoming_mail_cursors (
        company_id TEXT NOT NULL, owner_user_id INTEGER NOT NULL, mailbox_id TEXT NOT NULL,
        activation_id TEXT NOT NULL, next_uid INTEGER NOT NULL CHECK(next_uid>0),
        status TEXT NOT NULL CHECK(status IN ('active','paused')),
        PRIMARY KEY(company_id,owner_user_id,mailbox_id,activation_id)
    )""",
    """CREATE TABLE IF NOT EXISTS incoming_mail_drafts (
        id TEXT PRIMARY KEY NOT NULL, company_id TEXT NOT NULL, owner_user_id INTEGER NOT NULL,
        mailbox_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('review','transferring','sent','rejected')),
        version INTEGER NOT NULL CHECK(version>0), edited INTEGER NOT NULL DEFAULT 0 CHECK(edited IN (0,1)),
        client_id INTEGER, suggested_client_id INTEGER, match_kind TEXT NOT NULL,
        match_reason TEXT, candidate_ids TEXT NOT NULL, requisites TEXT NOT NULL, items TEXT NOT NULL,
        review_fields TEXT NOT NULL, new_client INTEGER NOT NULL CHECK(new_client IN (0,1)),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, request_id INTEGER,
        handoff_due_at TEXT, reply_suggestion TEXT,
        UNIQUE(id,company_id,owner_user_id,mailbox_id)
    )""",
    """CREATE TABLE IF NOT EXISTS incoming_mail_messages (
        id INTEGER PRIMARY KEY, company_id TEXT NOT NULL, owner_user_id INTEGER NOT NULL,
        mailbox_id TEXT NOT NULL, uidvalidity INTEGER NOT NULL, uid INTEGER NOT NULL,
        message_id TEXT, sender TEXT, subject TEXT NOT NULL, received_at TEXT, body TEXT NOT NULL,
        draft_id TEXT, is_source INTEGER NOT NULL CHECK(is_source IN (0,1)), status TEXT NOT NULL,
        UNIQUE(company_id,owner_user_id,mailbox_id,uidvalidity,uid),
        FOREIGN KEY(draft_id,company_id,owner_user_id,mailbox_id)
            REFERENCES incoming_mail_drafts(id,company_id,owner_user_id,mailbox_id)
    )""",
    """CREATE TABLE IF NOT EXISTS incoming_mail_attachments (
        id TEXT PRIMARY KEY NOT NULL, message_id INTEGER NOT NULL REFERENCES incoming_mail_messages(id) ON DELETE CASCADE,
        filename TEXT NOT NULL, content BLOB NOT NULL, media_type TEXT NOT NULL, parse_status TEXT NOT NULL
    )""",
    """CREATE INDEX IF NOT EXISTS incoming_mail_draft_scope
        ON incoming_mail_drafts(company_id,owner_user_id,updated_at DESC)""",
    """CREATE INDEX IF NOT EXISTS incoming_mail_message_thread
        ON incoming_mail_messages(company_id,owner_user_id,mailbox_id,message_id)""",
    """CREATE INDEX IF NOT EXISTS incoming_mail_message_sources
        ON incoming_mail_messages(draft_id,is_source,id)""",
    """CREATE INDEX IF NOT EXISTS incoming_mail_attachment_message
        ON incoming_mail_attachments(message_id)""",
)
_TABLES = frozenset({
    "incoming_mail_configuration", "incoming_mail_selected", "incoming_mail_cursors",
    "incoming_mail_drafts", "incoming_mail_messages", "incoming_mail_attachments",
})
_INDEXES = frozenset({
    "incoming_mail_draft_scope", "incoming_mail_message_thread",
    "incoming_mail_message_sources", "incoming_mail_attachment_message",
})
_MESSAGE_ID = re.compile(r"<[^<>\s@]+@[^<>\s@]+>")
_SOURCE_COLUMNS = "m.id, m.sender, m.subject, m.received_at, m.body"
_REVIEW_DUPLICATE_LIMIT = "Часть позиций не вошла в черновик. Проверьте письмо и вложения."


def migrate(conn):
    for statement in _SCHEMA:
        conn.execute(statement)


def migration_present(conn):
    existing = {row["name"] for row in conn.execute(
        "SELECT name FROM sqlite_master WHERE type IN ('table','index')"
    )}
    return _TABLES | _INDEXES <= existing


def draft_workflow_migration_present(conn):
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(incoming_mail_drafts)")}
    return {"deleted_at", "excel_preview"} <= columns


def migrate_draft_workflow(conn):
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(incoming_mail_drafts)")}
    if "deleted_at" not in columns:
        conn.execute("ALTER TABLE incoming_mail_drafts ADD COLUMN deleted_at TEXT")
    if "excel_preview" not in columns:
        conn.execute("ALTER TABLE incoming_mail_drafts ADD COLUMN excel_preview TEXT")


def activation_migration_present(conn):
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(incoming_mail_activation)")}
    return {"company_id", "owner_user_id", "enabled", "generation"} <= columns


def migrate_activation(conn):
    conn.execute(
        """CREATE TABLE IF NOT EXISTS incoming_mail_activation (
            company_id TEXT NOT NULL, owner_user_id INTEGER NOT NULL,
            enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), generation TEXT NOT NULL,
            PRIMARY KEY(company_id,owner_user_id)
        )"""
    )
    try:
        legacy_owner = int(os.getenv(PILOT_USER_ENV, "").strip())
    except ValueError:
        return
    if not 0 < legacy_owner < 2**63:
        return

    selections = conn.execute(
        """SELECT s.company_id, c.enabled, c.generation
           FROM incoming_mail_selected s JOIN incoming_mail_configuration c
           ON c.id=1 AND c.owner_user_id=s.owner_user_id WHERE s.owner_user_id=?""",
        (legacy_owner,),
    ).fetchall()
    if not selections or not conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='platform_company_memberships'"
    ).fetchone():
        return
    account = CompanyRegistry._account(conn, legacy_owner)
    if account is not None:
        conn.executemany(
            """INSERT INTO incoming_mail_activation(company_id,owner_user_id,enabled,generation)
               VALUES (?,?,?,?) ON CONFLICT(company_id,owner_user_id) DO NOTHING""",
            [
                (row["company_id"], legacy_owner, row["enabled"], row["generation"])
                for row in selections
                if CompanyRegistry._company(conn, row["company_id"])
                and CompanyRegistry._role(conn, row["company_id"], account) == "admin"
            ],
        )


class IncomingMailAccessDenied(PermissionError):
    pass


class IncomingMailNotFound(LookupError):
    pass


class IncomingMailConflict(RuntimeError):
    pass


class IncomingMailInvalid(ValueError):
    pass


@dataclass(frozen=True)
class Activation:
    company_id: str
    mailbox_id: str
    activation_id: str
    enabled_at: str
    uidvalidity: int
    start_uid: int


@dataclass(frozen=True)
class ConfigurationSnapshot:
    context: Any
    owner_id: int
    generation: str | None
    enabled: bool
    account: MailAccount | None
    activation: Activation | None
    paused: bool


@dataclass(frozen=True)
class MailboxPoll:
    context: Any
    account: MailAccount
    activation: Activation
    next_uid: int


def auto_intake_enabled(target, received_at):
    """Pin new mail to the configured admin, company, account and address, independently of polling."""
    account = target.account
    if target.context.actor["role"] != "admin" or target.context.actor["id"] != account.owner_user_id:
        return False
    key = f"{account.company_id}:{account.owner_user_id}:{account.id}:{account.address.casefold()}"
    if key not in os.getenv("SM_TECHNO_MAIL_REQUEST_TARGETS", "").split(","):
        return False
    try:
        start = datetime.fromisoformat(os.getenv("SM_TECHNO_MAIL_REQUEST_FROM", ""))
        return start.tzinfo is not None and received_at > start
    except (ValueError, TypeError):
        return False


def _contact_phone(extraction):
    text = next((value for source, value in extraction.evidence if source == "body"), "")
    current = re.split(r"(?im)^(?:от:|from:|[- ]*(?:original message|исходное сообщение))", text, maxsplit=1)[0]
    found = re.findall(r"(?<!\d)(?:\+7|8)(?:[ \t().-]*\d){10}(?!\d)", current)
    phones = {re.sub(r"\D", "", number)[-10:] for number in found
              if "+" in number or re.search(r"[ ()-]", number)}
    return "+7" + phones.pop() if len(phones) == 1 else None


def _utcnow():
    return datetime.now(timezone.utc).isoformat()


def _json(value):
    return json.dumps(value, ensure_ascii=False)


def _mail_message_id(value):
    candidate = str(value or "").strip()
    if len(candidate) <= 255 and _MESSAGE_ID.fullmatch(candidate):
        return candidate
    return None


def _references(extraction):
    references = (extraction.in_reply_to, *extraction.references[-30:])
    return tuple(dict.fromkeys(value for ref in references if (value := _mail_message_id(ref))))


def _short_text(value, limit):
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > limit or draft_excel.INVALID_TEXT.search(value):
        raise IncomingMailInvalid("Проверьте длину полей черновика.")
    return value.strip() or None


def _edit_items(items):
    if not isinstance(items, list) or len(items) > MAX_ITEMS:
        raise IncomingMailInvalid("Проверьте позиции черновика.")
    result = []
    for item in items:
        if not isinstance(item, dict):
            raise IncomingMailInvalid("Проверьте позиции черновика.")
        result.append({
            "article": _short_text(item.get("article"), 64),
            "name": _short_text(item.get("name"), 160),
            "quantity": _short_text(item.get("quantity"), 30),
        })
    return result


def _display_items(draft_id, items):
    return [
        {
            "id": item.get("id") or uuid5(NAMESPACE_URL, f"incoming-mail:{draft_id}:{index}").hex,
            **{field: _scalar(item.get(field)) for field in draft_excel.FIELDS},
        }
        for index, item in enumerate(items)
    ]


def _stored_items(row):
    return _display_items(row["id"], json.loads(row["items"]))


def _merge_item_edits(items, previous):
    clean = _edit_items(items)
    known = {item["id"]: item for item in previous}
    seen = set()
    legacy = all("id" not in item for item in items)
    for index, (incoming, item) in enumerate(zip(items, clean)):
        identifier = incoming.get("id")
        if legacy and index < len(previous):
            identifier = previous[index]["id"]
        if identifier is not None and (identifier not in known or identifier in seen):
            raise IncomingMailInvalid("В черновике есть неизвестная или повторяющаяся позиция.")
        old = known.get(identifier, {})
        item["id"] = identifier or uuid4().hex
        seen.add(item["id"])
        try:
            item["unitPrice"] = draft_excel.unit_price(incoming.get("unitPrice", old.get("unitPrice")))
        except ValueError:
            raise IncomingMailInvalid("Укажите цену за единицу числом от 0 с точностью до двух знаков.") from None
        item["comment"] = _short_text(incoming.get("comment", old.get("comment")), draft_excel.COMMENT_LIMIT)
    return clean


def request_line_inputs(items):
    """Validate the exact rows that the regular request service will receive."""
    clean = _edit_items(items)
    if not clean or any(not (item["article"] or item["name"]) for item in clean):
        raise IncomingMailInvalid("Перед передачей заполните позиции черновика.")
    try:
        return [
            RequestLineInput(
                source="manual", needs_supply=True, qty=(item["quantity"] or "").replace(",", "."),
                article=item["article"] or "", name=item["name"] or item["article"],
            )
            for item in clean
        ]
    except ValidationError:
        raise IncomingMailInvalid("Перед передачей укажите допустимое количество по каждой позиции.") from None


def _scalar(value):
    return value if isinstance(value, str) else None


class IncomingMailStore:
    """The allowed actor, active company and mailbox IDs are verified for every operation."""

    def __init__(self, registry):
        self.registry = registry
        self.platform_db = registry.db

    def _role(self, platform, user_id, company_id):
        account = self.registry._account(platform, user_id)
        if account and self.registry._company(platform, company_id):
            return self.registry._role(platform, company_id, account)
        return None

    def _require_owner(self, platform, context):
        if context.actor["role"] not in {"admin", "user", "manager"} or self._role(
            platform, context.actor["id"], context.company_id
        ) not in {"admin", "manager"}:
            raise IncomingMailAccessDenied("Черновики из почты недоступны.")

    def _require_admin(self, platform, actor_id, owner_id, company_id):
        if self._role(platform, actor_id, company_id) != "admin" or self._role(
            platform, owner_id, company_id
        ) not in {"admin", "manager"}:
            raise IncomingMailAccessDenied("Настройка обработки писем недоступна.")

    @contextmanager
    def _company_transaction(self, context, *, write=False, required=True):
        """Central writer guards current membership/configuration until the tenant commit."""
        tenant_db = context.service.db
        with self.platform_db.transaction(immediate=write) as platform:
            if not write:
                platform.execute("BEGIN")
            if required:
                self._require_owner(platform, context)
            if tenant_db.db_path == self.platform_db.db_path:
                yield platform, platform
            else:
                with tenant_db.transaction(immediate=write) as conn:
                    if not write:
                        conn.execute("BEGIN")
                    yield platform, conn

    @staticmethod
    def _configuration(platform, owner_id, company_id):
        return platform.execute(
            "SELECT enabled,generation FROM incoming_mail_activation WHERE company_id=? AND owner_user_id=?",
            (company_id, owner_id),
        ).fetchone()

    @staticmethod
    def _activation_from_row(row):
        return Activation(**{field: row[field] for field in Activation.__dataclass_fields__})

    def _selected(self, platform, owner_id, company_id):
        row = platform.execute(
            "SELECT * FROM incoming_mail_selected WHERE company_id=? AND owner_user_id=?",
            (company_id, owner_id),
        ).fetchone()
        return self._activation_from_row(row) if row else None

    def _snapshot(self, platform, conn, context, owner_id):
        company_id = context.company_id
        state = self._configuration(platform, owner_id, company_id)
        account = get_owned_account(conn, company_id, owner_id)
        activation = self._selected(platform, owner_id, company_id) if state and state["enabled"] and account else None
        if activation and activation.mailbox_id != account.id:
            activation = None
        paused = bool(activation and self._cursor(conn, account, activation)[1] == "paused")
        return ConfigurationSnapshot(
            context, owner_id, state["generation"] if state else None, bool(state and state["enabled"]),
            account, activation, paused,
        )

    def configuration_snapshot(self, context, *, owner_id=None, company_id=None):
        actor_id = context.actor["id"]
        owner_id = actor_id if owner_id is None else owner_id
        company_id = context.company_id if company_id is None else company_id
        target = context
        if company_id != context.company_id:
            # Resolving a company can write its user projection. Authorize before opening it,
            # then check the target again within the platform/tenant transaction.
            with self.platform_db.transaction() as platform:
                platform.execute("BEGIN")
                self._require_admin(platform, actor_id, owner_id, company_id)
            try:
                target = self.registry.resolve({"id": actor_id}, company_id)
            except CompanyAccessDenied:
                raise IncomingMailAccessDenied("Настройка обработки писем недоступна.") from None
        with self._company_transaction(target, required=False) as (platform, conn):
            self._require_admin(platform, actor_id, owner_id, company_id)
            return self._snapshot(platform, conn, target, owner_id)

    @staticmethod
    def settings_view(snapshot):
        box = snapshot.account
        selected = snapshot.activation is not None
        return {
            "enabled": selected,
            "mailboxes": [{
                "id": box.id, "companyId": snapshot.context.company_id,
                "companyName": snapshot.context.company_name, "address": box.address,
                "selected": selected,
                "status": "paused" if snapshot.paused else "active" if selected else "disabled",
            }] if box is not None else [],
        }

    def settings(self, context):
        with self._company_transaction(context) as (platform, conn):
            owner_id = context.actor["id"]
            snapshot = self._snapshot(platform, conn, context, owner_id)
            has_draft = snapshot.account is not None or conn.execute(
                """SELECT 1 FROM incoming_mail_drafts
                   WHERE company_id=? AND owner_user_id=? AND deleted_at IS NULL LIMIT 1""",
                (context.company_id, owner_id),
            ).fetchone() is not None
            return {**self.settings_view(snapshot), "available": has_draft}

    def admin_settings(self, context, owner_id, company_id):
        return self.settings_view(self.configuration_snapshot(context, owner_id=owner_id, company_id=company_id))

    def save_configuration(self, context, snapshot, activation):
        company_id = snapshot.context.company_id
        owner_id = snapshot.owner_id
        with self._company_transaction(snapshot.context, write=True, required=False) as (platform, conn):
            self._require_admin(platform, context.actor["id"], owner_id, company_id)
            current = self._snapshot(platform, conn, snapshot.context, owner_id)
            if current.generation != snapshot.generation:
                raise IncomingMailConflict("Настройки изменились. Обновите страницу.")
            if activation and (
                current.account is None or current.account.id != activation.mailbox_id
                or current.account.revision != snapshot.account.revision
            ):
                raise IncomingMailConflict("Подключённый ящик изменился. Обновите страницу.")

            if current.enabled != (activation is not None) or current.activation != activation:
                platform.execute(
                    """INSERT INTO incoming_mail_activation(company_id,owner_user_id,enabled,generation)
                       VALUES (?,?,?,?) ON CONFLICT(company_id,owner_user_id) DO UPDATE SET
                       enabled=excluded.enabled, generation=excluded.generation""",
                    (company_id, owner_id, int(activation is not None), uuid4().hex),
                )
                platform.execute(
                    "DELETE FROM incoming_mail_selected WHERE company_id=? AND owner_user_id=?",
                    (company_id, owner_id),
                )
                if activation:
                    platform.execute(
                        """INSERT INTO incoming_mail_selected(mailbox_id,company_id,owner_user_id,activation_id,
                           enabled_at,uidvalidity,start_uid) VALUES (?,?,?,?,?,?,?)""",
                        (activation.mailbox_id, company_id, owner_id, activation.activation_id,
                         activation.enabled_at, activation.uidvalidity, activation.start_uid),
                    )
                current = self._snapshot(platform, conn, snapshot.context, owner_id)
            return self.settings_view(current)

    def polling_selections(self):
        with self.platform_db.transaction() as platform:
            platform.execute("BEGIN")
            return tuple(
                (row["owner_user_id"], self._activation_from_row(row))
                for row in platform.execute(
                    """SELECT s.* FROM incoming_mail_selected s JOIN incoming_mail_activation a
                       ON a.company_id=s.company_id AND a.owner_user_id=s.owner_user_id
                       WHERE a.enabled=1 ORDER BY s.company_id,s.owner_user_id"""
                )
                if self._role(platform, row["owner_user_id"], row["company_id"]) in {"admin", "manager"}
            )

    @staticmethod
    def _cursor(conn, account, activation):
        row = conn.execute(
            """SELECT next_uid,status FROM incoming_mail_cursors
               WHERE company_id=? AND owner_user_id=? AND mailbox_id=? AND activation_id=?""",
            (activation.company_id, account.owner_user_id, account.id, activation.activation_id),
        ).fetchone()
        return (int(row["next_uid"]), row["status"]) if row else (activation.start_uid, "active")

    def _poll_account(self, platform, conn, owner_id, activation):
        state = self._configuration(platform, owner_id, activation.company_id)
        if not state or not state["enabled"] or self._role(platform, owner_id, activation.company_id) not in {
            "admin", "manager",
        }:
            return None
        selected = self._selected(platform, owner_id, activation.company_id)
        if selected != activation:
            return None
        account = get_owned_account(conn, activation.company_id, owner_id)
        return account if account and account.id == activation.mailbox_id else None

    def begin_poll(self, owner_id, activation):
        try:
            context = self.registry.resolve({"id": owner_id}, activation.company_id)
        except (CompanyAccessDenied, RuntimeError):
            return None
        if context.actor["role"] not in {"admin", "user", "manager"}:
            return None
        with self._company_transaction(context, required=False) as (platform, conn):
            account = self._poll_account(platform, conn, owner_id, activation)
            if account is None:
                return None
            cursor, status = self._cursor(conn, account, activation)
            if status != "active":
                return None
            return MailboxPoll(context, account, activation, cursor)

    @staticmethod
    def _write_cursor(conn, target, next_uid, status):
        activation = target.activation
        conn.execute(
            """INSERT INTO incoming_mail_cursors(company_id,owner_user_id,mailbox_id,activation_id,next_uid,status)
               VALUES (?,?,?,?,?,?) ON CONFLICT(company_id,owner_user_id,mailbox_id,activation_id)
               DO UPDATE SET next_uid=excluded.next_uid,status=excluded.status""",
            (activation.company_id, target.account.owner_user_id, target.account.id, activation.activation_id,
             next_uid, status),
        )

    def _still_current(self, platform, conn, target):
        account = self._poll_account(platform, conn, target.account.owner_user_id, target.activation)
        if target.context.actor["role"] == "admin" and self._role(
            platform, target.account.owner_user_id, target.activation.company_id
        ) != "admin":
            return False
        return (
            account is not None and account == target.account
            and self._cursor(conn, account, target.activation) == (target.next_uid, "active")
        )

    def pause_mailbox(self, target):
        with self._company_transaction(target.context, write=True, required=False) as (platform, conn):
            if self._still_current(platform, conn, target):
                self._write_cursor(conn, target, target.next_uid, "paused")

    def poll_is_current(self, target):
        with self._company_transaction(target.context, required=False) as (platform, conn):
            return self._still_current(platform, conn, target)

    def accept_batch(self, target, batch, parsed):
        if batch.uidvalidity != target.activation.uidvalidity or batch.next_uid < target.next_uid:
            raise IncomingMailInvalid("Неверная граница почтового ящика.")
        uids = [item.uid for item in batch.skipped] + [message.uid for message, _ in parsed]
        if len(set(uids)) != len(uids) or any(not target.next_uid <= uid < batch.next_uid for uid in uids):
            raise IncomingMailInvalid("Некорректный диапазон почтового ящика.")
        with self._company_transaction(target.context, write=True, required=False) as (platform, conn):
            if not self._still_current(platform, conn, target):
                return 0
            saved = 0
            for skipped in batch.skipped:
                if skipped.reason in {"message_too_large", "invalid_message_response"}:
                    reason = ("Размер исходного письма с почтовым кодированием превышает 48 МиБ."
                              if skipped.reason == "message_too_large" else "Почтовый сервер не вернул письмо полностью.")
                    extraction = unreadable_mail(skipped.uid, reason + " Проверьте оригинал во входящих.")
                    draft_id = self._create_draft(conn, target, extraction)
                    received_at = skipped.internal_date.astimezone(timezone.utc).isoformat() if skipped.internal_date else None
                    self._record_message(conn, target, skipped.uid, received_at, extraction, draft_id, True, skipped.reason)
                    saved += 1
                else:
                    self._record_message(conn, target, skipped.uid, None, None, None, False, skipped.reason)
            for received, extraction in sorted(parsed, key=lambda row: row[0].uid):
                saved += self._process_message(conn, target, received, extraction)
            self._write_cursor(conn, target, batch.next_uid, "active")
        return saved

    @staticmethod
    def _mail_scope(target):
        return target.activation.company_id, target.account.owner_user_id, target.account.id

    def _record_message(self, conn, target, uid, received_at, extraction, draft_id, is_source, status):
        cursor = conn.execute(
            """INSERT INTO incoming_mail_messages(company_id,owner_user_id,mailbox_id,uidvalidity,uid,
               message_id,sender,subject,received_at,body,draft_id,is_source,status)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(company_id,owner_user_id,mailbox_id,uidvalidity,uid) DO NOTHING RETURNING id""",
            (*self._mail_scope(target), target.activation.uidvalidity, uid,
             _mail_message_id(extraction.message_id) if extraction else None,
             extraction.sender if extraction else None,
             extraction.subject[:500] if extraction else "", received_at,
             extraction.body if extraction and is_source else "", draft_id, int(is_source), status),
        ).fetchone()
        if cursor and extraction and status == "draft":
            from stock_sync_web.incoming_mail_reply import record_reply_source
            record_reply_source(conn, cursor["id"], extraction)
        if cursor and extraction and is_source:
            conn.executemany(
                """INSERT INTO incoming_mail_attachments(id,message_id,filename,content,media_type,parse_status)
                   VALUES (?,?,?,?,?,?)""",
                [
                    (uuid4().hex, cursor["id"], a.filename[:255], a.content, a.media_type, a.parse_status)
                    for a in extraction.attachments
                ],
            )

    def _process_message(self, conn, target, received, extraction):
        uid = received.uid
        received_at = received.internal_date.astimezone(timezone.utc).isoformat()
        already = conn.execute(
            """SELECT 1 FROM incoming_mail_messages
               WHERE company_id=? AND owner_user_id=? AND mailbox_id=? AND uidvalidity=? AND uid=?""",
            (*self._mail_scope(target), target.activation.uidvalidity, uid),
        ).fetchone()
        if already:
            return 0
        if extraction is None:
            self._record_message(conn, target, uid, received_at, None, None, False, "extraction_limit")
            return 0

        pilot = auto_intake_enabled(target, received.internal_date)
        create = (pilot and extraction.auto_intake and extraction.confirmed_request
                  and not extraction.bulk and bool(extraction.sender))
        message_id = _mail_message_id(extraction.message_id)
        if pilot and message_id and conn.execute(
            """SELECT 1 FROM incoming_mail_messages WHERE company_id=? AND owner_user_id=? AND mailbox_id=?
               AND message_id=? AND casefold(sender)=? AND draft_id IS NOT NULL""",
            (*self._mail_scope(target), message_id, (extraction.sender or "").casefold()),
        ).fetchone():
            self._record_message(conn, target, uid, received_at, extraction, None, False, "duplicate")
            return 0
        thread_id = None if create else (
            self._thread_draft_id(conn, target, extraction) or self._deleted_original_id(conn, target, extraction)
        )
        if thread_id:
            draft = conn.execute(
                "SELECT status,review_fields,deleted_at,client_id FROM incoming_mail_drafts WHERE id=?", (thread_id,),
            ).fetchone()
            if draft["status"] != "review" or draft["deleted_at"]:
                self._record_message(conn, target, uid, received_at, extraction, thread_id, False, "closed_thread")
                return 0
            self._record_message(conn, target, uid, received_at, extraction, thread_id, True, "clarification")
            fields = [*json.loads(draft["review_fields"]), "В переписке появилось уточнение. Проверьте новый источник.",
                      *extraction.checks]
            if extraction.requisites.inn or extraction.requisites.kpp:
                match = self._match(conn, target, extraction, asdict(extraction.requisites))
                if match.mode == "existing_tax_id":
                    client = conn.execute("SELECT document_name,full_name,name FROM crm_clients WHERE id=?",
                                          (match.client_id,)).fetchone()
                    name = client["document_name"] or client["full_name"] or client["name"]
                    fields.append(f"Реквизиты из уточнения совпали с карточкой «{name}».")
                    if draft["client_id"] and draft["client_id"] != match.client_id:
                        fields.append("В черновике выбран другой клиент. Сверьте карточку перед передачей.")
                else:
                    fields.append("Реквизиты из уточнения требуют проверки: однозначного совпадения в CRM нет.")
            conn.execute(
                """UPDATE incoming_mail_drafts SET version=version+1,updated_at=?,review_fields=?
                   WHERE id=?""", (_utcnow(), _json(list(dict.fromkeys(fields))), thread_id)
            )
            return 0
        if not create and extraction.classification not in ("request", "review"):
            self._record_message(conn, target, uid, received_at, extraction, None, False, "ignored")
            return 0

        draft_id = self._create_draft(conn, target, extraction, pilot=pilot, create=create)
        self._record_message(conn, target, uid, received_at, extraction, draft_id, True, "draft")
        return 1

    def _deleted_original_id(self, conn, target, extraction):
        message_id = _mail_message_id(extraction.message_id)
        if not message_id or not extraction.sender:
            return None
        row = conn.execute(
            """SELECT m.draft_id FROM incoming_mail_messages m
               JOIN incoming_mail_drafts d ON d.id=m.draft_id
               WHERE m.company_id=? AND m.owner_user_id=? AND m.mailbox_id=?
                 AND m.message_id=? AND casefold(m.sender)=? AND m.status='draft'
                 AND d.deleted_at IS NOT NULL LIMIT 1""",
            (*self._mail_scope(target), message_id, extraction.sender.casefold()),
        ).fetchone()
        return row["draft_id"] if row else None

    def _thread_draft_id(self, conn, target, extraction):
        ids = _references(extraction)
        if not ids or not extraction.sender:
            return None
        placeholders = ",".join("?" for _ in ids)
        rows = conn.execute(
            f"""SELECT DISTINCT m.draft_id FROM incoming_mail_messages m
                JOIN incoming_mail_drafts d ON d.id=m.draft_id
                WHERE m.company_id=? AND m.owner_user_id=? AND m.mailbox_id=?
                AND (m.is_source=1 OR (m.status='closed_thread' AND d.deleted_at IS NOT NULL))
                AND casefold(m.sender)=? AND m.message_id IN ({placeholders}) LIMIT 2""",
            (*self._mail_scope(target), extraction.sender.casefold(), *ids),
        ).fetchall()
        return rows[0]["draft_id"] if len(rows) == 1 else None


    @staticmethod
    def _active_client_query():
        return """SELECT id,inn,kpp,legal_type,email,
                  COALESCE(NULLIF(document_name,''),NULLIF(full_name,''),name) AS name,
                  COALESCE(NULLIF(full_name,''),NULLIF(document_name,''),name) AS legal_name
                  FROM crm_clients WHERE is_inactive=0 AND crm_archived_at IS NULL"""

    def _match(self, conn, target, extraction, requisites, *, suggest_domain=True):
        raw_inn = requisites["inn"]
        if raw_inn:
            # Include every active candidate with the same normalized INN, even if the
            # UI only displayed one. An archived match blocks automatic creation.
            inn = normalize_inn(_scalar(raw_inn))
            rows = [
                dict(row) for row in conn.execute(self._active_client_query() + " AND inn IS NOT NULL")
                if inn and normalize_inn(row["inn"]) == inn
            ]
            result = resolve_incoming_client("", requisites, rows)
            if result.create_local and not extraction.allow_client_creation:
                return ClientMatch("review")
            if result.create_local and any(
                normalize_inn(row[0]) == inn for row in conn.execute(
                    "SELECT inn FROM crm_clients WHERE inn IS NOT NULL AND (is_inactive<>0 OR crm_archived_at IS NOT NULL)"
                )
            ):
                return ClientMatch("review")
            return result
        if not extraction.sender:
            return ClientMatch("none")
        rows = {row["id"]: dict(row) for row in conn.execute(self._active_client_query())}
        company_contacts = target.context.service.db.crm_allocation_enabled
        for row in conn.execute(
            "SELECT crm_client_id,email FROM crm_contacts WHERE email IS NOT NULL AND (owner_user_id=? OR ?)",
            (target.account.owner_user_id, int(company_contacts)),
        ):
            client = rows.get(row["crm_client_id"])
            if client:
                client.setdefault("emails", []).append(row["email"])
        return resolve_incoming_client(extraction.sender, requisites, rows.values(), suggest_domain=suggest_domain)

    def _intake_match(self, conn, target, extraction, match):
        # A domain alone is never sufficient to attach a request to a customer.
        by_address = match
        if extraction.requisites.inn:
            by_address = self._match(conn, target, extraction, {"inn": None}, suggest_domain=False)
        if by_address.mode == "multiple":
            return by_address
        if by_address.mode == "suggested_address":
            if match.mode == "review" or match.create_local or (
                match.mode == "existing_tax_id" and match.client_id != by_address.client_id
            ):
                return ClientMatch("multiple", candidate_ids=tuple(dict.fromkeys(
                    value for value in (match.client_id, by_address.client_id) if value
                )))
            return by_address
        if match.mode != "none" and not match.create_local:
            return match
        if conn.execute(
            """SELECT 1 FROM crm_clients WHERE casefold(trim(email))=?
               AND (is_inactive<>0 OR crm_archived_at IS NOT NULL)""", (extraction.sender.casefold(),),
        ).fetchone():
            return ClientMatch("review")
        return ClientMatch("create_local", create_local=True)

    def _create_draft(self, conn, target, extraction, *, pilot=False, create=False):
        requisites = asdict(extraction.requisites)
        tax_name = requisites["legal_name"]
        if tax_name and re.match(r"^(ИП\b|Индивидуальный предприниматель\b)", tax_name, re.IGNORECASE):
            requisites["legal_type"] = "individual_entrepreneur"

        match = self._match(conn, target, extraction, requisites, suggest_domain=not create)
        if create:
            match = self._intake_match(conn, target, extraction, match)
        elif pilot and match.create_local:
            match = ClientMatch("review")
        owner_id = target.account.owner_user_id
        phone = _contact_phone(extraction) if create else None
        name = " ".join(extraction.sender_name.split())[:120] if create else ""
        now = _utcnow()
        if match.create_local:
            client = target.context.service.db.create_crm_client_card_in_tx(conn, {
                "document_name": tax_name if tax_name and extraction.allow_client_creation else extraction.sender,
                "email": extraction.sender if create else None,
                "phone": phone, "contact_person": name or None,
                "legal_type": requisites.get("legal_type") or "legal_entity",
                "inn": normalize_inn(requisites["inn"]) or None,
                "kpp": (normalize_inn(requisites["kpp"]) or None) if requisites["inn"] else None,
                "is_buyer": True,
                "notes": "Новый, проверить",
            }, owner_user_id=owner_id)
            linked = client["id"]
            conn.execute(
                """INSERT INTO crm_client_notes(owner_user_id,crm_client_id,body,updated_by_user_id,created_at,updated_at)
                   VALUES (?,?,?,?,?,?)""", (owner_id, linked, "Новый, проверить", owner_id, now, now),
            )
        else:
            linked = match.client_id if match.mode == "existing_tax_id" or (
                create and match.mode == "suggested_address"
            ) else None
        suggestion = match.client_id if match.mode in {"suggested_address", "suggested_domain"} else None
        fields = list(extraction.checks)
        if extraction.classification == "review" and not fields:
            fields.append("Проверьте, относится ли письмо к запросу на запчасти.")
        if match.mode == "review":
            fields.append("Проверьте ИНН, КПП и данные клиента.")
        if match.mode == "multiple":
            fields.append("Найдено несколько клиентов. Выберите карточку.")
        if len(extraction.items) > MAX_ITEMS:
            fields.append(_REVIEW_DUPLICATE_LIMIT)

        draft_id = uuid4().hex
        conn.execute(
            """INSERT INTO incoming_mail_drafts(id,company_id,owner_user_id,mailbox_id,status,version,
               client_id,suggested_client_id,match_kind,match_reason,candidate_ids,requisites,items,
               review_fields,new_client,created_at,updated_at)
               VALUES (?,?,?,?,'review',1,?,?,?,?,?,?,?,?,?,?,?)""",
            (draft_id, *self._mail_scope(target), linked, suggestion,
             "existing_tax_id" if match.create_local else match.mode, match.reason, _json(match.candidate_ids),
             _json(requisites), _json([
                 {**asdict(item), "id": uuid4().hex} for item in extraction.items[:MAX_ITEMS]
             ]),
             _json(fields), int(match.create_local), now, now),
        )
        if create:
            contact = f"{name} · {extraction.sender}" if name else extraction.sender
            payload = CreateRequest(
                contact_name=contact if len(contact) <= 160 else extraction.sender[:160],
                **({"contact_phone": phone} if phone else {}),
                client_id=linked, title=("Из почты · " + (extraction.subject.strip() or "Запрос клиента"))[:200],
                operation_key=f"mail-{draft_id}-request",
            )
            request = RequestBoard(target.context).create_in_tx(conn, payload, [])["request"]
            conn.execute("UPDATE incoming_mail_drafts SET request_id=? WHERE id=?", (request["id"], draft_id))
        return draft_id

    @staticmethod
    def _draft(conn, context, draft_id):
        row = conn.execute(
            """SELECT * FROM incoming_mail_drafts
               WHERE id=? AND company_id=? AND owner_user_id=? AND deleted_at IS NULL""",
            (draft_id, context.company_id, context.actor["id"]),
        ).fetchone()
        if row is None:
            raise IncomingMailNotFound("Черновик не найден.")
        return row

    @staticmethod
    def _summary(row):
        return {
            "id": row["id"], "version": row["version"], "status": row["status"],
            "subject": row["subject"] or "(Без темы)", "receivedAt": row["received_at"],
            "newClient": bool(row["new_client"]), "requestId": row["request_id"],
            "notification": "Подготовлена заявка · новый клиент" if row["new_client"] else "Подготовлена заявка",
        }

    def list_drafts(self, context):
        with self._company_transaction(context) as (_, conn):
            scope = context.company_id, context.actor["id"]
            rows = conn.execute(
                """SELECT d.id,d.version,d.status,d.new_client,d.request_id,m.subject,m.received_at
                   FROM incoming_mail_drafts d
                   LEFT JOIN incoming_mail_messages m ON m.id = (
                       SELECT id FROM incoming_mail_messages WHERE draft_id=d.id AND is_source=1 ORDER BY id LIMIT 1
                   )
                   WHERE d.company_id=? AND d.owner_user_id=? AND d.deleted_at IS NULL
                   ORDER BY d.updated_at DESC,d.id DESC LIMIT ?""",
                (*scope, MAX_DRAFTS),
            )
            drafts = [self._summary(row) for row in rows]
            stats = conn.execute(
                """SELECT COUNT(CASE WHEN status='sent' AND edited=0 THEN 1 END) acceptedUnchanged,
                          COUNT(CASE WHEN status='sent' AND edited=1 THEN 1 END) acceptedEdited,
                          COUNT(CASE WHEN status='rejected' THEN 1 END) rejected,
                          COUNT(CASE WHEN status='review' AND deleted_at IS NULL THEN 1 END) pending
                   FROM incoming_mail_drafts WHERE company_id=? AND owner_user_id=?""", scope,
            ).fetchone()
            available = bool(drafts) or get_owned_account(conn, *scope) is not None
        return {"drafts": drafts, "stats": dict(stats), "available": available}

    @staticmethod
    def _source(row):
        return {
            "id": str(row["id"]), "from": row["sender"] or "", "subject": row["subject"] or "(Без темы)",
            "receivedAt": row["received_at"], "body": row["body"],
        }

    def _sources(self, conn, draft_row):
        sources = {
            str(row["id"]): {**self._source(row), "attachments": []}
            for row in conn.execute(
                f"SELECT {_SOURCE_COLUMNS} FROM incoming_mail_messages m WHERE m.draft_id=? AND m.is_source=1 ORDER BY m.id",
                (draft_row["id"],),
            )
        }
        for row in conn.execute(
            """SELECT a.id,a.message_id,a.filename,LENGTH(a.content) AS size,a.parse_status
               FROM incoming_mail_attachments a JOIN incoming_mail_messages m ON m.id=a.message_id
               WHERE m.draft_id=? AND m.is_source=1 ORDER BY m.id,a.rowid""",
            (draft_row["id"],),
        ):
            sources[str(row["message_id"])]["attachments"].append({
                "id": row["id"], "filename": row["filename"], "size": row["size"],
                "reviewReason": None if row["parse_status"] == "parsed" else "Вложение требует проверки",
            })
        return list(sources.values())

    def _client_options(self, conn, row):
        candidate_ids = json.loads(row["candidate_ids"])
        candidate_ids.extend(value for value in (row["client_id"], row["suggested_client_id"]) if value)
        candidate_ids = list(dict.fromkeys(candidate_ids))
        if not candidate_ids:
            return {}
        placeholders = ",".join("?" for _ in candidate_ids)
        return {
            item["id"]: {"id": item["id"], "name": item["name"]}
            for item in conn.execute(self._active_client_query() + f" AND id IN ({placeholders})", candidate_ids)
        }

    def _detail(self, conn, row):
        sources = self._sources(conn, row)
        first = {k: v for k, v in sources[0].items() if k != "attachments"} if sources else {
            "from": "", "subject": "(Без темы)", "receivedAt": row["created_at"], "body": "",
        }
        requ = json.loads(row["requisites"])
        clients = self._client_options(conn, row)
        return {
            "id": row["id"], "version": row["version"], "status": row["status"],
            "requestId": row["request_id"], "handoffDueAt": row["handoff_due_at"],
            "newClient": bool(row["new_client"]), "replySuggestion": row["reply_suggestion"],
            "notification": "Подготовлена заявка · новый клиент" if row["new_client"] else "Подготовлена заявка",
            "matchKind": row["match_kind"], "matchReason": row["match_reason"],
            "client": clients.get(row["client_id"]), "suggestedClient": clients.get(row["suggested_client_id"]),
            "clientCandidates": [clients[i] for i in json.loads(row["candidate_ids"]) if i in clients],
            "requisites": {
                "inn": _scalar(requ.get("inn")), "kpp": _scalar(requ.get("kpp")),
                "legalName": requ.get("legal_name"),
            },
            "items": _stored_items(row), "reviewFields": json.loads(row["review_fields"]),
            "original": first, "sources": sources,
            "attachments": [attachment for source in sources for attachment in source["attachments"]],
        }

    def get_draft(self, context, draft_id):
        with self._company_transaction(context) as (_, conn):
            return self._detail(conn, self._draft(conn, context, draft_id))

    def get_attachment(self, context, draft_id, attachment_id):
        with self._company_transaction(context) as (_, conn):
            draft = self._draft(conn, context, draft_id)
            row = conn.execute(
                """SELECT a.filename,a.content,a.media_type
                   FROM incoming_mail_attachments a JOIN incoming_mail_messages m ON m.id=a.message_id
                   WHERE m.draft_id=? AND m.is_source=1 AND a.id=?""",
                (draft["id"], attachment_id),
            ).fetchone()
            if row is None:
                raise IncomingMailNotFound("Вложение не найдено.")
            return dict(row)

    def search_clients(self, context, query):
        if not isinstance(query, str) or not query.strip() or len(query) > 200:
            raise IncomingMailInvalid("Укажите строку поиска клиента.")
        with self._company_transaction(context) as (_, conn):
            return [
                {"id": row["id"], "name": row["name"]}
                for row in RequestBoard(context).search_clients(conn, query.strip())
            ]

    @staticmethod
    def _version(row, version):
        if row["version"] != version:
            raise IncomingMailConflict("Черновик изменился. Обновите страницу.")

    @staticmethod
    def _editable(row):
        if row["status"] != "review":
            raise IncomingMailConflict("Черновик уже обработан.")

    def _validated_client(self, conn, client_id):
        if client_id is None:
            return None
        if isinstance(client_id, bool) or not isinstance(client_id, int) or not 1 <= client_id < 2**63:
            raise IncomingMailInvalid("Проверьте выбранного клиента.")
        row = conn.execute(self._active_client_query() + " AND id=?", (client_id,)).fetchone()
        if not row:
            raise IncomingMailInvalid("Клиент недоступен в текущей компании.")
        return client_id

    @staticmethod
    def _linked_request(conn, context, row):
        board = RequestBoard(context)
        request = board.require_request(conn, row["request_id"], write=True)
        if request["creator_user_id"] != board.actor_id or request["archived_at"]:
            raise IncomingMailConflict("Проверьте доступ и состояние заявки.")
        return board, request

    def _sync_client(self, conn, context, row, chosen):
        board, request = self._linked_request(conn, context, row)
        if request["client_id"] != chosen:
            name = board.require_client(conn, chosen)["name"] if chosen else None
            conn.execute(
                "UPDATE customer_requests SET client_id=?,client_name=?,updated_at=? WHERE id=?",
                (chosen, name, utc_now(), request["id"]),
            )
            board.add_event(conn, request["id"], "client_linked", name or "")
        return board

    def edit_draft(self, context, draft_id, *, version, items, requisites=None, client_id=UNSET):
        with self._company_transaction(context, write=True) as (_, conn):
            row = self._draft(conn, context, draft_id)
            self._version(row, version)
            self._editable(row)
            values = json.loads(row["requisites"])
            previous = _stored_items(row)
            clean = _merge_item_edits(items, previous)
            changed = clean != previous
            if requisites is not None:
                if not isinstance(requisites, dict):
                    raise IncomingMailInvalid("Проверьте реквизиты черновика.")
                new_values = {
                    "inn": _short_text(requisites.get("inn"), 32),
                    "kpp": _short_text(requisites.get("kpp"), 32),
                    "legal_name": _short_text(requisites.get("legalName"), 180),
                }
                fields_changed = any(
                    value != (_scalar(values.get(key)) if key in {"inn", "kpp"} else values.get(key))
                    for key, value in new_values.items()
                )
                if fields_changed:
                    values = new_values
                    changed = True
            new_client = row["client_id"] if client_id is UNSET else self._validated_client(conn, client_id)
            if row["request_id"]:
                self._sync_client(conn, context, row, new_client)
            changed |= client_id is not UNSET and new_client != (row["client_id"] or row["suggested_client_id"])
            if not changed and new_client == row["client_id"]:
                return self._detail(conn, row)
            updated = conn.execute(
                """UPDATE incoming_mail_drafts SET items=?,requisites=?,client_id=?,edited=?,
                   updated_at=?,version=version+1,excel_preview=NULL WHERE id=? RETURNING *""",
                (_json(clean), _json(values), new_client, int(bool(row["edited"]) or changed), _utcnow(), row["id"]),
            ).fetchone()
            return self._detail(conn, updated)

    def export_draft_excel(self, context, draft_id):
        with self._company_transaction(context) as (_, conn):
            row = self._draft(conn, context, draft_id)
        return draft_excel.write(draft_id, row["version"], _stored_items(row))

    def _excel_snapshot(self, context, draft_id, content, *, marker=None):
        with self._company_transaction(context) as (_, conn):
            row = self._draft(conn, context, draft_id)
            self._editable(row)
            if marker is not None and row["excel_preview"] != marker:
                raise IncomingMailConflict("Файл Excel или предпросмотр изменился. Проверьте файл ещё раз.")
        try:
            preview = draft_excel.read(content, draft_id, row["version"], _stored_items(row), max_items=MAX_ITEMS)
        except draft_excel.InvalidWorkbook as exc:
            raise IncomingMailInvalid(str(exc)) from None
        if preview.pop("stale"):
            raise IncomingMailConflict("Черновик изменился после выгрузки. Скачайте новый Excel.")
        return row["version"], preview

    def preview_draft_excel(self, context, draft_id, content):
        version, preview = self._excel_snapshot(context, draft_id, content)
        token = None
        if not preview["errors"] and preview["changes"]:
            token = token_hex(24)
            with self._company_transaction(context, write=True) as (_, conn):
                row = self._draft(conn, context, draft_id)
                self._version(row, version)
                self._editable(row)
                conn.execute(
                    "UPDATE incoming_mail_drafts SET excel_preview=? WHERE id=?",
                    (token + sha256(content).hexdigest(), draft_id),
                )
        return {**preview, "version": version, "token": token}

    def apply_draft_excel(self, context, draft_id, content, token):
        marker = token + sha256(content).hexdigest()
        version, preview = self._excel_snapshot(context, draft_id, content, marker=marker)
        if preview["errors"] or not preview["changes"]:
            raise IncomingMailInvalid("Проверьте изменения и ошибки Excel перед применением.")
        with self._company_transaction(context, write=True) as (_, conn):
            row = self._draft(conn, context, draft_id)
            self._version(row, version)
            self._editable(row)
            if row["request_id"]:
                self._linked_request(conn, context, row)
            if row["excel_preview"] != marker:
                raise IncomingMailConflict("Файл Excel или предпросмотр изменился. Проверьте файл ещё раз.")
            updates = {item["after"]["id"]: item["after"] for item in preview["changes"]}
            items = [updates.get(item["id"], item) for item in _stored_items(row)]
            updated = conn.execute(
                """UPDATE incoming_mail_drafts SET items=?,edited=1,updated_at=?,version=version+1,
                   excel_preview=NULL WHERE id=? RETURNING *""",
                (_json(items), _utcnow(), draft_id),
            ).fetchone()
            return self._detail(conn, updated)

    def delete_draft(self, context, draft_id, *, version):
        with self._company_transaction(context, write=True) as (_, conn):
            row = self._draft(conn, context, draft_id)
            self._version(row, version)
            if row["status"] not in {"review", "rejected"} or row["request_id"] is not None:
                raise IncomingMailConflict("Черновик уже передаётся в снабжение.")
            conn.execute(
                """UPDATE incoming_mail_drafts SET deleted_at=?,version=version+1,excel_preview=NULL
                   WHERE id=?""",
                (_utcnow(), draft_id),
            )

    def reject_draft(self, context, draft_id, *, version):
        with self._company_transaction(context, write=True) as (_, conn):
            row = self._draft(conn, context, draft_id)
            self._version(row, version)
            self._editable(row)
            if row["request_id"]:
                board, request = self._linked_request(conn, context, row)
                now = utc_now()
                reason = "Почтовая заявка отклонена"
                conn.execute(
                    "UPDATE customer_requests SET archived_at=?,archive_reason=?,updated_at=? WHERE id=?",
                    (now, reason, now, request["id"]),
                )
                board.add_event(conn, request["id"], "archived", reason)
            changed = conn.execute(
                """UPDATE incoming_mail_drafts SET status='rejected',version=version+1,updated_at=?,
                   reply_suggestion=?,excel_preview=NULL WHERE id=? RETURNING *""",
                (_utcnow(), "Здравствуйте! Спасибо за письмо. Уточните, пожалуйста, какие запчасти вам нужны.",
                 row["id"]),
            ).fetchone()
            return self._detail(conn, changed)

    def reserve_handoff(self, context, draft_id, *, version, client_id=UNSET, confirmed=False, due_at=None, supply=None):
        if confirmed is not True:
            raise IncomingMailInvalid("Подтвердите передачу в снабжение.")
        with self._company_transaction(context, write=True) as (_, conn):
            row = self._draft(conn, context, draft_id)
            if row["status"] in {"transferring", "sent"}:
                expected_version = row["version"] - (row["status"] == "sent")
                if version != expected_version or (client_id is not UNSET and client_id != row["client_id"]):
                    raise IncomingMailConflict("Передача уже подтверждена с другими данными.")
                if due_at != row["handoff_due_at"]:
                    raise IncomingMailConflict("Передача уже подтверждена с другим сроком.")
                return self._detail(conn, row)
            self._version(row, version)
            self._editable(row)
            requires_client = row["match_kind"] in {"suggested_address", "suggested_domain", "multiple"}
            if requires_client and (client_id is UNSET or client_id is None):
                raise IncomingMailInvalid("Подтвердите или замените клиента.")
            chosen = row["client_id"] if client_id is UNSET else client_id
            chosen = self._validated_client(conn, chosen)
            lines = request_line_inputs(_stored_items(row))
            if chosen is None and not conn.execute(
                """SELECT 1 FROM incoming_mail_messages WHERE draft_id=? AND is_source=1
                   AND NULLIF(sender,'') IS NOT NULL LIMIT 1""", (row["id"],),
            ).fetchone():
                raise IncomingMailInvalid("Выберите клиента: адрес отправителя неизвестен.")
            edited = row["edited"] or chosen != (row["client_id"] or row["suggested_client_id"])
            changed = conn.execute(
                """UPDATE incoming_mail_drafts SET status='transferring',client_id=?,handoff_due_at=?,
                   edited=?,updated_at=?,excel_preview=NULL WHERE id=? RETURNING *""",
                (chosen, due_at, int(edited), _utcnow(), row["id"]),
            ).fetchone()
            if row["request_id"]:
                if supply is None:
                    raise IncomingMailConflict("Передача связанной заявки недоступна.")
                # Commit the approved positions and the one handoff with the draft.
                board = self._sync_client(conn, context, row, chosen)
                repo = RequestLines(board.db, board)
                for offset in range(0, len(lines), MAX_BATCH):
                    repo.add_in_tx(conn, row["request_id"], lines[offset:offset + MAX_BATCH],
                                   f"mail-{draft_id}-lines-{offset}")
                supply.send(
                    row["request_id"], "requests", "handoff",
                    (f"mail-{draft_id}-handoff", "Позиции из подготовленной заявки.", due_at, [], None, []),
                    connection=conn,
                )
                changed = conn.execute(
                    """UPDATE incoming_mail_drafts SET status='sent',version=version+1,updated_at=?
                       WHERE id=? RETURNING *""", (_utcnow(), draft_id),
                ).fetchone()
            return self._detail(conn, changed)

    def finish_handoff(self, context, draft_id, *, request_id):
        with self._company_transaction(context, write=True) as (_, conn):
            row = self._draft(conn, context, draft_id)
            if row["status"] == "sent" and row["request_id"] == request_id:
                return self._detail(conn, row)
            if row["status"] != "transferring":
                raise IncomingMailConflict("Сначала подтвердите передачу черновика.")
            updated = conn.execute(
                """UPDATE incoming_mail_drafts SET status='sent',request_id=?,version=version+1,
                   updated_at=? WHERE id=? RETURNING *""", (request_id, _utcnow(), row["id"]),
            ).fetchone()
            return self._detail(conn, updated)
