from __future__ import annotations

import os
import hashlib
import re
import sqlite3
import threading
import time
from contextlib import closing, contextmanager
from pathlib import Path, PurePosixPath, PureWindowsPath


_LOCKS_GUARD = threading.Lock()
_PROCESS_LOCKS: dict[str, threading.RLock] = {}
_LOCAL = threading.local()
STORAGE_STAGING_DIR_NAME = ".sm-techno-storage-staging"
STORAGE_OPERATION_LOCK_NAME = ".sm-techno-storage-operation.lock"
RESERVED_STORAGE_ENTRY_NAMES = frozenset({STORAGE_STAGING_DIR_NAME, STORAGE_OPERATION_LOCK_NAME})
COMPANIES_DIRECTORY = "companies"
LEGACY_BACKUP_MANIFEST_VERSION = 1
COMPANY_BACKUP_MANIFEST_VERSION = 2

COMPANY_DATABASE_IDENTITY_SCHEMA = """CREATE TABLE company_database_identity (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    company_id TEXT NOT NULL
)"""

# Require the core schema that exists before a company can be registered.
_COMPANY_SCHEMA_COLUMNS = {
    "web_schema_migrations": {"version", "applied_at"},
    "users": {"id", "username", "password_hash", "role", "is_active"},
    "app_settings": {"key", "value"},
    "organizations": {"id", "onec_key", "name"},
    "items": {"id", "sku", "print_name"},
    "crm_clients": {"id", "document_name"},
    "crm_assignments": {"id", "crm_client_id"},
    "commercial_offers": {"id", "created_by_user_id", "output_path"},
    "documents": {"id", "crm_client_id", "output_path"},
    "client_document_assets": {"id", "crm_client_id", "storage_key"},
    "bank_uploads": {"id", "storage_key", "byte_size", "sha256"},
    "bank_operations": {"id", "amount"},
    "bank_company_sales": {"operation_id", "client_id"},
    "manager_sales": {"id", "manager_id", "amount"},
}


def is_company_id(value: object) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{32}", value) is not None


def _check_company_database(conn: sqlite3.Connection, company_id: str) -> None:
    if not is_company_id(company_id) or not conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='company_database_identity'"
    ).fetchone():
        raise RuntimeError("The company database identity is missing or invalid.")
    if conn.execute("SELECT singleton, company_id FROM company_database_identity").fetchall() != [(1, company_id)]:
        raise RuntimeError("The company database identity does not match the platform registry.")

    tables = {name for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if not _COMPANY_SCHEMA_COLUMNS.keys() <= tables:
        raise RuntimeError("The company database schema is incomplete.")
    for table, required in _COMPANY_SCHEMA_COLUMNS.items():
        if not required <= {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}:
            raise RuntimeError("The company database schema is incomplete.")
    if not conn.execute(
        "SELECT 1 FROM web_schema_migrations WHERE version='2026-09-08-web-schema-v1'"
    ).fetchone():
        raise RuntimeError("The company database schema is missing its baseline migration.")


def verify_company_database(db_path: Path, company_id: str) -> None:
    """Verify a registered company's database before service initialization or use."""
    try:
        with closing(sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True)) as conn:
            conn.execute("BEGIN")
            _check_company_database(conn, company_id)
    except sqlite3.DatabaseError as exc:
        raise RuntimeError(f"SQLite validation failed: {exc}") from exc


def registered_tenant_ids(db_path: Path) -> tuple[str, ...]:
    """Read the platform registry without initializing or migrating old databases."""
    try:
        with closing(sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True)) as conn:
            tables = {
                name for (name,) in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name IN "
                    "('platform_companies', 'platform_company_memberships')"
                )
            }
            if not tables:
                return ()
            if len(tables) != 2:
                raise RuntimeError("The company registry is incomplete.")
            from stock_sync_web.company_context import LEGACY_COMPANY_ID

            ids = [row[0] for row in conn.execute("SELECT id FROM platform_companies ORDER BY id")]
            if LEGACY_COMPANY_ID not in ids or not all(is_company_id(value) for value in ids) or len(set(ids)) != len(ids):
                raise RuntimeError("The company registry contains invalid identifiers.")
            conn.execute("SELECT company_id, user_id, role FROM platform_company_memberships LIMIT 0")
            return tuple(value for value in ids if value != LEGACY_COMPANY_ID)
    except sqlite3.DatabaseError as exc:
        raise RuntimeError(f"SQLite validation failed: {exc}") from exc


