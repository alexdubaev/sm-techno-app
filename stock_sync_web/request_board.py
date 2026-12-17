"""Company-local customer requests and their audit history."""

from __future__ import annotations

from collections.abc import Callable
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from stock_sync_desktop.database import utc_now
from stock_sync_web.company_context import LEGACY_COMPANY_ID, CompanyContext
from stock_sync_web.crm_allocation import CrmAllocationRepository
from stock_sync_web.crm_repository import CrmRepository
from stock_sync_web.stock_valuation import PrivateRoute

_SCHEMA = (
    """CREATE TABLE IF NOT EXISTS request_stages (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        position INTEGER NOT NULL UNIQUE
    )""",
    """CREATE TABLE IF NOT EXISTS customer_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        creator_user_id INTEGER NOT NULL,
        creator_name TEXT NOT NULL,
        stage_id INTEGER NOT NULL REFERENCES request_stages(id),
        client_id INTEGER REFERENCES crm_clients(id) ON DELETE SET NULL,
        client_name TEXT,
        contact_name TEXT NOT NULL,
        contact_phone TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived_at TEXT,
        archive_reason TEXT,
        operation_key TEXT NOT NULL,
        UNIQUE (creator_user_id, operation_key)
    )""",
    """CREATE TABLE IF NOT EXISTS request_events (
        id INTEGER PRIMARY KEY,
        request_id INTEGER NOT NULL REFERENCES customer_requests(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        body TEXT NOT NULL,
        actor_user_id INTEGER NOT NULL,
        actor_name TEXT NOT NULL,
        created_at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS request_events_request_idx ON request_events(request_id, id)",
)


def migrate(conn):
    for statement in _SCHEMA:
        conn.execute(statement)
    conn.execute("INSERT OR IGNORE INTO request_stages(id, name, position) VALUES (1, 'Новые', 1)")


_NUMBER_MIGRATION_OBJECTS = {"request_number_counter", "customer_requests_number_idx"}


def _has_number_column(conn):
    return any(row["name"] == "request_number" for row in conn.execute("PRAGMA table_info(customer_requests)"))


def numbers_migration_present(conn):
    objects = {row["name"] for row in conn.execute("SELECT name FROM sqlite_master")}
    return _NUMBER_MIGRATION_OBJECTS <= objects and _has_number_column(conn)


def migrate_numbers(conn):
    if not _has_number_column(conn):
        conn.execute("ALTER TABLE customer_requests ADD COLUMN request_number TEXT")
    conn.execute(
        """CREATE UNIQUE INDEX IF NOT EXISTS customer_requests_number_idx
           ON customer_requests(request_number) WHERE request_number IS NOT NULL"""
    )
    conn.execute(
        """CREATE TABLE IF NOT EXISTS request_number_counter (
               id INTEGER PRIMARY KEY CHECK(id = 1),
               last_number INTEGER NOT NULL CHECK(last_number >= 0)
           )"""
    )
    conn.execute(
        """INSERT OR IGNORE INTO request_number_counter(id, last_number)
           SELECT 1, COALESCE(MAX(CAST(SUBSTR(request_number, 5) AS INTEGER)), 0)
           FROM customer_requests"""
    )


class BoardInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


Name = Annotated[str, StringConstraints(min_length=1, max_length=160)]


class StageName(BoardInput):
    name: Name


class StageMove(BoardInput):
    stage_id: int = Field(gt=0)
    expected_stage_id: int | None = Field(default=None, gt=0)


class ArchiveRequest(BoardInput):
    reason: str = Field(min_length=1, max_length=2000)


class LinkClient(BoardInput):
    client_id: int = Field(gt=0)


class CreateRequest(BoardInput):
    contact_name: str = Field(default="", max_length=160)
    contact_phone: str = Field(default="", max_length=60)
    title: str = Field(default="", max_length=200)
    client_id: int | None = Field(default=None, gt=0)
    operation_key: str = Field(min_length=1, max_length=100)
    # Позиции из «Выбранных позиций»: добавляются в той же транзакции, что и заявка.
    lines: list[Any] | None = Field(default=None, max_length=301)


class RequestBoard:
    def __init__(self, context: CompanyContext):
        self.context = context
        self.db = context.service.db
        self.actor_id = context.actor["id"]
        self.actor_name = context.actor.get("full_name") or context.actor.get("username") or str(self.actor_id)
        self.role = context.actor["role"]

    def create_request(self, payload: CreateRequest):
        from stock_sync_web.request_lines import OPERATION_KEY, parse_line_inputs

        self.require_creator_role()
        lines = parse_line_inputs(payload.lines, payload.operation_key, OPERATION_KEY)
        with self.db.transaction(immediate=True) as conn:
            return self.create_in_tx(conn, payload, lines)

    def create_in_tx(self, conn, payload, lines):
        from stock_sync_web.request_lines import RequestLines

        self.require_creator_role()
        row = conn.execute(
            "SELECT * FROM customer_requests WHERE creator_user_id = ? AND operation_key = ?",
            (self.actor_id, payload.operation_key),
        ).fetchone()
        if row is None:
            client = self.require_client(conn, payload.client_id) if payload.client_id else None
            contact_name = payload.contact_name
            contact_phone = payload.contact_phone
            if client is not None:
                contact_name = contact_name or (client["contact_person"] or "").strip() or client["name"]
                if "contact_phone" not in payload.model_fields_set:
                    contact_phone = (client["phone"] or "").strip()
            elif not contact_name:
                raise HTTPException(422, "Укажите имя контакта или выберите клиента.")
            now = utc_now()
            row = conn.execute(
                """INSERT INTO customer_requests(creator_user_id, creator_name, stage_id, client_id,
                   client_name, contact_name, contact_phone, title, created_at, updated_at, operation_key, request_number)
                   VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *""",
                (self.actor_id, self.actor_name, payload.client_id, client["name"] if client else None,
                 contact_name, contact_phone, payload.title or (f"Позиции: {len(lines)} шт." if lines else ""),
                 now, now, payload.operation_key, self.allocate_number(conn)),
            ).fetchone()
            self.add_event(conn, row["id"], "created")
            if client:
                self.add_event(conn, row["id"], "client_linked", client["name"])
            if lines:
                RequestLines(self.db, self).add_in_tx(conn, row["id"], lines, payload.operation_key)
                row = conn.execute("SELECT * FROM customer_requests WHERE id = ?", (row["id"],)).fetchone()
        return {"request": self.full_record(conn, row)}

    def allocate_number(self, conn):
        if self.context.company_id == LEGACY_COMPANY_ID:
            prefix = "CMT"
        elif self.context.company_name.strip().casefold() == "sirnice":
            prefix = "SRN"
        else:
            return None
        row = conn.execute(
            "UPDATE request_number_counter SET last_number = last_number + 1 WHERE id = 1 RETURNING last_number"
        ).fetchone()
        return f"{prefix}-{row['last_number']:04d}"

    def require_board(self):
        if self.role not in {"admin", "user", "observer"}:
            raise HTTPException(403, "Доска заявок недоступна.")

    def require_creator_role(self):
        if self.role not in {"admin", "user"}:
            raise HTTPException(403, "Изменение заявки недоступно.")

    def require_admin(self):
        if self.role != "admin":
            raise HTTPException(403, "Действие доступно администратору.")

    def _all_visible(self):
        return self.role in {"admin", "observer"} or (
            self.role == "user" and self.context.can_view_colleague_requests
        )

    def _can_write(self, row):
        return self.role == "admin" or (
            self.role == "user" and row["creator_user_id"] == self.actor_id
        )

    def require_request(self, conn, request_id, *, write=False, supply: Callable | None = None):
        supplier = self.role == "supplier" and supply is not None
        if not supplier:
            self.require_board()
        row = conn.execute("SELECT * FROM customer_requests WHERE id = ?", (request_id,)).fetchone()
        if row is None or (
            not (supply(conn, row) if supplier else self._all_visible() or self._can_write(row))
        ):
            raise HTTPException(404, "Заявка не найдена.")
        if write and not self._can_write(row):
            raise HTTPException(403, "Изменение заявки недоступно.")
        return row

    def add_event(self, conn, request_id, kind, body=""):
        return dict(conn.execute(
            """INSERT INTO request_events(request_id, kind, body, actor_user_id, actor_name, created_at)
               VALUES (?, ?, ?, ?, ?, ?) RETURNING *""",
            (request_id, kind, body, self.actor_id, self.actor_name, utc_now()),
        ).fetchone())

    @staticmethod
    def pending_mail(conn, request_id):
        return conn.execute(
            "SELECT 1 FROM incoming_mail_drafts WHERE request_id=? AND status='review' AND deleted_at IS NULL",
            (request_id,),
        ).fetchone() is not None

    def request_record(self, row):
        return {
            **{key: row[key] for key in row.keys() if key != "operation_key"},
            "can_write": row["archived_at"] is None and self._can_write(row),
            "can_delete": self.role == "admin",
        }

    def request_extras(self, conn, request_ids):
        """Сводка позиций и КП для карточек заявок: {id: {line_count, lines_need_supply, offer_count, latest_offer}}."""
        from stock_sync_web.request_lines import line_summary
        from stock_sync_web.request_offers import offer_summary

        lines = line_summary(conn, request_ids)
        if self.role == "supplier":
            # Снабженцу КП заявки не показываются.
            return {request_id: {**summary, "offer_count": 0, "latest_offer": None} for request_id, summary in lines.items()}
        offers = offer_summary(conn, request_ids)
        return {request_id: {**summary, **offers[request_id]} for request_id, summary in lines.items()}

    def full_record(self, conn, row):
        record = {**self.request_record(row), **self.request_extras(conn, [row["id"]])[row["id"]]}
        if self.role != "supplier":
            from stock_sync_web.request_offers import create_blocker

            # Карточка заявки: основное действие «Создать КП» показывается только когда сохранение пройдёт.
            record["offer_create_blocker"] = create_blocker(self, conn, row)
            if self.role in {"admin", "user"} and row["creator_user_id"] == self.actor_id:
                draft = conn.execute(
                    """SELECT id, status FROM incoming_mail_drafts WHERE request_id=? AND company_id=?
                       AND owner_user_id=? AND deleted_at IS NULL""",
                    (row["id"], self.context.company_id, self.actor_id),
                ).fetchone()
                if draft:
                    record["mail_draft"] = dict(draft)
        return record

    def require_client(self, conn, client_id):
        self.require_creator_role()
        # Company role is already resolved. Match CRM allocation / personal-client
        # checks for managers; company admins can link active client cards.
        if self.role != "admin":
            try:
                CrmRepository(self.db)._require_client_access(conn, self.actor_id, client_id)
            except (PermissionError, ValueError) as exc:
                raise HTTPException(404, "Клиент не найден.") from exc
        row = conn.execute(
            """SELECT id, COALESCE(NULLIF(document_name, ''), NULLIF(full_name, ''), name) AS name,
                      phone, contact_person
               FROM crm_clients WHERE id = ? AND is_inactive = 0 AND crm_archived_at IS NULL""",
            (client_id,),
        ).fetchone()
        if row is None:
            raise HTTPException(404, "Клиент не найден.")
        return row

    def search_clients(self, conn, query):
        scope, args = "1 = 1", ()
        if self.role != "admin":
            if self.db.crm_allocation_enabled:
                scope, args = CrmAllocationRepository.client_scope(conn, self.actor_id, "c.id")
            else:
                scope, args = "(c.linked_counterparty_id IS NOT NULL OR c.crm_owner_user_id = ?)", (self.actor_id,)
        name = "COALESCE(NULLIF(c.document_name, ''), NULLIF(c.full_name, ''), c.name)"
        return [dict(row) for row in conn.execute(
            f"""SELECT c.id, {name} AS name, c.phone, c.contact_person
                FROM crm_clients c WHERE c.is_inactive = 0 AND c.crm_archived_at IS NULL AND ({scope})
                AND (INSTR(casefold({name}), ?) > 0 OR INSTR(casefold(c.phone), ?) > 0)
                ORDER BY {name}, c.id LIMIT 30""",
            (*args, query.casefold(), query.casefold()),
        )]


def _require_active(row):
    if row["archived_at"] is not None:
        raise HTTPException(409, "Заявка в архиве.")


def create_request_board_router(get_requests_context):
    router = APIRouter(prefix="/api/requests", tags=["requests"], route_class=PrivateRoute)

    def board(context: CompanyContext = Depends(get_requests_context)):
        return RequestBoard(context)

    @router.get("/stages")
    def list_stages(repo: RequestBoard = Depends(board)):
        repo.require_board()
        with repo.db.transaction() as conn:
            return {"stages": [dict(row) for row in conn.execute("SELECT * FROM request_stages ORDER BY position")]}

    def save_stage(repo, name, stage_id=None):
        repo.require_admin()
        with repo.db.transaction(immediate=True) as conn:
            existing = conn.execute("SELECT id, name FROM request_stages").fetchall()
            if any(row["id"] != stage_id and row["name"].casefold() == name.casefold() for row in existing):
                raise HTTPException(409, "Этап с таким названием уже существует.")
            if stage_id is None:
                stage = conn.execute(
                    """INSERT INTO request_stages(name, position)
                       SELECT ?, COALESCE(MAX(position), 0) + 1 FROM request_stages RETURNING *""",
                    (name,),
                ).fetchone()
            else:
                stage = conn.execute(
                    "UPDATE request_stages SET name = ? WHERE id = ? RETURNING *", (name, stage_id),
                ).fetchone()
            if stage is None:
                raise HTTPException(404, "Этап не найден.")
            return {"stage": dict(stage)}

    @router.post("/stages")
    def create_stage(payload: StageName, repo: RequestBoard = Depends(board)):
        return save_stage(repo, payload.name)

    @router.patch("/stages/{stage_id}")
    def rename_stage(stage_id: int, payload: StageName, repo: RequestBoard = Depends(board)):
        return save_stage(repo, payload.name, stage_id)

    @router.get("/clients")
    def find_clients(
        repo: RequestBoard = Depends(board), q: str = Query(default="", max_length=160),
        client_id: int | None = Query(default=None, gt=0),
    ):
        repo.require_creator_role()
        with repo.db.transaction() as conn:
            if client_id is not None:
                return {"clients": [dict(repo.require_client(conn, client_id))]}
            return {"clients": repo.search_clients(conn, q.strip())}

    @router.get("")
    def list_requests(
        repo: RequestBoard = Depends(board), archived: bool = False,
        stage_id: int | None = Query(default=None, gt=0),
        mine: bool = False, q: str = Query(default="", max_length=200),
        client_id: int | None = Query(default=None, gt=0),
    ):
        from stock_sync_web.request_supply import add_supply_state

        repo.require_board()
        with repo.db.transaction() as conn:
            conditions = ["archived_at IS NOT NULL" if archived else "archived_at IS NULL"]
            params: list[Any] = []
            if mine or not repo._all_visible():
                conditions.append("creator_user_id = ?")
                params.append(repo.actor_id)
            if stage_id is not None:
                conditions.append("stage_id = ?")
                params.append(stage_id)
            if client_id is not None:
                conditions.append("client_id = ?")
                params.append(client_id)
            rows = conn.execute(
                f"SELECT * FROM customer_requests WHERE {' AND '.join(conditions)} ORDER BY updated_at DESC, id DESC",
                params,
            ).fetchall()
            supply = add_supply_state(conn, rows, repo.actor_id, repo.role)
            extras = repo.request_extras(conn, [row["id"] for row in rows])
            term = q.strip().removeprefix("№").strip().casefold()
            return {
                "requests": [
                    {
                        **repo.request_record(row),
                        # Поля снабжения присутствуют всегда; None/0 — заявка не передана.
                        "due_at": None,
                        "first_unread_message_id": None,
                        "supply_status": None,
                        "assignee_name": None,
                        "answered_at": None,
                        "answer_unread": False,
                        "unread_count": 0,
                        "activity_at": row["updated_at"],
                        **supply.get(row["id"], {}),
                        **extras[row["id"]],
                    } for row in rows
                    if not term or any(term in (row[key] or "").casefold()
                                       for key in ("title", "contact_name", "contact_phone", "client_name", "request_number"))
                ],
                "can_create": repo.role in {"user", "admin"},
                "can_manage_stages": repo.role == "admin",
            }

    @router.post("")
    def create_request(payload: CreateRequest, repo: RequestBoard = Depends(board)):
        return repo.create_request(payload)

    @router.get("/{request_id}")
    def get_request(request_id: int, repo: RequestBoard = Depends(board)):
        with repo.db.transaction() as conn:
            conn.execute("BEGIN")
            row = repo.require_request(conn, request_id)
            events = conn.execute("SELECT * FROM request_events WHERE request_id = ? ORDER BY id", (request_id,))
            return {"request": repo.full_record(conn, row), "events": [dict(event) for event in events]}

    @router.patch("/{request_id}/stage")
    def move_request(request_id: int, payload: StageMove, repo: RequestBoard = Depends(board)):
        repo.require_creator_role()
        with repo.db.transaction(immediate=True) as conn:
            row = repo.require_request(conn, request_id, write=True)
            _require_active(row)
            if payload.expected_stage_id is not None and row["stage_id"] != payload.expected_stage_id:
                raise HTTPException(409, "Этап заявки уже изменился.")
            target = conn.execute("SELECT name FROM request_stages WHERE id = ?", (payload.stage_id,)).fetchone()
            if target is None:
                raise HTTPException(404, "Этап не найден.")
            if row["stage_id"] != payload.stage_id:
                previous = conn.execute("SELECT name FROM request_stages WHERE id = ?", (row["stage_id"],)).fetchone()
                row = conn.execute(
                    "UPDATE customer_requests SET stage_id = ?, updated_at = ? WHERE id = ? RETURNING *",
                    (payload.stage_id, utc_now(), request_id),
                ).fetchone()
                repo.add_event(conn, request_id, "stage_changed", f'{previous["name"]} → {target["name"]}')
            return {"request": repo.full_record(conn, row)}

    @router.patch("/{request_id}/client")
    def link_client(request_id: int, payload: LinkClient, repo: RequestBoard = Depends(board)):
        repo.require_creator_role()
        with repo.db.transaction(immediate=True) as conn:
            row = repo.require_request(conn, request_id, write=True)
            _require_active(row)
            client = repo.require_client(conn, payload.client_id)
            if repo.pending_mail(conn, request_id):
                raise HTTPException(409, "Выберите клиента в почтовом черновике заявки.")
            if row["client_id"] != payload.client_id:
                if row["client_id"] is not None:
                    raise HTTPException(409, "Клиент уже привязан к заявке.")
                row = conn.execute(
                    "UPDATE customer_requests SET client_id = ?, client_name = ?, updated_at = ? WHERE id = ? RETURNING *",
                    (payload.client_id, client["name"], utc_now(), request_id),
                ).fetchone()
                repo.add_event(conn, request_id, "client_linked", client["name"])
            return {"request": repo.full_record(conn, row)}

    @router.post("/{request_id}/archive")
    def archive_request(request_id: int, payload: ArchiveRequest, repo: RequestBoard = Depends(board)):
        repo.require_creator_role()
        with repo.db.transaction(immediate=True) as conn:
            row = repo.require_request(conn, request_id, write=True)
            if row["archived_at"] is None:
                now = utc_now()
                row = conn.execute(
                    """UPDATE customer_requests SET archived_at = ?, archive_reason = ?, updated_at = ?
                       WHERE id = ? RETURNING *""",
                    (now, payload.reason, now, request_id),
                ).fetchone()
                repo.add_event(conn, request_id, "archived", payload.reason)
            return {"request": repo.full_record(conn, row)}

    @router.post("/{request_id}/restore")
    def restore_request(request_id: int, repo: RequestBoard = Depends(board)):
        repo.require_creator_role()
        with repo.db.transaction(immediate=True) as conn:
            row = repo.require_request(conn, request_id, write=True)
            if row["archived_at"] is None:
                raise HTTPException(409, "Заявка не в архиве.")
            row = conn.execute(
                """UPDATE customer_requests SET archived_at = NULL, archive_reason = NULL, updated_at = ?
                   WHERE id = ? RETURNING *""",
                (utc_now(), request_id),
            ).fetchone()
            repo.add_event(conn, request_id, "restored")
            return {"request": repo.full_record(conn, row)}

    @router.delete("/{request_id}")
    def delete_request(request_id: int, confirm: bool = False, repo: RequestBoard = Depends(board)):
        repo.require_admin()
        if not confirm:
            raise HTTPException(422, "Подтвердите удаление заявки.")
        with repo.db.transaction(immediate=True) as conn:
            if repo.pending_mail(conn, request_id):
                row = repo.require_request(conn, request_id, write=True)
                if row["creator_user_id"] != repo.actor_id:
                    raise HTTPException(409, "Сначала владелец должен обработать почтовый черновик.")
            conn.execute(
                """UPDATE incoming_mail_drafts SET deleted_at=?,version=version+1
                   WHERE request_id=? AND status='review'""", (utc_now(), request_id),
            )
            conn.execute("DELETE FROM customer_requests WHERE id = ?", (request_id,))
        return {"ok": True}

    return router
