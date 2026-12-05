"""Optional company-scoped Telegram bindings and request delivery."""

from __future__ import annotations

import asyncio
import hashlib
import http.client
import json
import logging
import os
import re
import secrets
import time
from contextlib import nullcontext
from dataclasses import dataclass, field
from urllib.parse import urlencode, urlsplit

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, StrictBool

from stock_sync_web.company_context import LEGACY_COMPANY_ID, CompanyContext, CompanyRegistry
from stock_sync_web.stock_valuation import PrivateRoute

LOGGER = logging.getLogger(__name__)
LINK_TTL = 600
MAX_ATTEMPTS = 3
WORKER_INTERVAL = 4
NOTICE = {
    "supply_requested": "новая заявка в снабжении",
    "supplier_message": "новое сообщение снабжения",
    "supply_answered": "готовый ответ снабжения",
    "supply_claimed": "заявку взяли в работу",
    "manager_message": "новое сообщение менеджера",
}
# Виды, которые получает снабжение (ссылка ведёт на /supply); остальные получает создатель заявки.
SUPPLY_NOTICES = {"supply_requested", "manager_message"}
PERSONAL_ROLES = {"admin", "manager", "supplier"}
_OUTBOX = """CREATE TABLE IF NOT EXISTS {table} (
        event_id INTEGER NOT NULL REFERENCES {events}(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL, settings_generation TEXT NOT NULL, link_generation TEXT NOT NULL,
        next_attempt INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'uncertain', 'sent', 'skipped', 'failed')),
        PRIMARY KEY (event_id, user_id)
    )"""
_OUTBOX_INDEX = """CREATE INDEX IF NOT EXISTS request_telegram_pending_idx
       ON request_telegram_outbox(state, next_attempt, event_id)"""
# message_id допускает NULL: у события «взяли в работу» нет сообщения.
_EVENTS = """CREATE TABLE {table} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES customer_requests(id) ON DELETE CASCADE,
        message_id INTEGER UNIQUE REFERENCES request_messages(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ({kinds})),
        recipient_user_id INTEGER, created_at TEXT NOT NULL
    )"""
_SCHEMA = (
    """CREATE TABLE IF NOT EXISTS request_telegram_settings (
        company_id TEXT PRIMARY KEY, generation TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS request_telegram_nonces (
        company_id TEXT NOT NULL, user_id INTEGER NOT NULL,
        digest TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, bot_key TEXT NOT NULL,
        PRIMARY KEY (company_id, user_id)
    )""",
    """CREATE TABLE IF NOT EXISTS request_telegram_links (
        company_id TEXT NOT NULL, user_id INTEGER NOT NULL, bot_key TEXT NOT NULL,
        chat_id INTEGER NOT NULL, generation TEXT NOT NULL,
        PRIMARY KEY (company_id, user_id)
    )""",
    """CREATE INDEX IF NOT EXISTS request_telegram_chat_idx ON request_telegram_links(bot_key, chat_id)""",
    """CREATE TABLE IF NOT EXISTS request_telegram_worker (
        bot_key TEXT PRIMARY KEY, holder TEXT NOT NULL, lease_until INTEGER NOT NULL,
        next_update INTEGER, update_at INTEGER
    )""",
    _OUTBOX.format(table="request_telegram_outbox", events="request_notification_events"),
    _OUTBOX_INDEX,
)
_TABLES = {
    "request_telegram_settings", "request_telegram_nonces", "request_telegram_links",
    "request_telegram_worker", "request_telegram_outbox",
}


def migrate(conn):
    for statement in _SCHEMA:
        conn.execute(statement)


def migration_present(conn):
    rows = conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
    return _TABLES <= {row[0] for row in rows}


def _table_exists(conn, name):
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?", (name,)).fetchone() is not None