def _thread_held_keys() -> set[str]:
    keys = getattr(_LOCAL, "held_keys", None)
    if keys is None:
        keys = set()
        _LOCAL.held_keys = keys
    return keys


def _lock_file(handle) -> None:
    handle.seek(0)
    handle.write(b"0")
    handle.flush()
    handle.seek(0)
    if os.name == "nt":
        import msvcrt

        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl

        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)


def _unlock_file(handle) -> None:
    handle.seek(0)
    if os.name == "nt":
        import msvcrt

        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
    else:
        import fcntl

        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _acquire_process_lock(storage_root: Path, timeout: float) -> object:
    handle = (storage_root / STORAGE_OPERATION_LOCK_NAME).open("a+b")
    deadline = time.monotonic() + timeout
    while True:
        try:
            _lock_file(handle)
            return handle
        except OSError:
            if time.monotonic() >= deadline:
                handle.close()
                raise RuntimeError(f"Timed out waiting for storage operation lock at {storage_root}.")
            time.sleep(0.05)


@contextmanager
def storage_operation_lock(storage_root: Path, *, timeout: float = 30.0):
    """Serialize database-reference and storage-file publication across processes.

    The persistent lock file is advisory only; its OS lock is released on process
    exit. The in-process RLock makes nested service calls safe without taking the
    OS byte lock twice on Windows.
    """
    storage_root = storage_root.expanduser().resolve()
    if not storage_root.is_dir():
        raise RuntimeError(f"Storage operation root does not exist: {storage_root}")
    key = str(storage_root)
    with _LOCKS_GUARD:
        thread_lock = _PROCESS_LOCKS.setdefault(key, threading.RLock())
    thread_lock.acquire()
    held_keys = _thread_held_keys()
    handle = None
    outermost = key not in held_keys
    try:
        if outermost:
            handle = _acquire_process_lock(storage_root, timeout)
            held_keys.add(key)
        yield
    finally:
        try:
            if outermost and handle is not None:
                held_keys.remove(key)
                try:
                    _unlock_file(handle)
                finally:
                    handle.close()
        finally:
            thread_lock.release()


def _stored_storage_prefix_parts(stored_storage_root: str | None) -> tuple[str, ...] | None:
    if stored_storage_root is None:
        return None
    if (
        not isinstance(stored_storage_root, str)
        or not stored_storage_root.startswith("/")
        or stored_storage_root == "/"
        or "\\" in stored_storage_root
        or "//" in stored_storage_root
        or PureWindowsPath(stored_storage_root).drive
    ):
        raise ValueError("Stored storage root must be a non-root POSIX absolute path.")
    parts = tuple(stored_storage_root[1:].split("/"))
    if not parts or any(part in {"", ".", ".."} or PureWindowsPath(part).drive for part in parts):
        raise ValueError("Stored storage root must be a normalized POSIX absolute path.")
    return parts


