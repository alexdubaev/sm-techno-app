"""Shared callability marks for the current company's CRM client numbers."""

import re
import sqlite3

from stock_sync_desktop.database import utc_now
from stock_sync_web.crm_allocation import CrmAllocationRepository


_PHONE_SEPARATOR = re.compile(r"[;,/\r\n]+")
_PHONE_FORMAT = re.compile(r"\+?[0-9() .\t\u00a0\u202f-]+")
_STATUSES = ("reached", "unreachable", "unmarked")


def migrate(conn: sqlite3.Connection) -> None:
    conn.execute(
        """CREATE TABLE IF NOT EXISTS crm_client_phone_statuses (
            client_id INTEGER NOT NULL REFERENCES crm_clients(id) ON DELETE CASCADE,
            phone_key TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('reached', 'unreachable')),
            updated_by_user_id INTEGER NOT NULL REFERENCES users(id),
            updated_at TEXT NOT NULL,
            PRIMARY KEY(client_id, phone_key)
        )"""
    )


def _phone_key(value: str) -> str | None:
    value = value.strip()
    if not _PHONE_FORMAT.fullmatch(value):
        return None
    digits = re.sub(r"[^0-9]", "", value)
    if not 3 <= len(digits) <= 15:
        return None
    if not value.startswith("+") and len(digits) == 11 and digits.startswith("8"):
        return "7" + digits[1:]
    return digits


def describe_phone_marks(numbers: list[str | None], statuses: dict[str, str]) -> str:
    """Use the same number identity as the CRM controls and retain displayed formatting."""
    labels = {"reached": "Дозвонились", "unreachable": "Не дозвонились"}
    marks = {}
    for value in numbers:
        for part in _PHONE_SEPARATOR.split(value or ""):
            number = part.strip()
            key = _phone_key(number)
            if key in statuses and statuses[key] in labels:
                marks.setdefault(key, f"{number} — {labels[statuses[key]]}")
    return "\n".join(marks.values())


def _client_phone_keys(conn: sqlite3.Connection, actor_id: int, client_id: int) -> set[str]:
    client = CrmAllocationRepository.require_client(conn, actor_id, client_id)
    contacts = conn.execute("SELECT phone FROM crm_contacts WHERE crm_client_id=?", (client_id,))
    values = [client["phone"], *(contact["phone"] for contact in contacts)]
    return {
        key
        for value in values if value
        for part in _PHONE_SEPARATOR.split(value)
        if (key := _phone_key(part)) is not None
    }


def _statuses(conn: sqlite3.Connection, client_id: int, phone_keys: set[str]) -> dict[str, str]:
    rows = conn.execute(
        "SELECT phone_key,status FROM crm_client_phone_statuses WHERE client_id=?", (client_id,),
    )
    return {row["phone_key"]: row["status"] for row in rows if row["phone_key"] in phone_keys}


def list_phone_statuses(db, actor_id: int, client_id: int) -> dict[str, str]:
    with db.transaction() as conn:
        conn.execute("BEGIN")
        phone_keys = _client_phone_keys(conn, actor_id, client_id)
        return _statuses(conn, client_id, phone_keys)


def set_phone_status(db, actor_id: int, client_id: int, phone: object, status: object) -> dict[str, str]:
    with db.transaction(immediate=True) as conn:
        phone_keys = _client_phone_keys(conn, actor_id, client_id)
        if not isinstance(status, str) or status not in _STATUSES:
            raise ValueError("Выберите допустимую отметку номера.")
        key = _phone_key(phone) if isinstance(phone, str) else None
        if key not in phone_keys:
            raise ValueError("Укажите телефон из карточки клиента.")

        if status == "unmarked":
            conn.execute(
                "DELETE FROM crm_client_phone_statuses WHERE client_id=? AND phone_key=?", (client_id, key),
            )
        else:
            conn.execute(
                """INSERT INTO crm_client_phone_statuses(client_id,phone_key,status,updated_by_user_id,updated_at)
                   VALUES (?,?,?,?,?)
                   ON CONFLICT(client_id,phone_key) DO UPDATE SET status=excluded.status,
                       updated_by_user_id=excluded.updated_by_user_id,updated_at=excluded.updated_at""",
                (client_id, key, status, actor_id, utc_now()),
            )
        return _statuses(conn, client_id, phone_keys)
