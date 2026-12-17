"""Private company-local purchasing handoffs and their request conversations."""

from __future__ import annotations

from contextlib import nullcontext

import hashlib
import io
import json
import logging
import re
import sqlite3
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import PurePosixPath
from typing import Literal
from urllib.parse import quote
from zipfile import BadZipFile, ZipFile

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect
from starlette.datastructures import UploadFile

from stock_sync_desktop.database import utc_now
from stock_sync_web.company_context import CompanyContext
from stock_sync_web.request_board import BoardInput, RequestBoard
from stock_sync_web.request_lines import QUOTES_BODY, RequestLines, parse_line_quotes
from stock_sync_web.shortcut_routes import bounded_body
from stock_sync_web.stock_valuation import PrivateRoute

LOGGER = logging.getLogger(__name__)
# A colon cannot occur in a client operation key. Older rows with no reliable
# evidence of their origin stay private in the manager's view.
REQUEST_MESSAGE_PREFIX = "requests:"
SUPPLY_MESSAGE_PREFIX = "supply:"
MANAGER_MESSAGE = """(
    m.kind = 'handoff' OR (m.kind = 'message' AND (
        m.operation_key GLOB 'requests:*' OR m.operation_key GLOB 'reopen:*'
        OR EXISTS (SELECT 1 FROM request_notification_events n
                   WHERE n.message_id = m.id AND n.kind = 'manager_message')
    ))
)"""
MAX_FILES = 5
FILE_LIMIT = 8 * 1024 * 1024
TOTAL_LIMIT = 24 * 1024 * 1024
FIELD_LIMIT = 32 * 1024
# Цены по позициям (до 300 строк с примечаниями) не помещаются в обычный предел текстового поля.
QUOTES_LIMIT = 320 * 1024
NotificationQueue = Callable[[sqlite3.Connection, str, int, str, int | None], None]

