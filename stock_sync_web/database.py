from __future__ import annotations

import base64
import ctypes
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
from ctypes import wintypes
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

from cryptography.fernet import Fernet, InvalidToken

from stock_sync_desktop.database import DEFAULT_DB_PATH, Database, utc_now


_LEGACY_MOSCOW_TIMEZONE = ZoneInfo("Europe/Moscow")


def _migrate_legacy_moscow_timestamp(value: object) -> str | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is not None and parsed.utcoffset() is not None:
        return None
    return parsed.replace(tzinfo=_LEGACY_MOSCOW_TIMEZONE).astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


WEB_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    app_password TEXT,
    app_password_encrypted TEXT,
    role TEXT NOT NULL DEFAULT 'user',
    full_name TEXT,
    onec_username TEXT,
    onec_password TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    absolute_expires_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id)
);

-- Historical IDs intentionally survive account deletion.
CREATE TABLE IF NOT EXISTS user_secret_reveal_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id INTEGER NOT NULL,
    target_user_id INTEGER NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('reveal_user_app_password', 'reveal_user_onec_password')),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crm_clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    legal_type TEXT NOT NULL DEFAULT 'legal_entity',
    document_name TEXT,
    full_name TEXT,
    inn TEXT,
    kpp TEXT,
    is_buyer INTEGER NOT NULL DEFAULT 1,
    is_supplier INTEGER NOT NULL DEFAULT 0,
    is_inactive INTEGER NOT NULL DEFAULT 0,
    bank_name_or_bik TEXT,
    bank_name TEXT,
    bank_bik TEXT,
    bank_account TEXT,
    correspondent_account TEXT,
    contact_person TEXT,
    city TEXT,
    website TEXT,
    email TEXT,
    email_note TEXT,
    phone TEXT,
    phone_note TEXT,
    telegram TEXT NOT NULL DEFAULT '',
    max_link TEXT NOT NULL DEFAULT '',
    legal_address TEXT,
    actual_address TEXT,
    ogrn TEXT,
    signer_position TEXT,
    signer_name TEXT,
    signer_basis TEXT,
    notes TEXT,
    crm_owner_user_id INTEGER,
    crm_archived_at TEXT,
    crm_archived_by_user_id INTEGER,
    crm_archive_reason TEXT,
    linked_counterparty_id INTEGER,
    sync_status TEXT NOT NULL DEFAULT 'local',
    sync_error TEXT,
    onec_synced_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(linked_counterparty_id) REFERENCES counterparties(id)
    ,FOREIGN KEY(crm_owner_user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS commercial_offers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    number TEXT NOT NULL,
    client_source TEXT NOT NULL DEFAULT 'local',
    counterparty_id INTEGER,
    crm_client_id INTEGER,
    client_name_snapshot TEXT NOT NULL,
    offer_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Создано',
    sent_at TEXT,
    sent_to TEXT,
    source_filename TEXT,
    source_path TEXT,
    output_path TEXT NOT NULL,
    notes TEXT,
    line_count INTEGER NOT NULL DEFAULT 0,
    total_amount REAL NOT NULL DEFAULT 0,
    created_by_user_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(counterparty_id) REFERENCES counterparties(id),
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id)
);

CREATE TABLE IF NOT EXISTS commercial_offer_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    offer_id INTEGER NOT NULL,
    row_no INTEGER NOT NULL,
    item_id INTEGER,
    article TEXT,
    name TEXT,
    brand TEXT,
    qty REAL,
    price_vat REAL,
    amount_vat REAL,
    delivery_time TEXT,
    note TEXT,
    warehouse_id INTEGER,
    warehouse_name_snapshot TEXT,
    FOREIGN KEY(offer_id) REFERENCES commercial_offers(id),
    FOREIGN KEY(item_id) REFERENCES items(id),
    FOREIGN KEY(warehouse_id) REFERENCES warehouses(id)
);

CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_type TEXT NOT NULL,
    number TEXT NOT NULL,
    client_source TEXT NOT NULL DEFAULT 'local',
    counterparty_id INTEGER,
    crm_client_id INTEGER,
    commercial_offer_id INTEGER,
    client_name_snapshot TEXT NOT NULL,
    document_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Создано',
    output_path TEXT NOT NULL,
    notes TEXT,
    missing_fields TEXT,
    created_by_user_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(counterparty_id) REFERENCES counterparties(id),
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id),
    FOREIGN KEY(commercial_offer_id) REFERENCES commercial_offers(id)
);

CREATE TABLE IF NOT EXISTS crm_tabs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    system_kind TEXT NOT NULL DEFAULT 'custom' CHECK(system_kind IN ('work', 'custom')),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(owner_user_id) REFERENCES users(id),
    UNIQUE(owner_user_id, name)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_tabs_one_work_per_owner
ON crm_tabs(owner_user_id) WHERE system_kind = 'work';

CREATE TABLE IF NOT EXISTS crm_assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id INTEGER NOT NULL,
    crm_client_id INTEGER NOT NULL,
    tab_id INTEGER NOT NULL,
    archived_at TEXT,
    archived_by_user_id INTEGER,
    archive_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(owner_user_id) REFERENCES users(id),
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id),
    FOREIGN KEY(tab_id) REFERENCES crm_tabs(id),
    FOREIGN KEY(archived_by_user_id) REFERENCES users(id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_assignments_one_active_per_owner_client
ON crm_assignments(owner_user_id, crm_client_id) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS crm_contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id INTEGER NOT NULL,
    crm_client_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    position TEXT,
    email TEXT,
    phone TEXT,
    is_primary INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(owner_user_id) REFERENCES users(id),
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id)
);

CREATE TABLE IF NOT EXISTS crm_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id INTEGER NOT NULL,
    crm_client_id INTEGER NOT NULL,
    author_user_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(owner_user_id) REFERENCES users(id),
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id),
    FOREIGN KEY(author_user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS crm_client_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id INTEGER NOT NULL,
    crm_client_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    updated_by_user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(owner_user_id) REFERENCES users(id),
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id),
    FOREIGN KEY(updated_by_user_id) REFERENCES users(id),
    UNIQUE(owner_user_id, crm_client_id)
);

CREATE TABLE IF NOT EXISTS crm_reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id INTEGER NOT NULL,
    crm_client_id INTEGER NOT NULL,
    due_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed', 'cancelled')),
    completed_at TEXT,
    cancelled_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(owner_user_id) REFERENCES users(id),
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id)
);

CREATE TABLE IF NOT EXISTS crm_reminder_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    crm_reminder_id INTEGER NOT NULL,
    actor_user_id INTEGER NOT NULL,
    old_due_at TEXT NOT NULL,
    new_due_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(crm_reminder_id) REFERENCES crm_reminders(id),
    FOREIGN KEY(actor_user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS crm_row_preferences (
    owner_user_id INTEGER NOT NULL,
    tab_id INTEGER NOT NULL,
    crm_client_id INTEGER NOT NULL,
    color_key TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    order_version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(owner_user_id, tab_id, crm_client_id),
    FOREIGN KEY(owner_user_id) REFERENCES users(id),
    FOREIGN KEY(tab_id) REFERENCES crm_tabs(id),
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id)
);

CREATE TABLE IF NOT EXISTS crm_primary_row_preferences (
    owner_user_id INTEGER NOT NULL,
    crm_client_id INTEGER NOT NULL,
    color_key TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    order_version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(owner_user_id, crm_client_id),
    FOREIGN KEY(owner_user_id) REFERENCES users(id),
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id)
);

CREATE TABLE IF NOT EXISTS crm_audit_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id INTEGER NOT NULL,
    owner_user_id INTEGER NOT NULL,
    crm_client_id INTEGER,
    action TEXT NOT NULL,
    reason TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY(actor_user_id) REFERENCES users(id),
    FOREIGN KEY(owner_user_id) REFERENCES users(id),
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id)
);

CREATE TABLE IF NOT EXISTS crm_sync_state (
    crm_client_id INTEGER PRIMARY KEY,
    version INTEGER NOT NULL DEFAULT 1,
    last_synced_snapshot TEXT,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id)
);

