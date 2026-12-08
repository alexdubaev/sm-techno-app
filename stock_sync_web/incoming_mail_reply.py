"""Native replies scoped to the original inbox delivery and one saved client workbook."""

import base64
import hashlib
import re
import secrets
from dataclasses import dataclass

from fastapi import HTTPException

from stock_sync_desktop.database import utc_now
from stock_sync_web import offer_actions
from stock_sync_web.mail_accounts import get_owned_account
from stock_sync_web.observer_access import can_view_admin_data
from stock_sync_web.request_board import RequestBoard
from stock_sync_web.request_offers import create_blocker, record_offer_sent_in_tx


MIGRATION_VERSION = "2026-12-08-incoming-mail-reply-v1"
SCHEMA = (
    """CREATE TABLE IF NOT EXISTS incoming_mail_reply_sources (
        message_row_id INTEGER PRIMARY KEY REFERENCES incoming_mail_messages(id) ON DELETE CASCADE,
        address TEXT, thread_references TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS incoming_mail_reply_deliveries (
        lease_hash TEXT PRIMARY KEY NOT NULL, permit_hash TEXT UNIQUE NOT NULL, request_id INTEGER NOT NULL,
        offer_id INTEGER NOT NULL, actor_id INTEGER NOT NULL, actor_name TEXT NOT NULL, recipient TEXT NOT NULL,
        outbound_message_id TEXT UNIQUE NOT NULL, authorized_at TEXT NOT NULL, acknowledged_at TEXT, rejected_at TEXT
    )""",
    """CREATE UNIQUE INDEX IF NOT EXISTS incoming_mail_reply_one_pending
       ON incoming_mail_reply_deliveries(offer_id) WHERE acknowledged_at IS NULL AND rejected_at IS NULL""",
    """CREATE INDEX IF NOT EXISTS incoming_mail_reply_history
       ON incoming_mail_reply_deliveries(offer_id, acknowledged_at DESC) WHERE acknowledged_at IS NOT NULL""",
)
ORIGINAL_UNAVAILABLE = "Исходное письмо заявки недоступно для ответа."
MAILBOX_UNAVAILABLE = "Исходный ящик отключён или принадлежит другому сотруднику."
OFFER_UNAVAILABLE = "Клиентский файл КП недоступен. Проверьте сохранённое КП."
UNANSWERED = "Ответить с КП можно после ответа снабжения."
INVALID_COMPOSE = "Ответ изменился или устарел. Откройте его заново из заявки."
DUPLICATE_SEND = "Отправка уже запускалась. Проверьте папку «Отправленные»."
MAX_WORKBOOK = 10 * 1024 * 1024
XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
# Exclude angle brackets and additional @ characters from either side of the identifier.
MESSAGE_ID = re.compile(r"<[^<>@\s\x00-\x1f\x7f]+@[^<>@\s\x00-\x1f\x7f]+>")


def migrate(conn):
    for statement in SCHEMA:
        conn.execute(statement)


def migration_present(conn):
    rows = conn.execute(
        """SELECT name FROM sqlite_master WHERE name IN ('incoming_mail_reply_sources','incoming_mail_reply_deliveries','incoming_mail_reply_one_pending',
                          'incoming_mail_reply_history')""",
    ).fetchall()
    return len(rows) == 4


def record_reply_source(conn, message_row_id, extraction):
    references = extraction.references or (extraction.in_reply_to,)
    safe_references = [value for value in references[-30:] if valid_message_id(value)]
    conn.execute(
        "INSERT INTO incoming_mail_reply_sources(message_row_id,address,thread_references) VALUES (?,?,?)",
        (message_row_id, extraction.reply_address, " ".join(safe_references)),
    )


def valid_message_id(value):
    return isinstance(value, str) and len(value) <= 255 and value.isascii() and MESSAGE_ID.fullmatch(value) is not None


@dataclass(frozen=True)
class ReplySource:
    actor_id: int
    mailbox_id: str
    uidvalidity: int
    uid: int
    message_id: str
    address: str
    references: str


@dataclass(frozen=True)
class ReplyScope:
    request_id: int
    offer_id: int
    source: ReplySource
    compose_id: str | None = None
    filename: str | None = None
    sha256: str | None = None

    def native_source(self):
        return {"uid": self.source.uid, "uidvalidity": self.source.uidvalidity,
                "messageId": self.source.message_id, "address": self.source.address,
                "references": self.source.references}


