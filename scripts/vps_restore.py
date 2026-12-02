from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import stat
import tarfile
import tempfile
from contextlib import closing, contextmanager
from pathlib import Path, PurePosixPath, PureWindowsPath

from stock_sync_web.vps_integrity import (
    COMPANIES_DIRECTORY,
    COMPANY_BACKUP_MANIFEST_VERSION,
    LEGACY_BACKUP_MANIFEST_VERSION,
    RESERVED_STORAGE_ENTRY_NAMES,
    is_company_id,
    registered_tenant_ids,
    validate_database_storage_pair,
)


DATABASE_NAME = "stock_sync.db"
MANIFEST_NAME = "manifest.json"


@contextmanager
def _target_lock(target_root: Path):
    lock_path = target_root.parent / f".{target_root.name}.sm-techno-backup-restore.lock"
    try:
        descriptor = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError as exc:
        raise RuntimeError(f"Another backup or restore is already using {target_root}.") from exc
    try:
        os.write(descriptor, f"pid={os.getpid()}\n".encode("ascii"))
        yield
    finally:
        os.close(descriptor)
        lock_path.unlink(missing_ok=True)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _safe_member_name(name: str) -> bool:
    path = PurePosixPath(name)
    return (
        bool(name)
        and "\\" not in name
        and "//" not in name
        and not path.is_absolute()
        and not PureWindowsPath(name).is_absolute()
        and all(part not in {"", ".", ".."} and not PureWindowsPath(part).drive for part in name.split("/"))
        and (
            os.name != "nt"
            or all(":" not in part and part == part.rstrip(". ") and not PureWindowsPath(part).is_reserved() for part in path.parts)
        )
    )


def _safe_extraction_path(destination: Path, name: str) -> Path:
    output = destination.joinpath(*PurePosixPath(name).parts)
    try:
        output.resolve().relative_to(destination.resolve())
    except ValueError as exc:
        raise RuntimeError("Archive contains an unsafe extraction path.") from exc
    return output


def _is_internal_storage_member(name: str) -> bool:
    parts = PurePosixPath(name.casefold()).parts
    return parts[:1] == ("storage",) and len(parts) > 1 and parts[1] in RESERVED_STORAGE_ENTRY_NAMES


def _validate_members(tar: tarfile.TarFile) -> dict[str, tarfile.TarInfo]:
    members: dict[str, tarfile.TarInfo] = {}
    for member in tar.getmembers():
        if not _safe_member_name(member.name) or not (member.isfile() or member.isdir()):
            raise RuntimeError("Archive contains an unsafe path or member type.")
        if _is_internal_storage_member(member.name):
            raise RuntimeError("Archive contains internal storage artifacts.")
        if member.name in members:
            raise RuntimeError("Archive contains duplicate member names.")
        parts = PurePosixPath(member.name).parts
        is_tenant_db = (
            len(parts) == 3 and parts[0] == COMPANIES_DIRECTORY
            and is_company_id(parts[1]) and parts[2] == DATABASE_NAME and member.isfile()
        )
        if member.name not in {DATABASE_NAME, MANIFEST_NAME, "storage"} and parts[0] != "storage" and not is_tenant_db:
            raise RuntimeError("Archive contains an unexpected member path.")
        members[member.name] = member
    if not members.get(DATABASE_NAME) or not members[DATABASE_NAME].isfile():
        raise RuntimeError("Archive must contain stock_sync.db as a regular file.")
    if not members.get(MANIFEST_NAME) or not members[MANIFEST_NAME].isfile():
        raise RuntimeError("Archive must contain manifest.json as a regular file.")
    if not members.get("storage") or not members["storage"].isdir():
        raise RuntimeError("Archive must contain storage as a real directory.")
    return members


