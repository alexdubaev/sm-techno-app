"""Действия по КП: первая отправка, перезвон по КП, закрытие с причиной и стадия КП.

КП остаётся записью журнала `commercial_offers`. Перезвон — обычное напоминание CRM
(`crm_reminders`) с колонкой `offer_id`; один активный перезвон на КП держит частичный уникальный
индекс. Модуль ничего не отправляет клиенту, не пишет уведомления, остатки, резервы и 1С.
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import HTTPException

from stock_sync_desktop.database import utc_now
from stock_sync_web.crm_repository import canonical_utc_instant
from stock_sync_web.observer_access import can_view_admin_data

OfferStage = Literal["draft", "sent", "accepted", "closed"]
# `won` — КП выиграно (счёт выставлен): закрывается только согласованное КП и потерей не считается.
CLOSE_REASONS = ("price", "deadline", "no_part", "no_answer", "not_fit", "won")
LOSS_REASONS = tuple(reason for reason in CLOSE_REASONS if reason != "won")
MIGRATION_VERSION = "2026-12-06-offer-actions-v1"

NOT_FOUND = "КП не найдено."
WRITE_DENIED = "Изменять КП может его автор или администратор."
OFFER_CLOSED = "КП закрыто"
NO_CLIENT = "У КП нет клиента CRM — перезвон привязать не к кому."
NO_ACTIVE = "Активного перезвона нет"
STALE = "Перезвон изменён, обновите страницу"
RESULT_REQUIRED = "Опишите результат"
REASON_REQUIRED = "Выберите причину"
ALREADY_CLOSED = "КП уже закрыто"
WON_ONLY_ACCEPTED = "Выиграно можно отметить только для согласованного КП"
ASSIGNEE_NOT_VISIBLE = "Исполнитель не видит это КП"
ASSIGN_DENIED = "Назначить перезвон другому сотруднику может администратор."
NOTE_LIMIT = 500
RESULT_LIMIT = 500

# --- B0: миграция ------------------------------------------------------------------------------

_OFFER_COLUMNS = (
    ("first_sent_at", "TEXT"),
    ("first_sent_by_user_id", "INTEGER"),
    ("first_sent_source", "TEXT"),
)
_REMINDER_COLUMNS = (
    ("offer_id", "INTEGER REFERENCES commercial_offers(id) ON DELETE SET NULL"),
    ("result", "TEXT NOT NULL DEFAULT ''"),
)
_CLOSURES_TABLE = """CREATE TABLE {name} (
        offer_id INTEGER PRIMARY KEY REFERENCES commercial_offers(id) ON DELETE CASCADE,
        reason TEXT NOT NULL CHECK (reason IN ({reasons})),
        note TEXT NOT NULL DEFAULT '',
        closed_by_user_id INTEGER,
        closed_by_name TEXT NOT NULL DEFAULT '',
        closed_at TEXT NOT NULL
    )"""
_CLOSURE_REASONS_SQL = ",".join(f"'{reason}'" for reason in CLOSE_REASONS)
_SCHEMA = (
    """CREATE UNIQUE INDEX IF NOT EXISTS crm_reminders_one_active_per_offer
       ON crm_reminders(offer_id) WHERE offer_id IS NOT NULL AND status = 'active'""",
    "CREATE INDEX IF NOT EXISTS crm_reminders_offer_idx ON crm_reminders(offer_id)",
    _CLOSURES_TABLE.format(name="IF NOT EXISTS commercial_offer_closures", reasons=_CLOSURE_REASONS_SQL),
    """CREATE TABLE IF NOT EXISTS commercial_offer_acceptances (
        id INTEGER PRIMARY KEY,
        offer_id INTEGER NOT NULL REFERENCES commercial_offers(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
        note TEXT NOT NULL DEFAULT '',
        actor_user_id INTEGER NOT NULL,
        actor_name TEXT NOT NULL DEFAULT '',
        operation_key TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        accepted_at TEXT NOT NULL,
        revoked_at TEXT,
        revoked_by_user_id INTEGER,
        UNIQUE(actor_user_id, operation_key)
    )""",
    """CREATE UNIQUE INDEX IF NOT EXISTS commercial_offer_acceptances_one_active
       ON commercial_offer_acceptances(offer_id) WHERE status = 'active'""",
    """CREATE TABLE IF NOT EXISTS commercial_offer_acceptance_lines (
        acceptance_id INTEGER NOT NULL REFERENCES commercial_offer_acceptances(id) ON DELETE CASCADE,
        offer_line_id INTEGER NOT NULL,
        row_no INTEGER NOT NULL,
        item_id INTEGER,
        article TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        qty_offered REAL NOT NULL,
        qty_accepted REAL NOT NULL CHECK (qty_accepted > 0),
        price_vat REAL,
        warehouse_id INTEGER,
        warehouse_name TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (acceptance_id, offer_line_id)
    )""",
)
_MIGRATION_OBJECTS = {
    "crm_reminders_one_active_per_offer", "crm_reminders_offer_idx",
    "commercial_offer_closures", "commercial_offer_acceptances",
    "commercial_offer_acceptances_one_active", "commercial_offer_acceptance_lines",
}


def _columns(conn, table):
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}


def _tables(conn):
    return {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}


def migrate(conn):
    """Только ALTER ADD COLUMN, новые таблицы и индексы; повторный вызов ничего не меняет."""
    for table, columns in (("commercial_offers", _OFFER_COLUMNS), ("crm_reminders", _REMINDER_COLUMNS)):
        existing = _columns(conn, table)
        for name, definition in columns:
            if name not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {definition}")
    for statement in _SCHEMA:
        conn.execute(statement)
    _backfill_first_send(conn)


def _backfill_first_send(conn):
    """Первая отправка прежних КП: самое раннее событие заявки `offer_sent` (mark), иначе `sent_at` (legacy)."""
    if {"request_events", "request_offers"} <= _tables(conn):
        first_event = """
            SELECT {column} FROM request_offers ro
            JOIN request_events e ON e.request_id = ro.request_id AND e.kind = 'offer_sent'
                AND e.body = commercial_offers.number
            WHERE ro.offer_id = commercial_offers.id
            ORDER BY e.created_at, e.id LIMIT 1"""
        conn.execute(
            f"""UPDATE commercial_offers SET
                    first_sent_at = COALESCE(({first_event.format(column='e.created_at')}), sent_at),
                    first_sent_by_user_id = ({first_event.format(column='e.actor_user_id')}),
                    first_sent_source = CASE WHEN ({first_event.format(column='e.id')}) IS NOT NULL
                                             THEN 'mark' ELSE 'legacy' END
                WHERE sent_at IS NOT NULL AND first_sent_at IS NULL"""
        )
    conn.execute(
        """UPDATE commercial_offers SET first_sent_at = sent_at, first_sent_source = 'legacy'
           WHERE sent_at IS NOT NULL AND first_sent_at IS NULL"""
    )


def close_won_present(conn):
    """Таблица закрытий принимает `won`: текст CHECK в схеме содержит новое значение."""
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'commercial_offer_closures'"
    ).fetchone()
    return row is not None and "'won'" in (row[0] or "")


def migrate_close_won(conn):
    """Пересобирает `commercial_offer_closures` с CHECK, включающим `won`; строки и ссылка на КП сохраняются.

    SQLite не меняет CHECK на месте: копия таблицы, перенос всех строк, замена. Работает внутри транзакции
    миграций; на таблицу никто не ссылается. Повторный вызов и чистая БД (таблица уже новая) ничего не меняют.
    """
    if close_won_present(conn) or "commercial_offer_closures" not in _tables(conn):
        return
    columns = "offer_id, reason, note, closed_by_user_id, closed_by_name, closed_at"
    conn.execute("DROP TABLE IF EXISTS commercial_offer_closures_next")
    conn.execute(_CLOSURES_TABLE.format(name="commercial_offer_closures_next", reasons=_CLOSURE_REASONS_SQL))
    conn.execute(
        f"INSERT INTO commercial_offer_closures_next({columns}) SELECT {columns} FROM commercial_offer_closures"
    )
    conn.execute("DROP TABLE commercial_offer_closures")
    conn.execute("ALTER TABLE commercial_offer_closures_next RENAME TO commercial_offer_closures")
    if not close_won_present(conn):
        raise RuntimeError("Не удалось расширить таблицу закрытий КП.")


def migration_present(conn):
    objects = {row[0] for row in conn.execute("SELECT name FROM sqlite_master")}
    return (
        _MIGRATION_OBJECTS <= objects
        and {name for name, _ in _OFFER_COLUMNS} <= _columns(conn, "commercial_offers")
        and {name for name, _ in _REMINDER_COLUMNS} <= _columns(conn, "crm_reminders")
    )


# --- стадия и первая отправка ------------------------------------------------------------------

def _get(row, key):
    try:
        return row[key]
    except (KeyError, IndexError):
        return None


def offer_stage(row) -> OfferStage:
    """closed > accepted (активное согласие) > sent (первая или последняя отметка) > draft.

    Ключи строки: `closure_reason` (или `closure`), `accepted_at` (или `acceptance`), `first_sent_at`, `sent_at`.
    """
    if _get(row, "closure_reason") or _get(row, "closure"):
        return "closed"
    if _get(row, "accepted_at") or _get(row, "acceptance"):
        return "accepted"
    if _get(row, "first_sent_at") or _get(row, "sent_at"):
        return "sent"
    return "draft"


def record_first_send_in_tx(conn, offer_id, actor_id, now: str | None = None, *, source: str = "mark") -> bool:
    """В транзакции отметки «Отправлено»: пишет первую отправку один раз. True — записано впервые.

    `now` — время этой отметки (то же, что уходит в `sent_at`), чтобы первая отметка совпадала с ним.
    """
    cursor = conn.execute(
        """UPDATE commercial_offers
           SET first_sent_at = ?, first_sent_by_user_id = ?, first_sent_source = ?
           WHERE id = ? AND first_sent_at IS NULL""",
        (now or utc_now(), actor_id, source, offer_id),
    )
    return cursor.rowcount == 1


def default_offer_state(row) -> dict[str, Any]:
    """Поля стадии КП без доступа к БД (для ответов, где состояние не загружалось)."""
    return {
        "stage": offer_stage(row),
        "firstSentAt": _get(row, "first_sent_at") or None,
        "closure": None,
        "callback": None,
        "lastCallback": None,
        "acceptedAt": None,
        "canWrite": False,
    }


def offer_crm_client_ids(db, rows) -> dict[int, int | None]:
    """Клиенты CRM для списка КП одним запросом на пачку: {offer_id: crm_client_id или None}.

    Правило как у `offer_crm_client_id`: `crm_client_id`, иначе единственная карточка, связанная с контрагентом 1С.
    Контрагент, связанный с несколькими карточками, остаётся без клиента.
    """
    result: dict[int, int | None] = {}
    pending: dict[int, list[int]] = {}
    for row in rows:
        offer_id = int(row["id"])
        if _get(row, "crm_client_id") is not None:
            result[offer_id] = int(row["crm_client_id"])
        elif _get(row, "client_source") == "onec" and _get(row, "counterparty_id") is not None:
            pending.setdefault(int(row["counterparty_id"]), []).append(offer_id)
        else:
            result[offer_id] = None
    counterparties = list(pending)
    linked: dict[int, list[int]] = {}
    with db.connect() as conn:
        for offset in range(0, len(counterparties), 500):
            batch = counterparties[offset:offset + 500]
            for item in conn.execute(
                f"SELECT id, linked_counterparty_id FROM crm_clients WHERE linked_counterparty_id IN ({_in_clause(batch)})",
                batch,
            ):
                linked.setdefault(int(item["linked_counterparty_id"]), []).append(int(item["id"]))
    for counterparty_id, offer_ids in pending.items():
        clients = linked.get(counterparty_id, [])
        for offer_id in offer_ids:
            result[offer_id] = clients[0] if len(clients) == 1 else None
    return result


def offer_crm_client_id(db, row) -> int | None:
    """Клиент CRM КП: `crm_client_id` или карточка, связанная с контрагентом 1С."""
    from stock_sync_web.assistant_repository import AssistantRepository, DocumentConflict

    if _get(row, "crm_client_id") is not None:
        return int(row["crm_client_id"])
    if _get(row, "client_source") != "onec" or _get(row, "counterparty_id") is None:
        return None
    try:
        client_id = AssistantRepository(db).resolve_document_client_id(dict(row))
    except DocumentConflict:
        return None
    return None if client_id is None else int(client_id)


def _actor_name(actor):
    return str(actor.get("full_name") or actor.get("username") or actor.get("id"))


def _next_version(previous):
    """Новая версия строки, строго больше прежней: в ту же секунду — с долями секунды.

    Иначе версия могла бы вернуться к уже выданной, и устаревший `expectedUpdatedAt` прошёл бы проверку.
    """
    now = utc_now()
    if previous and now <= previous:
        now = datetime.now(timezone.utc).replace(tzinfo=None).isoformat(timespec="microseconds")
        if now <= previous:
            now = f"{previous}1"
    return now


def _closure_view(row):
    return {
        "reason": row["reason"], "note": row["note"] or "",
        "closedAt": row["closed_at"], "closedByName": row["closed_by_name"] or "",
    }


def _in_clause(ids):
    return ", ".join("?" for _ in ids)


class OfferActions:
    """Действия по КП компании. Права: читать — по правилу журнала КП; писать — автор КП или admin."""

    def __init__(self, service):
        self.service = service
        self.db = service.db

    # --- права --------------------------------------------------------------------------------

    @staticmethod
    def can_write(actor, offer) -> bool:
        role = actor.get("role")
        if role == "admin":
            return True
        author = _get(offer, "created_by_user_id")
        return role == "user" and author is not None and int(author) == int(actor["id"])

    def _read(self, actor, offer_id):
        try:
            bundle = self.service.get_commercial_offer_for_user(
                offer_id=offer_id, user_id=int(actor["id"]), is_admin=can_view_admin_data(actor),
            )
        except (ValueError, PermissionError) as exc:
            raise HTTPException(404, NOT_FOUND) from exc
        return bundle["offer"]

    def _write(self, actor, offer_id):
        offer = self._read(actor, offer_id)
        if not self.can_write(actor, offer):
            raise HTTPException(403, WRITE_DENIED)
        return offer

    # --- исполнитель перезвона ---------------------------------------------------------------

    def _staff(self) -> list[dict]:
        """Активные сотрудники компании с ролью admin или менеджер: [{id, name, role}].

        Новая компания хранит проекцию членства в своей БД (отозванный — `is_active=0`, роль менеджера — `user`).
        СМ ТЕХНО читает `users.role` и дополнительно членство: отозванный, снабженец и наблюдатель — не сотрудники.
        """
        with self.db.connect() as conn:
            if not self.service.onec_enabled:
                rows = conn.execute(
                    """SELECT id, COALESCE(NULLIF(full_name, ''), username) AS name, role FROM users
                       WHERE is_active = 1 AND role IN ('admin', 'user') ORDER BY name, id"""
                ).fetchall()
            else:
                from stock_sync_web.company_context import LEGACY_COMPANY_ID

                has_memberships = conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'platform_company_memberships'"
                ).fetchone()
                membership = """AND NOT EXISTS (SELECT 1 FROM platform_company_memberships m
                    WHERE m.company_id = ? AND m.user_id = u.id AND m.role IN ('revoked', 'supplier', 'observer'))"""
                rows = conn.execute(
                    f"""SELECT u.id, COALESCE(NULLIF(u.full_name, ''), u.username) AS name, u.role FROM users u
                        WHERE u.is_active = 1 AND u.role IN ('admin', 'user', 'manager')
                        {membership if has_memberships else ''} ORDER BY name, u.id""",
                    (LEGACY_COMPANY_ID,) if has_memberships else (),
                ).fetchall()
        return [{"id": int(row["id"]), "name": row["name"] or "", "role": row["role"]} for row in rows]

    def _sees_offer(self, person, offer_id) -> bool:
        """Видит ли сотрудник КП — то же правило журнала, что и для текущего пользователя."""
        try:
            self.service.get_commercial_offer_for_user(
                offer_id=offer_id, user_id=person["id"], is_admin=person["role"] == "admin",
            )
        except (ValueError, PermissionError):
            return False
        return True

    def _eligible(self, offer_id) -> list[dict]:
        return [person for person in self._staff() if self._sees_offer(person, offer_id)]

    def callback_assignees(self, actor, offer_id) -> dict:
        """Кому admin может назначить перезвон по КП: сотрудники компании (admin/менеджер), которые видят КП."""
        if actor.get("role") != "admin":
            raise HTTPException(403, ASSIGN_DENIED)
        self._read(actor, offer_id)
        return {"assignees": [{"user_id": person["id"], "name": person["name"]} for person in self._eligible(offer_id)]}

    def _admin_candidate(self, offer_id, user_id) -> int | None:
        """`user_id`, если ему можно назначить перезвон по КП, иначе None."""
        staff = {person["id"]: person for person in self._staff()}
        person = staff.get(int(user_id))
        return person["id"] if person is not None and self._sees_offer(person, offer_id) else None

    def _active_owner(self, offer_id) -> int | None:
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT owner_user_id FROM crm_reminders WHERE offer_id = ? AND status = 'active'", (offer_id,),
            ).fetchone()
        return None if row is None else int(row["owner_user_id"])

    # --- чтение -------------------------------------------------------------------------------

    def _callbacks(self, conn, where, params):
        rows = conn.execute(
            f"""SELECT r.*, COALESCE(NULLIF(u.full_name, ''), u.username, '') AS assignee_name
                FROM crm_reminders r LEFT JOIN users u ON u.id = r.owner_user_id
                WHERE {where} ORDER BY r.id""",
            params,
        ).fetchall()
        history: dict[int, list] = {}
        ids = [row["id"] for row in rows]
        for offset in range(0, len(ids), 500):
            batch = ids[offset:offset + 500]
            for item in conn.execute(
                f"""SELECT crm_reminder_id, old_due_at, new_due_at, created_at FROM crm_reminder_history
                    WHERE crm_reminder_id IN ({_in_clause(batch)}) ORDER BY id""",
                batch,
            ):
                history.setdefault(item["crm_reminder_id"], []).append({
                    "oldDueAt": item["old_due_at"], "newDueAt": item["new_due_at"], "createdAt": item["created_at"],
                })
        return [
            {
                "id": int(row["id"]),
                "offerId": int(row["offer_id"]) if row["offer_id"] is not None else None,
                "dueAt": row["due_at"],
                "assigneeId": int(row["owner_user_id"]),
                "assigneeName": row["assignee_name"] or "",
                "status": row["status"],
                "result": row["result"] or "",
                "completedAt": row["completed_at"],
                "updatedAt": row["updated_at"],
                "history": history.get(row["id"], []),
            }
            for row in rows
        ]

    def _callback_by_id(self, conn, reminder_id):
        return self._callbacks(conn, "r.id = ?", (reminder_id,))[0]

    def callback_for(self, conn, offer_ids) -> dict[int, dict]:
        """Активные перезвоны: {offer_id: OfferCallback}."""
        result: dict[int, dict] = {}
        ids = list(dict.fromkeys(int(offer_id) for offer_id in offer_ids))
        for offset in range(0, len(ids), 500):
            batch = ids[offset:offset + 500]
            for callback in self._callbacks(
                conn, f"r.status = 'active' AND r.offer_id IN ({_in_clause(batch)})", batch,
            ):
                result[callback["offerId"]] = callback
        return result

    def last_completed_for(self, conn, offer_ids) -> dict[int, dict]:
        """Последний выполненный перезвон по КП (по времени завершения): {offer_id: OfferCallback}."""
        result: dict[int, dict] = {}
        ids = list(dict.fromkeys(int(offer_id) for offer_id in offer_ids))
        for offset in range(0, len(ids), 500):
            batch = ids[offset:offset + 500]
            for callback in self._callbacks(
                conn, f"r.status = 'completed' AND r.offer_id IN ({_in_clause(batch)})", batch,
            ):
                current = result.get(callback["offerId"])
                key = (callback["completedAt"] or "", callback["id"])
                if current is None or key > (current["completedAt"] or "", current["id"]):
                    result[callback["offerId"]] = callback
        return result

    def states(self, conn, offer_ids, *, with_last: bool = True) -> dict[int, dict]:
        """Закрытие, активное согласие, активный и (по умолчанию) последний выполненный перезвон.

        {offer_id: {closure, accepted_at, callback, last_callback}}. `with_last=False` не читает выполненные
        перезвоны с историей: `last_callback` остаётся None (очереди и воронке он не нужен).
        """
        ids = list(dict.fromkeys(int(offer_id) for offer_id in offer_ids))
        result = {
            offer_id: {"closure": None, "accepted_at": None, "callback": None, "last_callback": None}
            for offer_id in ids
        }
        for offset in range(0, len(ids), 500):
            batch = ids[offset:offset + 500]
            for row in conn.execute(
                f"SELECT * FROM commercial_offer_closures WHERE offer_id IN ({_in_clause(batch)})", batch,
            ):
                result[row["offer_id"]]["closure"] = _closure_view(row)
            for row in conn.execute(
                f"""SELECT offer_id, accepted_at FROM commercial_offer_acceptances
                    WHERE status = 'active' AND offer_id IN ({_in_clause(batch)})""",
                batch,
            ):
                result[row["offer_id"]]["accepted_at"] = row["accepted_at"]
        for offer_id, callback in self.callback_for(conn, ids).items():
            result[offer_id]["callback"] = callback
        if with_last:
            for offer_id, callback in self.last_completed_for(conn, ids).items():
                result[offer_id]["last_callback"] = callback
        return result

    def annotate(self, actor, rows) -> dict[int, dict]:
        """Поля B2 сериализатора КП.

        {offer_id: {stage, firstSentAt, closure, callback, lastCallback, acceptedAt, canWrite}}.
        """
        rows = list(rows)
        if not rows:
            return {}
        with self.db.connect() as conn:
            states = self.states(conn, [row["id"] for row in rows])
        result = {}
        for row in rows:
            state = states[int(row["id"])]
            result[int(row["id"])] = {
                "stage": offer_stage({
                    "closure": state["closure"], "accepted_at": state["accepted_at"],
                    "first_sent_at": _get(row, "first_sent_at"), "sent_at": _get(row, "sent_at"),
                }),
                "firstSentAt": _get(row, "first_sent_at") or None,
                "closure": state["closure"],
                "callback": state["callback"],
                "lastCallback": state["last_callback"],
                "acceptedAt": state["accepted_at"],
                "canWrite": self.can_write(actor, row),
            }
        return result

    # --- перезвон -----------------------------------------------------------------------------

    def schedule_callback(self, actor, offer_id, due_at: str, assignee_id: int | None, operation_key: str) -> dict:
        """Назначить или перенести перезвон по КП. Повтор с тем же сроком не создаёт строку."""
        from stock_sync_web.request_offers import require_operation_key

        require_operation_key(operation_key)
        try:
            due = canonical_utc_instant(due_at if isinstance(due_at, str) else "")
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        actor_id = int(actor["id"])
        is_admin = actor.get("role") == "admin"
        # Писать может автор КП или admin; исполнитель активного перезвона — только переносить его.
        offer = self._participant_offer(actor, offer_id)
        writer = self.can_write(actor, offer)
        if not writer and self._active_owner(offer_id) != actor_id:
            raise HTTPException(403, WRITE_DENIED)
        if not is_admin and assignee_id is not None and int(assignee_id) != actor_id:
            raise HTTPException(403, ASSIGN_DENIED)
        client_id = offer_crm_client_id(self.db, offer)
        if client_id is None:
            raise HTTPException(409, NO_CLIENT)
        # Выбор admin проверяется до транзакции: исполнитель — сотрудник компании, который видит КП.
        default_assignee = None
        if is_admin:
            if assignee_id is not None:
                if self._admin_candidate(offer_id, assignee_id) is None:
                    raise HTTPException(422, ASSIGNEE_NOT_VISIBLE)
            else:
                author = _get(offer, "created_by_user_id")
                default_assignee = self._admin_candidate(offer_id, int(author) if author is not None else actor_id)
        with self.db.transaction(immediate=True) as conn:
            if conn.execute("SELECT 1 FROM commercial_offer_closures WHERE offer_id = ?", (offer_id,)).fetchone():
                raise HTTPException(409, OFFER_CLOSED)
            active = conn.execute(
                "SELECT * FROM crm_reminders WHERE offer_id = ? AND status = 'active'", (offer_id,),
            ).fetchone()
            if not writer and (active is None or int(active["owner_user_id"]) != actor_id):
                raise HTTPException(409 if active is None else 403, NO_ACTIVE if active is None else WRITE_DENIED)
            if assignee_id is not None:
                assignee = int(assignee_id)
            elif active is not None:
                assignee = int(active["owner_user_id"])  # перенос без выбора не меняет исполнителя
            elif is_admin:
                if default_assignee is None:
                    raise HTTPException(422, ASSIGNEE_NOT_VISIBLE)
                assignee = default_assignee
            else:
                assignee = actor_id
            if active is None:
                now = utc_now()
                try:
                    reminder_id = conn.execute(
                        """INSERT INTO crm_reminders(owner_user_id, crm_client_id, due_at, status, offer_id,
                               created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?, ?)""",
                        (assignee, client_id, due, offer_id, now, now),
                    ).lastrowid
                except sqlite3.IntegrityError:
                    existing = conn.execute(
                        "SELECT id FROM crm_reminders WHERE offer_id = ? AND status = 'active'", (offer_id,),
                    ).fetchone()
                    if existing is None:
                        raise
                    reminder_id = existing["id"]
            else:
                reminder_id = active["id"]
                if active["due_at"] != due or int(active["owner_user_id"]) != assignee:
                    now = _next_version(active["updated_at"])
                    conn.execute(
                        "UPDATE crm_reminders SET due_at = ?, owner_user_id = ?, updated_at = ? WHERE id = ?",
                        (due, assignee, now, reminder_id),
                    )
                    if active["due_at"] != due:
                        conn.execute(
                            """INSERT INTO crm_reminder_history(crm_reminder_id, actor_user_id, old_due_at, new_due_at,
                                   created_at) VALUES (?, ?, ?, ?, ?)""",
                            (reminder_id, actor_id, active["due_at"], due, now),
                        )
            return {"callback": self._callback_by_id(conn, reminder_id)}

    def _participant_offer(self, actor, offer_id):
        """КП для завершения перезвона: читатель КП или исполнитель его активного перезвона."""
        try:
            return self._read(actor, offer_id)
        except HTTPException:
            with self.db.connect() as conn:
                assigned = conn.execute(
                    "SELECT 1 FROM crm_reminders WHERE offer_id = ? AND status = 'active' AND owner_user_id = ?",
                    (offer_id, int(actor["id"])),
                ).fetchone()
            if assigned is None or actor.get("role") not in {"admin", "user"}:
                raise
            return self.db.get_commercial_offer_bundle(offer_id)["offer"]

    def complete_callback(self, actor, offer_id, result: str, expected_updated_at: str) -> dict:
        text = result.strip() if isinstance(result, str) else ""
        if not text or len(text) > RESULT_LIMIT:
            raise HTTPException(422, RESULT_REQUIRED)
        offer = self._participant_offer(actor, offer_id)
        actor_id = int(actor["id"])
        with self.db.transaction(immediate=True) as conn:
            active = conn.execute(
                "SELECT * FROM crm_reminders WHERE offer_id = ? AND status = 'active'", (offer_id,),
            ).fetchone()
            if active is None:
                raise HTTPException(409, NO_ACTIVE)
            if not (self.can_write(actor, offer) or (
                actor.get("role") in {"admin", "user"} and int(active["owner_user_id"]) == actor_id
            )):
                raise HTTPException(403, "Завершить перезвон может исполнитель, автор КП или администратор.")
            if str(expected_updated_at or "") != active["updated_at"]:
                raise HTTPException(409, STALE)
            now = _next_version(active["updated_at"])
            conn.execute(
                """UPDATE crm_reminders SET status = 'completed', completed_at = ?, result = ?, updated_at = ?
                   WHERE id = ? AND status = 'active'""",
                (now, text, now, active["id"]),
            )
            return {"callback": self._callback_by_id(conn, active["id"])}

    # --- закрытие -----------------------------------------------------------------------------

    def close(self, actor, offer_id, reason: str, note: str) -> dict:
        if reason not in CLOSE_REASONS:
            raise HTTPException(422, REASON_REQUIRED)
        text = (note if isinstance(note, str) else "").strip()
        if len(text) > NOTE_LIMIT:
            raise HTTPException(422, f"Комментарий — до {NOTE_LIMIT} символов.")
        self._write(actor, offer_id)
        with self.db.transaction(immediate=True) as conn:
            existing = conn.execute(
                "SELECT reason FROM commercial_offer_closures WHERE offer_id = ?", (offer_id,),
            ).fetchone()
            if existing is not None:
                if existing["reason"] != reason:
                    raise HTTPException(409, ALREADY_CLOSED)
            else:
                if reason == "won" and conn.execute(
                    "SELECT 1 FROM commercial_offer_acceptances WHERE offer_id = ? AND status = 'active'", (offer_id,),
                ).fetchone() is None:
                    raise HTTPException(422, WON_ONLY_ACCEPTED)
                now = utc_now()
                conn.execute(
                    """INSERT INTO commercial_offer_closures(offer_id, reason, note, closed_by_user_id, closed_by_name,
                           closed_at) VALUES (?, ?, ?, ?, ?, ?)""",
                    (offer_id, reason, text, int(actor["id"]), _actor_name(actor), now),
                )
                # Закрытие отменяет только перезвон этого КП; перезвоны других КП клиента не трогаются.
                conn.execute(
                    """UPDATE crm_reminders SET status = 'cancelled', cancelled_at = ?, updated_at = ?
                       WHERE offer_id = ? AND status = 'active'""",
                    (now, now, offer_id),
                )
        return self.db.get_commercial_offer_bundle(offer_id)

    def reopen(self, actor, offer_id) -> dict:
        self._write(actor, offer_id)
        with self.db.transaction(immediate=True) as conn:
            conn.execute("DELETE FROM commercial_offer_closures WHERE offer_id = ?", (offer_id,))
        return self.db.get_commercial_offer_bundle(offer_id)