def reply_source(conn, company_id, request_id):
    rows = conn.execute(
        """SELECT d.owner_user_id,d.mailbox_id,m.uidvalidity,m.uid,m.message_id,s.address,s.thread_references
           FROM incoming_mail_drafts d
           LEFT JOIN incoming_mail_messages m ON m.draft_id=d.id AND m.status='draft' AND m.is_source=1
           LEFT JOIN incoming_mail_reply_sources s ON s.message_row_id=m.id
           WHERE d.company_id=? AND d.request_id=? AND d.status='sent' LIMIT 2""",
        (company_id, request_id),
    ).fetchall()
    if not rows:
        return False, None
    row = rows[0]
    if (len(rows) != 1 or not row["address"] or not valid_message_id(row["message_id"])
            or not row["uid"] or not row["uidvalidity"]):
        return True, None
    return True, ReplySource(
        row["owner_user_id"], row["mailbox_id"], row["uidvalidity"], row["uid"],
        row["message_id"], row["address"], " ".join(filter(None, (row["thread_references"], row["message_id"]))),
    )


def reply_status(conn, board, request_id, answered):
    """Only for viewers with write access to the request and a visible linked offer."""
    if not answered:
        return None
    present, source = reply_source(conn, board.context.company_id, request_id)
    if not present:
        return None
    if not source:
        return {"can_launch": False, "detail": ORIGINAL_UNAVAILABLE}
    account = get_owned_account(conn, board.context.company_id, board.actor_id)
    if source.actor_id != board.actor_id or not account or account.id != source.mailbox_id:
        return {"can_launch": False, "detail": MAILBOX_UNAVAILABLE}
    return {"can_launch": True}


def pending_delivery(conn, offer_id):
    return conn.execute(
        """SELECT 1 FROM incoming_mail_reply_deliveries
           WHERE offer_id=? AND acknowledged_at IS NULL AND rejected_at IS NULL""",
        (offer_id,),
    ).fetchone() is not None


def _qualified_scope(conn, board, request_id, offer_id):
    board.require_creator_role()
    request = board.require_request(conn, request_id, write=True)
    if create_blocker(board, conn, request):
        raise HTTPException(409, "Заявка или карточка клиента недоступна для отправки КП.")
    linked = conn.execute(
        """SELECT 1 FROM request_offers ro
           JOIN commercial_offers o ON o.id=ro.offer_id
           LEFT JOIN commercial_offer_closures c ON c.offer_id=o.id
           WHERE ro.request_id=? AND o.id=? AND o.crm_client_id=? AND c.offer_id IS NULL""",
        (request_id, offer_id, request["client_id"]),
    ).fetchone()
    if not linked:
        raise HTTPException(404, "Подходящее КП заявки не найдено.")
    _, source = reply_source(conn, board.context.company_id, request_id)
    if not source:
        raise HTTPException(409, ORIGINAL_UNAVAILABLE)
    account = get_owned_account(conn, board.context.company_id, board.actor_id)
    if source.actor_id != board.actor_id or not account or account.id != source.mailbox_id:
        raise HTTPException(409, MAILBOX_UNAVAILABLE)
    if not conn.execute(
        "SELECT 1 FROM request_supply WHERE request_id=? AND answered_at IS NOT NULL", (request_id,),
    ).fetchone():
        raise HTTPException(409, UNANSWERED)
    return ReplyScope(request_id, offer_id, source), account


def _workbook(context, offer_id):
    try:
        path, filename = context.service.resolve_commercial_offer_file_for_user(
            offer_id=offer_id, user_id=context.actor["id"], is_admin=can_view_admin_data(context.actor), kind="output",
        )
        with path.open("rb") as stream:
            data = stream.read(MAX_WORKBOOK + 1)
    except PermissionError:
        raise HTTPException(403, "Нет доступа к клиентскому КП.") from None
    except (ValueError, OSError):
        raise HTTPException(409, OFFER_UNAVAILABLE) from None
    if not data or len(data) > MAX_WORKBOOK:
        raise HTTPException(409, "Клиентский файл КП пуст или превышает 10 МБ.")
    return filename, data


def prepare_launch(context, request_id, offer_id):
    board = RequestBoard(context)
    with board.db.transaction() as conn:
        scope, account = _qualified_scope(conn, board, request_id, offer_id)
        if pending_delivery(conn, offer_id):
            raise HTTPException(409, DUPLICATE_SEND)
    _workbook(context, offer_id)
    return scope, account


def _recheck(conn, context, scope, account):
    current, mailbox = _qualified_scope(conn, RequestBoard(context), scope.request_id, scope.offer_id)
    if current.source != scope.source or mailbox.id != account.id or mailbox.revision != account.revision:
        raise HTTPException(409, INVALID_COMPOSE)