def _load_manifest(tar: tarfile.TarFile, members: dict[str, tarfile.TarInfo]) -> dict[str, object]:
    manifest_file = tar.extractfile(members[MANIFEST_NAME])
    if manifest_file is None:
        raise RuntimeError("Archive manifest cannot be read.")
    try:
        manifest = json.load(manifest_file)
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise RuntimeError("Archive manifest is invalid JSON.") from exc
    if not isinstance(manifest, dict) or type(manifest.get("schema_version")) is not int or manifest["schema_version"] not in (
        LEGACY_BACKUP_MANIFEST_VERSION, COMPANY_BACKUP_MANIFEST_VERSION
    ):
        raise RuntimeError("Archive manifest schema is unsupported.")
    if manifest.get("database") != DATABASE_NAME or not isinstance(manifest.get("created_at"), str):
        raise RuntimeError("Archive manifest is incomplete.")
    files = manifest.get("files")
    if not isinstance(files, dict):
        raise RuntimeError("Archive manifest file checksums are invalid.")
    archived_files = {name for name, member in members.items() if member.isfile() and name != MANIFEST_NAME}
    if set(files) != archived_files:
        raise RuntimeError("Archive manifest does not describe the exact archive contents.")
    for name, digest in files.items():
        if not isinstance(name, str) or not isinstance(digest, str) or len(digest) != 64:
            raise RuntimeError("Archive manifest file checksums are invalid.")
        try:
            int(digest, 16)
        except ValueError as exc:
            raise RuntimeError("Archive manifest file checksums are invalid.") from exc
    return manifest


def _extract_verified(archive: Path, destination: Path) -> tuple[int, dict[str, tarfile.TarInfo]]:
    with tarfile.open(archive, "r:gz") as tar:
        members = _validate_members(tar)
        manifest = _load_manifest(tar, members)
        for name, member in sorted(members.items(), key=lambda entry: (not entry[1].isdir(), entry[0])):
            output = _safe_extraction_path(destination, name)
            if member.isdir():
                output.mkdir(parents=True, exist_ok=False)
                continue
            source = tar.extractfile(member)
            if source is None:
                raise RuntimeError(f"Archive member cannot be read: {name}")
            output.parent.mkdir(parents=True, exist_ok=True)
            with source, output.open("xb") as target:
                shutil.copyfileobj(source, target)
        for name, expected_digest in manifest["files"].items():
            if _sha256(_safe_extraction_path(destination, name)) != expected_digest:
                raise RuntimeError(f"Archive checksum mismatch for {name}.")
    return manifest["schema_version"], members


def _validate_archive_companies(
    extracted: Path,
    version: int,
    members: dict[str, tarfile.TarInfo],
) -> tuple[str, ...]:
    tenant_ids = registered_tenant_ids(extracted / DATABASE_NAME)
    databases = {name for name in members if name.startswith(f"{COMPANIES_DIRECTORY}/")}
    if version == LEGACY_BACKUP_MANIFEST_VERSION:
        if tenant_ids or databases:
            raise RuntimeError("The legacy archive does not contain registered company database and storage pairs.")
        return ()

    expected_databases = {f"{COMPANIES_DIRECTORY}/{company_id}/{DATABASE_NAME}" for company_id in tenant_ids}
    if not tenant_ids or databases != expected_databases:
        raise RuntimeError("Archive company database files do not match the platform registry.")
    storage_prefix = f"storage/{COMPANIES_DIRECTORY}"
    expected_storage = {f"{storage_prefix}/{company_id}" for company_id in tenant_ids}
    for name in members:
        parts = PurePosixPath(name).parts
        if len(parts) > 1 and parts[0] == "storage" and parts[1].casefold() == COMPANIES_DIRECTORY:
            if name == storage_prefix and members[name].isdir():
                continue
            if "/".join(parts[:3]) not in expected_storage:
                raise RuntimeError("Archive storage contains an unregistered company.")
            if len(parts) > 3 and parts[3].casefold() in RESERVED_STORAGE_ENTRY_NAMES:
                raise RuntimeError("Archive contains internal company storage artifacts.")
    if any(name not in members or not members[name].isdir() for name in expected_storage):
        raise RuntimeError("Archive is missing registered company storage directories.")
    return tenant_ids