def validate_database_storage_pair(
    db_path: Path,
    storage_root: Path,
    *,
    stored_storage_root: str | None = None,
    company_id: str | None = None,
    exclude_company_storage: bool = False,
) -> None:
    """Require a healthy SQLite database whose document rows point inside storage."""
    external_prefix = _stored_storage_prefix_parts(stored_storage_root)
    company_parts = (COMPANIES_DIRECTORY, company_id) if company_id is not None else ()
    if external_prefix is not None:
        external_prefix += company_parts
    connection: sqlite3.Connection | None = None
    try:
        connection = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True)
        integrity = connection.execute("PRAGMA integrity_check").fetchone()
        if integrity is None or str(integrity[0]).lower() != "ok":
            raise RuntimeError(f"SQLite integrity_check failed: {integrity!r}")
        if connection.execute("PRAGMA foreign_key_check").fetchall():
            raise RuntimeError("SQLite foreign_key_check failed.")
        if company_id is not None:
            _check_company_database(connection, company_id)
        for table, columns in (("commercial_offers", ("source_path", "output_path")), ("documents", ("output_path",))):
            available = {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}
            for column in columns:
                if column not in available:
                    continue
                for (value,) in connection.execute(f"SELECT {column} FROM {table} WHERE {column} IS NOT NULL AND trim({column}) != ''"):
                    stored = str(value)
                    if stored.startswith("/"):
                        parts = tuple(stored[1:].split("/"))
                        if (
                            external_prefix is None
                            or "\\" in stored
                            or "//" in stored
                            or PureWindowsPath(stored).drive
                            or any(part in {"", ".", ".."} or PureWindowsPath(part).drive for part in parts)
                            or parts[:len(external_prefix)] != external_prefix
                        ):
                            raise RuntimeError(f"{table}.{column} contains an unsafe storage path.")
                        relative_parts = parts[len(external_prefix):]
                    else:
                        relative = PurePosixPath(stored.replace("\\", "/"))
                        if PureWindowsPath(stored).is_absolute() or any(part in {"", ".", ".."} for part in relative.parts):
                            raise RuntimeError(f"{table}.{column} contains an unsafe storage path.")
                        if relative.parts[:1] == ("storage",):
                            if relative.parts[1:1 + len(company_parts)] != company_parts:
                                raise RuntimeError(f"{table}.{column} contains an unsafe company storage path.")
                            relative_parts = relative.parts[1 + len(company_parts):]
                        else:
                            relative_parts = relative.parts
                    if not relative_parts:
                        raise RuntimeError(f"{table}.{column} contains an unsafe storage path.")
                    if exclude_company_storage and relative_parts[0].casefold() == COMPANIES_DIRECTORY:
                        raise RuntimeError(f"{table}.{column} contains an unsafe company storage path.")
                    candidate = storage_root.joinpath(*relative_parts)
                    try:
                        candidate.resolve().relative_to(storage_root.resolve())
                    except ValueError as exc:
                        raise RuntimeError(f"{table}.{column} escapes storage.") from exc
                    if not candidate.is_file() or candidate.is_symlink():
                        raise RuntimeError(f"{table}.{column} references a missing storage file.")
        # Assets use opaque keys, not legacy stored paths. Missing optional tables remain
        # compatible; an existing asset table must have complete, valid references.
        if connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='client_document_assets'").fetchone():
            columns = {row[1] for row in connection.execute("PRAGMA table_info(client_document_assets)")}
            if "storage_key" not in columns:
                raise RuntimeError("client_document_assets contains an unsafe storage key schema.")
            for (key,) in connection.execute("SELECT storage_key FROM client_document_assets"):
                if not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{2}/[0-9a-f]{32}", key) or key[:2] != key[3:5]:
                    raise RuntimeError("client_document_assets.storage_key contains an unsafe storage key.")
                base = storage_root.resolve()
                candidate = base.joinpath("documents", "client_assets", *key.split("/"))
                resolved = candidate.resolve()
                if not resolved.is_relative_to(base) or resolved != candidate:
                    raise RuntimeError("client_document_assets.storage_key escapes storage or uses a symbolic link.")
                if not candidate.is_file() or candidate.is_symlink():
                    raise RuntimeError("client_document_assets.storage_key references a missing storage file.")
        # Statements are organization-wide private assets, separate from client
        # document authorization. They still belong to the same atomic backup.
        if connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bank_uploads'").fetchone():
            columns = {row[1] for row in connection.execute("PRAGMA table_info(bank_uploads)")}
            if not {'storage_key','byte_size','sha256'} <= columns:
                raise RuntimeError("bank_uploads contains an unsafe storage schema.")
            base = storage_root.resolve()
            for key, size, expected in connection.execute("SELECT storage_key,byte_size,sha256 FROM bank_uploads"):
                if not isinstance(key,str) or not re.fullmatch(r"[0-9a-f]{32}\.xlsx",key):
                    raise RuntimeError("bank_uploads.storage_key contains an unsafe storage key.")
                candidate = base / "bank_statements" / key
                if candidate.resolve() != candidate or not candidate.is_file() or candidate.is_symlink():
                    raise RuntimeError("bank_uploads references a missing or unsafe private file.")
                info = candidate.stat()
                if info.st_nlink != 1 or info.st_size != size or not isinstance(expected,str) or not re.fullmatch(r"[0-9a-f]{64}",expected):
                    raise RuntimeError("bank_uploads private file size or reference is invalid.")
                sha = hashlib.sha256()
                with candidate.open("rb") as handle:
                    for chunk in iter(lambda:handle.read(1024*1024),b""):
                        sha.update(chunk)
                if sha.hexdigest() != expected:
                    raise RuntimeError("bank_uploads private file integrity check failed.")
    except sqlite3.DatabaseError as exc:
        raise RuntimeError(f"SQLite validation failed: {exc}") from exc
    finally:
        if connection is not None:
            connection.close()