_SCHEMA = (
    """CREATE TABLE IF NOT EXISTS request_supply (
        request_id INTEGER PRIMARY KEY REFERENCES customer_requests(id) ON DELETE CASCADE,
        sent_at TEXT NOT NULL, due_at TEXT,
        assignee_user_id INTEGER, assignee_name TEXT, claimed_at TEXT, answered_at TEXT
    )""",
    """CREATE TABLE IF NOT EXISTS request_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES request_supply(request_id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('handoff', 'message', 'answer')),
        body TEXT NOT NULL, actor_user_id INTEGER NOT NULL, actor_name TEXT NOT NULL,
        operation_key TEXT NOT NULL, created_at TEXT NOT NULL,
        UNIQUE (request_id, actor_user_id, kind, operation_key)
    )""",
    "CREATE INDEX IF NOT EXISTS request_messages_thread_idx ON request_messages(request_id, id)",
    """CREATE TABLE IF NOT EXISTS request_attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id INTEGER NOT NULL REFERENCES request_messages(id) ON DELETE CASCADE,
        filename TEXT NOT NULL, size INTEGER NOT NULL, content BLOB NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS request_attachments_message_idx ON request_attachments(message_id)",
    """CREATE TABLE IF NOT EXISTS request_reads (
        request_id INTEGER NOT NULL REFERENCES request_supply(request_id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL, message_id INTEGER NOT NULL REFERENCES request_messages(id) ON DELETE CASCADE,
        PRIMARY KEY (request_id, user_id)
    )""",
    """CREATE TABLE IF NOT EXISTS request_notification_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES customer_requests(id) ON DELETE CASCADE,
        message_id INTEGER NOT NULL UNIQUE REFERENCES request_messages(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('supply_requested', 'supplier_message', 'supply_answered')),
        recipient_user_id INTEGER, created_at TEXT NOT NULL
    )""",
)


def migrate(conn):
    for statement in _SCHEMA:
        conn.execute(statement)


def latest_answer_id(conn, request_id):
    return conn.execute(
        "SELECT MAX(id) FROM request_messages WHERE request_id = ? AND kind = 'answer'", (request_id,),
    ).fetchone()[0]


def answer_workbooks(conn, answer_id):
    if answer_id is None:
        return []
    return [row["id"] for row in conn.execute(
        """SELECT id FROM request_attachments WHERE message_id = ? AND lower(filename) GLOB '*.xlsx' ORDER BY id""",
        (answer_id,),
    )]


def offer_excel_sources(conn, request_id):
    answer_id = latest_answer_id(conn, request_id)
    files = answer_workbooks(conn, answer_id)
    if len(files) != 1:
        return answer_id, files, [], []
    rows = conn.execute(
        """SELECT id, position, item_id, article, name, brand, qty, warehouse_id, warehouse_name,
                  source, needs_supply, sale_price_vat, supply_answer_message_id
           FROM request_lines WHERE request_id = ? ORDER BY position, id""",
        (request_id,),
    ).fetchall()
    originals = [row["id"] for row in conn.execute(
        f"""SELECT a.id FROM request_attachments a JOIN request_messages m ON m.id = a.message_id
            WHERE m.request_id = ? AND m.id < ? AND lower(a.filename) GLOB '*.xlsx'
                AND {MANAGER_MESSAGE}
            ORDER BY a.id LIMIT 2""",
        (request_id, answer_id),
    )]
    if (len(originals) == 1 and len(rows) == 1 and rows[0]["source"] == "manual"
            and rows[0]["supply_answer_message_id"] is not None and not rows[0]["article"]):
        # A purchase quote at request level can create a placeholder without a product identity.
        rows = []
    return answer_id, files, [dict(row) for row in rows], ([] if rows else originals)


def offer_excel_snapshot_key(company_id, request_id, sources):
    encoded = json.dumps([company_id, request_id, sources], ensure_ascii=False, sort_keys=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def request_was_sent(conn, row):
    return conn.execute(
        "SELECT 1 FROM request_supply WHERE request_id = ?", (row["id"],),
    ).fetchone() is not None


def add_supply_state(conn, request_rows, user_id, role=None):
    """Сводка снабжения по заявкам для конкретного сотрудника.

    Сообщение передачи (`handoff`) не считается непрочитанным и не бывает первым непрочитанным
    (иначе переход «к первому непрочитанному» ведёт к передаче, а не к новому сообщению). Менеджер, который
    не создатель и не исполнитель, получает `unread_count = 0`.
    `answer_unread` видит только создатель: последний ответ новее его курсора прочтения.
    """
    summaries = {}
    ids = [row["id"] for row in request_rows]
    for offset in range(0, len(ids), 500):
        batch = ids[offset:offset + 500]
        params = ", ".join("?" for _ in batch)
        rows = conn.execute(f"""
            SELECT s.request_id, s.due_at, s.assignee_user_id, s.assignee_name, s.answered_at,
                r.creator_user_id, r.updated_at,
                CASE WHEN s.answered_at IS NOT NULL THEN 'answered'
                     WHEN s.claimed_at IS NOT NULL THEN 'claimed'
                     ELSE 'pending' END AS supply_status,
                COALESCE(MAX(m.id), 0) AS last_message_id,
                MAX(m.created_at) AS last_message_at,
                MAX(CASE WHEN m.kind = 'answer' THEN m.id END) AS last_answer_id,
                COALESCE(MAX(v.message_id), 0) AS read_cursor,
                SUM(CASE WHEN m.actor_user_id != ? THEN 1 ELSE 0 END) AS personal_message_count,
                SUM(CASE WHEN m.id > COALESCE(v.message_id, 0) AND m.actor_user_id != ? AND m.kind != 'handoff'
                    THEN 1 ELSE 0 END) AS unread_count,
                MIN(CASE WHEN m.id > COALESCE(v.message_id, 0) AND m.actor_user_id != ? AND m.kind != 'handoff'
                    THEN m.id END) AS first_unread_message_id
            FROM request_supply s
            JOIN customer_requests r ON r.id = s.request_id
            LEFT JOIN request_reads v ON v.request_id = s.request_id AND v.user_id = ?
            LEFT JOIN request_messages m ON m.request_id = s.request_id
            WHERE s.request_id IN ({params})
            GROUP BY s.request_id
            """, (user_id, user_id, user_id, user_id, *batch))
        for row in rows:
            creator = row["creator_user_id"] == user_id
            outsider = role == "user" and not creator and row["assignee_user_id"] != user_id
            summaries[row["request_id"]] = {
                **{k: row[k] for k in (
                    "supply_status", "last_message_id", "personal_message_count",
                    "due_at", "first_unread_message_id", "assignee_name", "answered_at",
                )},
                "unread_count": 0 if outsider else row["unread_count"] or 0,
                "answer_unread": bool(
                    creator and row["answered_at"] is not None and row["last_answer_id"]
                    and row["last_answer_id"] > row["read_cursor"]
                ),
                "activity_at": max(row["updated_at"], row["last_message_at"] or ""),
            }
    return summaries


def supply_state(state):
    return {k: state[k] for k in ("sent_at", "due_at", "assignee_name", "claimed_at", "answered_at")}


def _due_at(value):
    if not value:
        return None
    try:
        date = datetime.fromisoformat(value[:-1] + "+00:00" if value.endswith("Z") else value)
        if date.utcoffset() is None:
            raise ValueError
        normalized = date.astimezone(timezone.utc)
    except (ValueError, OverflowError):
        raise HTTPException(422, "Укажите дату и время ответа.") from None
    return normalized.isoformat(timespec="seconds")


def _future_due(value):
    """Срок ответа нельзя поставить в прошлом."""
    if value is not None and datetime.fromisoformat(value) <= datetime.now(timezone.utc):
        raise HTTPException(422, "Срок ответа уже прошёл")
    return value


def _supported_file(name, content):
    extension = PurePosixPath(name).suffix.lower()
    signatures = {
        ".pdf": b"%PDF-", ".jpg": b"\xff\xd8\xff", ".jpeg": b"\xff\xd8\xff",
        ".png": b"\x89PNG\r\n\x1a\n", ".gif": (b"GIF87a", b"GIF89a"),
        ".doc": b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1", ".xls": b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",
    }
    office_members = {
        ".docx": "word/document.xml", ".xlsx": "xl/workbook.xml",
        ".odt": "content.xml", ".ods": "content.xml",
    }
    if extension in office_members:
        try:
            with ZipFile(io.BytesIO(content)) as archive:
                archive.getinfo(office_members[extension])
                archive.getinfo("[Content_Types].xml" if extension in {".docx", ".xlsx"} else "mimetype")
        except (BadZipFile, KeyError, ValueError):
            return False
        return True
    if extension == ".webp":
        return content.startswith(b"RIFF") and content[8:12] == b"WEBP"
    if extension in {".heic", ".heif"}:
        return content[4:8] == b"ftyp" and content[8:12] in {b"heic", b"heix", b"mif1", b"msf1"}
    if extension in {".txt", ".csv"}:
        try:
            return "\0" not in content.decode("utf-8-sig")
        except UnicodeDecodeError:
            return False
    return extension in signatures and content.startswith(signatures[extension])


async def _upload(request, *, quotes_allowed=False):
    # Расширенный предел только у ответа снабжения: в нём бывают цены по позициям (`line_quotes`).
    quotes_room = QUOTES_LIMIT if quotes_allowed else 0
    content_type = request.headers.get("content-type", "").split(";")[0].lower()
    if content_type not in {"multipart/form-data", "application/x-www-form-urlencoded"}:
        raise HTTPException(415, "Неподдерживаемый тип отправки.")
    maximum = (TOTAL_LIMIT if content_type == "multipart/form-data" else 0) + 64 * 1024 + quotes_room
    try:
        raw = await bounded_body(request, maximum)
    except ClientDisconnect:
        raise HTTPException(400, "Загрузка прервана.") from None
    clone = Request(request.scope, receive=_receive_once(raw))
    attachments = []
    size = 0
    async with clone.form(max_files=MAX_FILES, max_fields=5, max_part_size=QUOTES_LIMIT if quotes_allowed else FIELD_LIMIT) as form:
        operation_key = form.get("operation_key", "")
        body = form.get("body", "")
        due_at = form.get("due_at", "")
        expected_answer_id = form.get("expected_answer_id")
        line_quotes = form.get("line_quotes", "")
        if (
            not all(isinstance(value, str) for value in (operation_key, body, due_at, line_quotes))
            or len(body) > 4000 or len(due_at) > 64
            or any(len(value.encode()) > FIELD_LIMIT for value in (operation_key, body, due_at))
            or not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", operation_key)
            or any(len(form.getlist(key)) > 1 for key in (
                "operation_key", "body", "due_at", "expected_answer_id", "line_quotes",
            ))
            or len(form.getlist("files")) > MAX_FILES
        ):
            raise HTTPException(422, "Проверьте текст сообщения и данные отправки.")
        for item in form.getlist("files"):
            if not isinstance(item, UploadFile) or not item.filename:
                raise HTTPException(422, "Проверьте вложения.")
            name = PurePosixPath(item.filename.replace("\\", "/")).name
            content = await item.read(FILE_LIMIT + 1)
            size += len(content)
            if len(content) > FILE_LIMIT or size > TOTAL_LIMIT:
                raise HTTPException(413, "До 8 МБ на файл и до 24 МБ за отправку.")
            if not name or len(name) > 180 or any(ord(char) < 32 or ord(char) == 127 for char in name):
                raise HTTPException(422, "Проверьте имя файла.")
            if not content or not _supported_file(name, content):
                raise HTTPException(422, "Проверьте формат вложения.")
            attachments.append((name, content))
        if expected_answer_id is not None and (
            not isinstance(expected_answer_id, str)
            or not re.fullmatch(r"[0-9]{1,19}", expected_answer_id)
            or int(expected_answer_id) > 2**63 - 1
        ):
            raise HTTPException(422, "Проверьте данные отправки.")
        if any(key not in {"operation_key", "body", "due_at", "files", "expected_answer_id", "line_quotes"} for key in form):
            raise HTTPException(422, "Проверьте данные отправки.")
    expected_answer = int(expected_answer_id) if expected_answer_id is not None else None
    quotes = parse_line_quotes(line_quotes.strip())
    return operation_key, body.strip(), _due_at(due_at.strip()), attachments, expected_answer, quotes


def _receive_once(raw):
    sent = False

    async def receive():
        nonlocal sent
        if sent:
            return {"type": "http.request", "body": b"", "more_body": False}
        sent = True
        return {"type": "http.request", "body": raw, "more_body": False}

    return receive


class ReadCursor(BaseModel):
    message_id: int = Field(gt=0)


class ReopenSupply(BoardInput):
    body: str = Field(min_length=1, max_length=4000)
    operation_key: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,100}$")
    expected_answer_id: int | None = Field(default=None, gt=0)


class ReleaseSupply(BoardInput):
    expected_claim_event_id: int | None = Field(default=None, ge=0)


class ChangeDue(BoardInput):
    due_at: str | None = Field(max_length=64)


class RequestSupply(RequestBoard):
    def __init__(self, context, queue_notification=None):
        super().__init__(context)
        self.queue_notification = queue_notification

    def require_supply(self):
        if self.role not in {"supplier", "admin"}:
            raise HTTPException(403, "Доска снабжения недоступна.")

    def _thread_access(self, conn, request_id, scope, *, write=False):
        if scope == "supply":
            self.require_supply()
        else:
            self.require_board()
        row = self.require_request(conn, request_id, write=write, supply=request_was_sent if scope == "supply" else None)
        state = conn.execute("SELECT * FROM request_supply WHERE request_id = ?", (request_id,)).fetchone()
        if scope == "supply" and state is None:
            raise HTTPException(404, "Заявка не передана в снабжение.")
        return row, state

    def _options(self, conn, row, state, scope):
        active = row["archived_at"] is None
        assigned_here = state is not None and state["assignee_user_id"] == self.actor_id
        owns_request = self.role == "admin" or (self.role == "user" and row["creator_user_id"] == self.actor_id)
        can_chat = self.role == "admin" or (assigned_here if scope == "supply" else owns_request)
        assigned = state is not None and state["assignee_user_id"] is not None
        answered = state is not None and state["answered_at"] is not None
        manage = active and scope == "requests" and owns_request and state is not None
        can_handoff = active and scope == "requests" and owns_request and state is None
        if can_handoff and self.pending_mail(conn, row["id"]):
            can_handoff = False
        return {
            "can_handoff": can_handoff,
            "can_chat": active and state is not None and can_chat,
            "can_claim": active and scope == "supply" and not assigned,
            "can_answer": (
                active and scope == "supply" and not answered
                and (assigned_here or (self.role == "admin" and assigned))
            ),
            "can_read_mark": self.role != "observer",
            "can_release": (
                active and scope == "supply" and assigned and not answered
                and (assigned_here or self.role == "admin")
            ),
            "can_reopen": manage and answered,
            "can_change_due": manage and not answered,
        }

    def authorize_send(self, request_id, scope, kind):
        if scope == "requests":
            self.require_creator_role()
        with self.db.transaction() as conn:
            self._thread_access(conn, request_id, scope, write=kind == "handoff")

    def list(self):
        self.require_supply()
        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            rows = conn.execute("""
                SELECT r.id, r.request_number, r.title, r.contact_name, r.contact_phone, r.client_name, r.creator_name, r.updated_at,
                    s.sent_at, s.due_at, s.assignee_user_id, s.assignee_name, s.answered_at,
                    COALESCE(st.name, '') AS stage_name
                FROM request_supply s JOIN customer_requests r ON r.id = s.request_id
                LEFT JOIN request_stages st ON st.id = r.stage_id
                WHERE r.archived_at IS NULL
                ORDER BY CASE WHEN s.answered_at IS NULL THEN 0 ELSE 1 END,
                    s.due_at IS NULL, s.due_at, s.sent_at DESC, r.id DESC
                """).fetchall()
            states = add_supply_state(conn, rows, self.actor_id, self.role)
            return {"requests": [{**dict(row), **states[row["id"]]} for row in rows]}

    def thread(self, request_id, scope, before):
        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            row, state = self._thread_access(conn, request_id, scope)
            records = conn.execute(f"""
                SELECT m.id, m.kind, m.body, m.actor_user_id, m.actor_name, m.created_at,
                    {MANAGER_MESSAGE} AS manager_message
                FROM request_messages m WHERE m.request_id = ? AND (? IS NULL OR m.id < ?)
                ORDER BY m.id DESC LIMIT 51
                """, (request_id, before, before)).fetchall()
            items = {}
            visible_files = []
            for record in reversed(records[:50]):
                item = dict(record)
                if item.pop("manager_message") or scope == "supply":
                    visible_files.append(item["id"])
                else:
                    item["body"] = (
                        "Ответ снабжения получен." if item["kind"] == "answer" else "Внутреннее сообщение."
                    )
                items[item["id"]] = {**item, "files": []}
            if visible_files:
                params = ", ".join("?" for _ in visible_files)
                for file in conn.execute(
                    f"SELECT id, message_id, filename, size FROM request_attachments WHERE message_id IN ({params}) ORDER BY id",
                    visible_files,
                ):
                    items[file["message_id"]]["files"].append({
                        "id": file["id"], "filename": file["filename"], "size": file["size"],
                    })
            personal_count = None
            if self.role == "observer" and records:
                personal_count = conn.execute("""
                    SELECT COUNT(*) FROM request_messages WHERE request_id = ? AND id <= ? AND actor_user_id != ?
                    """, (request_id, records[0]["id"], self.actor_id)).fetchone()[0]
            return {
                "messages": list(items.values()), "before": min(items) if len(records) > 50 else None,
                "personal_message_count": personal_count,
                "supply": supply_state(state) if state else None,
                "last_answer_id": latest_answer_id(conn, request_id) if state else None,
                "claim_event_id": self._claim_event_id(conn, state) if scope == "supply" else None,
                **self._options(conn, row, state, scope),
            }

    def file(self, request_id, file_id, scope):
        with self.db.transaction() as conn:
            self._thread_access(conn, request_id, scope)
            file = conn.execute(f"""
                SELECT a.filename, a.content FROM request_attachments a
                JOIN request_messages m ON m.id = a.message_id WHERE m.request_id = ? AND a.id = ?
                AND (? = 'supply' OR {MANAGER_MESSAGE})
                """, (request_id, file_id, scope)).fetchone()
            if file is None:
                raise HTTPException(404, "Файл не найден.")
            return Response(file["content"], media_type="application/octet-stream", headers={
                "Content-Disposition": "attachment; filename*=UTF-8''" + quote(file["filename"], safe=""),
                "X-Content-Type-Options": "nosniff",
            })

    def offer_excel(self, request_id, scope):
        from stock_sync_web.request_offer_excel import deepseek_layout, prepare_workbook
        from stock_sync_web.request_offers import create_blocker

        def snapshot(conn):
            row, state = self._thread_access(conn, request_id, scope, write=scope == "requests")
            if scope == "requests" and create_blocker(self, conn, row) is not None:
                raise HTTPException(403, "Подготовка КП по заявке недоступна.")
            if scope == "supply" and self.role != "admin" and state["assignee_user_id"] != self.actor_id:
                raise HTTPException(403, "Проверка Excel доступна исполнителю заявки.")
            if state is None or (scope == "requests" and state["answered_at"] is None):
                return None, [], [], []
            return offer_excel_sources(conn, request_id)

        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            sources = snapshot(conn)
            answer_id, files, lines, originals = sources
            if not files:
                return {"status": "absent"}
            if len(files) > 1:
                return {"status": "clarify", "answerId": answer_id, "issues": ["Приложите к ответу один файл Excel с позициями."]}
            content = conn.execute("SELECT content FROM request_attachments WHERE id = ?", (files[0],)).fetchone()[0]
            original = conn.execute("SELECT content FROM request_attachments WHERE id = ?", (originals[0],)).fetchone()[0] if len(originals) == 1 else None

        preview = prepare_workbook(content, lines, source_content=original, infer=deepseek_layout(self.db))
        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            if snapshot(conn) != sources:
                return {"status": "retry", "issues": ["Заявка или ответ изменились. Откройте черновик заново."]}
        if scope == "supply":
            preview.pop("lines", None)
        elif preview["status"] == "ready":
            preview["snapshotKey"] = offer_excel_snapshot_key(self.context.company_id, request_id, sources)
        return {**preview, "answerId": answer_id}

    def mark_read(self, request_id, scope, cursor):
        with self.db.transaction(immediate=True) as conn:
            row, state = self._thread_access(conn, request_id, scope)
            if not self._options(conn, row, state, scope)["can_read_mark"]:
                raise HTTPException(403, "Наблюдателю доступен только просмотр.")
            message = conn.execute(
                "SELECT id FROM request_messages WHERE id = ? AND request_id = ?", (cursor, request_id),
            ).fetchone()
            if message is None:
                raise HTTPException(404, "Сообщение не найдено.")
            conn.execute("""
                INSERT INTO request_reads(request_id, user_id, message_id) VALUES (?, ?, ?)
                ON CONFLICT(request_id, user_id)
                DO UPDATE SET message_id = excluded.message_id WHERE excluded.message_id > request_reads.message_id
                """, (request_id, self.actor_id, cursor))
            return {"ok": True}

    def claim(self, request_id):
        with self.db.transaction(immediate=True) as conn:
            row, state = self._thread_access(conn, request_id, "supply")
            if row["archived_at"] is not None:
                raise HTTPException(409, "Заявка в архиве.")
            if state["assignee_user_id"] == self.actor_id:
                return {"ok": True}
            if not self._options(conn, row, state, "supply")["can_claim"]:
                raise HTTPException(409, "Заявку уже взяли в работу.")
            now = utc_now()
            conn.execute("""
                UPDATE request_supply SET assignee_user_id = ?, assignee_name = ?, claimed_at = ?
                WHERE request_id = ?
                """, (self.actor_id, self.actor_name, now, request_id))
            self.add_event(conn, request_id, "claimed")
            if row["creator_user_id"] != self.actor_id:
                self._notify(conn, request_id, None, now, "supply_claimed", row["creator_user_id"])
            return {"ok": True}

    @staticmethod
    def _claim_event_id(conn, state):
        if state is None or state["assignee_user_id"] is None:
            return None
        # Older assignments may predate the claim event. Any new claim replaces this token.
        return conn.execute(
            "SELECT MAX(id) FROM request_events WHERE request_id = ? AND kind = 'claimed'",
            (state["request_id"],),
        ).fetchone()[0] or 0

    def release(self, request_id, expected_claim_event_id=None):
        with self.db.transaction(immediate=True) as conn:
            row, state = self._thread_access(conn, request_id, "supply")
            if row["archived_at"] is not None:
                raise HTTPException(409, "Заявка в архиве.")
            if expected_claim_event_id is not None and self._claim_event_id(conn, state) != expected_claim_event_id:
                raise HTTPException(409, "Назначение заявки уже изменилось.")
            if state["assignee_user_id"] is None:
                raise HTTPException(409, "Заявку ещё не взяли в работу.")
            if state["assignee_user_id"] != self.actor_id and self.role != "admin":
                raise HTTPException(403, "Снять заявку может только исполнитель.")
            if state["answered_at"] is not None:
                raise HTTPException(409, "Ответ уже отправлен.")
            state = conn.execute("""
                UPDATE request_supply SET assignee_user_id = NULL, assignee_name = NULL, claimed_at = NULL
                WHERE request_id = ? RETURNING *
                """, (request_id,)).fetchone()
            self.add_event(conn, request_id, "released")
            return {"supply": supply_state(state)}

    def _manage_supply(self, conn, request_id):
        """Заявка, переданная в снабжение, которой управляет создатель или admin."""
        row, state = self._thread_access(conn, request_id, "requests", write=True)
        if row["archived_at"] is not None:
            raise HTTPException(409, "Заявка в архиве.")
        if state is None:
            raise HTTPException(409, "Заявка не передана в снабжение.")
        return row, state

    def reopen(self, request_id, body, operation_key, expected_answer_id=None):
        self.require_creator_role()
        # Guarded reopens have their own operation keys scoped to the answer they refer to.
        if expected_answer_id is not None:
            operation_key = f"reopen:{expected_answer_id}:{operation_key}"
        stored_key = self._scoped_key("requests", "message", operation_key) if expected_answer_id is None else operation_key
        with self.db.transaction(immediate=True) as conn:
            _, state = self._manage_supply(conn, request_id)
            prior = conn.execute("""
                SELECT body FROM request_messages
                WHERE request_id = ? AND actor_user_id = ? AND kind = 'message' AND operation_key IN (?, ?)
                """, (request_id, self.actor_id, stored_key, operation_key)).fetchone()
            if prior is not None:
                if expected_answer_id is not None and prior["body"] != body:
                    raise HTTPException(409, "Уточнение уже отправлено с другим текстом.")
                return {"supply": supply_state(state)}
            if state["answered_at"] is None:
                raise HTTPException(409, "Ответ снабжения ещё не получен.")
            if expected_answer_id is not None and latest_answer_id(conn, request_id) != expected_answer_id:
                raise HTTPException(409, "Снабжение уже отправило новый ответ.")
            now = utc_now()
            state = conn.execute(
                "UPDATE request_supply SET answered_at = NULL WHERE request_id = ? RETURNING *", (request_id,),
            ).fetchone()
            message_id = conn.execute("""
                INSERT INTO request_messages(request_id, kind, body, actor_user_id, actor_name, operation_key, created_at)
                VALUES (?, 'message', ?, ?, ?, ?, ?) RETURNING id
                """, (request_id, body, self.actor_id, self.actor_name, stored_key, now)).fetchone()["id"]
            self.add_event(conn, request_id, "reopened")
            if state["assignee_user_id"] not in (None, self.actor_id):
                self._notify(conn, request_id, message_id, now, "manager_message", state["assignee_user_id"])
            return {"supply": supply_state(state)}

    def change_due(self, request_id, value):
        self.require_creator_role()
        with self.db.transaction(immediate=True) as conn:
            row, state = self._manage_supply(conn, request_id)
            if state["answered_at"] is not None:
                raise HTTPException(409, "Ответ уже отправлен.")
            due_at = _future_due(_due_at((value or "").strip()))
            if due_at != state["due_at"]:
                state = conn.execute(
                    "UPDATE request_supply SET due_at = ? WHERE request_id = ? RETURNING *", (due_at, request_id),
                ).fetchone()
                self.add_event(conn, request_id, "due_changed", due_at or "")
            return {"supply": supply_state(state)}

    def _find_operation(self, conn, request_id, scope, kind, operation_key):
        scoped_key = self._scoped_key(scope, kind, operation_key)
        return conn.execute(f"""
            SELECT m.id, m.body FROM request_messages m
            WHERE m.request_id = ? AND m.actor_user_id = ? AND m.kind = ?
                AND (m.operation_key = ? OR (m.operation_key = ? AND (? = {MANAGER_MESSAGE})))
            ORDER BY operation_key = ? DESC LIMIT 1
            """, (request_id, self.actor_id, kind, scoped_key, operation_key, scope == "requests", scoped_key)).fetchone()

    @staticmethod
    def _scoped_key(scope, kind, operation_key):
        if kind != "message":
            return operation_key
        prefix = REQUEST_MESSAGE_PREFIX if scope == "requests" else SUPPLY_MESSAGE_PREFIX
        return prefix + operation_key

    def operation(self, request_id, scope, kind, operation_key):
        if (kind == "handoff" and scope != "requests") or (kind == "answer" and scope != "supply"):
            raise HTTPException(404, "Операция недоступна.")
        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            self._thread_access(conn, request_id, scope)
            prior = self._find_operation(conn, request_id, scope, kind, operation_key)
            return {"message_id": prior["id"] if prior is not None else None}

    def send(self, request_id, scope, kind, form, *, connection=None):
        operation_key, body, due_at, attachments, expected_answer_id, quotes = form
        if (expected_answer_id is not None or quotes) and kind != "answer":
            raise HTTPException(422, "Проверьте данные отправки.")
        # Пустая цитата ничего не сообщает и не должна стирать прежнюю закупочную цену.
        quotes = [quote for quote in quotes if quote.has_content()]
        # Цены по позициям сами по себе — содержательный ответ; лента получает короткую подпись.
        if not body and quotes:
            body = QUOTES_BODY
        with (nullcontext(connection) if connection is not None else self.db.transaction(immediate=True)) as conn:
            row, state = self._thread_access(conn, request_id, scope, write=kind == "handoff")
            prior = self._find_operation(conn, request_id, scope, kind, operation_key)
            if prior is not None:
                if expected_answer_id is not None:
                    prior_cycle = conn.execute("""
                        SELECT MAX(id) FROM request_messages WHERE request_id = ? AND kind = 'answer' AND id < ?
                        """, (request_id, prior["id"])).fetchone()[0]
                    if (prior_cycle or 0) != expected_answer_id:
                        raise HTTPException(409, "Эта отправка относится к предыдущему ответу.")
                saved_files = conn.execute("""
                    SELECT filename, content FROM request_attachments WHERE message_id = ? ORDER BY id
                    """, (prior["id"],)).fetchall()
                if (
                    prior["body"] != body or [tuple(file) for file in saved_files] != attachments
                    or (kind == "answer" and not RequestLines.quotes_match(conn, request_id, prior["id"], quotes))
                ):
                    raise HTTPException(409, "Под этим ключом уже сохранена другая версия сообщения.")
                return {"message_id": prior["id"]}
            if row["archived_at"] is not None:
                raise HTTPException(409, "Заявка в архиве.")
            choices = self._options(conn, row, state, scope)
            now = utc_now()
            event = None
            if kind == "handoff":
                if not choices["can_handoff"]:
                    if self.pending_mail(conn, request_id):
                        raise HTTPException(409, "Подтвердите позиции в почтовом черновике заявки.")
                    raise HTTPException(409, "Заявку уже передали в снабжение.")
                _future_due(due_at)
                conn.execute("INSERT INTO request_supply(request_id, sent_at, due_at) VALUES (?, ?, ?)", (request_id, now, due_at))
                self.add_event(conn, request_id, "transferred")
                event = ("supply_requested", None)
            elif kind == "answer":
                if expected_answer_id is not None and (latest_answer_id(conn, request_id) or 0) != expected_answer_id:
                    raise HTTPException(409, "Цикл ответа изменился. Обновите заявку.")
                if not choices["can_answer"]:
                    raise HTTPException(409, "Ответ уже отправлен или заявка закреплена за другим сотрудником.")
                if not body and not attachments:
                    raise HTTPException(422, "Добавьте текст ответа или файл.")
                conn.execute("UPDATE request_supply SET answered_at = ? WHERE request_id = ?", (now, request_id))
                self.add_event(conn, request_id, "answered")
                event = ("supply_answered", row["creator_user_id"])
            else:
                if not choices["can_chat"]:
                    raise HTTPException(403, "Недоступна отправка сообщения.")
                if not body and not attachments:
                    raise HTTPException(422, "Добавьте текст или файл.")
                if scope == "supply" and self.actor_id != row["creator_user_id"]:
                    event = ("supplier_message", row["creator_user_id"])
                elif scope == "requests" and state["assignee_user_id"] not in (None, self.actor_id):
                    event = ("manager_message", state["assignee_user_id"])

            message_id = conn.execute("""
                INSERT INTO request_messages(request_id, kind, body, actor_user_id, actor_name, operation_key, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id
                """, (request_id, kind, body, self.actor_id, self.actor_name,
                      self._scoped_key(scope, kind, operation_key), now)).fetchone()["id"]
            conn.executemany("INSERT INTO request_attachments(message_id, filename, size, content) VALUES (?, ?, ?, ?)", [
                (message_id, name, len(content), content) for name, content in attachments
            ])
            if quotes:
                RequestLines(self.db, self).apply_supply_quotes_in_tx(conn, request_id, message_id, quotes)
            if event:
                self._notify(conn, request_id, message_id, now, *event)
            return {"message_id": message_id}

    def _notify(self, conn, request_id, message_id, now, kind, recipient):
        event_id = conn.execute("""
            INSERT INTO request_notification_events(request_id, message_id, kind, recipient_user_id, created_at)
            VALUES (?, ?, ?, ?, ?) RETURNING id
            """, (request_id, message_id, kind, recipient, now)).fetchone()["id"]
        if self.queue_notification is None:
            return
        conn.execute("SAVEPOINT request_notification")
        try:
            self.queue_notification(conn, self.context.company_id, event_id, kind, recipient)
        except Exception:
            conn.execute("ROLLBACK TO request_notification")
            LOGGER.warning("Request notification queue failed for event %d", event_id)
        finally:
            conn.execute("RELEASE request_notification")


def create_request_supply_router(current_context, queue_notification: NotificationQueue | None = None):
    router = APIRouter(tags=["request-supply"], route_class=PrivateRoute)

    def repo(context: CompanyContext = Depends(current_context)):
        return RequestSupply(context, queue_notification)

    async def send(request, request_id, service, scope, kind):
        await run_in_threadpool(service.authorize_send, request_id, scope, kind)
        upload = await _upload(request, quotes_allowed=kind == "answer")
        return await run_in_threadpool(service.send, request_id, scope, kind, upload)

    @router.get("/api/supply")
    def supply_listing(service=Depends(repo)):
        return service.list()

    @router.post("/api/supply/{request_id}/claim")
    def claim(request_id: int, service=Depends(repo)):
        return service.claim(request_id)

    @router.post("/api/supply/{request_id}/release")
    def release(request_id: int, payload: ReleaseSupply | None = None, service=Depends(repo)):
        return service.release(request_id, payload.expected_claim_event_id if payload else None)

    @router.post("/api/requests/{request_id}/supply/reopen")
    def reopen(request_id: int, payload: ReopenSupply, service=Depends(repo)):
        return service.reopen(request_id, payload.body, payload.operation_key, payload.expected_answer_id)

    @router.patch("/api/requests/{request_id}/supply/due")
    def change_due(request_id: int, payload: ChangeDue, service=Depends(repo)):
        return service.change_due(request_id, payload.due_at)

    @router.post("/api/requests/{request_id}/handoff")
    async def handoff(request_id: int, request: Request, service=Depends(repo)):
        return await send(request, request_id, service, "requests", "handoff")

    @router.post("/api/supply/{request_id}/answer")
    async def answer(request_id: int, request: Request, service=Depends(repo)):
        return await send(request, request_id, service, "supply", "answer")

    def thread_routes(scope):
        path = f"/api/{scope}/{{request_id}}"

        @router.get(f"{path}/messages")
        def thread(request_id: int, before: int | None = None, service=Depends(repo)):
            return service.thread(request_id, scope, before)

        @router.get(f"{path}/messages/operation")
        def operation(
            request_id: int,
            kind: Literal["handoff", "message", "answer"],
            operation_key: str = Query(pattern=r"^[a-zA-Z0-9_-]{1,100}$"),
            service=Depends(repo),
        ):
            return service.operation(request_id, scope, kind, operation_key)

        @router.post(f"{path}/messages")
        async def message(request_id: int, request: Request, service=Depends(repo)):
            return await send(request, request_id, service, scope, "message")

        @router.post(f"{path}/messages/read")
        def mark(request_id: int, body: ReadCursor, service=Depends(repo)):
            return service.mark_read(request_id, scope, body.message_id)

        @router.get(f"{path}/files/{{file_id}}")
        def file(request_id: int, file_id: int, service=Depends(repo)):
            return service.file(request_id, file_id, scope)

        @router.get(f"{path}/offer-excel")
        def offer_excel(request_id: int, service=Depends(repo)):
            return service.offer_excel(request_id, scope)

    thread_routes("requests")
    thread_routes("supply")
    return router