def _validate_restored_pairs(
    data: Path, storage: Path, tenant_ids: tuple[str, ...], stored_storage_root: str | None
) -> None:
    validate_database_storage_pair(
        data / DATABASE_NAME, storage, stored_storage_root=stored_storage_root, exclude_company_storage=bool(tenant_ids)
    )
    for company_id in tenant_ids:
        relative = Path(COMPANIES_DIRECTORY) / company_id
        validate_database_storage_pair(
            data / relative / DATABASE_NAME,
            storage / relative,
            stored_storage_root=stored_storage_root,
            company_id=company_id,
        )


def _target_is_empty(target_root: Path) -> bool:
    return not target_root.exists() or (target_root.is_dir() and not target_root.is_symlink() and not any(target_root.iterdir()))


def restore_backup(
    archive: Path,
    target_root: Path,
    *,
    verify_only: bool = False,
    stored_storage_root: str | None = None,
) -> None:
    """Verify an archive, then atomically materialize it only into an empty root."""
    archive = archive.expanduser().resolve()
    target_root = target_root.expanduser().absolute()
    if not verify_only and (
        target_root.is_symlink() or (
            target_root.exists() and getattr(target_root.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        )
    ):
        raise RuntimeError("Target root must be a real directory.")
    target_root = target_root.resolve()
    if not archive.is_file():
        raise RuntimeError(f"Archive does not exist: {archive}")
    with tempfile.TemporaryDirectory(prefix="sm-techno-restore-verify-") as verification_dir:
        extracted = Path(verification_dir)
        version, members = _extract_verified(archive, extracted)
        tenant_ids = _validate_archive_companies(extracted, version, members)
        _validate_restored_pairs(extracted, extracted / "storage", tenant_ids, stored_storage_root)
        if verify_only:
            return
        target_root.parent.mkdir(parents=True, exist_ok=True)
        with _target_lock(target_root):
            if not _target_is_empty(target_root):
                raise RuntimeError("Target root already contains data; choose an empty restore root.")
            staging = Path(tempfile.mkdtemp(prefix=f".{target_root.name}.restore-", dir=target_root.parent))
            try:
                (staging / "data").mkdir()
                shutil.copyfile(extracted / DATABASE_NAME, staging / "data" / DATABASE_NAME)
                for company_id in tenant_ids:
                    relative = Path(COMPANIES_DIRECTORY) / company_id / DATABASE_NAME
                    destination = staging / "data" / relative
                    destination.parent.mkdir(parents=True)
                    shutil.copyfile(extracted / relative, destination)
                shutil.copytree(extracted / "storage", staging / "storage")
                with closing(sqlite3.connect(staging / "data" / DATABASE_NAME)) as conn, conn:
                    if conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'app_shortcut_devices'").fetchone():
                        conn.execute("UPDATE app_shortcut_devices SET revoked_at = COALESCE(revoked_at, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))")
                _validate_restored_pairs(staging / "data", staging / "storage", tenant_ids, stored_storage_root)
                if target_root.exists():
                    target_root.rmdir()
                staging.replace(target_root)
            except Exception:
                if staging.exists():
                    shutil.rmtree(staging)
                raise


def main() -> int:
    parser = argparse.ArgumentParser(description="Restore an SM Techno backup into an empty root.")
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--target-root", required=True, type=Path)
    parser.add_argument("--verify-only", action="store_true")
    parser.add_argument("--stored-storage-root", help="Explicit POSIX absolute prefix used by stored file paths, e.g. /storage.")
    args = parser.parse_args()
    restore_backup(
        args.archive,
        args.target_root,
        verify_only=args.verify_only,
        stored_storage_root=args.stored_storage_root,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