def notice_kinds_present(conn):
    """Таблица событий принимает все виды NOTICE и события без сообщения."""
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='request_notification_events'",
    ).fetchone()
    if row is None:
        return False
    nullable = {column[1]: not column[3] for column in conn.execute("PRAGMA table_info(request_notification_events)")}
    if not nullable.get("message_id") or any(f"'{kind}'" not in row[0] for kind in NOTICE):
        return False
    if not _table_exists(conn, "request_telegram_outbox"):
        return True
    targets = {key[2] for key in conn.execute("PRAGMA foreign_key_list(request_telegram_outbox)")}
    return targets == {"request_notification_events"}


def migrate_notice_kinds(conn):
    """Аддитивно расширяет request_notification_events: новые виды и message_id без NOT NULL.

    SQLite не меняет CHECK на месте, поэтому таблица пересобирается с теми же id.
    Outbox ссылается на неё каскадом и пересобирается вместе с ней, чтобы DROP старой
    таблицы не удалил очередь доставки. Внутри транзакции миграций, данные сохраняются.
    """
    if notice_kinds_present(conn) or not _table_exists(conn, "request_notification_events"):
        return
    kinds = ", ".join(f"'{kind}'" for kind in NOTICE)
    columns = "id, request_id, message_id, kind, recipient_user_id, created_at"
    conn.execute(_EVENTS.format(table="request_notification_events_next", kinds=kinds))
    conn.execute(f"INSERT INTO request_notification_events_next({columns}) SELECT {columns} FROM request_notification_events")
    outbox = _table_exists(conn, "request_telegram_outbox")
    if outbox:
        conn.execute(_OUTBOX.format(table="request_telegram_outbox_next", events="request_notification_events_next"))
        fields = "event_id, user_id, settings_generation, link_generation, next_attempt, attempts, state"
        conn.execute(f"INSERT INTO request_telegram_outbox_next({fields}) SELECT {fields} FROM request_telegram_outbox")
        conn.execute("DROP TABLE request_telegram_outbox")
    conn.execute("DROP TABLE request_notification_events")
    # Переименование родителя переписывает REFERENCES в request_telegram_outbox_next.
    conn.execute("ALTER TABLE request_notification_events_next RENAME TO request_notification_events")
    if outbox:
        conn.execute("ALTER TABLE request_telegram_outbox_next RENAME TO request_telegram_outbox")
        conn.execute(_OUTBOX_INDEX)
    if not notice_kinds_present(conn):
        raise RuntimeError("Не удалось расширить таблицу уведомлений заявок.")


@dataclass(frozen=True)
class Config:
    token: str = field(repr=False)
    bot_username: str
    site_origin: str
    bot_key: str


def load_config() -> Config | None:
    token = os.environ.get("SM_TECHNO_REQUEST_TELEGRAM_BOT_TOKEN", "").strip()
    username = os.environ.get("SM_TECHNO_REQUEST_TELEGRAM_BOT_USERNAME", "").strip()
    origin = os.environ.get("SM_TECHNO_REQUEST_TELEGRAM_SITE_ORIGIN", "").strip()
    if not re.fullmatch(r"[1-9][0-9]{0,19}:[A-Za-z0-9_-]{20,128}", token):
        return None
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{1,28}bot", username, re.IGNORECASE):
        return None
    if any(ord(char) <= 32 or ord(char) >= 127 for char in origin) or any(char in origin for char in "\\?#"):
        return None
    try:
        parts = urlsplit(origin)
        port = parts.port
    except ValueError:
        return None
    if (parts.scheme != "https" or not parts.hostname or parts.path not in ("", "/")
            or parts.username is not None or len(parts.hostname) > 253
            or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
                   for label in parts.hostname.split("."))
            or port == 0 or parts.netloc.endswith(":")):
        return None
    bot_key = token.split(":", 1)[0]
    return Config(token, username, f"https://{parts.netloc}", bot_key)


def _now():
    return int(time.time())


def _identifier():
    return secrets.token_urlsafe(24)


def _digest(nonce):
    return hashlib.sha256(nonce.encode("ascii")).hexdigest()


def _role(conn, company_id, user_id):
    account = CompanyRegistry._account(conn, user_id)
    return CompanyRegistry._role(conn, company_id, account) if account else None