CREATE TABLE IF NOT EXISTS crm_sync_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    crm_client_id INTEGER NOT NULL,
    author_user_id INTEGER NOT NULL,
    operation TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempt_count INTEGER NOT NULL DEFAULT 0,
    idempotency_key TEXT,
    available_at TEXT NOT NULL,
    claimed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id),
    FOREIGN KEY(author_user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS crm_sync_conflicts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    crm_client_id INTEGER NOT NULL,
    field_name TEXT NOT NULL,
    base_value_json TEXT NOT NULL,
    local_value_json TEXT NOT NULL,
    remote_value_json TEXT NOT NULL,
    source_version INTEGER NOT NULL,
    remote_version TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    resolved_value_json TEXT,
    resolved_by_user_id INTEGER,
    created_at TEXT NOT NULL,
    resolved_at TEXT,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(crm_client_id) REFERENCES crm_clients(id),
    FOREIGN KEY(resolved_by_user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS crm_pull_leases (
    lease_name TEXT PRIMARY KEY,
    owner_token TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""


class _DataBlob(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_byte))]


def _is_windows() -> bool:
    return os.name == "nt"


def _fernet() -> Fernet:
    key = os.environ.get("SM_TECHNO_CREDENTIAL_KEY", "").strip()
    if not key:
        raise RuntimeError("SM_TECHNO_CREDENTIAL_KEY is required to store 1C passwords on Linux.")
    try:
        return Fernet(key.encode("ascii"))
    except (UnicodeEncodeError, ValueError) as exc:
        raise RuntimeError("SM_TECHNO_CREDENTIAL_KEY must be a valid Fernet key.") from exc


def _protect_onec_password(value: str) -> str:
    if not value:
        return ""
    if not _is_windows():
        return "fernet:" + _fernet().encrypt(value.encode("utf-8")).decode("ascii")

    raw = value.encode("utf-8")
    input_buffer = ctypes.create_string_buffer(raw)
    input_blob = _DataBlob(len(raw), ctypes.cast(input_buffer, ctypes.POINTER(ctypes.c_byte)))
    output_blob = _DataBlob()
    if not ctypes.windll.crypt32.CryptProtectData(
        ctypes.byref(input_blob), None, None, None, None, 0, ctypes.byref(output_blob)
    ):
        raise ctypes.WinError()
    try:
        encrypted = ctypes.string_at(output_blob.pbData, output_blob.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(output_blob.pbData)
    return "dpapi:" + base64.urlsafe_b64encode(encrypted).decode("ascii")


def _unprotect_onec_password(value: str | None) -> str:
    stored = str(value or "")
    if not stored:
        return ""
    if stored.startswith("fernet:"):
        try:
            return _fernet().decrypt(stored.removeprefix("fernet:").encode("ascii")).decode("utf-8")
        except (InvalidToken, UnicodeDecodeError) as exc:
            raise RuntimeError("Не удалось расшифровать пароль 1С.") from exc
    if not stored.startswith("dpapi:"):
        return stored
    if not _is_windows():
        raise RuntimeError("Расшифровка паролей 1С поддерживается только в Windows.")

    raw = base64.urlsafe_b64decode(stored.removeprefix("dpapi:").encode("ascii"))
    input_buffer = ctypes.create_string_buffer(raw)
    input_blob = _DataBlob(len(raw), ctypes.cast(input_buffer, ctypes.POINTER(ctypes.c_byte)))
    output_blob = _DataBlob()
    if not ctypes.windll.crypt32.CryptUnprotectData(
        ctypes.byref(input_blob), None, None, None, None, 0, ctypes.byref(output_blob)
    ):
        raise ctypes.WinError()
    try:
        return ctypes.string_at(output_blob.pbData, output_blob.cbData).decode("utf-8")
    finally:
        ctypes.windll.kernel32.LocalFree(output_blob.pbData)


def _infer_crm_legal_type(record: dict[str, Any], document_name: str, full_name: str) -> str:
    value = str(record.get("legal_type") or "").strip()
    normalized = value if value in {"legal_entity", "individual_entrepreneur"} else "legal_entity"
    if normalized == "individual_entrepreneur":
        return normalized
    inn_digits = re.sub(r"\D+", "", str(record.get("inn") or ""))
    kpp_digits = re.sub(r"\D+", "", str(record.get("kpp") or ""))
    text = " ".join([document_name, full_name, value]).strip().lower()
    if len(inn_digits) == 12 and (not kpp_digits or text.startswith("ип ") or "индивидуаль" in text):
        return "individual_entrepreneur"
    return normalized


def _extract_bik_from_bank_text(value: Any) -> str:
    match = re.search(r"(?<!\d)(\d{9})(?!\d)", str(value or ""))
    return match.group(1) if match else ""


def _clean_bank_name(value: Any, bik: str = "") -> str:
    text = str(value or "").strip()
    if bik:
        escaped_bik = re.escape(bik)
        text = re.sub(rf"^\s*(?:в|бик)?\s*{escaped_bik}\s*", "", text, flags=re.IGNORECASE)
    return re.sub(r"\s{2,}", " ", text).strip(" ,;")


def _inferred_crm_client_fields(record: dict[str, Any]) -> tuple[str, str, str, str, str, str, str]:
    """Return the normalized legacy CRM fields used by the one-time backfill."""
    full_name = str(record.get("full_name") or record.get("document_name") or "").strip()
    document_name = str(record.get("document_name") or full_name or record.get("name") or "").strip()
    legal_type = _infer_crm_legal_type(record, document_name, full_name)
    bank_name_or_bik = str(record.get("bank_name_or_bik") or "").strip()
    bank_name = str(record.get("bank_name") or "").strip()
    bank_text = bank_name or bank_name_or_bik
    bank_bik = str(record.get("bank_bik") or "").strip() or _extract_bik_from_bank_text(bank_text)
    if bank_bik:
        bank_name_or_bik = bank_bik
        bank_name = _clean_bank_name(bank_text, bank_bik)

    signer_position = str(record.get("signer_position") or "").strip()
    signer_name = str(record.get("signer_name") or "").strip()
    signer_basis = str(record.get("signer_basis") or "").strip()
    if legal_type == "individual_entrepreneur":
        if not signer_position:
            signer_position = "Индивидуальный предприниматель"
        if not signer_name:
            signer_name = document_name.removeprefix("ИП ").strip() or full_name.removeprefix("ИП ").strip()
    return legal_type, bank_name_or_bik, bank_name, bank_bik, signer_position, signer_name, signer_basis


class CommercialOfferDeleteBlocked(Exception):
    """КП нельзя удалить: каскад стёр бы историю согласия клиента (ADR 0022)."""


class WebDatabase(Database):
    WEB_MIGRATIONS = (
        ("2026-09-08-web-schema-v1", "_apply_web_schema_v1"),
        ("2026-09-08-crm-contact-position-v1", "_add_crm_contact_position"),
        ("2026-09-08-retire-crm-outbox-v1", "_retire_crm_outbox"),
        ("2026-09-08-call-history-and-client-note-v1", "_migrate_call_history_and_client_note"),
        ("2026-10-26-manager-cabinet-v1", "_add_manager_cabinet"),
        ("2026-10-27-manager-invoice-details-v1", "_add_manager_invoice_details"),
        ("2026-10-30-client-documents-v1", "_add_client_documents"),
        ("2026-11-01-shortcut-devices-v1", "_add_shortcut_devices"),
        ("2026-11-01-deepseek-usage-v1", "_add_deepseek_usage"),
        ("2026-11-07-bank-statements-v1", "_add_bank_statements"),
        ("2026-11-07-bank-company-sales-v1", "_add_bank_company_sales"),
        ("2026-12-02-crm-allocation-v1", "_add_crm_allocation"),
        ("2026-12-02-crm-pipeline-v1", "_add_crm_pipeline"),
        ("2026-12-02-crm-phone-statuses-v1", "_add_crm_phone_statuses"),
        ("2026-12-03-request-board-v1", "_add_request_board"),
        ("2026-12-03-request-supply-v1", "_add_request_supply"),
        ("2026-12-03-request-deals-v1", "_add_request_deals"),
        ("2026-12-03-request-telegram-v1", "_add_request_telegram"),
        ("2026-12-04-request-notice-kinds-v1", "_add_request_notice_kinds"),
        ("2026-12-05-request-number-v1", "_add_request_numbers"),
        ("2026-12-05-request-offers-v1", "_add_request_offers"),
        ("2026-12-06-offer-actions-v1", "_add_offer_actions"),
        ("2026-12-07-personal-mail-v1", "_add_personal_mail"),
        ("2026-12-08-incoming-mail-pilot-v1", "_add_incoming_mail_pilot"),
        ("2026-12-08-incoming-mail-draft-workflow-v1", "_add_incoming_mail_draft_workflow"),
        ("2026-12-08-incoming-mail-activation-v1", "_add_incoming_mail_activation"),
        ("2026-12-08-incoming-mail-reply-v1", "_add_incoming_mail_reply"),
        ("2026-12-11-offer-close-won-v1", "_add_offer_close_won"),
    )

    def __init__(self, db_path: Path | str = DEFAULT_DB_PATH, *, initialize: bool = True) -> None:
        if initialize:
            super().__init__(db_path=db_path)
        else:
            self.db_path = Path(db_path)
        self.crm_allocation_enabled = False

    def connect(self) -> sqlite3.Connection:
        from stock_sync_web.observer_access import is_observer_read

        connection = super().connect()
        if is_observer_read():
            connection.execute("PRAGMA query_only = ON")
        return connection

    @staticmethod
    def _add_personal_mail(conn: sqlite3.Connection) -> None:
        from stock_sync_web.mail_accounts import migrate
        migrate(conn)

    @staticmethod
    def _add_incoming_mail_pilot(conn: sqlite3.Connection) -> None:
        from stock_sync_web.incoming_mail_store import migrate
        migrate(conn)

    @staticmethod
    def _add_incoming_mail_draft_workflow(conn: sqlite3.Connection) -> None:
        from stock_sync_web.incoming_mail_store import migrate_draft_workflow
        migrate_draft_workflow(conn)

    @staticmethod
    def _add_incoming_mail_reply(conn: sqlite3.Connection) -> None:
        from stock_sync_web.incoming_mail_reply import migrate
        migrate(conn)

    @staticmethod
    def _add_incoming_mail_activation(conn: sqlite3.Connection) -> None:
        from stock_sync_web.incoming_mail_store import migrate_activation
        migrate_activation(conn)

    @staticmethod
    def _add_request_telegram(conn: sqlite3.Connection) -> None:
        from stock_sync_web.request_notifications import migrate
        migrate(conn)

    @staticmethod
    def _add_request_notice_kinds(conn: sqlite3.Connection) -> None:
        from stock_sync_web.request_notifications import migrate_notice_kinds
        migrate_notice_kinds(conn)

    @staticmethod
    def _add_crm_allocation(conn: sqlite3.Connection) -> None:
        from stock_sync_web.crm_allocation import migrate
        migrate(conn)

    @staticmethod
    def _add_crm_pipeline(conn: sqlite3.Connection) -> None:
        from stock_sync_web.crm_pipeline import migrate
        migrate(conn)

    @staticmethod
    def _add_request_deals(conn: sqlite3.Connection) -> None:
        from stock_sync_web.request_deals import migrate
        migrate(conn)

    @staticmethod
    def _add_crm_phone_statuses(conn: sqlite3.Connection) -> None:
        from stock_sync_web.crm_phone_statuses import migrate
        migrate(conn)

    @staticmethod
    def _add_request_board(conn: sqlite3.Connection) -> None:
        from stock_sync_web.request_board import migrate
        migrate(conn)

    @staticmethod
    def _add_request_supply(conn: sqlite3.Connection) -> None:
        from stock_sync_web.request_supply import migrate
        migrate(conn)

    @staticmethod
    def _add_request_numbers(conn: sqlite3.Connection) -> None:
        from stock_sync_web.request_board import migrate_numbers
        migrate_numbers(conn)

    @staticmethod
    def _add_request_offers(conn: sqlite3.Connection) -> None:
        from stock_sync_web.request_lines import migrate
        migrate(conn)

    @staticmethod
    def _add_offer_actions(conn: sqlite3.Connection) -> None:
        from stock_sync_web.offer_actions import migrate
        migrate(conn)

    @staticmethod
    def _add_offer_close_won(conn: sqlite3.Connection) -> None:
        from stock_sync_web.offer_actions import migrate_close_won
        migrate_close_won(conn)

    def initialize(self) -> None:
        super().initialize()
        conn = self.connect()
        try:
            conn.executescript(WEB_SCHEMA)
            conn.execute("BEGIN IMMEDIATE")
            try:
                self._run_web_migrations(conn)
                self._verify_web_database_integrity(conn)
            except Exception:
                conn.rollback()
                raise
            else:
                conn.commit()
        finally:
            conn.close()

    def _run_web_migrations(self, conn: sqlite3.Connection) -> None:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS web_schema_migrations (
                version TEXT PRIMARY KEY,
                applied_at TEXT NOT NULL
            )
            """
        )
        completed = {
            str(row["version"])
            for row in conn.execute("SELECT version FROM web_schema_migrations").fetchall()
        }
        for version, method_name in self.WEB_MIGRATIONS:
            method = getattr(self, method_name)
            if version in completed and self._migration_target_is_present(conn, version):
                continue
            method(conn)
            conn.execute(
                "INSERT OR IGNORE INTO web_schema_migrations(version, applied_at) VALUES (?, ?)",
                (version, utc_now()),
            )

    @staticmethod
    def _add_bank_company_sales(conn: sqlite3.Connection) -> None:
        from stock_sync_web.bank_schema import migrate_company_sales
        migrate_company_sales(conn)

    @staticmethod
    def _add_bank_statements(conn: sqlite3.Connection) -> None:
        from stock_sync_web.bank_schema import migrate
        migrate(conn)

    @staticmethod
    def _add_deepseek_usage(conn):
        from stock_sync_web.deepseek_usage import migrate
        migrate(conn)

    @staticmethod
    def _add_shortcut_devices(conn: sqlite3.Connection) -> None:
        conn.execute("""CREATE TABLE IF NOT EXISTS app_shortcut_devices (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id),
            label TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL,
            last_used_at TEXT, idle_expires_at TEXT NOT NULL, absolute_expires_at TEXT NOT NULL,
            revoked_at TEXT, intake_window INTEGER NOT NULL DEFAULT 0, intake_count INTEGER NOT NULL DEFAULT 0,
            resolve_window INTEGER NOT NULL DEFAULT 0, resolve_count INTEGER NOT NULL DEFAULT 0,
            intake_times TEXT NOT NULL DEFAULT '[]', resolve_times TEXT NOT NULL DEFAULT '[]')""")
        conn.execute("CREATE INDEX IF NOT EXISTS shortcut_devices_user ON app_shortcut_devices(user_id)")

    @staticmethod
    def _add_client_documents(conn: sqlite3.Connection) -> None:
        from stock_sync_web.assistant_repository import migrate
        migrate(conn)

    @staticmethod
    def _add_manager_cabinet(conn: sqlite3.Connection) -> None:
        from stock_sync_web.manager_repository import migrate
        migrate(conn)

    @staticmethod
    def _add_manager_invoice_details(conn: sqlite3.Connection) -> None:
        columns = {
            str(row["name"])
            for row in conn.execute("PRAGMA table_info(manager_sales)").fetchall()
        }
        if "invoice_number" not in columns:
            conn.execute("ALTER TABLE manager_sales ADD COLUMN invoice_number TEXT")
        if "invoice_date" not in columns:
            conn.execute("ALTER TABLE manager_sales ADD COLUMN invoice_date TEXT")

    @staticmethod
    def _migration_target_is_present(conn: sqlite3.Connection, version: str) -> bool:
        if version == "2026-12-11-offer-close-won-v1":
            from stock_sync_web.offer_actions import close_won_present
            return close_won_present(conn)
        if version == "2026-12-08-incoming-mail-reply-v1":
            from stock_sync_web.incoming_mail_reply import migration_present
            return migration_present(conn)
        if version == "2026-12-08-incoming-mail-activation-v1":
            from stock_sync_web.incoming_mail_store import activation_migration_present
            return activation_migration_present(conn)
        if version == "2026-12-08-incoming-mail-draft-workflow-v1":
            from stock_sync_web.incoming_mail_store import draft_workflow_migration_present
            return draft_workflow_migration_present(conn)
        if version == "2026-12-08-incoming-mail-pilot-v1":
            from stock_sync_web.incoming_mail_store import migration_present
            return migration_present(conn)
        if version == "2026-12-07-personal-mail-v1":
            tables = {"mail_accounts", "mail_domain_profiles"}
            return tables <= {row["name"] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if version == "2026-12-04-request-notice-kinds-v1":
            from stock_sync_web.request_notifications import notice_kinds_present
            return notice_kinds_present(conn)
        if version == "2026-12-03-request-telegram-v1":
            from stock_sync_web.request_notifications import migration_present
            return migration_present(conn)
        if version == "2026-12-03-request-deals-v1":
            return conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='request_deals'"
            ).fetchone() is not None
        if version == "2026-12-03-request-supply-v1":
            tables = {"request_supply", "request_messages", "request_attachments", "request_reads", "request_notification_events"}
            return tables <= {row["name"] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if version == "2026-12-05-request-offers-v1":
            from stock_sync_web.request_lines import migration_present as request_offers_present
            return request_offers_present(conn)
        if version == "2026-12-06-offer-actions-v1":
            from stock_sync_web.offer_actions import migration_present as offer_actions_present
            return offer_actions_present(conn)
        if version == "2026-12-05-request-number-v1":
            from stock_sync_web.request_board import numbers_migration_present
            return numbers_migration_present(conn)
        if version == "2026-12-03-request-board-v1":
            tables = {"request_stages", "customer_requests", "request_events"}
            return tables <= {row["name"] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if version == "2026-12-02-crm-phone-statuses-v1":
            return conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='crm_client_phone_statuses'"
            ).fetchone() is not None
        if version == "2026-12-02-crm-pipeline-v1":
            tables = {"crm_deals", "crm_call_results", "crm_deal_activity"}
            return tables <= {row["name"] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if version == "2026-12-02-crm-allocation-v1":
            tables = {"crm_client_allocations", "crm_allocation_commits"}
            existing = {row["name"] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            return tables <= existing and "region" in {row["name"] for row in conn.execute("PRAGMA table_info(crm_clients)")}
        if version == "2026-11-07-bank-company-sales-v1":
            from stock_sync_web.bank_schema import company_migration_present
            return company_migration_present(conn)
        if version == "2026-11-07-bank-statements-v1":
            from stock_sync_web.bank_schema import migration_present
            return migration_present(conn)
        if version == "2026-11-01-deepseek-usage-v1":
            from stock_sync_web.deepseek_usage import migration_present
            return migration_present(conn)
        if version == "2026-11-01-shortcut-devices-v1":
            return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_shortcut_devices'").fetchone() is not None
        if version == "2026-10-30-client-documents-v1":
            from stock_sync_web.assistant_repository import migration_present
            return migration_present(conn)
        if version == "2026-10-26-manager-cabinet-v1":
            from stock_sync_web.manager_repository import migration_present
            return migration_present(conn)
        if version == "2026-10-27-manager-invoice-details-v1":
            columns = {
                str(row["name"])
                for row in conn.execute("PRAGMA table_info(manager_sales)").fetchall()
            }
            return {"invoice_number", "invoice_date"}.issubset(columns)
        if version == "2026-09-08-crm-contact-position-v1":
            columns = {
                str(row["name"])
                for row in conn.execute("PRAGMA table_info(crm_contacts)").fetchall()
            }
            return "position" in columns
        if version == "2026-09-08-retire-crm-outbox-v1":
            return conn.execute("SELECT 1 FROM crm_sync_jobs WHERE status IN ('pending', 'running') LIMIT 1").fetchone() is None
        if version == "2026-09-08-call-history-and-client-note-v1":
            has_note_table = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'crm_client_notes'"
            ).fetchone() is not None
            has_legacy_event = conn.execute(
                "SELECT 1 FROM crm_events WHERE kind IN ('email', 'meeting', 'comment') LIMIT 1"
            ).fetchone() is not None
            return has_note_table and not has_legacy_event
        if version != "2026-09-08-web-schema-v1":
            return False
        columns = {
            str(row["name"])
            for row in conn.execute("PRAGMA table_info(app_sessions)").fetchall()
        }
        if "token" in columns or not {"token_hash", "absolute_expires_at"}.issubset(columns):
            return False
        for row in conn.execute("SELECT due_at FROM crm_reminders").fetchall():
            if _migrate_legacy_moscow_timestamp(row["due_at"]):
                return False
        for row in conn.execute("SELECT old_due_at, new_due_at FROM crm_reminder_history").fetchall():
            if (
                _migrate_legacy_moscow_timestamp(row["old_due_at"])
                or _migrate_legacy_moscow_timestamp(row["new_due_at"])
            ):
                return False
        crm_rows = conn.execute(
            """
            SELECT id, name, legal_type, document_name, full_name, inn, kpp,
                   bank_name_or_bik, bank_name, bank_bik,
                   signer_position, signer_name, signer_basis
            FROM crm_clients
            """
        ).fetchall()
        for row in crm_rows:
            record = dict(row)
            expected = _inferred_crm_client_fields(record)
            actual = tuple(str(record.get(column) or "").strip() for column in (
                "legal_type", "bank_name_or_bik", "bank_name", "bank_bik",
                "signer_position", "signer_name", "signer_basis",
            ))
            if actual != expected:
                return False
        return True

    @staticmethod
    def _add_crm_contact_position(conn: sqlite3.Connection) -> None:
        columns = {
            str(row["name"])
            for row in conn.execute("PRAGMA table_info(crm_contacts)").fetchall()
        }
        if "position" not in columns:
            conn.execute("ALTER TABLE crm_contacts ADD COLUMN position TEXT")

    @staticmethod
    def _retire_crm_outbox(conn: sqlite3.Connection) -> None:
        message = "CRM не отправляет клиентов или изменения в 1С; создание выполняется в разделе «Клиенты»."
        conn.execute(
            "UPDATE crm_sync_jobs SET status = 'blocked_capability', claimed_at = NULL, updated_at = ? WHERE status IN ('pending', 'running')",
            (utc_now(),),
        )
        conn.execute(
            "UPDATE crm_clients SET sync_status = 'blocked_capability', sync_error = ?, updated_at = ? WHERE sync_status IN ('pending', 'blocked_capability')",
            (message, utc_now()),
        )

    @staticmethod
    def _migrate_call_history_and_client_note(conn: sqlite3.Connection) -> None:
        conn.execute("DELETE FROM crm_events WHERE kind IN ('email', 'meeting', 'comment')")

    @staticmethod
    def _verify_web_database_integrity(conn: sqlite3.Connection) -> None:
        foreign_key_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
        if foreign_key_errors:
            raise RuntimeError("SQLite foreign_key_check failed during web database initialization.")
        integrity_rows = conn.execute("PRAGMA integrity_check").fetchall()
        integrity_values = [str(row[0]) for row in integrity_rows]
        if integrity_values != ["ok"]:
            raise RuntimeError("SQLite integrity_check failed during web database initialization.")

    def _apply_web_schema_v1(self, conn: sqlite3.Connection) -> None:
        self._migrate_legacy_reminder_timestamps(conn)
        order_columns = {row["name"] for row in conn.execute("PRAGMA table_info(orders)").fetchall()}
        if "created_by_user_id" not in order_columns:
            conn.execute("ALTER TABLE orders ADD COLUMN created_by_user_id INTEGER")

        user_columns = {row["name"] for row in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "app_password" not in user_columns:
            conn.execute("ALTER TABLE users ADD COLUMN app_password TEXT")
        if "app_password_encrypted" not in user_columns:
            conn.execute("ALTER TABLE users ADD COLUMN app_password_encrypted TEXT")
        if "full_name" not in user_columns:
            conn.execute("ALTER TABLE users ADD COLUMN full_name TEXT")
        if "onec_username" not in user_columns:
            conn.execute("ALTER TABLE users ADD COLUMN onec_username TEXT")
        if "onec_password" not in user_columns:
            conn.execute("ALTER TABLE users ADD COLUMN onec_password TEXT")
        if "is_active" not in user_columns:
            conn.execute("ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1")

        session_columns = {row["name"] for row in conn.execute("PRAGMA table_info(app_sessions)").fetchall()}
        if "token" in session_columns:
            # Plaintext bearer tokens cannot be safely migrated: remove both the
            # rows and the legacy column before creating the hashed-token table.
            conn.execute("ALTER TABLE app_sessions RENAME TO app_sessions_legacy")
            conn.execute(
                """
                CREATE TABLE app_sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    token_hash TEXT NOT NULL UNIQUE,
                    created_at TEXT NOT NULL,
                    last_seen_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    absolute_expires_at TEXT NOT NULL,
                    FOREIGN KEY(user_id) REFERENCES users(id)
                )
                """
            )
            conn.execute("DROP TABLE app_sessions_legacy")
            session_columns = {"id", "user_id", "token_hash", "created_at", "last_seen_at", "expires_at", "absolute_expires_at"}
        if "absolute_expires_at" not in session_columns:
            conn.execute("ALTER TABLE app_sessions ADD COLUMN absolute_expires_at TEXT")
            now = datetime.fromisoformat(utc_now())
            rows = conn.execute("SELECT id, created_at FROM app_sessions").fetchall()
            for row in rows:
                try:
                    absolute_expires_at = datetime.fromisoformat(str(row["created_at"])) + timedelta(days=365)
                except ValueError:
                    conn.execute("DELETE FROM app_sessions WHERE id = ?", (row["id"],))
                    continue
                conn.execute(
                    "UPDATE app_sessions SET absolute_expires_at = ? WHERE id = ?",
                    (absolute_expires_at.isoformat(timespec="seconds"), row["id"]),
                )
            conn.execute(
                "DELETE FROM app_sessions WHERE absolute_expires_at <= ?",
                (now.isoformat(timespec="seconds"),),
            )

        legacy_credentials = conn.execute(
            "SELECT id, onec_password FROM users WHERE COALESCE(onec_password, '') != ''"
        ).fetchall()
        for credential in legacy_credentials:
            stored_password = str(credential["onec_password"])
            if not stored_password.startswith(("dpapi:", "fernet:")):
                conn.execute(
                    "UPDATE users SET onec_password = ? WHERE id = ?",
                    (_protect_onec_password(stored_password), int(credential["id"])),
                )
        conn.execute("UPDATE users SET app_password = NULL WHERE app_password IS NOT NULL")

        client_columns = {row["name"] for row in conn.execute("PRAGMA table_info(crm_clients)").fetchall()}
        client_migrations = {
            "legal_type": "ALTER TABLE crm_clients ADD COLUMN legal_type TEXT NOT NULL DEFAULT 'legal_entity'",
            "document_name": "ALTER TABLE crm_clients ADD COLUMN document_name TEXT",
            "full_name": "ALTER TABLE crm_clients ADD COLUMN full_name TEXT",
            "inn": "ALTER TABLE crm_clients ADD COLUMN inn TEXT",
            "kpp": "ALTER TABLE crm_clients ADD COLUMN kpp TEXT",
            "is_buyer": "ALTER TABLE crm_clients ADD COLUMN is_buyer INTEGER NOT NULL DEFAULT 1",
            "is_supplier": "ALTER TABLE crm_clients ADD COLUMN is_supplier INTEGER NOT NULL DEFAULT 0",
            "is_inactive": "ALTER TABLE crm_clients ADD COLUMN is_inactive INTEGER NOT NULL DEFAULT 0",
            "bank_name_or_bik": "ALTER TABLE crm_clients ADD COLUMN bank_name_or_bik TEXT",
            "bank_name": "ALTER TABLE crm_clients ADD COLUMN bank_name TEXT",
            "bank_bik": "ALTER TABLE crm_clients ADD COLUMN bank_bik TEXT",
            "bank_account": "ALTER TABLE crm_clients ADD COLUMN bank_account TEXT",
            "correspondent_account": "ALTER TABLE crm_clients ADD COLUMN correspondent_account TEXT",
            "email_note": "ALTER TABLE crm_clients ADD COLUMN email_note TEXT",
            "phone_note": "ALTER TABLE crm_clients ADD COLUMN phone_note TEXT",
            "telegram": "ALTER TABLE crm_clients ADD COLUMN telegram TEXT NOT NULL DEFAULT ''",
            "max_link": "ALTER TABLE crm_clients ADD COLUMN max_link TEXT NOT NULL DEFAULT ''",
            "city": "ALTER TABLE crm_clients ADD COLUMN city TEXT",
            "website": "ALTER TABLE crm_clients ADD COLUMN website TEXT",
            "legal_address": "ALTER TABLE crm_clients ADD COLUMN legal_address TEXT",
            "actual_address": "ALTER TABLE crm_clients ADD COLUMN actual_address TEXT",
            "ogrn": "ALTER TABLE crm_clients ADD COLUMN ogrn TEXT",
            "signer_position": "ALTER TABLE crm_clients ADD COLUMN signer_position TEXT",
            "signer_name": "ALTER TABLE crm_clients ADD COLUMN signer_name TEXT",
            "signer_basis": "ALTER TABLE crm_clients ADD COLUMN signer_basis TEXT",
            "sync_status": "ALTER TABLE crm_clients ADD COLUMN sync_status TEXT NOT NULL DEFAULT 'local'",
            "sync_error": "ALTER TABLE crm_clients ADD COLUMN sync_error TEXT",
            "onec_synced_at": "ALTER TABLE crm_clients ADD COLUMN onec_synced_at TEXT",
            "crm_owner_user_id": "ALTER TABLE crm_clients ADD COLUMN crm_owner_user_id INTEGER",
            "crm_archived_at": "ALTER TABLE crm_clients ADD COLUMN crm_archived_at TEXT",
            "crm_archived_by_user_id": "ALTER TABLE crm_clients ADD COLUMN crm_archived_by_user_id INTEGER",
            "crm_archive_reason": "ALTER TABLE crm_clients ADD COLUMN crm_archive_reason TEXT",
        }
        for column_name, ddl in client_migrations.items():
            if column_name not in client_columns:
                conn.execute(ddl)

        conn.execute(
            """
            UPDATE crm_clients
            SET legal_type = 'legal_entity'
            WHERE COALESCE(legal_type, '') = ''
            """
        )
        conn.execute(
            """
            UPDATE crm_clients
            SET document_name = name
            WHERE COALESCE(document_name, '') = ''
            """
        )
        conn.execute(
            """
            UPDATE crm_clients
            SET full_name = name
            WHERE COALESCE(full_name, '') = ''
            """
        )
        conn.execute(
            """
            UPDATE crm_clients
            SET sync_status = CASE
                WHEN linked_counterparty_id IS NOT NULL THEN 'synced'
                ELSE 'local'
            END
            WHERE COALESCE(sync_status, '') = ''
            """
        )
        for text_column in (
            "bank_name",
            "bank_bik",
            "correspondent_account",
            "ogrn",
            "signer_position",
            "signer_name",
            "signer_basis",
        ):
            conn.execute(f"UPDATE crm_clients SET {text_column} = '' WHERE {text_column} IS NULL")

        self._backfill_crm_client_inferred_fields(conn)

        job_columns = {row["name"] for row in conn.execute("PRAGMA table_info(crm_sync_jobs)").fetchall()}
        if "idempotency_key" not in job_columns:
            conn.execute("ALTER TABLE crm_sync_jobs ADD COLUMN idempotency_key TEXT")
        conn.execute("UPDATE crm_sync_jobs SET idempotency_key = 'crm-sync-' || id WHERE idempotency_key IS NULL")

        contact_columns = {row["name"] for row in conn.execute("PRAGMA table_info(crm_contacts)").fetchall()}
        if "position" not in contact_columns:
            conn.execute("ALTER TABLE crm_contacts ADD COLUMN position TEXT")

        # Existing accounts get their immutable personal workspace during the
        # idempotent migration; new accounts are handled by create_user().
        now = utc_now()
        conn.execute(
            """INSERT INTO crm_tabs(owner_user_id, name, system_kind, sort_order, created_at, updated_at)
               SELECT u.id, 'В работе', 'work', 0, ?, ? FROM users u
               WHERE NOT EXISTS (SELECT 1 FROM crm_tabs t WHERE t.owner_user_id = u.id AND t.system_kind = 'work')""",
            (now, now),
        )
        conn.execute(
            """UPDATE crm_assignments
               SET tab_id = (SELECT id FROM crm_tabs t WHERE t.owner_user_id = crm_assignments.owner_user_id AND t.system_kind = 'work')
               WHERE tab_id IS NULL"""
        )

        conn.execute("CREATE INDEX IF NOT EXISTS idx_crm_clients_name ON crm_clients(name)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_crm_clients_inn ON crm_clients(inn)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_crm_clients_sync_status ON crm_clients(sync_status)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_crm_clients_owner ON crm_clients(crm_owner_user_id)")
        duplicate_link = conn.execute("SELECT 1 FROM crm_clients WHERE linked_counterparty_id IS NOT NULL GROUP BY linked_counterparty_id HAVING COUNT(*) > 1 LIMIT 1").fetchone()
        if not duplicate_link:
            conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_clients_linked_counterparty_unique ON crm_clients(linked_counterparty_id) WHERE linked_counterparty_id IS NOT NULL")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_crm_assignments_owner_tab ON crm_assignments(owner_user_id, tab_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_crm_contacts_owner_client ON crm_contacts(owner_user_id, crm_client_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_crm_events_owner_client ON crm_events(owner_user_id, crm_client_id, created_at)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_crm_client_notes_owner_client ON crm_client_notes(owner_user_id, crm_client_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_crm_reminders_owner_status_due ON crm_reminders(owner_user_id, status, due_at)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_crm_reminder_history_reminder ON crm_reminder_history(crm_reminder_id, id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_crm_sync_jobs_status_available ON crm_sync_jobs(status, available_at)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_crm_sync_conflicts_client_status ON crm_sync_conflicts(crm_client_id, status)")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_sync_conflicts_open_unique ON crm_sync_conflicts(crm_client_id, field_name) WHERE status = 'open'")
        conn.executescript(
            """
            CREATE TRIGGER IF NOT EXISTS trg_crm_assignment_tab_owner_insert
            BEFORE INSERT ON crm_assignments
            FOR EACH ROW WHEN NEW.tab_id IS NULL OR NOT EXISTS (
                SELECT 1 FROM crm_tabs WHERE id = NEW.tab_id AND owner_user_id = NEW.owner_user_id
            ) BEGIN SELECT RAISE(ABORT, 'CRM assignment tab must belong to owner'); END;
            CREATE TRIGGER IF NOT EXISTS trg_crm_assignment_tab_owner_update
            BEFORE UPDATE OF tab_id, owner_user_id ON crm_assignments
            FOR EACH ROW WHEN NEW.tab_id IS NULL OR NOT EXISTS (
                SELECT 1 FROM crm_tabs WHERE id = NEW.tab_id AND owner_user_id = NEW.owner_user_id
            ) BEGIN SELECT RAISE(ABORT, 'CRM assignment tab must belong to owner'); END;
            CREATE TRIGGER IF NOT EXISTS trg_crm_preference_tab_owner_insert
            BEFORE INSERT ON crm_row_preferences
            FOR EACH ROW WHEN NOT EXISTS (
                SELECT 1 FROM crm_tabs WHERE id = NEW.tab_id AND owner_user_id = NEW.owner_user_id
            ) BEGIN SELECT RAISE(ABORT, 'CRM preference tab must belong to owner'); END;
            CREATE TRIGGER IF NOT EXISTS trg_crm_preference_tab_owner_update
            BEFORE UPDATE OF tab_id, owner_user_id ON crm_row_preferences
            FOR EACH ROW WHEN NOT EXISTS (
                SELECT 1 FROM crm_tabs WHERE id = NEW.tab_id AND owner_user_id = NEW.owner_user_id
            ) BEGIN SELECT RAISE(ABORT, 'CRM preference tab must belong to owner'); END;
            """
        )
        conn.execute("CREATE INDEX IF NOT EXISTS idx_commercial_offers_created ON commercial_offers(created_at)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_commercial_offers_owner ON commercial_offers(created_by_user_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_commercial_offer_lines_offer ON commercial_offer_lines(offer_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_documents_created ON documents(created_at)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_documents_owner ON documents(created_by_user_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_documents_client ON documents(client_source, counterparty_id, crm_client_id)")

    @staticmethod
    def _migrate_legacy_reminder_timestamps(conn: sqlite3.Connection) -> None:
        reminder_rows = conn.execute("SELECT id, due_at FROM crm_reminders").fetchall()
        for row in reminder_rows:
            migrated = _migrate_legacy_moscow_timestamp(row["due_at"])
            if migrated:
                conn.execute("UPDATE crm_reminders SET due_at = ? WHERE id = ?", (migrated, row["id"]))
        history_rows = conn.execute("SELECT id, old_due_at, new_due_at FROM crm_reminder_history").fetchall()
        for row in history_rows:
            old_due_at = _migrate_legacy_moscow_timestamp(row["old_due_at"]) or row["old_due_at"]
            new_due_at = _migrate_legacy_moscow_timestamp(row["new_due_at"]) or row["new_due_at"]
            if old_due_at != row["old_due_at"] or new_due_at != row["new_due_at"]:
                conn.execute(
                    "UPDATE crm_reminder_history SET old_due_at = ?, new_due_at = ? WHERE id = ?",
                    (old_due_at, new_due_at, row["id"]),
                )

    def _backfill_crm_client_inferred_fields(self, conn: sqlite3.Connection) -> None:
        rows = conn.execute(
            """
            SELECT id, name, legal_type, document_name, full_name, inn, kpp,
                   bank_name_or_bik, bank_name, bank_bik,
                   signer_position, signer_name, signer_basis
            FROM crm_clients
            """
        ).fetchall()
        for row in rows:
            record = dict(row)
            (
                legal_type,
                bank_name_or_bik,
                bank_name,
                bank_bik,
                signer_position,
                signer_name,
                signer_basis,
            ) = _inferred_crm_client_fields(record)

            conn.execute(
                """
                UPDATE crm_clients
                SET legal_type = ?,
                    bank_name_or_bik = ?,
                    bank_name = ?,
                    bank_bik = ?,
                    signer_position = ?,
                    signer_name = ?,
                    signer_basis = ?
                WHERE id = ?
                """,
                (
                    legal_type,
                    bank_name_or_bik,
                    bank_name,
                    bank_bik,
                    signer_position,
                    signer_name,
                    signer_basis,
                    int(row["id"]),
                ),
            )

    @staticmethod
    def _normalize_role(role: str | None) -> str:
        normalized = str(role or "").strip().lower()
        if normalized == "manager":
            return "user"
        if normalized in {"admin", "user", "observer", "supplier"}:
            return normalized
        raise ValueError("Неизвестная роль пользователя.")

    @classmethod
    def _normalize_user_row(cls, row: dict[str, Any] | None) -> dict[str, Any] | None:
        if row is None:
            return None
        normalized = dict(row)
        normalized["role"] = cls._normalize_role(normalized.get("role"))
        normalized["has_recoverable_app_password"] = bool(normalized.get("has_recoverable_app_password"))
        return normalized

    @staticmethod
    def _hash_password(password: str, *, iterations: int = 200_000) -> str:
        salt = secrets.token_hex(16)
        digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), iterations)
        return f"pbkdf2_sha256${iterations}${salt}${digest.hex()}"

    @staticmethod
    def _verify_password(password: str, stored_hash: str) -> bool:
        try:
            algorithm, iterations_text, salt, expected_hash = stored_hash.split("$", 3)
            if algorithm != "pbkdf2_sha256":
                return False
            iterations = int(iterations_text)
        except ValueError:
            return False
        digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), iterations)
        return hmac.compare_digest(digest.hex(), expected_hash)

    @staticmethod
    def _hash_session_token(token: str) -> str:
        return hashlib.sha256(token.encode("utf-8")).hexdigest()

    def user_count(self) -> int:
        with self.connect() as conn:
            row = conn.execute("SELECT COUNT(*) AS total FROM users").fetchone()
        return int(row["total"] if row else 0)

    def ensure_default_admin(self, *, username: str = "admin", password: str | None = None) -> bool:
        if self.user_count() > 0:
            return False
        password = password or os.environ.get("SM_TECHNO_INITIAL_ADMIN_PASSWORD", "")
        if len(password) < 8:
            raise RuntimeError(
                "Для первого запуска задайте SM_TECHNO_INITIAL_ADMIN_PASSWORD (минимум 8 символов)."
            )
        self.create_user(username=username, password=password, role="admin", full_name="Administrator")
        return True

    def create_user(
        self,
        *,
        username: str,
        password: str,
        role: str = "user",
        full_name: str = "",
        onec_username: str = "",
        onec_password: str = "",
        is_active: bool = True,
        set_company_access: Callable[[sqlite3.Connection, int], None] | None = None,
    ) -> int:
        normalized_username = username.strip().lower()
        if not normalized_username:
            raise ValueError("Логин пользователя не может быть пустым.")
        if len(password) < 6:
            raise ValueError("Пароль должен содержать минимум 6 символов.")
        normalized_role = self._normalize_role(role)

        now = utc_now()
        password_hash = self._hash_password(password)
        with self.transaction() as conn:
            existing = conn.execute("SELECT id FROM users WHERE username = ?", (normalized_username,)).fetchone()
            if existing:
                raise ValueError(f"Пользователь '{normalized_username}' уже существует.")
            cursor = conn.execute(
                """
                INSERT INTO users(username, password_hash, app_password, app_password_encrypted, role, full_name, onec_username, onec_password, is_active, created_at, updated_at)
                VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    normalized_username,
                    password_hash,
                    None,
                    _protect_onec_password(password),
                    normalized_role,
                    full_name.strip() or None,
                    (onec_username.strip() or None) if normalized_role != "supplier" else None,
                    _protect_onec_password(onec_password) if onec_password and normalized_role != "supplier" else None,
                    1 if is_active else 0,
                    now,
                    now,
                ),
            )
            conn.execute(
                """INSERT INTO crm_tabs(owner_user_id, name, system_kind, sort_order, created_at, updated_at)
                   VALUES (?, 'В работе', 'work', 0, ?, ?)""",
                (int(cursor.lastrowid), now, now),
            )
            user_id = int(cursor.lastrowid)
            if set_company_access is not None:
                set_company_access(conn, user_id)
        return user_id

    def update_user_profile(
        self,
        user_id: int,
        *,
        full_name: str,
        onec_username: str,
        onec_password: str | None,
    ) -> None:
        with self.transaction() as conn:
            conn.execute(
                """
                UPDATE users
                SET full_name = ?,
                    onec_username = ?,
                    onec_password = COALESCE(?, onec_password),
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    full_name.strip() or None,
                    onec_username.strip() or None,
                    _protect_onec_password(onec_password) if onec_password else None,
                    utc_now(),
                    user_id,
                ),
            )

    @staticmethod
    def _revoke_memberships_on_restricted_role_transition(conn, user_id, old_role, new_role):
        if old_role == new_role or not {"observer", "supplier"}.intersection({old_role, new_role}):
            return
        if conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='platform_company_memberships'"
        ).fetchone():
            conn.execute(
                "UPDATE platform_company_memberships SET role='revoked' WHERE user_id=?",
                (user_id,),
            )

    def update_user_account(self, user_id: int, *, role: str, is_active: bool) -> None:
        normalized_role = self._normalize_role(role)
        with self.transaction() as conn:
            old = conn.execute("SELECT role FROM users WHERE id = ?", (user_id,)).fetchone()
            if old:
                self._revoke_memberships_on_restricted_role_transition(conn, user_id, old["role"], normalized_role)
            if not is_active or (old and old["role"] != normalized_role):
                conn.execute("UPDATE app_shortcut_devices SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?", (utc_now(), user_id))
            conn.execute(
                """
                UPDATE users
                SET role = ?,
                    is_active = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (normalized_role, 1 if is_active else 0, utc_now(), user_id),
            )
            if not is_active:
                conn.execute("DELETE FROM app_sessions WHERE user_id = ?", (user_id,))

    def update_user(
        self,
        user_id: int,
        *,
        role: str | None,
        is_active: bool | None,
        full_name: str | None = None,
        onec_username: str | None = None,
        onec_password: str | None = None,
        new_password: str | None = None,
        set_company_access: Callable[[sqlite3.Connection, int], None] | None = None,
    ) -> None:
        """Update an account and its session policy in one transaction."""
        password_change = bool(new_password and new_password.strip())
        if password_change and len(new_password or "") < 6:
            raise ValueError("Пароль должен содержать минимум 6 символов.")

        password_hash = self._hash_password(new_password or "") if password_change else None
        protected_app_password = _protect_onec_password(new_password or "") if password_change else None
        protected_onec_password = _protect_onec_password(onec_password) if onec_password else None
        now = utc_now()

        with self.transaction() as conn:
            # Serialize the guard and update as one write transaction.  Without
            # an eager lock, two admins can both observe a count of two and
            # concurrently demote themselves, leaving no active administrator.
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute(
                "SELECT role, is_active FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if existing is None:
                raise ValueError("Пользователь не найден.")

            normalized_role = self._normalize_role(existing["role"] if role is None else role)
            if is_active is None:
                is_active = bool(existing["is_active"])
            if (
                str(existing["role"] or "") == "admin"
                and bool(existing["is_active"])
                and (normalized_role != "admin" or not is_active)
            ):
                active_admins = conn.execute(
                    "SELECT COUNT(*) AS total FROM users WHERE role = 'admin' AND is_active = 1"
                ).fetchone()
                if int(active_admins["total"] if active_admins else 0) <= 1:
                    raise ValueError("Нельзя отключить или разжаловать последнего администратора.")

            if set_company_access is not None:
                set_company_access(conn, user_id)

            conn.execute(
                """
                UPDATE users
                SET role = ?,
                    is_active = ?,
                    full_name = CASE WHEN ? THEN ? ELSE full_name END,
                    onec_username = CASE WHEN ? THEN ? ELSE onec_username END,
                    onec_password = COALESCE(?, onec_password),
                    password_hash = COALESCE(?, password_hash),
                    app_password_encrypted = COALESCE(?, app_password_encrypted),
                    app_password = CASE WHEN ? THEN NULL ELSE app_password END,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    normalized_role,
                    1 if is_active else 0,
                    full_name is not None,
                    full_name.strip() or None if full_name is not None else None,
                    onec_username is not None,
                    onec_username.strip() or None if onec_username is not None else None,
                    protected_onec_password,
                    password_hash,
                    protected_app_password,
                    password_change,
                    now,
                    user_id,
                ),
            )

            if normalized_role == "supplier":
                conn.execute("UPDATE users SET onec_username=NULL, onec_password=NULL WHERE id=?", (user_id,))
            self._revoke_memberships_on_restricted_role_transition(conn, user_id, existing["role"], normalized_role)
            if password_change or not is_active or existing["role"] != normalized_role:
                conn.execute("UPDATE app_shortcut_devices SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?", (now, user_id))
            if password_change or not is_active:
                conn.execute("DELETE FROM app_sessions WHERE user_id = ?", (user_id,))

    def reset_user_password(self, user_id: int, new_password: str) -> None:
        if len(new_password) < 6:
            raise ValueError("Пароль должен содержать минимум 6 символов.")
        with self.transaction() as conn:
            conn.execute(
                """
                UPDATE users
                SET password_hash = ?,
                    app_password = ?,
                    app_password_encrypted = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (self._hash_password(new_password), None, _protect_onec_password(new_password), utc_now(), user_id),
            )
            conn.execute("UPDATE app_shortcut_devices SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ?", (utc_now(), user_id))
            conn.execute("DELETE FROM app_sessions WHERE user_id = ?", (user_id,))

    def get_user_by_username(self, username: str) -> dict[str, Any] | None:
        normalized_username = username.strip().lower()
        if not normalized_username:
            return None
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT id, username, password_hash, app_password, role, full_name, onec_username, onec_password, is_active, created_at, updated_at,
                       CASE WHEN COALESCE(app_password_encrypted, '') != '' THEN 1 ELSE 0 END AS has_recoverable_app_password
                FROM users
                WHERE username = ?
                """,
                (normalized_username,),
            ).fetchone()
        return self._normalize_user_row(dict(row)) if row else None

    def get_user_by_id(self, user_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT id, username, password_hash, app_password, role, full_name, onec_username, onec_password, is_active, created_at, updated_at,
                       CASE WHEN COALESCE(app_password_encrypted, '') != '' THEN 1 ELSE 0 END AS has_recoverable_app_password
                FROM users
                WHERE id = ?
                """,
                (user_id,),
            ).fetchone()
        return self._normalize_user_row(dict(row)) if row else None

    def get_onec_password(self, user_id: int) -> str:
        with self.connect() as conn:
            row = conn.execute("SELECT onec_password FROM users WHERE id = ?", (user_id,)).fetchone()
        return _unprotect_onec_password(row["onec_password"] if row else "")

    def reveal_user_password(self, *, actor_user_id: int, user_id: int, action: str) -> dict[str, Any]:
        columns = {
            "reveal_user_app_password": "app_password_encrypted",
            "reveal_user_onec_password": "onec_password",
        }
        if action not in columns:
            raise ValueError("Неизвестное действие раскрытия пароля.")
        with self.transaction() as conn:
            conn.execute("BEGIN IMMEDIATE")
            actor = conn.execute("SELECT role, is_active FROM users WHERE id = ?", (actor_user_id,)).fetchone()
            if actor is None or actor["role"] != "admin" or not actor["is_active"]:
                raise PermissionError("Доступ разрешен только администратору.")
            row = conn.execute(f"SELECT {columns[action]} AS encrypted FROM users WHERE id = ?", (user_id,)).fetchone()
            if row is None:
                raise LookupError("Пользователь не найден.")
            if not row["encrypted"]:
                return {"available": False, "password": None}
            password = _unprotect_onec_password(row["encrypted"])
            conn.execute(
                "INSERT INTO user_secret_reveal_audit(actor_user_id, target_user_id, action, created_at) VALUES (?, ?, ?, ?)",
                (actor_user_id, user_id, action, utc_now()),
            )
        return {"available": True, "password": password}

    def authenticate(self, username: str, password: str) -> dict[str, Any] | None:
        user = self.get_user_by_username(username)
        if not user or not user.get("is_active"):
            return None
        if not self._verify_password(password, user.get("password_hash") or ""):
            return None
        user.pop("password_hash", None)
        return user

    def create_session(self, user_id: int) -> str:
        token = secrets.token_urlsafe(32)
        now = utc_now()
        now_dt = datetime.fromisoformat(now)
        absolute_expires_at = (now_dt + timedelta(days=365)).isoformat(timespec="seconds")
        expires_at = min(now_dt + timedelta(days=180), datetime.fromisoformat(absolute_expires_at)).isoformat(
            timespec="seconds"
        )
        with self.transaction() as conn:
            conn.execute(
                """
                INSERT INTO app_sessions(user_id, token_hash, created_at, last_seen_at, expires_at, absolute_expires_at)
                VALUES(?, ?, ?, ?, ?, ?)
                """,
                (user_id, self._hash_session_token(token), now, now, expires_at, absolute_expires_at),
            )
        return token

    def get_user_by_session_token(self, token: str) -> dict[str, Any] | None:
        normalized_token = token.strip()
        if not normalized_token:
            return None
        token_hash = self._hash_session_token(normalized_token)

        now = utc_now()
        now_dt = datetime.fromisoformat(now)
        with self.transaction() as conn:
            row = conn.execute(
                """
                SELECT
                    u.id,
                    u.username,
                    u.password_hash,
                    u.app_password,
                    CASE WHEN COALESCE(u.app_password_encrypted, '') != '' THEN 1 ELSE 0 END AS has_recoverable_app_password,
                    u.role,
                    u.full_name,
                    u.onec_username,
                    u.onec_password,
                    u.is_active,
                    u.created_at,
                    u.updated_at,
                    s.last_seen_at,
                    s.expires_at,
                    s.absolute_expires_at
                FROM app_sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ?
                """,
                (token_hash,),
            ).fetchone()

            if row is None:
                return None

            expires_at = datetime.fromisoformat(str(row["expires_at"]))
            absolute_expires_at = datetime.fromisoformat(str(row["absolute_expires_at"]))
            if now_dt >= expires_at or now_dt >= absolute_expires_at:
                conn.execute("DELETE FROM app_sessions WHERE token_hash = ?", (token_hash,))
                return None

            refreshed_expires_at = min(now_dt + timedelta(days=180), absolute_expires_at).isoformat(
                timespec="seconds"
            )
            conn.execute(
                """
                UPDATE app_sessions
                SET last_seen_at = ?,
                    expires_at = ?
                WHERE token_hash = ?
                """,
                (now, refreshed_expires_at, token_hash),
            )

        user = self._normalize_user_row(dict(row))
        if not user or not user.get("is_active"):
            return None
        user.pop("password_hash", None)
        return user

    def delete_session(self, token: str) -> None:
        normalized_token = token.strip()
        if not normalized_token:
            return
        with self.transaction() as conn:
            conn.execute("DELETE FROM app_sessions WHERE token_hash = ?", (self._hash_session_token(normalized_token),))

    def delete_user(self, user_id: int, *, current_user_id: int | None = None) -> None:
        with self.transaction() as conn:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute(
                "SELECT id, role, is_active FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if existing is None:
                raise ValueError("Пользователь не найден.")
            if current_user_id is not None and int(existing["id"]) == current_user_id:
                raise ValueError("Нельзя удалить свою учетную запись.")
            if str(existing["role"] or "") == "admin" and bool(existing["is_active"]):
                active_admins = conn.execute(
                    "SELECT COUNT(*) AS total FROM users WHERE role = 'admin' AND is_active = 1"
                ).fetchone()
                if int(active_admins["total"] if active_admins else 0) <= 1:
                    raise ValueError("Нельзя удалить последнего активного администратора.")

            order_columns = {row["name"] for row in conn.execute("PRAGMA table_info(orders)").fetchall()}
            if "created_by_user_id" in order_columns:
                conn.execute(
                    """
                    UPDATE orders
                    SET created_by_user_id = NULL,
                        updated_at = ?
                    WHERE created_by_user_id = ?
                    """,
                    (utc_now(), user_id),
                )

            conn.execute("DELETE FROM app_shortcut_devices WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM app_sessions WHERE user_id = ?", (user_id,))
            conn.execute("DELETE FROM users WHERE id = ?", (user_id,))

    def list_users(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT id, username, role, full_name, onec_username,
                       CASE WHEN COALESCE(onec_password, '') != '' THEN 1 ELSE 0 END AS has_onec_password,
                       CASE WHEN COALESCE(app_password_encrypted, '') != '' THEN 1 ELSE 0 END AS has_recoverable_app_password,
                       is_active, created_at, updated_at
                FROM users
                ORDER BY username COLLATE NOCASE
                """
            ).fetchall()
        return [
            normalized
            for normalized in (self._normalize_user_row(dict(row)) for row in rows)
            if normalized is not None
        ]

    @staticmethod
    def _crm_client_select() -> str:
        return """
            SELECT
                id,
                name,
                legal_type,
                document_name,
                full_name,
                inn,
                kpp,
                is_buyer,
                is_supplier,
                is_inactive,
                bank_name_or_bik,
                bank_name,
                bank_bik,
                bank_account,
                correspondent_account,
                contact_person,
                telegram,
                max_link,
                city,
                region,
                website,
                email,
                email_note,
                phone,
                phone_note,
                telegram,
                max_link,
                legal_address,
                actual_address,
                ogrn,
                signer_position,
                signer_name,
                signer_basis,
                notes,
                crm_owner_user_id,
                crm_archived_at,
                crm_archived_by_user_id,
                crm_archive_reason,
                linked_counterparty_id,
                sync_status,
                sync_error,
                onec_synced_at,
                created_at,
                updated_at
            FROM crm_clients
        """

    def list_crm_clients(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                self._crm_client_select() + " ORDER BY name COLLATE NOCASE"
            ).fetchall()
        return self._rows_to_dicts(rows)

    def get_crm_client(self, client_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                self._crm_client_select() + " WHERE id = ?",
                (client_id,),
            ).fetchone()
        return dict(row) if row else None

    def claim_next_crm_sync_job(self) -> dict[str, Any] | None:
        """Claim one due outbox job without holding a database transaction during I/O."""
        now = utc_now()
        with self.transaction() as conn:
            job = conn.execute(
                """SELECT * FROM crm_sync_jobs
                   WHERE status = 'pending' AND available_at <= ?
                   ORDER BY available_at, id LIMIT 1""",
                (now,),
            ).fetchone()
            if not job:
                return None
            claimed_update = conn.execute(
                """UPDATE crm_sync_jobs SET status = 'running', claimed_at = ?,
                   attempt_count = attempt_count + 1, updated_at = ? WHERE id = ? AND status = 'pending'""",
                (now, now, job["id"]),
            )
            if claimed_update.rowcount != 1:
                return None
            claimed = conn.execute("SELECT * FROM crm_sync_jobs WHERE id = ?", (job["id"],)).fetchone()
        return dict(claimed) if claimed else None

    def recover_stale_crm_sync_jobs(self, *, claim_timeout_seconds: int = 300) -> int:
        """Make jobs abandoned by a stopped worker eligible for a later worker."""
        now = utc_now()
        cutoff = (datetime.fromisoformat(now) - timedelta(seconds=max(1, int(claim_timeout_seconds)))).isoformat()
        with self.transaction() as conn:
            cursor = conn.execute(
                """UPDATE crm_sync_jobs
                   SET status = 'pending', claimed_at = NULL, available_at = ?, updated_at = ?
                   WHERE status = 'running' AND claimed_at IS NOT NULL AND claimed_at <= ?""",
                (now, now, cutoff),
            )
        return int(cursor.rowcount)

    def block_crm_sync_job(
        self,
        job_id: int,
        *,
        message: str,
        status: str = "blocked_capability",
    ) -> None:
        if status not in {"blocked_capability", "blocked_duplicate", "blocked_credentials", "blocked_validation"}:
            raise ValueError("Недопустимый статус задания синхронизации.")
        now = utc_now()
        with self.transaction() as conn:
            job = conn.execute("SELECT crm_client_id FROM crm_sync_jobs WHERE id = ?", (job_id,)).fetchone()
            if not job:
                raise ValueError("Задание синхронизации не найдено.")
            conn.execute(
                "UPDATE crm_sync_jobs SET status = ?, updated_at = ? WHERE id = ?",
                (status, now, job_id),
            )
            newer_pending = conn.execute(
                """SELECT id FROM crm_sync_jobs
                   WHERE crm_client_id = ? AND id != ? AND status = 'pending' LIMIT 1""",
                (job["crm_client_id"], job_id),
            ).fetchone()
            if not newer_pending:
                conn.execute(
                    """UPDATE crm_clients SET sync_status = ?, sync_error = ?,
                       updated_at = ? WHERE id = ?""",
                    (status, message, now, job["crm_client_id"]),
                )

    def retry_crm_sync_job(self, job_id: int, *, message: str, payload: dict[str, Any]) -> None:
        """Return a claimed job to the durable outbox after a transient failure."""
        now = utc_now()
        with self.transaction() as conn:
            job = conn.execute(
                "SELECT crm_client_id, attempt_count FROM crm_sync_jobs WHERE id = ?", (job_id,)
            ).fetchone()
            if not job:
                raise ValueError("Задание синхронизации не найдено.")
            delay_seconds = min(300, 2 ** min(int(job["attempt_count"]), 7))
            available_at = (datetime.fromisoformat(now) + timedelta(seconds=delay_seconds)).isoformat()
            conn.execute(
                """UPDATE crm_sync_jobs SET status = 'pending', payload = ?, available_at = ?,
                   claimed_at = NULL, updated_at = ? WHERE id = ?""",
                (json.dumps(payload, ensure_ascii=False, sort_keys=True), available_at, now, job_id),
            )
            conn.execute(
                """UPDATE crm_clients SET sync_status = 'pending', sync_error = ?, updated_at = ?
                   WHERE id = ?""",
                (message, now, job["crm_client_id"]),
            )

    def complete_crm_sync_job(self, job_id: int) -> None:
        now = utc_now()
        with self.transaction() as conn:
            cursor = conn.execute(
                """UPDATE crm_sync_jobs SET status = 'completed', claimed_at = NULL, updated_at = ?
                   WHERE id = ? AND status = 'running'""",
                (now, job_id),
            )
            if cursor.rowcount != 1:
                raise ValueError("Задание синхронизации нельзя завершить.")

    def complete_crm_create_job(self, job_id: int, *, counterparty_id: int) -> dict[str, Any]:
        """Link a completed create without overwriting newer pending local work."""
        now = utc_now()
        with self.transaction() as conn:
            job = conn.execute(
                """SELECT crm_client_id FROM crm_sync_jobs
                   WHERE id = ? AND operation = 'create' AND status = 'running'""",
                (job_id,),
            ).fetchone()
            if not job:
                raise ValueError("Задание создания в 1С нельзя завершить.")
            client_id = int(job["crm_client_id"])
            client = conn.execute(
                "SELECT is_inactive FROM crm_clients WHERE id = ?",
                (client_id,),
            ).fetchone()
            if not client:
                raise ValueError("Клиент не найден.")
            if bool(client["is_inactive"]):
                cursor = conn.execute(
                    """UPDATE crm_sync_jobs SET status = 'completed', claimed_at = NULL, updated_at = ?
                       WHERE id = ? AND status = 'running'""",
                    (now, job_id),
                )
                if cursor.rowcount != 1:
                    raise ValueError("Задание синхронизации нельзя завершить.")
                row = conn.execute(self._crm_client_select() + " WHERE id = ?", (client_id,)).fetchone()
                return dict(row)
            newer_outstanding = conn.execute(
                """SELECT 1 FROM crm_sync_jobs
                   WHERE crm_client_id = ? AND id != ? AND status IN ('pending', 'running') LIMIT 1""",
                (client_id, job_id),
            ).fetchone()
            if newer_outstanding:
                sync_status = "pending"
            else:
                snapshot_row = conn.execute(
                    "SELECT document_name, email, phone, legal_address FROM crm_clients WHERE id = ?",
                    (client_id,),
                ).fetchone()
                if not snapshot_row:
                    raise ValueError("Клиент не найден.")
                snapshot = json.dumps({
                    "document_name": snapshot_row["document_name"] or "",
                    "email": snapshot_row["email"] or "",
                    "phone": snapshot_row["phone"] or "",
                    "legal_address": snapshot_row["legal_address"] or "",
                }, ensure_ascii=False, sort_keys=True)
                conn.execute(
                    """INSERT INTO crm_sync_state(crm_client_id, version, last_synced_snapshot, updated_at)
                       VALUES (?, 1, ?, ?)
                       ON CONFLICT(crm_client_id) DO UPDATE SET last_synced_snapshot = excluded.last_synced_snapshot, updated_at = excluded.updated_at""",
                    (client_id, snapshot, now),
                )
                sync_status = "synced"
            conn.execute(
                """UPDATE crm_clients SET linked_counterparty_id = ?, sync_status = ?, sync_error = NULL,
                   onec_synced_at = ?, updated_at = ? WHERE id = ?""",
                (counterparty_id, sync_status, now, now, client_id),
            )
            cursor = conn.execute(
                """UPDATE crm_sync_jobs SET status = 'completed', claimed_at = NULL, updated_at = ?
                   WHERE id = ? AND status = 'running'""",
                (now, job_id),
            )
            if cursor.rowcount != 1:
                raise ValueError("Задание синхронизации нельзя завершить.")
            row = conn.execute(self._crm_client_select() + " WHERE id = ?", (client_id,)).fetchone()
        return dict(row)

    def get_counterparty_by_onec_key(self, onec_key: str) -> dict[str, Any] | None:
        normalized_key = onec_key.strip()
        if not normalized_key:
            return None
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT id, onec_key, name, full_name, inn, kpp
                FROM counterparties
                WHERE onec_key = ?
                """,
                (normalized_key,),
            ).fetchone()
        return dict(row) if row else None

    def get_counterparty_by_inn(self, inn: str) -> dict[str, Any] | None:
        normalized_inn = inn.strip()
        if not normalized_inn:
            return None
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT id, onec_key, name, full_name, inn, kpp
                FROM counterparties
                WHERE inn = ?
                ORDER BY id
                LIMIT 1
                """,
                (normalized_inn,),
            ).fetchone()
        return dict(row) if row else None

    def get_counterparty_by_inn_and_kpp(self, inn: str, kpp: str) -> dict[str, Any] | None:
        normalized_inn = inn.strip()
        normalized_kpp = kpp.strip()
        if not normalized_inn or not normalized_kpp:
            return None
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT id, onec_key, name, full_name, inn, kpp
                FROM counterparties
                WHERE inn = ? AND kpp = ?
                ORDER BY id
                LIMIT 1
                """,
                (normalized_inn, normalized_kpp),
            ).fetchone()
        return dict(row) if row else None

    def get_crm_client_by_inn(self, inn: str, *, exclude_client_id: int | None = None) -> dict[str, Any] | None:
        normalized_inn = inn.strip()
        if not normalized_inn:
            return None
        query = self._crm_client_select() + " WHERE inn = ?"
        params: list[Any] = [normalized_inn]
        if exclude_client_id is not None:
            query += " AND id <> ?"
            params.append(exclude_client_id)
        query += " ORDER BY id LIMIT 1"
        with self.connect() as conn:
            row = conn.execute(query, params).fetchone()
        return dict(row) if row else None

    def get_crm_client_by_inn_and_kpp(
        self,
        inn: str,
        kpp: str,
        *,
        exclude_client_id: int | None = None,
    ) -> dict[str, Any] | None:
        normalized_inn = inn.strip()
        normalized_kpp = kpp.strip()
        if not normalized_inn or not normalized_kpp:
            return None
        query = self._crm_client_select() + " WHERE inn = ? AND kpp = ?"
        params: list[Any] = [normalized_inn, normalized_kpp]
        if exclude_client_id is not None:
            query += " AND id <> ?"
            params.append(exclude_client_id)
        query += " ORDER BY id LIMIT 1"
        with self.connect() as conn:
            row = conn.execute(query, params).fetchone()
        return dict(row) if row else None

    def get_crm_client_by_counterparty_id(self, counterparty_id: int) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                self._crm_client_select() + " WHERE linked_counterparty_id = ? ORDER BY id LIMIT 1",
                (counterparty_id,),
            ).fetchone()
        return dict(row) if row else None

    def acquire_crm_pull_lease(self, owner_token: str, *, lease_seconds: int = 120) -> bool:
        """Atomically claim the shared CRM pull writer lease when it is free."""
        token = owner_token.strip()
        if not token:
            raise ValueError("Для аренды CRM-синхронизации требуется токен владельца.")
        now = datetime.utcnow()
        now_text = now.isoformat(timespec="seconds")
        expires_at = (now + timedelta(seconds=lease_seconds)).isoformat(timespec="seconds")
        with self.transaction(immediate=True) as conn:
            current = conn.execute(
                "SELECT owner_token, expires_at FROM crm_pull_leases WHERE lease_name = 'crm_counterparty_pull'"
            ).fetchone()
            if current and str(current["expires_at"] or "") > now_text and str(current["owner_token"] or "") != token:
                return False
            conn.execute(
                """
                INSERT INTO crm_pull_leases(lease_name, owner_token, expires_at, updated_at)
                VALUES ('crm_counterparty_pull', ?, ?, ?)
                ON CONFLICT(lease_name) DO UPDATE SET
                    owner_token = excluded.owner_token,
                    expires_at = excluded.expires_at,
                    updated_at = excluded.updated_at
                """,
                (token, expires_at, now_text),
            )
        return True

    def release_crm_pull_lease(self, owner_token: str) -> None:
        with self.transaction(immediate=True) as conn:
            conn.execute(
                "DELETE FROM crm_pull_leases WHERE lease_name = 'crm_counterparty_pull' AND owner_token = ?",
                (owner_token,),
            )

    @staticmethod
    def _crm_counterparty_values(record: dict[str, Any], counterparty_id: int, now: str) -> tuple[Any, ...]:
        document_name = str(record.get("document_name") or record.get("full_name") or record.get("name") or "").strip()
        full_name = str(record.get("full_name") or document_name).strip()
        legal_type = _infer_crm_legal_type(record, document_name, full_name)
        bank_name_or_bik = str(record.get("bank_name_or_bik") or "").strip()
        bank_name = str(record.get("bank_name") or "").strip()
        bank_text = bank_name or bank_name_or_bik
        bank_bik = str(record.get("bank_bik") or "").strip() or _extract_bik_from_bank_text(
            " ".join([bank_name_or_bik, bank_name])
        )
        if bank_bik:
            bank_name_or_bik = bank_bik
            bank_name = _clean_bank_name(bank_text, bank_bik)
        signer_position = str(record.get("signer_position") or "").strip()
        signer_name = str(record.get("signer_name") or "").strip()
        signer_basis = str(record.get("signer_basis") or "").strip()
        if legal_type == "individual_entrepreneur":
            if not signer_position:
                signer_position = "Индивидуальный предприниматель"
            if not signer_name:
                signer_name = document_name.removeprefix("ИП ").strip() or full_name.removeprefix("ИП ").strip()
        return (
            document_name,
            legal_type,
            document_name,
            full_name,
            record.get("inn") or None,
            record.get("kpp") if record.get("kpp") is not None else None,
            1 if record.get("is_buyer", True) else 0,
            1 if record.get("is_supplier") else 0,
            1 if record.get("is_inactive") else 0,
            bank_name_or_bik or None,
            bank_name or None,
            bank_bik or None,
            record.get("bank_account") or None,
            record.get("correspondent_account") or None,
            record.get("contact_person") or None,
            record.get("email") or None,
            record.get("email_note") or None,
            record.get("phone") or None,
            record.get("phone_note") or None,
            record.get("legal_address") or None,
            record.get("actual_address") or None,
            record.get("ogrn") or None,
            signer_position or None,
            signer_name or None,
            signer_basis or None,
            record.get("notes") or None,
            counterparty_id,
            "synced",
            None,
            now,
            now,
        )

    @staticmethod
    def _save_crm_sync_snapshot(conn: sqlite3.Connection, client_id: int, now: str) -> None:
        row = conn.execute(
            "SELECT document_name, email, phone, legal_address FROM crm_clients WHERE id = ?", (client_id,)
        ).fetchone()
        snapshot = json.dumps(
            {
                "document_name": row["document_name"] or "",
                "email": row["email"] or "",
                "phone": row["phone"] or "",
                "legal_address": row["legal_address"] or "",
            },
            ensure_ascii=False,
            sort_keys=True,
        )
        conn.execute(
            """INSERT INTO crm_sync_state(crm_client_id, version, last_synced_snapshot, updated_at)
               VALUES (?, 1, ?, ?)
               ON CONFLICT(crm_client_id) DO UPDATE SET last_synced_snapshot = excluded.last_synced_snapshot, updated_at = excluded.updated_at""",
            (client_id, snapshot, now),
        )

    def _insert_crm_client_from_counterparty(
        self, conn: sqlite3.Connection, values: tuple[Any, ...]
    ) -> int:
        cursor = conn.execute(
            """
            INSERT INTO crm_clients(
                name, legal_type, document_name, full_name, inn, kpp, is_buyer, is_supplier,
                is_inactive, bank_name_or_bik, bank_name, bank_bik, bank_account,
                correspondent_account, contact_person, email, email_note, phone, phone_note,
                legal_address, actual_address, ogrn, signer_position, signer_name, signer_basis,
                notes, linked_counterparty_id, sync_status, sync_error, onec_synced_at,
                created_at, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (*values, values[-1]),
        )
        return int(cursor.lastrowid)

    @staticmethod
    def _replace_crm_client_from_counterparty(
        conn: sqlite3.Connection, client_id: int, values: tuple[Any, ...]
    ) -> None:
        conn.execute(
            """
            UPDATE crm_clients
            SET name = ?, legal_type = ?, document_name = ?, full_name = ?, inn = ?, kpp = ?,
                is_buyer = ?, is_supplier = ?, is_inactive = ?, bank_name_or_bik = ?, bank_name = ?,
                bank_bik = ?, bank_account = ?, correspondent_account = ?, contact_person = ?,
                email = ?, email_note = ?, phone = ?, phone_note = ?, legal_address = ?,
                actual_address = ?, ogrn = ?, signer_position = ?, signer_name = ?, signer_basis = ?,
                notes = ?, linked_counterparty_id = ?, sync_status = ?, sync_error = ?,
                onec_synced_at = ?, updated_at = ?
            WHERE id = ?
            """,
            (*values, client_id),
        )

    def reconcile_crm_counterparty_pull(
        self, records: list[dict[str, Any]], *, owner_token: str | None = None
    ) -> int | None:
        """Apply one 1C counterparty snapshot as a single, batched SQLite write."""
        now = utc_now()
        keys = [str(record.get("onec_key") or "").strip() for record in records]
        active_keys = sorted({key for key in keys if key})
        with self.transaction(immediate=True) as conn:
            if owner_token is not None:
                lease = conn.execute(
                    "SELECT owner_token, expires_at FROM crm_pull_leases WHERE lease_name = 'crm_counterparty_pull'"
                ).fetchone()
                if (
                    lease is None
                    or str(lease["owner_token"] or "") != owner_token
                    or str(lease["expires_at"] or "") <= now
                ):
                    return None
            for record in records:
                conn.execute(
                    """
                    INSERT INTO counterparties(onec_key, name, full_name, inn, kpp, updated_at)
                    VALUES(?, ?, ?, ?, ?, ?)
                    ON CONFLICT(onec_key) DO UPDATE SET
                        name = excluded.name, full_name = excluded.full_name, inn = excluded.inn,
                        kpp = excluded.kpp, updated_at = excluded.updated_at
                    """,
                    (
                        record["onec_key"], record["name"], record.get("full_name"), record.get("inn"),
                        record.get("kpp"), now,
                    ),
                )
            if not active_keys:
                return len(records)
            placeholders = ", ".join("?" for _ in active_keys)
            counterparties = conn.execute(
                f"SELECT id, onec_key FROM counterparties WHERE onec_key IN ({placeholders})", active_keys
            ).fetchall()
            counterparties_by_key = {str(row["onec_key"]): int(row["id"]) for row in counterparties}
            counterparty_ids = sorted(counterparties_by_key.values())
            id_placeholders = ", ".join("?" for _ in counterparty_ids)
            cards = conn.execute(
                f"""
                SELECT c.id, c.linked_counterparty_id, c.crm_archived_at, c.document_name, c.email,
                       c.phone, c.legal_address, c.sync_status, s.version, s.last_synced_snapshot
                FROM crm_clients c
                LEFT JOIN crm_sync_state s ON s.crm_client_id = c.id
                WHERE c.linked_counterparty_id IN ({id_placeholders})
                ORDER BY c.id
                """,
                counterparty_ids,
            ).fetchall()
            cards_by_counterparty: dict[int, sqlite3.Row] = {}
            for card in cards:
                cards_by_counterparty.setdefault(int(card["linked_counterparty_id"]), card)
            for record, key in zip(records, keys):
                counterparty_id = counterparties_by_key.get(key)
                if counterparty_id is None:
                    continue
                values = self._crm_counterparty_values(record, counterparty_id, now)
                if not str(values[0] or "").strip():
                    continue
                card = cards_by_counterparty.get(counterparty_id)
                if card is None:
                    client_id = self._insert_crm_client_from_counterparty(conn, values)
                    self._save_crm_sync_snapshot(conn, client_id, now)
                elif card["crm_archived_at"] is None:
                    client_id = int(card["id"])
                    if card["version"] is None:
                        if str(card["sync_status"] or "") not in {"pending", "blocked_capability"}:
                            self._replace_crm_client_from_counterparty(conn, client_id, values)
                            self._save_crm_sync_snapshot(conn, client_id, now)
                    else:
                        self._merge_crm_client_fields_from_counterparty(conn, card, record, now)
        return len(records)

    def create_crm_client_card(self, values: dict[str, Any], *, owner_user_id: int | None = None) -> dict[str, Any]:
        with self.transaction() as conn:
            return self.create_crm_client_card_in_tx(conn, values, owner_user_id=owner_user_id)

    def create_crm_client_card_in_tx(
        self, conn: sqlite3.Connection, values: dict[str, Any], *, owner_user_id: int | None = None
    ) -> dict[str, Any]:
        document_name = str(values.get("document_name") or "").strip()
        if not document_name:
            raise ValueError("Укажите наименование для документов.")

        now = utc_now()
        cursor = conn.execute(
            """
            INSERT INTO crm_clients(
                name,
                legal_type,
                document_name,
                full_name,
                inn,
                kpp,
                is_buyer,
                is_supplier,
                is_inactive,
                bank_name_or_bik,
                bank_name,
                bank_bik,
                bank_account,
                correspondent_account,
                contact_person,
                city,
                website,
                email,
                email_note,
                phone,
                phone_note,
                legal_address,
                actual_address,
                ogrn,
                signer_position,
                signer_name,
                signer_basis,
                notes,
                crm_owner_user_id,
                sync_status,
                created_at,
                updated_at
            )
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local', ?, ?)
            """,
            (
                document_name,
                values.get("legal_type") or "legal_entity",
                document_name,
                values.get("full_name") or document_name,
                values.get("inn") or None,
                values.get("kpp") or None,
                1 if values.get("is_buyer") else 0,
                1 if values.get("is_supplier") else 0,
                1 if values.get("is_inactive") else 0,
                values.get("bank_name_or_bik") or None,
                values.get("bank_name") or None,
                values.get("bank_bik") or None,
                values.get("bank_account") or None,
                values.get("correspondent_account") or None,
                values.get("contact_person") or None,
                values.get("city") or None,
                values.get("website") or None,
                values.get("email") or None,
                values.get("email_note") or None,
                values.get("phone") or None,
                values.get("phone_note") or None,
                values.get("legal_address") or None,
                values.get("actual_address") or None,
                values.get("ogrn") or None,
                values.get("signer_position") or None,
                values.get("signer_name") or None,
                values.get("signer_basis") or None,
                values.get("notes") or None,
                owner_user_id,
                now,
                now,
            ),
        )
        row = conn.execute(
            self._crm_client_select() + " WHERE id = ?",
            (int(cursor.lastrowid),),
        ).fetchone()
        return dict(row)

    def upsert_crm_clients_from_counterparties(self, records: list[dict[str, Any]]) -> int:
        now = utc_now()
        synced_count = 0
        with self.transaction() as conn:
            for record in records:
                onec_key = str(record.get("onec_key") or "").strip()
                if not onec_key:
                    continue
                counterparty = conn.execute(
                    "SELECT id FROM counterparties WHERE onec_key = ?",
                    (onec_key,),
                ).fetchone()
                if not counterparty:
                    continue

                counterparty_id = int(counterparty["id"])
                document_name = str(record.get("document_name") or record.get("full_name") or record.get("name") or "").strip()
                if not document_name:
                    continue

                full_name = str(record.get("full_name") or document_name).strip()
                legal_type = _infer_crm_legal_type(record, document_name, full_name)
                bank_name_or_bik = str(record.get("bank_name_or_bik") or "").strip()
                bank_name = str(record.get("bank_name") or "").strip()
                bank_text = bank_name or bank_name_or_bik
                bank_bik = str(record.get("bank_bik") or "").strip() or _extract_bik_from_bank_text(
                    " ".join([bank_name_or_bik, bank_name])
                )
                if bank_bik:
                    bank_name_or_bik = bank_bik
                    bank_name = _clean_bank_name(bank_text, bank_bik)
                signer_position = str(record.get("signer_position") or "").strip()
                signer_name = str(record.get("signer_name") or "").strip()
                signer_basis = str(record.get("signer_basis") or "").strip()
                if legal_type == "individual_entrepreneur":
                    if not signer_position:
                        signer_position = "Индивидуальный предприниматель"
                    if not signer_name:
                        signer_name = document_name.removeprefix("ИП ").strip() or full_name.removeprefix("ИП ").strip()

                values = (
                    document_name,
                    legal_type,
                    document_name,
                    full_name,
                    record.get("inn") or None,
                    record.get("kpp") if record.get("kpp") is not None else None,
                    1 if record.get("is_buyer", True) else 0,
                    1 if record.get("is_supplier") else 0,
                    1 if record.get("is_inactive") else 0,
                    bank_name_or_bik or None,
                    bank_name or None,
                    bank_bik or None,
                    record.get("bank_account") or None,
                    record.get("correspondent_account") or None,
                    record.get("contact_person") or None,
                    record.get("email") or None,
                    record.get("email_note") or None,
                    record.get("phone") or None,
                    record.get("phone_note") or None,
                    record.get("legal_address") or None,
                    record.get("actual_address") or None,
                    record.get("ogrn") or None,
                    signer_position or None,
                    signer_name or None,
                    signer_basis or None,
                    record.get("notes") or None,
                    counterparty_id,
                    "synced",
                    None,
                    now,
                    now,
                )

                existing = conn.execute(
                    "SELECT id, sync_status, crm_archived_at FROM crm_clients WHERE linked_counterparty_id = ? ORDER BY id LIMIT 1",
                    (counterparty_id,),
                ).fetchone()
                if existing:
                    if existing["crm_archived_at"] is not None:
                        continue
                    if str(existing["sync_status"] or "") in {"pending", "blocked_capability"}:
                        # A newer local edit is awaiting a safe conditional write.
                        # Importing the full 1C catalogue must never erase it.
                        continue
                    conn.execute(
                        """
                        UPDATE crm_clients
                        SET name = ?,
                            legal_type = ?,
                            document_name = ?,
                            full_name = ?,
                            inn = ?,
                            kpp = ?,
                            is_buyer = ?,
                            is_supplier = ?,
                            is_inactive = ?,
                            bank_name_or_bik = ?,
                            bank_name = ?,
                            bank_bik = ?,
                            bank_account = ?,
                            correspondent_account = ?,
                            contact_person = ?,
                            email = ?,
                            email_note = ?,
                            phone = ?,
                            phone_note = ?,
                            legal_address = ?,
                            actual_address = ?,
                            ogrn = ?,
                            signer_position = ?,
                            signer_name = ?,
                            signer_basis = ?,
                            notes = ?,
                            linked_counterparty_id = ?,
                            sync_status = ?,
                            sync_error = ?,
                            onec_synced_at = ?,
                            updated_at = ?
                        WHERE id = ?
                        """,
                        (*values, int(existing["id"])),
                    )
                else:
                    conn.execute(
                        """
                        INSERT INTO crm_clients(
                            name,
                            legal_type,
                            document_name,
                            full_name,
                            inn,
                            kpp,
                            is_buyer,
                            is_supplier,
                            is_inactive,
                            bank_name_or_bik,
                            bank_name,
                            bank_bik,
                            bank_account,
                            correspondent_account,
                            contact_person,
                            email,
                            email_note,
                            phone,
                            phone_note,
                            legal_address,
                            actual_address,
                            ogrn,
                            signer_position,
                            signer_name,
                            signer_basis,
                            notes,
                            linked_counterparty_id,
                            sync_status,
                            sync_error,
                            onec_synced_at,
                            created_at,
                            updated_at
                        )
                        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (*values, now),
                    )
                synced_count += 1
        return synced_count

    @staticmethod
    def _merge_crm_client_fields_from_counterparty(
        conn: sqlite3.Connection,
        card: sqlite3.Row,
        remote: dict[str, Any],
        now: str,
    ) -> None:
        tracked = ("document_name", "email", "phone", "legal_address")
        client_id = int(card["id"])
        try:
            base = json.loads(str(card["last_synced_snapshot"] or "{}"))
        except json.JSONDecodeError:
            base = {}
        snapshot = dict(base)
        updates: dict[str, str] = {}
        has_conflict = False
        for field in tracked:
            local = str(card[field] or "")
            remote_value = str(remote.get(field) or "")
            base_value = str(base.get(field) or "")
            if local == base_value and remote_value != base_value:
                updates[field] = remote_value
                snapshot[field] = remote_value
            elif local != remote_value and remote_value != base_value:
                has_conflict = True
                conn.execute(
                    """INSERT INTO crm_sync_conflicts(crm_client_id, field_name, base_value_json, local_value_json, remote_value_json, source_version, status, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)
                       ON CONFLICT(crm_client_id, field_name) WHERE status = 'open' DO UPDATE SET local_value_json = excluded.local_value_json, remote_value_json = excluded.remote_value_json, updated_at = excluded.updated_at""",
                    (client_id, field, json.dumps(base_value, ensure_ascii=False), json.dumps(local, ensure_ascii=False), json.dumps(remote_value, ensure_ascii=False), int(card["version"]), now, now),
                )
        assignments = [f"{field} = ?" for field in updates]
        values = list(updates.values())
        if has_conflict:
            assignments.append("sync_status = 'conflict'")
        if assignments:
            conn.execute(f"UPDATE crm_clients SET {', '.join(assignments)}, updated_at = ? WHERE id = ?", (*values, now, client_id))
        conn.execute("UPDATE crm_sync_state SET last_synced_snapshot = ?, updated_at = ? WHERE crm_client_id = ?", (json.dumps(snapshot, ensure_ascii=False, sort_keys=True), now, client_id))

    def merge_crm_client_fields_from_counterparty(self, client_id: int, remote: dict[str, Any]) -> None:
        with self.transaction() as conn:
            card = conn.execute(
                """SELECT c.id, c.document_name, c.email, c.phone, c.legal_address,
                          s.version, s.last_synced_snapshot
                   FROM crm_clients c JOIN crm_sync_state s ON s.crm_client_id = c.id
                   WHERE c.id = ?""",
                (client_id,),
            ).fetchone()
            if card is None:
                raise ValueError("Для объединения требуется синхронизированная CRM-карточка.")
            self._merge_crm_client_fields_from_counterparty(conn, card, remote, utc_now())

    def list_crm_sync_conflicts(self, client_id: int) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                """SELECT * FROM crm_sync_conflicts
                   WHERE crm_client_id = ? AND status = 'open'
                   ORDER BY id""",
                (client_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def resolve_crm_sync_conflict(
        self,
        client_id: int,
        conflict_id: int,
        *,
        choice: str,
        expected_updated_at: str,
        resolved_by_user_id: int,
        owner_user_id: int,
    ) -> dict[str, Any]:
        tracked = {"document_name", "email", "phone"}
        if choice not in {"local", "remote"}:
            raise ValueError("Выберите локальное значение или значение из 1С.")
        now = utc_now()
        with self.transaction() as conn:
            conflict = conn.execute(
                """SELECT * FROM crm_sync_conflicts
                   WHERE id = ? AND crm_client_id = ? AND status = 'open'""",
                (conflict_id, client_id),
            ).fetchone()
            if not conflict or str(conflict["updated_at"] or "") != expected_updated_at:
                raise ValueError("Конфликт синхронизации уже изменён. Обновите карточку.")
            field_name = str(conflict["field_name"] or "")
            if field_name not in tracked:
                raise ValueError("Конфликт содержит неподдерживаемое поле.")
            state = conn.execute(
                "SELECT last_synced_snapshot FROM crm_sync_state WHERE crm_client_id = ?", (client_id,)
            ).fetchone()
            if not state:
                raise ValueError("Для разрешения требуется синхронизированная CRM-карточка.")
            try:
                snapshot = json.loads(str(state["last_synced_snapshot"] or "{}"))
                remote_value = json.loads(str(conflict["remote_value_json"] or "null"))
                local_value = json.loads(str(conflict["local_value_json"] or "null"))
            except json.JSONDecodeError as exc:
                raise ValueError("Конфликт синхронизации содержит некорректное значение.") from exc
            if not isinstance(remote_value, str) or not isinstance(local_value, str):
                raise ValueError("Конфликт синхронизации содержит некорректное значение.")
            snapshot[field_name] = remote_value
            resolved_value = remote_value if choice == "remote" else local_value
            if choice == "remote":
                conn.execute(
                    f"UPDATE crm_clients SET {field_name} = ?, updated_at = ? WHERE id = ?",
                    (remote_value, now, client_id),
                )
            conn.execute(
                """UPDATE crm_sync_conflicts
                   SET status = ?, resolved_value_json = ?, resolved_by_user_id = ?,
                       resolved_at = ?, updated_at = ?
                   WHERE id = ?""",
                (f"resolved_{choice}", json.dumps(resolved_value, ensure_ascii=False), resolved_by_user_id, now, now, conflict_id),
            )
            conn.execute(
                """INSERT INTO crm_audit_actions(actor_user_id, owner_user_id, crm_client_id, action, reason, created_at)
                   VALUES (?, ?, ?, 'resolve_sync_conflict', ?, ?)""",
                (resolved_by_user_id, owner_user_id, client_id, choice, now),
            )
            remaining = conn.execute(
                "SELECT 1 FROM crm_sync_conflicts WHERE crm_client_id = ? AND status = 'open' LIMIT 1",
                (client_id,),
            ).fetchone()
            if remaining:
                sync_status, sync_error = "conflict", ""
            elif choice == "remote":
                sync_status, sync_error = "synced", ""
            else:
                sync_status = "blocked_capability"
                sync_error = "Локальное значение сохранено и ожидает безопасной условной записи в 1С."
            conn.execute(
                "UPDATE crm_clients SET sync_status = ?, sync_error = ?, updated_at = ? WHERE id = ?",
                (sync_status, sync_error, now, client_id),
            )
            conn.execute(
                "UPDATE crm_sync_state SET last_synced_snapshot = ?, updated_at = ? WHERE crm_client_id = ?",
                (json.dumps(snapshot, ensure_ascii=False, sort_keys=True), now, client_id),
            )
            card = conn.execute(self._crm_client_select() + " WHERE id = ?", (client_id,)).fetchone()
        return dict(card)

    def update_crm_client_sync_state(
        self,
        client_id: int,
        *,
        sync_status: str,
        sync_error: str = "",
        linked_counterparty_id: int | None = None,
        synced: bool = False,
    ) -> dict[str, Any]:
        now = utc_now()
        with self.transaction() as conn:
            existing = conn.execute("SELECT id FROM crm_clients WHERE id = ?", (client_id,)).fetchone()
            if existing is None:
                raise ValueError("Клиент не найден.")

            if synced:
                snapshot_row = conn.execute("SELECT document_name, email, phone, legal_address FROM crm_clients WHERE id = ?", (client_id,)).fetchone()
                snapshot = json.dumps({
                    "document_name": snapshot_row["document_name"] or "",
                    "email": snapshot_row["email"] or "",
                    "phone": snapshot_row["phone"] or "",
                    "legal_address": snapshot_row["legal_address"] or "",
                }, ensure_ascii=False, sort_keys=True)
                conn.execute(
                    """INSERT INTO crm_sync_state(crm_client_id, version, last_synced_snapshot, updated_at)
                       VALUES (?, 1, ?, ?)
                       ON CONFLICT(crm_client_id) DO UPDATE SET last_synced_snapshot = excluded.last_synced_snapshot, updated_at = excluded.updated_at""",
                    (client_id, snapshot, now),
                )

            if linked_counterparty_id is not None:
                conn.execute(
                    """
                    UPDATE crm_clients
                    SET linked_counterparty_id = ?,
                        sync_status = ?,
                        sync_error = ?,
                        onec_synced_at = CASE WHEN ? THEN ? ELSE onec_synced_at END,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        linked_counterparty_id,
                        sync_status,
                        sync_error.strip() or None,
                        1 if synced else 0,
                        now,
                        now,
                        client_id,
                    ),
                )
            else:
                conn.execute(
                    """
                    UPDATE crm_clients
                    SET sync_status = ?,
                        sync_error = ?,
                        onec_synced_at = CASE WHEN ? THEN ? ELSE onec_synced_at END,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        sync_status,
                        sync_error.strip() or None,
                        1 if synced else 0,
                        now,
                        now,
                        client_id,
                    ),
                )
            row = conn.execute(
                self._crm_client_select() + " WHERE id = ?",
                (client_id,),
            ).fetchone()
        return dict(row)

    def get_or_create_crm_client(
        self,
        *,
        name: str,
        contact_person: str = "",
        email: str = "",
        phone: str = "",
        notes: str = "",
    ) -> dict[str, Any]:
        clean_name = name.strip()
        if not clean_name:
            raise ValueError("Укажите клиента.")

        with self.transaction() as conn:
            existing = conn.execute(
                self._crm_client_select() + " WHERE lower(name) = lower(?)",
                (clean_name,),
            ).fetchone()
            if existing:
                return dict(existing)

            now = utc_now()
            cursor = conn.execute(
                """
                INSERT INTO crm_clients(
                    name, legal_type, document_name, full_name,
                    contact_person, email, phone, notes, created_at, updated_at
                )
                VALUES(?, 'legal_entity', ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    clean_name,
                    clean_name,
                    clean_name,
                    contact_person.strip() or None,
                    email.strip() or None,
                    phone.strip() or None,
                    notes.strip() or None,
                    now,
                    now,
                ),
            )
            client_id = int(cursor.lastrowid)
            row = conn.execute(
                self._crm_client_select() + " WHERE id = ?",
                (client_id,),
            ).fetchone()
        return dict(row)

    def create_commercial_offer(
        self,
        *,
        number: str,
        client_source: str,
        counterparty_id: int | None,
        crm_client_id: int | None,
        client_name: str,
        offer_date: str,
        source_filename: str | None,
        source_path: str | None,
        output_path: str,
        notes: str,
        lines: list[dict[str, Any]],
        created_by_user_id: int | None,
        after_insert: Callable[[sqlite3.Connection, int], None] | None = None,
    ) -> int:
        """`after_insert(conn, offer_id)` выполняется в той же транзакции (связь с заявкой, ключ операции)."""
        if not lines:
            raise ValueError("Нельзя создать КП без позиций.")

        now = utc_now()
        total_amount = round(sum(float(line.get("amount_vat") or 0) for line in lines), 2)
        with self.transaction() as conn:
            cursor = conn.execute(
                """
                INSERT INTO commercial_offers(
                    number, client_source, counterparty_id, crm_client_id, client_name_snapshot,
                    offer_date, status, source_filename, source_path, output_path, notes,
                    line_count, total_amount, created_by_user_id, created_at, updated_at
                )
                VALUES(?, ?, ?, ?, ?, ?, 'Создано', ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    number,
                    client_source,
                    counterparty_id,
                    crm_client_id,
                    client_name,
                    offer_date,
                    source_filename,
                    source_path,
                    output_path,
                    notes.strip() or None,
                    len(lines),
                    total_amount,
                    created_by_user_id,
                    now,
                    now,
                ),
            )
            offer_id = int(cursor.lastrowid)
            for line in lines:
                conn.execute(
                    """
                    INSERT INTO commercial_offer_lines(
                        offer_id, row_no, item_id, article, name, brand, qty, price_vat,
                        amount_vat, delivery_time, note, warehouse_id, warehouse_name_snapshot
                    )
                    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        offer_id,
                        line["row_no"],
                        line.get("item_id"),
                        line.get("article"),
                        line.get("name"),
                        line.get("brand"),
                        line.get("qty"),
                        line.get("price_vat"),
                        line.get("amount_vat"),
                        line.get("delivery_time"),
                        line.get("note"),
                        line.get("warehouse_id"),
                        line.get("warehouse_name"),
                    ),
                )
            if after_insert is not None:
                after_insert(conn, offer_id)
        return offer_id

    def list_commercial_offers(self, *, user_id: int | None = None, include_all: bool = False) -> list[dict[str, Any]]:
        query = """
            SELECT
                co.id,
                co.number,
                co.client_source,
                co.counterparty_id,
                co.crm_client_id,
                co.client_name_snapshot,
                co.offer_date,
                co.status,
                co.sent_at,
                co.sent_to,
                co.first_sent_at,
                co.first_sent_by_user_id,
                co.first_sent_source,
                co.source_filename,
                co.source_path,
                co.output_path,
                co.notes,
                co.line_count,
                co.total_amount,
                co.created_by_user_id,
                co.created_at,
                co.updated_at,
                u.username AS created_by_username,
                COALESCE(NULLIF(u.full_name, ''), u.username) AS created_by_name,
                ro.request_id,
                cr.request_number
            FROM commercial_offers co
            LEFT JOIN users u ON u.id = co.created_by_user_id
            LEFT JOIN request_offers ro ON ro.offer_id = co.id
            LEFT JOIN customer_requests cr ON cr.id = ro.request_id
        """
        params: list[Any] = []
        if not include_all and user_id is not None:
            query += " WHERE co.created_by_user_id = ?"
            params.append(user_id)
        query += " ORDER BY co.created_at DESC"
        with self.connect() as conn:
            rows = conn.execute(query, params).fetchall()
        return self._rows_to_dicts(rows)

    def get_commercial_offer_bundle(self, offer_id: int) -> dict[str, Any]:
        with self.connect() as conn:
            offer = conn.execute(
                """
                SELECT
                    co.id,
                    co.number,
                    co.client_source,
                    co.counterparty_id,
                    co.crm_client_id,
                    co.client_name_snapshot,
                    co.offer_date,
                    co.status,
                    co.sent_at,
                    co.sent_to,
                    co.first_sent_at,
                    co.first_sent_by_user_id,
                    co.first_sent_source,
                    co.source_filename,
                    co.source_path,
                    co.output_path,
                    co.notes,
                    co.line_count,
                    co.total_amount,
                    co.created_by_user_id,
                    co.created_at,
                    co.updated_at,
                    u.username AS created_by_username,
                    COALESCE(NULLIF(u.full_name, ''), u.username) AS created_by_name,
                    ro.request_id,
                    cr.request_number
                FROM commercial_offers co
                LEFT JOIN users u ON u.id = co.created_by_user_id
                LEFT JOIN request_offers ro ON ro.offer_id = co.id
                LEFT JOIN customer_requests cr ON cr.id = ro.request_id
                WHERE co.id = ?
                """,
                (offer_id,),
            ).fetchone()
            if not offer:
                raise ValueError("КП не найдено.")
            lines = conn.execute(
                """
                SELECT
                    id, offer_id, row_no, item_id, article, name, brand, qty,
                    price_vat, amount_vat, delivery_time, note, warehouse_id, warehouse_name_snapshot
                FROM commercial_offer_lines
                WHERE offer_id = ?
                ORDER BY row_no
                """,
                (offer_id,),
            ).fetchall()
        return {
            "offer": dict(offer),
            "lines": self._rows_to_dicts(lines),
        }

    def mark_commercial_offer_sent(
        self, offer_id: int, *, sent_to: str, notes: str, actor_id: int | None = None, actor_name: str = "",
    ) -> None:
        from stock_sync_web.offer_actions import record_first_send_in_tx

        now = utc_now()
        with self.transaction(immediate=True) as conn:
            existing = conn.execute(
                "SELECT id, crm_client_id FROM commercial_offers WHERE id = ?", (offer_id,),
            ).fetchone()
            if not existing:
                raise ValueError("КП не найдено.")
            if actor_id is not None:
                from stock_sync_web.request_offers import record_offer_sent_in_tx
                record_offer_sent_in_tx(conn, offer_id, actor_id, actor_name)
            # Первая отправка пишется один раз; повтор меняет только sent_at/sent_to (последнюю отметку).
            first_send = record_first_send_in_tx(conn, offer_id, actor_id, now)
            if self.crm_allocation_enabled and actor_id is not None:
                if first_send:
                    from stock_sync_web.crm_pipeline import record_offer_sent
                    record_offer_sent(conn, offer_id, actor_id, now, notes)
                elif existing["crm_client_id"] is not None:
                    # Повтор не пишет активность сделки, но проверка доступа к клиенту прежняя.
                    from stock_sync_web.crm_allocation import CrmAllocationRepository
                    CrmAllocationRepository.require_client(conn, actor_id, existing["crm_client_id"])
            if notes.strip():
                conn.execute(
                    """
                    UPDATE commercial_offers
                    SET status = 'Отправлено',
                        sent_at = ?,
                        sent_to = ?,
                        notes = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (now, sent_to.strip() or None, notes.strip(), now, offer_id),
                )
            else:
                conn.execute(
                    """
                    UPDATE commercial_offers
                    SET status = 'Отправлено',
                        sent_at = ?,
                        sent_to = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (now, sent_to.strip() or None, now, offer_id),
                )

    def delete_commercial_offer(self, offer_id: int) -> dict[str, Any]:
        # IMMEDIATE: проверка согласия и удаление под одной блокировкой записи — согласие не появится между ними.
        with self.transaction(immediate=True) as conn:
            offer = conn.execute(
                """
                SELECT id, source_path, output_path
                FROM commercial_offers
                WHERE id = ?
                """,
                (offer_id,),
            ).fetchone()
            if not offer:
                raise ValueError("КП не найдено.")
            # Любая запись согласия, включая отменённую: ON DELETE CASCADE стёр бы её вместе со строками.
            if conn.execute(
                "SELECT 1 FROM commercial_offer_acceptances WHERE offer_id = ? LIMIT 1", (offer_id,),
            ).fetchone():
                raise CommercialOfferDeleteBlocked(
                    "У КП есть история согласия клиента — удалить его нельзя. Закройте КП с причиной."
                )

            conn.execute("DELETE FROM commercial_offer_lines WHERE offer_id = ?", (offer_id,))
            conn.execute("DELETE FROM commercial_offers WHERE id = ?", (offer_id,))

        return dict(offer)

    def create_document(
        self,
        *,
        document_type: str,
        number: str,
        client_source: str,
        counterparty_id: int | None,
        crm_client_id: int | None,
        commercial_offer_id: int | None,
        client_name: str,
        document_date: str,
        output_path: str,
        notes: str,
        missing_fields: str,
        created_by_user_id: int | None,
    ) -> int:
        now = utc_now()
        with self.transaction() as conn:
            cursor = conn.execute(
                """
                INSERT INTO documents(
                    document_type, number, client_source, counterparty_id, crm_client_id,
                    commercial_offer_id, client_name_snapshot, document_date, status,
                    output_path, notes, missing_fields, created_by_user_id, created_at, updated_at
                )
                VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'Создано', ?, ?, ?, ?, ?, ?)
                """,
                (
                    document_type,
                    number,
                    client_source,
                    counterparty_id,
                    crm_client_id,
                    commercial_offer_id,
                    client_name,
                    document_date,
                    output_path,
                    notes.strip() or None,
                    missing_fields,
                    created_by_user_id,
                    now,
                    now,
                ),
            )
        return int(cursor.lastrowid)

    def list_documents(self, *, user_id: int | None = None, include_all: bool = False) -> list[dict[str, Any]]:
        query = """
            SELECT
                d.id,
                d.document_type,
                d.number,
                d.client_source,
                d.counterparty_id,
                d.crm_client_id,
                d.commercial_offer_id,
                d.client_name_snapshot,
                d.document_date,
                d.status,
                d.output_path,
                d.notes,
                d.missing_fields,
                d.created_by_user_id,
                d.created_at,
                d.updated_at,
                u.username AS created_by_username,
                COALESCE(NULLIF(u.full_name, ''), u.username) AS created_by_name
            FROM documents d
            LEFT JOIN users u ON u.id = d.created_by_user_id
        """
        params: list[Any] = []
        if not include_all and user_id is not None:
            query += " WHERE d.created_by_user_id = ?"
            params.append(user_id)
        query += " ORDER BY d.created_at DESC"
        with self.connect() as conn:
            rows = conn.execute(query, params).fetchall()
        return self._rows_to_dicts(rows)

    def get_document(self, document_id: int) -> dict[str, Any]:
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT
                    d.id,
                    d.document_type,
                    d.number,
                    d.client_source,
                    d.counterparty_id,
                    d.crm_client_id,
                    d.commercial_offer_id,
                    d.client_name_snapshot,
                    d.document_date,
                    d.status,
                    d.output_path,
                    d.notes,
                    d.missing_fields,
                    d.created_by_user_id,
                    d.created_at,
                    d.updated_at,
                    u.username AS created_by_username,
                    COALESCE(NULLIF(u.full_name, ''), u.username) AS created_by_name
                FROM documents d
                LEFT JOIN users u ON u.id = d.created_by_user_id
                WHERE d.id = ?
                """,
                (document_id,),
            ).fetchone()
        if not row:
            raise ValueError("Документ не найден.")
        return dict(row)

    def delete_document(self, document_id: int) -> None:
        with self.transaction() as conn:
            conn.execute("DELETE FROM documents WHERE id = ?", (document_id,))

    def create_order(
        self,
        *,
        counterparty_id: int,
        contract_id: int | None,
        organization_key: str | None,
        order_date: str,
        comment: str,
        lines: list[dict[str, Any]],
        created_by_user_id: int | None = None,
    ) -> int:
        now = utc_now()
        total_amount = round(sum(line["amount"] for line in lines), 2)
        local_number = f"LOC-{datetime.utcnow():%Y%m%d-%H%M%S}-{secrets.token_hex(2).upper()}"
        with self.transaction() as conn:
            cursor = conn.execute(
                """
                INSERT INTO orders(
                    local_number,
                    counterparty_id,
                    contract_id,
                    organization_key,
                    order_date,
                    comment,
                    status,
                    total_amount,
                    created_at,
                    updated_at,
                    created_by_user_id
                )
                VALUES(?, ?, ?, ?, ?, ?, 'posting_to_1c', ?, ?, ?, ?)
                """,
                (
                    local_number,
                    counterparty_id,
                    contract_id,
                    organization_key,
                    order_date,
                    comment,
                    total_amount,
                    now,
                    now,
                    created_by_user_id,
                ),
            )
            order_id = cursor.lastrowid
            for line in lines:
                warehouse_id = int(line.get("warehouse_id") or self._ensure_default_warehouse(conn))
                warehouse_row = conn.execute(
                    "SELECT name FROM warehouses WHERE id = ?",
                    (warehouse_id,),
                ).fetchone()
                warehouse_name = str(
                    line.get("warehouse_name_snapshot")
                    or line.get("warehouse_name")
                    or (warehouse_row["name"] if warehouse_row else "Основной склад")
                )
                location_row = conn.execute(
                    """
                    SELECT rack, cell
                    FROM item_warehouse_balances
                    WHERE item_id = ? AND warehouse_id = ?
                    """,
                    (line["item_id"], warehouse_id),
                ).fetchone()
                rack_snapshot = (
                    self._clean_optional_text(location_row["rack"])
                    if location_row is not None
                    else None
                )
                cell_snapshot = (
                    self._clean_optional_text(location_row["cell"])
                    if location_row is not None
                    else None
                )
                conn.execute(
                    """
                    INSERT INTO order_lines(
                        order_id, item_id, warehouse_id, warehouse_name_snapshot,
                        rack_snapshot, cell_snapshot, quantity, price, amount
                    )
                    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        order_id,
                        line["item_id"],
                        warehouse_id,
                        warehouse_name,
                        rack_snapshot,
                        cell_snapshot,
                        line["quantity"],
                        line["price"],
                        line["amount"],
                    ),
                )
        return int(order_id)

    def list_orders(self, *, user_id: int | None = None, include_all: bool = False) -> list[dict[str, Any]]:
        query = """
            SELECT
                o.id,
                o.counterparty_id,
                o.local_number,
                o.order_date,
                o.status,
                o.onec_number,
                o.onec_date,
                o.total_amount,
                o.error_message,
                cp.name AS counterparty_name,
                COALESCE(ws.warehouse_summary, '') AS warehouse_summary,
                u.username AS created_by_username,
                COALESCE(NULLIF(u.full_name, ''), u.username) AS created_by_name
            FROM orders o
            JOIN counterparties cp ON cp.id = o.counterparty_id
            LEFT JOIN users u ON u.id = o.created_by_user_id
            LEFT JOIN (
                SELECT
                    order_id,
                    GROUP_CONCAT(DISTINCT COALESCE(warehouse_name_snapshot, 'Основной склад')) AS warehouse_summary
                FROM order_lines
                GROUP BY order_id
            ) ws ON ws.order_id = o.id
        """
        params: list[Any] = []
        if not include_all and user_id is not None:
            query += " WHERE o.created_by_user_id = ?"
            params.append(user_id)
        query += " ORDER BY o.created_at DESC"
        with self.connect() as conn:
            rows = conn.execute(query, params).fetchall()
        return self._rows_to_dicts(rows)