def prepare_compose(context, scope, account):
    with context.service.db.transaction() as conn:
        _recheck(conn, context, scope, account)
    filename, content = _workbook(context, scope.offer_id)
    checksum = hashlib.sha256(content).hexdigest()
    return {"name": filename, "mimeType": XLSX_MIME, "sha256": checksum,
            "data": base64.b64encode(content).decode("ascii")}


def authorize_delivery(context, scope, account, lease_hash, claim):
    filename, content = _workbook(context, scope.offer_id)
    if (claim.compose_id != scope.compose_id or claim.address != scope.source.address
            or claim.original_id != scope.source.message_id or claim.references != scope.source.references
            or filename != claim.filename or filename != scope.filename
            or hashlib.sha256(content).hexdigest() != claim.sha256 or claim.sha256 != scope.sha256
            or not valid_message_id(claim.outbound_id) or claim.outbound_id == scope.source.message_id):
        raise HTTPException(409, INVALID_COMPOSE)
    permit = secrets.token_urlsafe(32)
    board = RequestBoard(context)
    with board.db.transaction(immediate=True) as conn:
        _recheck(conn, context, scope, account)
        row = conn.execute(
            """INSERT INTO incoming_mail_reply_deliveries
               (lease_hash,permit_hash,request_id,offer_id,actor_id,actor_name,recipient,outbound_message_id,authorized_at)
               VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING lease_hash""",
            (lease_hash, _digest(permit), scope.request_id, scope.offer_id, board.actor_id,
             board.actor_name, scope.source.address, claim.outbound_id, utc_now()),
        ).fetchone()
        if not row:
            raise HTTPException(409, DUPLICATE_SEND)
    return permit


def _digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def _delivery_for_receipt(conn, permit, outbound_id):
    delivery = conn.execute(
        "SELECT * FROM incoming_mail_reply_deliveries WHERE permit_hash=? AND outbound_message_id=?",
        (_digest(permit), outbound_id),
    ).fetchone()
    if not delivery:
        raise HTTPException(403, "Подтверждение отправки недействительно.")
    return delivery


def reject_delivery(database, permit, outbound_id):
    with database.transaction(immediate=True) as conn:
        delivery = _delivery_for_receipt(conn, permit, outbound_id)
        if delivery["acknowledged_at"]:
            raise HTTPException(409, "Приём письма уже подтверждён.")
        if not delivery["rejected_at"]:
            conn.execute(
                "UPDATE incoming_mail_reply_deliveries SET rejected_at=? WHERE lease_hash=?",
                (utc_now(), delivery["lease_hash"]),
            )


def acknowledge_delivery(database, permit, outbound_id):
    # The private, one-use permit attests to the exact operation approved before SMTP. The
    # authorized sender may have logged out or lost access since SMTP accepted the message.
    with database.transaction(immediate=True) as conn:
        delivery = _delivery_for_receipt(conn, permit, outbound_id)
        if delivery["rejected_at"]:
            raise HTTPException(409, "Сервер отклонил отправку письма.")
        if delivery["acknowledged_at"]:
            return
        if not conn.execute(
            "SELECT 1 FROM request_offers WHERE offer_id=? AND request_id=?",
            (delivery["offer_id"], delivery["request_id"]),
        ).fetchone():
            raise HTTPException(409, "КП или заявка уже недоступны для записи истории.")
        now = utc_now()
        offer_id = delivery["offer_id"]
        actor_id = delivery["actor_id"]
        record_offer_sent_in_tx(conn, offer_id, actor_id, delivery["actor_name"], confirmed_at=now)
        first = offer_actions.record_first_send_in_tx(conn, offer_id, actor_id, now, source="smtp")
        if first and database.crm_allocation_enabled:
            from stock_sync_web.crm_pipeline import record_confirmed_offer_delivery_in_tx
            record_confirmed_offer_delivery_in_tx(conn, offer_id, actor_id, now)
        conn.execute(
            """UPDATE commercial_offers SET status='Отправлено',sent_at=?,sent_to=?,updated_at=? WHERE id=?""",
            (now, delivery["recipient"], now, offer_id),
        )
        conn.execute(
            "UPDATE incoming_mail_reply_deliveries SET acknowledged_at=? WHERE lease_hash=?",
            (now, delivery["lease_hash"]),
        )


def confirmed_delivery_history(database, offer_id):
    """Call only after loading the company-scoped offer with its regular access checks."""
    with database.transaction() as conn:
        return [dict(row) for row in conn.execute(
            """SELECT rowid AS id, recipient, actor_name AS actorName, acknowledged_at AS sentAt
               FROM incoming_mail_reply_deliveries
               WHERE offer_id=? AND acknowledged_at IS NOT NULL
               ORDER BY acknowledged_at DESC, rowid DESC""",
            (offer_id,),
        )]