def _settings(conn, company_id):
    return conn.execute(
        "SELECT generation FROM request_telegram_settings WHERE company_id = ?", (company_id,),
    ).fetchone()


def _link(conn, company_id, user_id, bot_key):
    return conn.execute(
        """SELECT generation, chat_id FROM request_telegram_links
           WHERE company_id = ? AND user_id = ? AND bot_key = ?""",
        (company_id, user_id, bot_key),
    ).fetchone()


def _eligible(conn, company_id, user_id, kind, recipient_user_id):
    role = _role(conn, company_id, user_id)
    if kind == "supply_requested":
        return role == "supplier"
    if kind == "manager_message":
        return user_id == recipient_user_id and role in {"admin", "supplier"}
    return user_id == recipient_user_id and role in {"admin", "manager"}


def queue_notification(conn, company_id, event_id, kind, creator_user_id, *, registry):
    # creator_user_id — получатель события: создатель заявки или (для manager_message) исполнитель.
    """Snapshot permitted recipients inside the same transaction as the event."""
    config = load_config()
    if config is None or kind not in NOTICE:
        return
    platform = nullcontext(conn) if company_id == LEGACY_COMPANY_ID else registry.db.transaction()
    with platform as membership:
        if membership is not conn:
            membership.execute("BEGIN")
        settings = _settings(membership, company_id)
        if settings is None:
            return
        if kind == "supply_requested":
            links = membership.execute(
                """SELECT user_id, generation FROM request_telegram_links
                   WHERE company_id = ? AND bot_key = ?""", (company_id, config.bot_key),
            ).fetchall()
        else:
            link = _link(membership, company_id, creator_user_id, config.bot_key)
            links = [{"user_id": creator_user_id, "generation": link["generation"]}] if link else []
        rows = [
            (event_id, row["user_id"], settings["generation"], row["generation"], _now())
            for row in links if _eligible(membership, company_id, row["user_id"], kind, creator_user_id)
        ]
    conn.executemany(
        """INSERT OR IGNORE INTO request_telegram_outbox
           (event_id, user_id, settings_generation, link_generation, next_attempt) VALUES (?, ?, ?, ?, ?)""",
        rows,
    )


