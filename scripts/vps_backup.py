from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import shutil
import sqlite3
import stat
import tarfile
import tempfile
from contextlib import ExitStack, closing
from datetime import datetime, timezone
from pathlib import Path

from stock_sync_web.vps_integrity import (
    COMPANIES_DIRECTORY,
    COMPANY_BACKUP_MANIFEST_VERSION,
    LEGACY_BACKUP_MANIFEST_VERSION,
    RESERVED_STORAGE_ENTRY_NAMES,
    registered_tenant_ids,
    storage_operation_lock,
    validate_database_storage_pair,
)


MANIFEST_NAME = "manifest.json"
DATABASE_NAME = "stock_sync.db"


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _copy_storage_snapshot(
    source: Path, destination: Path, *, excluded: frozenset[str] = RESERVED_STORAGE_ENTRY_NAMES
) -> None:
    """Copy only ordinary directories/files, never following a storage link."""
    if source.is_symlink() or not source.is_dir():
        raise RuntimeError("Storage must be a real directory, not a symbolic link.")
    destination.mkdir()
    for entry in os.scandir(source):
        if entry.name.casefold() in excluded:
            continue
        source_entry = Path(entry.path)
        destination_entry = destination / entry.name
        entry_stat = entry.stat(follow_symlinks=False)
        if getattr(entry_stat, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise RuntimeError("Storage may not contain reparse points.")
        mode = entry_stat.st_mode
        if stat.S_ISDIR(mode):
            _copy_storage_snapshot(source_entry, destination_entry, excluded=frozenset())
        elif stat.S_ISREG(mode):
            if source_entry.is_symlink() or entry_stat.st_nlink > 1:
                raise RuntimeError("Storage contains a symbolic link or hard link.")
            shutil.copyfile(source_entry, destination_entry)
        else:
            raise RuntimeError("Storage may contain only regular files and directories.")


def _snapshot_database(source: Path, destination: Path) -> None:
    if source.is_symlink() or not source.is_file() or source.stat().st_nlink != 1:
        raise RuntimeError("Database must be a regular file without symbolic links or hard links.")
    source_uri = f"{source.resolve().as_uri()}?mode=ro"
    try:
        with (
            closing(sqlite3.connect(source_uri, uri=True)) as source_connection,
            closing(sqlite3.connect(destination)) as destination_connection,
        ):
            source_connection.backup(destination_connection)
            # The copied SQLite header may retain WAL mode. Keep the snapshot self-contained.
            if destination_connection.execute("PRAGMA journal_mode=DELETE").fetchone()[0] != "delete":
                raise RuntimeError("SQLite backup could not finalize its journal.")
    except sqlite3.DatabaseError as exc:
        raise RuntimeError(f"SQLite backup failed: {exc}") from exc


def _require_direct_root_child(root: Path, path: Path) -> None:
    try:
        path.resolve().relative_to(root)
    except ValueError as exc:
        raise RuntimeError("Backup inputs must remain below the selected root.") from exc
    current = root
    for part in path.relative_to(root).parts:
        current = current / part
        if current.is_symlink() or (
            current.exists() and getattr(current.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        ):
            raise RuntimeError("Backup inputs may not use symbolic links.")


def _archive_files(snapshot_root: Path) -> list[Path]:
    return sorted(path for path in snapshot_root.rglob("*") if path.is_file())


def _snapshot_platform(
    root: Path, source_db: Path, source_storage: Path, snapshot_root: Path, stored_storage_root: str | None
) -> tuple[Path, ...]:
    snapshot_db = snapshot_root / DATABASE_NAME
    snapshot_storage = snapshot_root / "storage"
    with storage_operation_lock(source_storage), ExitStack() as tenant_locks:
        _snapshot_database(source_db, snapshot_db)
        tenant_ids = registered_tenant_ids(snapshot_db)
        tenants = []
        for company_id in tenant_ids:
            relative = Path(COMPANIES_DIRECTORY) / company_id
            db = source_db.parent / relative / DATABASE_NAME
            storage = source_storage / relative
            _require_direct_root_child(root, db)
            _require_direct_root_child(root, storage)
            if not db.is_file():
                raise RuntimeError(f"Registered company database is missing: {company_id}")
            if not storage.is_dir():
                raise RuntimeError(f"Registered company storage is missing: {company_id}")
            tenant_locks.enter_context(storage_operation_lock(storage))
            tenants.append((company_id, relative, db, storage))
        _copy_storage_snapshot(
            source_storage, snapshot_storage, excluded=RESERVED_STORAGE_ENTRY_NAMES | {COMPANIES_DIRECTORY}
        )
        validate_database_storage_pair(
            snapshot_db, snapshot_storage, stored_storage_root=stored_storage_root, exclude_company_storage=True
        )
        if tenants:
            (snapshot_storage / COMPANIES_DIRECTORY).mkdir()
        tenant_storage_dirs = []
        for company_id, relative, db, storage in tenants:
            tenant_db = snapshot_root / relative / DATABASE_NAME
            tenant_storage = snapshot_storage / relative
            tenant_db.parent.mkdir(parents=True)
            _snapshot_database(db, tenant_db)
            _copy_storage_snapshot(storage, tenant_storage)
            validate_database_storage_pair(
                tenant_db, tenant_storage, stored_storage_root=stored_storage_root, company_id=company_id
            )
            tenant_storage_dirs.append(tenant_storage)
    return tuple(tenant_storage_dirs)


def create_backup(root: Path, backups_dir: Path, *, stored_storage_root: str | None = None) -> Path:
    """Create a self-verifying snapshot of the platform and registered company pairs."""
    root = root.expanduser().resolve()
    source_db = root / "data" / DATABASE_NAME
    source_storage = root / "storage"
    if not root.is_dir() or not source_db.is_file() or not source_storage.is_dir():
        raise RuntimeError("Expected data/stock_sync.db and storage/ below the selected root.")
    _require_direct_root_child(root, source_db)
    _require_direct_root_child(root, source_storage)
    backups_dir = backups_dir.expanduser().resolve()
    backups_dir.mkdir(parents=True, exist_ok=True)
    name = f"sm-techno-{datetime.now(timezone.utc):%Y%m%dT%H%M%S%fZ}.tar.gz"
    archive = backups_dir / name
    temporary_archive: Path | None = None
    try:
        with tempfile.TemporaryDirectory(prefix="sm-techno-backup-") as temp_dir:
            snapshot_root = Path(temp_dir)
            snapshot_db = snapshot_root / DATABASE_NAME
            snapshot_storage = snapshot_root / "storage"
            tenant_storage_dirs = _snapshot_platform(root, source_db, source_storage, snapshot_root, stored_storage_root)
            files = _archive_files(snapshot_root)
            manifest = {
                "schema_version": COMPANY_BACKUP_MANIFEST_VERSION if tenant_storage_dirs else LEGACY_BACKUP_MANIFEST_VERSION,
                "created_at": datetime.now(timezone.utc).isoformat(),
                "database": DATABASE_NAME,
                "files": {
                    path.relative_to(snapshot_root).as_posix(): _sha256(path)
                    for path in files
                },
            }
            descriptor, temporary_name = tempfile.mkstemp(prefix=".sm-techno-backup-", suffix=".tar.gz", dir=backups_dir)
            os.close(descriptor)
            temporary_archive = Path(temporary_name)
            with tarfile.open(temporary_archive, "w:gz") as tar:
                tar.add(snapshot_db, arcname=DATABASE_NAME, recursive=False)
                tar.add(snapshot_storage, arcname="storage", recursive=False)
                for storage in tenant_storage_dirs:
                    tar.add(storage, arcname=storage.relative_to(snapshot_root).as_posix(), recursive=False)
                for path in files:
                    if path != snapshot_db:
                        tar.add(path, arcname=path.relative_to(snapshot_root).as_posix(), recursive=False)
                manifest_bytes = json.dumps(manifest, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
                info = tarfile.TarInfo(MANIFEST_NAME)
                info.size = len(manifest_bytes)
                info.mtime = 0
                tar.addfile(info, io.BytesIO(manifest_bytes))
            temporary_archive.replace(archive)
            temporary_archive = None
    finally:
        if temporary_archive is not None:
            temporary_archive.unlink(missing_ok=True)
    return archive


def main() -> int:
    parser = argparse.ArgumentParser(description="Create an SM Techno SQLite and storage backup.")
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--backups-dir", required=True, type=Path)
    parser.add_argument("--stored-storage-root", help="Explicit POSIX absolute prefix used by stored file paths, e.g. /storage.")
    args = parser.parse_args()
    print(create_backup(args.root, args.backups_dir, stored_storage_root=args.stored_storage_root))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