class ToggleRequestTelegram(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: StrictBool


def create_request_telegram_router(get_context, get_registry):
    router = APIRouter(prefix="/api/requests/telegram", tags=["request-telegram"], route_class=PrivateRoute)

    def access(conn, context, *, admin=False):
        user = context.actor["id"]
        role = _role(conn, context.company_id, user)
        if role not in ({"admin"} if admin else PERSONAL_ROLES):
            raise HTTPException(403, "Настройки Telegram недоступны.")
        return user

    def status(conn, context, user, config):
        linked = _link(conn, context.company_id, user, config.bot_key) if config is not None else None
        return {
            "configured": config is not None,
            "enabled": _settings(conn, context.company_id) is not None,
            "linked": linked is not None,
        }

    @router.get("/status")
    def get_status(context: CompanyContext = Depends(get_context), registry: CompanyRegistry = Depends(get_registry)):
        with registry.db.transaction() as conn:
            conn.execute("BEGIN")
            return status(conn, context, access(conn, context), load_config())

    @router.put("/settings")
    def set_enabled(payload: ToggleRequestTelegram, context: CompanyContext = Depends(get_context),
                    registry: CompanyRegistry = Depends(get_registry)):
        with registry.db.transaction(immediate=True) as conn:
            user = access(conn, context, admin=True)
            config = load_config()
            if payload.enabled:
                if config is None:
                    raise HTTPException(409, "Telegram ещё не настроен на сервере.")
                conn.execute("INSERT OR IGNORE INTO request_telegram_settings VALUES (?, ?)",
                             (context.company_id, _identifier()))
            else:
                conn.execute("DELETE FROM request_telegram_settings WHERE company_id = ?", (context.company_id,))
                conn.execute("DELETE FROM request_telegram_nonces WHERE company_id = ?", (context.company_id,))
            return status(conn, context, user, config)

    @router.post("/link")
    def create_link(context: CompanyContext = Depends(get_context), registry: CompanyRegistry = Depends(get_registry)):
        with registry.db.transaction(immediate=True) as conn:
            user = access(conn, context)
            config = load_config()
            if config is None or _settings(conn, context.company_id) is None:
                raise HTTPException(409, "Оповещения Telegram недоступны для этой компании.")
            if _link(conn, context.company_id, user, config.bot_key):
                raise HTTPException(409, "Telegram уже подключён.")
            nonce = _identifier()
            expiry = _now() + LINK_TTL
            conn.execute("DELETE FROM request_telegram_nonces WHERE expires_at <= ?", (_now(),))
            conn.execute(
                """INSERT INTO request_telegram_nonces VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(company_id, user_id) DO UPDATE SET
                   digest = excluded.digest, expires_at = excluded.expires_at, bot_key = excluded.bot_key""",
                (context.company_id, user, _digest(nonce), expiry, config.bot_key),
            )
        return {"url": f"https://t.me/{config.bot_username}?start={nonce}", "expiresIn": LINK_TTL}

    @router.delete("/link")
    def delete_link(context: CompanyContext = Depends(get_context), registry: CompanyRegistry = Depends(get_registry)):
        with registry.db.transaction(immediate=True) as conn:
            user = access(conn, context)
            params = (context.company_id, user)
            conn.execute("DELETE FROM request_telegram_nonces WHERE company_id = ? AND user_id = ?", params)
            conn.execute("DELETE FROM request_telegram_links WHERE company_id = ? AND user_id = ?", params)
            return status(conn, context, user, load_config())

    return router


class TransportError(Exception):
    def __init__(self, *, retry_after=None, rejected=False):
        super().__init__("Telegram transport failed")
        self.retry_after = retry_after
        self.rejected = rejected


class TelegramTransport:
    def __init__(self, token):
        self._token = token

    def _call(self, method, params):
        target = http.client.HTTPSConnection("api.telegram.org", timeout=5)
        try:
            target.request("POST", f"/bot{self._token}/{method}", json.dumps(params),
                           {"Content-Type": "application/json"})
            response = target.getresponse()
            result = json.loads(response.read(512_001))
            if not isinstance(result, dict):
                raise TransportError()
            if 200 <= response.status < 300 and result.get("ok") is True:
                return result.get("result")
            code = result.get("error_code")
            if result.get("ok") is False and isinstance(code, int):
                if code == 429 or code >= 500:
                    metadata = result.get("parameters")
                    delay = metadata.get("retry_after") if isinstance(metadata, dict) else None
                    raise TransportError(retry_after=delay if type(delay) is int else 0, rejected=True)
                raise TransportError(rejected=True)
            raise TransportError()
        except (OSError, ValueError, http.client.HTTPException):
            # Unknown outcome. The provider has no idempotency key for sendMessage.
            raise TransportError() from None
        finally:
            target.close()

    def get_updates(self, offset):
        params = {"allowed_updates": ["message"], "limit": 20, "timeout": 0}
        if offset is not None:
            params["offset"] = offset
        result = self._call("getUpdates", params)
        if not isinstance(result, list):
            raise TransportError()
        return result

    def send(self, chat_id, text):
        self._call("sendMessage", {
            "chat_id": chat_id, "text": text, "protect_content": True,
            "link_preview_options": {"is_disabled": True},
        })


class TelegramWorker:
    def __init__(self, registry, config, transport):
        self.registry = registry
        self.config = config
        self.transport = transport
        self.holder = _identifier()

    def _claim_lease(self):
        with self.registry.db.transaction() as conn:
            if conn.execute("SELECT 1 FROM request_telegram_settings LIMIT 1").fetchone() is None:
                return None
        with self.registry.db.transaction(immediate=True) as conn:
            now = _now()
            return conn.execute(
                """INSERT INTO request_telegram_worker (bot_key, holder, lease_until) VALUES (?, ?, ?)
                   ON CONFLICT(bot_key) DO UPDATE SET holder = excluded.holder, lease_until = excluded.lease_until
                   WHERE request_telegram_worker.holder = excluded.holder OR request_telegram_worker.lease_until <= ?
                   RETURNING next_update, update_at""",
                (self.config.bot_key, self.holder, now + 30, now),
            ).fetchone()

    def _receive(self, lease):
        offset = lease["next_update"] if (lease["update_at"] or 0) > _now() - 5 * 86400 else None
        try:
            updates = self.transport.get_updates(offset)
        except TransportError:
            return
        for update in updates:
            if not isinstance(update, dict) or type(update.get("update_id")) is not int:
                continue
            if offset is not None and update["update_id"] < offset:
                continue
            with self.registry.db.transaction(immediate=True) as conn:
                active = conn.execute(
                    "SELECT 1 FROM request_telegram_worker WHERE bot_key = ? AND holder = ? AND lease_until > ?",
                    (self.config.bot_key, self.holder, _now()),
                ).fetchone()
                if active is None:
                    return
                self._bind(conn, update.get("message"))
                offset = update["update_id"] + 1
                conn.execute(
                    "UPDATE request_telegram_worker SET next_update = ?, update_at = ? WHERE bot_key = ?",
                    (offset, _now(), self.config.bot_key),
                )

    def _bind(self, conn, message):
        if not isinstance(message, dict):
            return
        chat, sender, text = message.get("chat"), message.get("from"), message.get("text")
        if not isinstance(chat, dict) or not isinstance(sender, dict) or not isinstance(text, str):
            return
        chat_id = chat.get("id")
        if (chat.get("type") != "private" or type(chat_id) is not int or not 0 < chat_id < 2**52
                or sender.get("id") != chat_id or sender.get("is_bot") is not False):
            return
        command = re.fullmatch(r"/start ([A-Za-z0-9_-]{32})", text)
        if command is None:
            return
        binding = conn.execute(
            """DELETE FROM request_telegram_nonces
               WHERE digest = ? AND expires_at > ? AND bot_key = ? RETURNING company_id, user_id""",
            (_digest(command[1]), _now(), self.config.bot_key),
        ).fetchone()
        if binding is None:
            return
        company, user = binding["company_id"], binding["user_id"]
        if _settings(conn, company) is None or _role(conn, company, user) not in PERSONAL_ROLES:
            return
        collision = conn.execute(
            "SELECT 1 FROM request_telegram_links WHERE bot_key = ? AND chat_id = ? AND user_id <> ?",
            (self.config.bot_key, chat_id, user),
        ).fetchone()
        if collision is None:
            conn.execute(
                """INSERT INTO request_telegram_links VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(company_id, user_id) DO UPDATE SET bot_key = excluded.bot_key,
                   chat_id = excluded.chat_id, generation = excluded.generation""",
                (company, user, self.config.bot_key, chat_id, _identifier()),
            )

    def _claim_delivery(self, company_id, db):
        with db.transaction() as conn:
            if conn.execute(
                "SELECT 1 FROM request_telegram_outbox WHERE state = 'pending' AND next_attempt <= ? LIMIT 1", (_now(),),
            ).fetchone() is None:
                return None
        with db.transaction(immediate=True) as conn:
            operation = conn.execute(
                """UPDATE request_telegram_outbox SET state = 'uncertain', attempts = attempts + 1
                   WHERE (event_id, user_id) = (SELECT event_id, user_id FROM request_telegram_outbox
                   WHERE state = 'pending' AND next_attempt <= ? ORDER BY next_attempt, event_id, user_id LIMIT 1)
                   RETURNING *""", (_now(),),
            ).fetchone()
            if operation is None:
                return None
            event = conn.execute(
                """SELECT n.kind, n.request_id, r.creator_user_id, n.recipient_user_id, s.assignee_user_id
                   FROM request_notification_events n
                   JOIN customer_requests r ON r.id = n.request_id
                   JOIN request_supply s ON s.request_id = r.id
                   WHERE n.id = ? AND r.archived_at IS NULL""", (operation["event_id"],),
            ).fetchone()
            # A local preparation failure rolls back the claim. Commit 'uncertain'
            # only once the recipient and message are ready for a network attempt.
            chat_id = self._recipient(company_id, conn, operation, event)
            if chat_id is None:
                conn.execute(
                    "UPDATE request_telegram_outbox SET state = 'skipped' WHERE event_id = ? AND user_id = ?",
                    (operation["event_id"], operation["user_id"]),
                )
                return operation, chat_id, ""
            path = "/supply" if event["kind"] in SUPPLY_NOTICES else "/requests"
            query = urlencode({"request": event["request_id"], "companyId": company_id})
            summary = f"Заявка №{event['request_id']} · {NOTICE[event['kind']]}"
            return operation, chat_id, f"{summary}\n{self.config.site_origin}{path}?{query}"

    def _recipient(self, company_id, company_conn, operation, event):
        if event is None or event["kind"] not in NOTICE:
            return None
        user = operation["user_id"]
        if event["kind"] == "manager_message":
            # Исполнитель мог снять заявку с себя до доставки.
            recipient = event["assignee_user_id"] if event["assignee_user_id"] == event["recipient_user_id"] else None
        else:
            recipient = event["creator_user_id"]
        platform = nullcontext(company_conn) if company_id == LEGACY_COMPANY_ID else self.registry.db.transaction()
        with platform as conn:
            if conn is not company_conn:
                conn.execute("BEGIN")
            settings = _settings(conn, company_id)
            link = _link(conn, company_id, user, self.config.bot_key)
            if (settings is not None and settings["generation"] == operation["settings_generation"]
                    and link is not None and link["generation"] == operation["link_generation"]
                    and _eligible(conn, company_id, user, event["kind"], recipient)):
                return link["chat_id"]
        return None

    def _deliver(self, db, operation, chat_id, text):
        if chat_id is None:
            return
        state, delay = "sent", 0
        try:
            self.transport.send(chat_id, text)
        except TransportError as exc:
            if exc.retry_after is None:
                state = "failed" if exc.rejected else "uncertain"
            elif operation["attempts"] < MAX_ATTEMPTS and exc.retry_after <= 900:
                state = "pending"
                delay = max(exc.retry_after, 2 ** operation["attempts"])
            else:
                state = "failed"
        with db.transaction(immediate=True) as conn:
            conn.execute(
                """UPDATE request_telegram_outbox SET state = ?, next_attempt = ?
                   WHERE event_id = ? AND user_id = ? AND state = 'uncertain'""",
                (state, _now() + delay, operation["event_id"], operation["user_id"]),
            )

    def tick(self):
        lease = self._claim_lease()
        if lease is None:
            return False
        self._receive(lease)
        with self.registry.db.transaction() as conn:
            companies = conn.execute("SELECT company_id FROM request_telegram_settings ORDER BY company_id").fetchall()
        for row in companies:
            company_id = row["company_id"]
            try:
                db = self.registry._service(company_id).db
                for _ in range(10):
                    if self._claim_lease() is None:
                        return False
                    delivery = self._claim_delivery(company_id, db)
                    if delivery is None:
                        break
                    self._deliver(db, *delivery)
            except Exception:
                LOGGER.warning("Request Telegram delivery cycle failed")
        return True


async def run_request_telegram_worker(get_registry, stop_event, config):
    worker = None
    while not stop_event.is_set():
        try:
            if worker is None:
                registry = await asyncio.to_thread(get_registry)
                worker = TelegramWorker(registry, config, TelegramTransport(config.token))
            await asyncio.to_thread(worker.tick)
        except Exception:
            LOGGER.warning("Request Telegram worker cycle failed")
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=WORKER_INTERVAL)
        except TimeoutError:
            pass
