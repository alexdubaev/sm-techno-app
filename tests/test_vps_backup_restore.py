from __future__ import annotations

import hashlib
import io
import json
import sqlite3
import tarfile
import threading
from contextlib import contextmanager
from pathlib import Path

import pytest

from scripts import vps_backup
from scripts.vps_backup import create_backup
from scripts.vps_restore import restore_backup
import stock_sync_web.service as service_module
import stock_sync_web.commercial_offers as commercial_offers_module
from stock_sync_web.database import WebDatabase
from stock_sync_web.service import WebStockSyncService
from stock_sync_web.vps_integrity import storage_operation_lock


def _make_root(tmp_path: Path, *, include_references: bool = True) -> Path:
    root = tmp_path / "source"
    data = root / "data"
    storage = root / "storage"
    data.mkdir(parents=True)
    (storage / "commercial_offers").mkdir(parents=True)
    (storage / "documents").mkdir()
    (storage / "commercial_offers" / "offer.xlsx").write_bytes(b"offer")
    (storage / "documents" / "contract.docx").write_bytes(b"contract")
    with sqlite3.connect(data / "stock_sync.db") as conn:
        conn.executescript(
            """
            PRAGMA foreign_keys = ON;
            CREATE TABLE parent (id INTEGER PRIMARY KEY);
            CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id));
            INSERT INTO parent VALUES (1);
            INSERT INTO child VALUES (1, 1);
            CREATE TABLE commercial_offers (id INTEGER PRIMARY KEY, output_path TEXT NOT NULL);
            CREATE TABLE documents (id INTEGER PRIMARY KEY, output_path TEXT NOT NULL);
            """
        )
        if include_references:
            conn.execute("INSERT INTO commercial_offers VALUES (1, ?)", ("storage/commercial_offers/offer.xlsx",))
            conn.execute("INSERT INTO documents VALUES (1, ?)", ("storage/documents/contract.docx",))
    return root


def _rewrite_archive_member(archive: Path, changed_name: str, payload: bytes) -> None:
    replacement = archive.with_suffix(".replacement.tar.gz")
    with tarfile.open(archive, "r:gz") as source, tarfile.open(replacement, "w:gz") as destination:
        for member in source.getmembers():
            if not member.isfile():
                destination.addfile(member)
                continue
            content = payload if member.name == changed_name else source.extractfile(member).read()
            member.size = len(content)
            destination.addfile(member, io.BytesIO(content))
    replacement.replace(archive)


def _append_unsafe_member(archive: Path) -> None:
    replacement = archive.with_suffix(".unsafe.tar.gz")
    with tarfile.open(archive, "r:gz") as source, tarfile.open(replacement, "w:gz") as destination:
        for member in source.getmembers():
            if member.isfile():
                destination.addfile(member, source.extractfile(member))
            else:
                destination.addfile(member)
        unsafe = tarfile.TarInfo("../outside.txt")
        unsafe.size = 7
        destination.addfile(unsafe, io.BytesIO(b"outside"))
    replacement.replace(archive)


def _append_symlink_member(archive: Path) -> None:
    replacement = archive.with_suffix(".symlink.tar.gz")
    with tarfile.open(archive, "r:gz") as source, tarfile.open(replacement, "w:gz") as destination:
        for member in source.getmembers():
            if member.isfile():
                destination.addfile(member, source.extractfile(member))
            else:
                destination.addfile(member)
        link = tarfile.TarInfo("storage/documents/link.docx")
        link.type = tarfile.SYMTYPE
        link.linkname = "../../outside.docx"
        destination.addfile(link)
    replacement.replace(archive)


def _append_windows_path_member(archive: Path, member_name: str) -> None:
    replacement = archive.with_suffix(".windows-path.tar.gz")
    with tarfile.open(archive, "r:gz") as source, tarfile.open(replacement, "w:gz") as destination:
        for member in source.getmembers():
            if member.isfile():
                destination.addfile(member, source.extractfile(member))
            else:
                destination.addfile(member)
        unsafe = tarfile.TarInfo(member_name)
        unsafe.size = 4
        destination.addfile(unsafe, io.BytesIO(b"evil"))
    replacement.replace(archive)


def _replace_database_and_update_manifest(
    archive: Path, database_name: str = "stock_sync.db", replacement_bytes: bytes = b"this is not sqlite"
) -> None:
    replacement = archive.with_suffix(".bad-db.tar.gz")
    with tarfile.open(archive, "r:gz") as source:
        payloads = {
            member.name: source.extractfile(member).read()
            for member in source.getmembers()
            if member.isfile()
        }
        manifest = json.loads(payloads["manifest.json"])
        payloads[database_name] = replacement_bytes
        manifest["files"][database_name] = hashlib.sha256(payloads[database_name]).hexdigest()
        payloads["manifest.json"] = json.dumps(manifest, sort_keys=True).encode("utf-8")
        with tarfile.open(replacement, "w:gz") as destination:
            for member in source.getmembers():
                if member.isfile():
                    content = payloads[member.name]
                    member.size = len(content)
                    destination.addfile(member, io.BytesIO(content))
                else:
                    destination.addfile(member)
    replacement.replace(archive)


def _remove_archive_member_and_update_manifest(archive: Path, removed_name: str) -> None:
    replacement = archive.with_suffix(".missing-file.tar.gz")
    with tarfile.open(archive, "r:gz") as source:
        payloads = {
            member.name: source.extractfile(member).read()
            for member in source.getmembers()
            if member.isfile()
        }
        manifest = json.loads(payloads["manifest.json"])
        del payloads[removed_name]
        del manifest["files"][removed_name]
        payloads["manifest.json"] = json.dumps(manifest, sort_keys=True).encode("utf-8")
        with tarfile.open(replacement, "w:gz") as destination:
            for member in source.getmembers():
                if member.name == removed_name:
                    continue
                if member.isfile():
                    content = payloads[member.name]
                    member.size = len(content)
                    destination.addfile(member, io.BytesIO(content))
                else:
                    destination.addfile(member)
    replacement.replace(archive)


def _append_internal_member_and_update_manifest(archive: Path, member_name: str) -> None:
    replacement = archive.with_suffix(".internal.tar.gz")
    with tarfile.open(archive, "r:gz") as source:
        payloads = {
            member.name: source.extractfile(member).read()
            for member in source.getmembers()
            if member.isfile()
        }
        manifest = json.loads(payloads["manifest.json"])
        payloads[member_name] = b"internal"
        manifest["files"][member_name] = hashlib.sha256(payloads[member_name]).hexdigest()
        payloads["manifest.json"] = json.dumps(manifest, sort_keys=True).encode("utf-8")
        with tarfile.open(replacement, "w:gz") as destination:
            for member in source.getmembers():
                if member.isfile():
                    content = payloads[member.name]
                    member.size = len(content)
                    destination.addfile(member, io.BytesIO(content))
                else:
                    destination.addfile(member)
            internal = tarfile.TarInfo(member_name)
            internal.size = len(payloads[member_name])
            destination.addfile(internal, io.BytesIO(payloads[member_name]))
    replacement.replace(archive)


def test_backup_writes_complete_manifest_with_file_hashes(tmp_path: Path) -> None:
    """A missing manifest or un-hashed payload would make archive corruption undetectable."""
    root = _make_root(tmp_path)

    archive = create_backup(root, tmp_path / "backups")

    with tarfile.open(archive, "r:gz") as tar:
        manifest = json.load(tar.extractfile("manifest.json"))
        archive_files = {member.name for member in tar.getmembers() if member.isfile()}
        assert manifest["schema_version"] == 1
        assert manifest["database"] == "stock_sync.db"
        assert set(manifest["files"]) == archive_files - {"manifest.json"}
        for name, digest in manifest["files"].items():
            assert hashlib.sha256(tar.extractfile(name).read()).hexdigest() == digest


def test_backup_restore_supports_explicit_external_storage_prefix(tmp_path: Path) -> None:
    root = _make_root(tmp_path)
    database = root / "data" / "stock_sync.db"
    absolute_offer = "/storage/commercial_offers/offer.xlsx"
    with sqlite3.connect(database) as conn:
        conn.execute("UPDATE commercial_offers SET output_path = ?", (absolute_offer,))

    with pytest.raises(RuntimeError):
        create_backup(root, tmp_path / "default-backups")

    archive = create_backup(root, tmp_path / "backups", stored_storage_root="/storage")
    with tarfile.open(archive, "r:gz") as tar:
        saved_database = tmp_path / "saved-stock-sync.db"
        saved_database.write_bytes(tar.extractfile("stock_sync.db").read())
        saved_db = sqlite3.connect(saved_database)
        assert saved_db.execute("SELECT output_path FROM commercial_offers").fetchone()[0] == absolute_offer
        saved_db.close()
        assert tar.extractfile("storage/commercial_offers/offer.xlsx").read() == b"offer"

    restore_backup(archive, tmp_path / "verify", verify_only=True, stored_storage_root="/storage")
    restored = tmp_path / "restore"
    restore_backup(archive, restored, stored_storage_root="/storage")
    with sqlite3.connect(restored / "data" / "stock_sync.db") as conn:
        assert conn.execute("SELECT output_path FROM commercial_offers").fetchone()[0] == absolute_offer
    assert (restored / "storage" / "commercial_offers" / "offer.xlsx").read_bytes() == b"offer"


@pytest.mark.parametrize("bad_path", [
    "/storage2/commercial_offers/offer.xlsx",
    "/outside/offer.xlsx",
    "/storage/../outside.txt",
    "/storage/missing.txt",
    "C:/storage/offer.xlsx",
    "/storage/C:/offer.xlsx",
])
def test_external_storage_prefix_rejects_unsafe_or_missing_paths(tmp_path: Path, bad_path: str) -> None:
    root = _make_root(tmp_path)
    with sqlite3.connect(root / "data" / "stock_sync.db") as conn:
        conn.execute("UPDATE commercial_offers SET output_path = ?", (bad_path,))

    with pytest.raises(RuntimeError):
        create_backup(root, tmp_path / "backups", stored_storage_root="/storage")


@pytest.mark.parametrize("prefix", ["/", "/.", "/storage/../outside", "/storage//data", "C:/storage", "storage"])
def test_external_storage_prefix_rejects_invalid_prefix(tmp_path: Path, prefix: str) -> None:
    root = _make_root(tmp_path)
    with pytest.raises(ValueError):
        create_backup(root, tmp_path / "backups", stored_storage_root=prefix)


def test_backup_excludes_only_reserved_storage_entries(tmp_path: Path) -> None:
    """Internal stage/lock entries must not leak into backups, unlike legitimate hidden files."""
    root = _make_root(tmp_path)
    storage = root / "storage"
    (storage / ".sm-techno-storage-staging").mkdir()
    (storage / ".sm-techno-storage-staging" / "partial.xlsx").write_bytes(b"partial")
    (storage / ".sm-techno-storage-operation.lock").write_bytes(b"lock")
    (storage / ".user-visible.txt").write_bytes(b"keep")
    (storage / "documents" / ".sm-techno-storage-staging").mkdir()
    (storage / "documents" / ".sm-techno-storage-staging" / "user-file.docx").write_bytes(b"keep-too")

    archive = create_backup(root, tmp_path / "backups")

    with tarfile.open(archive, "r:gz") as tar:
        names = {member.name for member in tar.getmembers()}
    assert "storage/.user-visible.txt" in names
    assert "storage/documents/.sm-techno-storage-staging/user-file.docx" in names
    assert "storage/.sm-techno-storage-operation.lock" not in names
    assert not any(name.startswith("storage/.sm-techno-storage-staging") for name in names)


def test_verify_only_rejects_corruption_without_creating_target(tmp_path: Path) -> None:
    """Skipping checksum validation could permit a damaged database/storage pair into production."""
    archive = create_backup(_make_root(tmp_path), tmp_path / "backups")
    _rewrite_archive_member(archive, "storage/documents/contract.docx", b"tampered")
    target = tmp_path / "never-created"

    with pytest.raises(RuntimeError, match="checksum"):
        restore_backup(archive, target, verify_only=True)

    assert not target.exists()


def test_verify_only_rejects_unsafe_tar_members_without_creating_target(tmp_path: Path) -> None:
    """Path traversal in a tar member must never be extracted near a restore target."""
    archive = create_backup(_make_root(tmp_path), tmp_path / "backups")
    _append_unsafe_member(archive)
    target = tmp_path / "restore"

    with pytest.raises(RuntimeError, match="unsafe"):
        restore_backup(archive, target, verify_only=True)

    assert not target.exists()
    assert not (tmp_path / "outside.txt").exists()


def test_verify_only_rejects_tar_symlinks_without_creating_target(tmp_path: Path) -> None:
    """Tar links can redirect extraction outside storage and are never part of a backup contract."""
    archive = create_backup(_make_root(tmp_path), tmp_path / "backups")
    _append_symlink_member(archive)
    target = tmp_path / "restore"

    with pytest.raises(RuntimeError, match="unsafe"):
        restore_backup(archive, target, verify_only=True)

    assert not target.exists()


@pytest.mark.parametrize(
    "member_name",
    [
        "storage/.sm-techno-storage-operation.lock",
        "storage/.sm-techno-storage-operation.lock/child",
        "storage/.SM-TECHNO-STORAGE-OPERATION.LOCK/child",
        "storage/.sm-techno-storage-staging/partial.xlsx",
    ],
)
def test_verify_only_rejects_internal_storage_artifacts(tmp_path: Path, member_name: str) -> None:
    """An archive must never restore the application's own lock or incomplete publication files."""
    archive = create_backup(_make_root(tmp_path), tmp_path / "backups")
    _append_internal_member_and_update_manifest(archive, member_name)

    with pytest.raises(RuntimeError, match="internal"):
        restore_backup(archive, tmp_path / "restore", verify_only=True)


@pytest.mark.parametrize("member_name", ["storage/C:/evil.txt", "storage//server/share/evil.txt"])
def test_verify_only_rejects_windows_qualified_tar_paths(tmp_path: Path, member_name: str) -> None:
    """Drive/UNC-looking members must not become Windows extraction paths."""
    archive = create_backup(_make_root(tmp_path), tmp_path / "backups")
    _append_windows_path_member(archive, member_name)

    with pytest.raises(RuntimeError, match="unsafe"):
        restore_backup(archive, tmp_path / "restore", verify_only=True)


def test_backup_waits_for_reference_publication_then_archives_a_verifiable_pair(tmp_path: Path, monkeypatch) -> None:
    """Without the shared lock, backup can snapshot a new row before its file is published."""
    root = tmp_path / "source"
    (root / "data").mkdir(parents=True)
    (root / "storage" / "documents").mkdir(parents=True)
    monkeypatch.setattr(service_module, "ROOT_DIR", root)
    database = WebDatabase(db_path=root / "data" / "stock_sync.db")
    service = WebStockSyncService(
        db=database,
        commercial_offer_storage_dir=root / "storage" / "commercial_offers",
        document_storage_dir=root / "storage" / "documents",
    )
    database_row_written = threading.Event()
    publish_file = threading.Event()
    backup_requested_lock = threading.Event()
    archive_holder: list[Path] = []
    errors: list[BaseException] = []

    @contextmanager
    def observed_backup_lock(lock_root: Path):
        backup_requested_lock.set()
        with storage_operation_lock(lock_root):
            yield

    monkeypatch.setattr(vps_backup, "storage_operation_lock", observed_backup_lock)

    original_create = database.create_commercial_offer

    def pause_after_database_commit(**kwargs) -> int:
        offer_id = original_create(**kwargs)
        database_row_written.set()
        assert publish_file.wait(timeout=5)
        return offer_id

    monkeypatch.setattr(database, "create_commercial_offer", pause_after_database_commit)

    def writer() -> None:
        try:
            service.create_commercial_offer_from_draft(
                client_source="manual",
                client_id=None,
                client_name="Race client",
                notes="",
                lines=[{"article": "RACE-1", "name": "Race item", "qty": 1, "priceVat": 1}],
                created_by_user_id=None,
            )
        except BaseException as exc:
            errors.append(exc)

    def backup() -> None:
        archive_holder.append(create_backup(root, tmp_path / "backups"))

    writer_thread = threading.Thread(target=writer)
    writer_thread.start()
    assert database_row_written.wait(timeout=5)
    backup_thread = threading.Thread(target=backup)
    backup_thread.start()
    assert backup_requested_lock.wait(timeout=5)
    publish_file.set()
    writer_thread.join(timeout=5)
    backup_thread.join(timeout=5)
    assert not errors
    assert not writer_thread.is_alive()
    assert not backup_thread.is_alive()

    restore_backup(archive_holder[0], tmp_path / "restore", verify_only=True)


def test_service_uses_storage_mount_for_lock_and_staging_when_data_is_elsewhere(tmp_path: Path) -> None:
    """Compose mounts /data and /storage separately, so publication cannot use the database filesystem."""
    data_root = tmp_path / "data-mount"
    storage_root = tmp_path / "storage-mount"
    data_root.mkdir()
    storage_root.mkdir()
    service = WebStockSyncService(
        db=WebDatabase(db_path=data_root / "stock_sync.db"),
        commercial_offer_storage_dir=storage_root / "commercial_offers",
        document_storage_dir=storage_root / "documents",
    )

    staged = service._commercial_offer_staging_path(
        storage_root / "commercial_offers" / "exports" / "offer.xlsx"
    )

    assert service._storage_operation_root() == storage_root
    assert staged.parent == storage_root / ".sm-techno-storage-staging"


def test_backup_excludes_staged_offer_files_during_generation(tmp_path: Path, monkeypatch) -> None:
    """Staging below storage would let a backup retain unreferenced partial output."""
    root = tmp_path / "source"
    (root / "data").mkdir(parents=True)
    (root / "storage" / "documents").mkdir(parents=True)
    monkeypatch.setattr(service_module, "ROOT_DIR", root)
    database = WebDatabase(db_path=root / "data" / "stock_sync.db")
    service = WebStockSyncService(
        db=database,
        commercial_offer_storage_dir=root / "storage" / "commercial_offers",
        document_storage_dir=root / "storage" / "documents",
    )
    generated_stage = threading.Event()
    release_generation = threading.Event()
    errors: list[BaseException] = []
    staged_paths: list[Path] = []
    original_generator = commercial_offers_module.generate_commercial_offer_workbook

    def pause_after_staging_write(**kwargs) -> None:
        original_generator(**kwargs)
        staged_paths.append(Path(kwargs["output_path"]))
        generated_stage.set()
        assert release_generation.wait(timeout=5)

    monkeypatch.setattr(commercial_offers_module, "generate_commercial_offer_workbook", pause_after_staging_write)

    def writer() -> None:
        try:
            service.create_commercial_offer_from_draft(
                client_source="manual",
                client_id=None,
                client_name="Staged client",
                notes="",
                lines=[{"article": "STAGE-1", "name": "Staged item", "qty": 1, "priceVat": 1}],
                created_by_user_id=None,
            )
        except BaseException as exc:
            errors.append(exc)

    writer_thread = threading.Thread(target=writer)
    writer_thread.start()
    assert generated_stage.wait(timeout=5)
    assert staged_paths[0].parent == root / "storage" / ".sm-techno-storage-staging"
    archive = create_backup(root, tmp_path / "backups")
    release_generation.set()
    writer_thread.join(timeout=5)

    with tarfile.open(archive, "r:gz") as tar:
        assert not any(".staging" in member.name for member in tar.getmembers())
    assert not errors
    assert not writer_thread.is_alive()
    restore_backup(archive, tmp_path / "restore", verify_only=True)


def test_backup_releases_writer_lock_before_hashing_archive(tmp_path: Path, monkeypatch) -> None:
    """Hashing an isolated snapshot must not stall a new storage publication."""
    root = _make_root(tmp_path)
    hash_started = threading.Event()
    release_hash = threading.Event()
    writer_acquired = threading.Event()
    archive_holder: list[Path] = []
    original_hash = vps_backup._sha256

    def pause_hash(path: Path) -> str:
        if not hash_started.is_set():
            hash_started.set()
            assert release_hash.wait(timeout=5)
        return original_hash(path)

    monkeypatch.setattr(vps_backup, "_sha256", pause_hash)

    def backup() -> None:
        archive_holder.append(create_backup(root, tmp_path / "backups"))

    def writer() -> None:
        with storage_operation_lock(root / "storage"):
            writer_acquired.set()

    backup_thread = threading.Thread(target=backup)
    backup_thread.start()
    assert hash_started.wait(timeout=5)
    writer_thread = threading.Thread(target=writer)
    writer_thread.start()
    try:
        assert writer_acquired.wait(timeout=2)
    finally:
        release_hash.set()
    backup_thread.join(timeout=5)
    writer_thread.join(timeout=5)

    assert not backup_thread.is_alive()
    assert not writer_thread.is_alive()
    restore_backup(archive_holder[0], tmp_path / "restore", verify_only=True)


def test_verify_only_rejects_sqlite_corruption_even_with_matching_checksum(tmp_path: Path) -> None:
    """A re-hashed invalid database still must fail SQLite integrity validation."""
    archive = create_backup(_make_root(tmp_path), tmp_path / "backups")
    _replace_database_and_update_manifest(archive)
    target = tmp_path / "restore"

    with pytest.raises(RuntimeError, match="SQLite validation"):
        restore_backup(archive, target, verify_only=True)

    assert not target.exists()


def test_restore_rejects_missing_document_reference_and_preserves_target(tmp_path: Path) -> None:
    """A restore must not replace an existing root with a database pointing at a missing file."""
    root = _make_root(tmp_path)
    archive = create_backup(root, tmp_path / "backups")
    _remove_archive_member_and_update_manifest(archive, "storage/documents/contract.docx")
    target = tmp_path / "restore"
    target.mkdir()
    sentinel = target / "keep.txt"
    sentinel.write_text("keep", encoding="utf-8")

    with pytest.raises(RuntimeError, match="missing storage file"):
        restore_backup(archive, target)

    assert sentinel.read_text(encoding="utf-8") == "keep"
    assert not (target / "data").exists()


def test_backup_refuses_foreign_key_violations_before_publishing_archive(tmp_path: Path) -> None:
    """A backup with broken relational integrity must never be published."""
    root = _make_root(tmp_path)
    with sqlite3.connect(root / "data" / "stock_sync.db") as conn:
        conn.execute("PRAGMA foreign_keys = OFF")
        conn.execute("UPDATE child SET parent_id = 404 WHERE id = 1")
    with pytest.raises(RuntimeError, match="foreign_key_check"):
        create_backup(root, tmp_path / "backups")

    assert list((tmp_path / "backups").glob("*.tar.gz")) == []


def test_restore_stages_verified_pair_into_empty_target(tmp_path: Path) -> None:
    """A valid pair must appear together below the requested empty root."""
    archive = create_backup(_make_root(tmp_path), tmp_path / "backups")
    target = tmp_path / "restore"

    restore_backup(archive, target)

    assert (target / "data" / "stock_sync.db").is_file()
    assert (target / "storage" / "documents" / "contract.docx").read_bytes() == b"contract"


def test_restore_never_overwrites_a_nonempty_target(tmp_path: Path) -> None:
    """Removing the empty-target guard would destroy an unrelated production root."""
    archive = create_backup(_make_root(tmp_path), tmp_path / "backups")
    target = tmp_path / "restore"
    target.mkdir()
    sentinel = target / "production.txt"
    sentinel.write_text("do not replace", encoding="utf-8")

    with pytest.raises(RuntimeError, match="already contains data"):
        restore_backup(archive, target)

    assert sentinel.read_text(encoding="utf-8") == "do not replace"

ASSET_KEY = 'ab/' + 'ab' * 16

def _add_asset_reference(root: Path, key: str = ASSET_KEY) -> Path:
    with sqlite3.connect(root/'data/stock_sync.db') as conn:
        conn.execute('CREATE TABLE client_document_assets(id INTEGER PRIMARY KEY, storage_key TEXT NOT NULL)')
        conn.execute('INSERT INTO client_document_assets VALUES(1,?)',(key,))
    path=root/'storage/documents/client_assets'/ASSET_KEY
    path.parent.mkdir(parents=True,exist_ok=True); path.write_bytes(b'private original')
    return path


def test_private_asset_missing_blocks_backup_and_restore_before_target_mutation(tmp_path):
    root=_make_root(tmp_path); path=_add_asset_reference(root)
    archive=create_backup(root,tmp_path/'backups')
    restore_backup(archive,tmp_path/'valid-check',verify_only=True)
    _remove_archive_member_and_update_manifest(archive,'storage/documents/client_assets/'+ASSET_KEY)
    target=tmp_path/'existing'; target.mkdir(); (target/'keep.txt').write_text('keep')
    for verify_only in (True,False):
        with pytest.raises(RuntimeError,match='missing storage file'):
            restore_backup(archive,target,verify_only=verify_only)
        assert (target/'keep.txt').read_text()=='keep' and not (target/'data').exists()
    path.unlink()
    before=set((tmp_path/'backups').glob('*.tar.gz'))
    with pytest.raises(RuntimeError,match='missing storage file'):
        create_backup(root,tmp_path/'backups')
    assert set((tmp_path/'backups').glob('*.tar.gz'))==before


@pytest.mark.parametrize('key',['../outside','/absolute','C:/absolute','ab\\'+'ab'*16,'',None,'aa/'+'bb'*16])
def test_private_asset_unsafe_keys_block_backup(tmp_path,key):
    root=_make_root(tmp_path)
    # The nullable variant models a malformed old asset table, which must fail closed.
    with sqlite3.connect(root/'data/stock_sync.db') as conn:
        conn.execute('CREATE TABLE client_document_assets(id INTEGER PRIMARY KEY,storage_key TEXT)')
        conn.execute('INSERT INTO client_document_assets VALUES(1,?)',(key,))
    with pytest.raises(RuntimeError,match='unsafe storage key'):
        create_backup(root,tmp_path/'backups')
    assert not list((tmp_path/'backups').glob('*.tar.gz'))


def test_restore_revokes_shortcut_devices_only_in_restored_copy(tmp_path):
    root = _make_root(tmp_path)
    database = root / 'data' / 'stock_sync.db'
    with sqlite3.connect(database) as conn:
        conn.execute('CREATE TABLE app_shortcut_devices (id INTEGER PRIMARY KEY, revoked_at TEXT)')
        conn.execute('INSERT INTO app_shortcut_devices VALUES (1, NULL)')
    archive = create_backup(root, tmp_path / 'backups')
    before = hashlib.sha256(archive.read_bytes()).hexdigest()
    restore_backup(archive, tmp_path / 'verify', verify_only=True)
    restore_backup(archive, tmp_path / 'restored')
    with sqlite3.connect(database) as source, sqlite3.connect(tmp_path / 'restored' / 'data' / 'stock_sync.db') as restored:
        assert source.execute('SELECT revoked_at FROM app_shortcut_devices').fetchone()[0] is None
        assert restored.execute('SELECT revoked_at FROM app_shortcut_devices').fetchone()[0] is not None
        assert restored.execute('SELECT * FROM parent').fetchall() == [(1,)]
    assert hashlib.sha256(archive.read_bytes()).hexdigest() == before
    assert (tmp_path / 'restored' / 'storage' / 'documents' / 'contract.docx').read_bytes() == b'contract'

TENANT_ID = "c" * 32
LEGACY_ID = "00000000000000000000000000000001"


def _company_root(tmp_path: Path) -> tuple[Path, Path]:
    root = tmp_path / "source"
    platform_db = root / "data" / "stock_sync.db"
    tenant_db = root / "data" / "companies" / TENANT_ID / "stock_sync.db"
    tenant_storage = root / "storage" / "companies" / TENANT_ID
    for path, storage, contents, client, amount in (
        (platform_db, root / "storage", b"contract", "Legacy client", 100),
        (tenant_db, tenant_storage, b"tenant contract", "Tenant client", 200),
    ):
        document = storage / "documents" / "contract.docx"
        document.parent.mkdir(parents=True)
        document.write_bytes(contents)
        database = WebDatabase(db_path=path)
        card = database.create_crm_client_card({"document_name": client, "inn": "1000000001", "kpp": "000001001"})
        database.create_document(
            document_type="contract", number="SYN", client_source="local", counterparty_id=None,
            crm_client_id=card["id"], commercial_offer_id=None, client_name=client,
            document_date="2026-01-01", output_path="/" + document.relative_to(root).as_posix(),
            notes="", missing_fields="", created_by_user_id=None,
        )
        with database.transaction() as conn:
            conn.execute("""
                INSERT INTO users (id, username, password_hash, role, created_at, updated_at)
                VALUES (1, 'sample', '!', 'admin', '2026-01-01', '2026-01-01')
            """)
            conn.execute("INSERT INTO manager_accounts (id, user_id, display_name) VALUES (1, 1, 'Sample')")
            conn.execute("INSERT INTO manager_periods (manager_id, month) VALUES (1, '2026-01')")
            conn.execute("""
                INSERT INTO manager_sales (id, manager_id, month, date, client, amount, rate, created_by, updated_at)
                VALUES (1, 1, '2026-01', '2026-01-01', ?, ?, 0, 1, '2026-01-01')
            """, (client, amount))
    with sqlite3.connect(tenant_db) as conn:
        conn.execute("""
            CREATE TABLE company_database_identity (
                singleton INTEGER PRIMARY KEY CHECK (singleton = 1), company_id TEXT NOT NULL
            )
            """)
        conn.execute("INSERT INTO company_database_identity VALUES (1, ?)", (TENANT_ID,))
    with sqlite3.connect(platform_db) as conn:
        conn.executescript("""
            CREATE TABLE platform_companies (id TEXT PRIMARY KEY, name TEXT NOT NULL);
            CREATE TABLE platform_company_memberships (
                company_id TEXT REFERENCES platform_companies(id),
                user_id INTEGER REFERENCES users(id), role TEXT,
                PRIMARY KEY(company_id, user_id)
            );
        """)
        conn.executemany("INSERT INTO platform_companies VALUES (?, ?)", [(LEGACY_ID, "SM Techno"), (TENANT_ID, "SIRNICE")])
        conn.execute("INSERT INTO platform_company_memberships VALUES (?, 1, 'admin')", (TENANT_ID,))
    return root, tenant_db


def test_registered_company_backup_restores_colliding_data_and_private_files(tmp_path):
    root, tenant_db = _company_root(tmp_path)
    provisional = root / "storage" / "companies" / "provisional"
    provisional.mkdir()
    (provisional / "private.txt").write_bytes(b"exclude")
    with sqlite3.connect(tenant_db) as writer:
        writer.execute("PRAGMA journal_mode=WAL")
        writer.execute("UPDATE manager_sales SET amount = 201 WHERE id = 1")
        writer.commit()
        archive = create_backup(root, tmp_path / "backups", stored_storage_root="/storage")

    with tarfile.open(archive, "r:gz") as tar:
        names = tar.getnames()
        assert f"companies/{TENANT_ID}/stock_sync.db" in names
        assert not any(name.endswith(("-wal", "-shm")) or "provisional" in name for name in names)

    verify_target = tmp_path / "verify"
    restore_backup(archive, verify_target, verify_only=True, stored_storage_root="/storage")
    assert not verify_target.exists()
    for target in (tmp_path / "recovery-one", tmp_path / "recovery-two"):
        restore_backup(archive, target, stored_storage_root="/storage")
        with sqlite3.connect(target / "data" / "stock_sync.db") as platform:
            assert platform.execute("SELECT id, name FROM platform_companies ORDER BY id").fetchall() == [
                (LEGACY_ID, "SM Techno"), (TENANT_ID, "SIRNICE"),
            ]
            assert platform.execute("SELECT * FROM platform_company_memberships").fetchall() == [(TENANT_ID, 1, "admin")]
            assert platform.execute("SELECT id, document_name FROM crm_clients").fetchall() == [(1, "Legacy client")]
            assert platform.execute("SELECT id, amount FROM manager_sales").fetchall() == [(1, 100)]
        with sqlite3.connect(target / "data" / "companies" / TENANT_ID / "stock_sync.db") as tenant:
            assert tenant.execute("SELECT id, document_name FROM crm_clients").fetchall() == [(1, "Tenant client")]
            assert tenant.execute("SELECT id, amount FROM manager_sales").fetchall() == [(1, 201)]
        assert (target / "storage/documents/contract.docx").read_bytes() == b"contract"
        assert (target / "storage" / "companies" / TENANT_ID / "documents/contract.docx").read_bytes() == b"tenant contract"
        assert not (target / "storage/companies/provisional").exists()


@pytest.mark.parametrize("damage", ["missing", "malformed"])
def test_backup_refuses_invalid_registered_company_database(tmp_path, damage):
    root, tenant_db = _company_root(tmp_path)
    if damage == "missing":
        tenant_db.unlink()
    else:
        tenant_db.write_bytes(b"not sqlite")
    backups = tmp_path / "backups"
    with pytest.raises(RuntimeError, match="company database|SQLite"):
        create_backup(root, backups, stored_storage_root="/storage")
    assert not list(backups.glob("*.tar.gz"))


@pytest.mark.parametrize("damage,error", [
    ("missing_database", "company database"),
    ("malformed_database", "SQLite validation"),
    ("missing_file", "missing storage file"),
])
def test_restore_refuses_damaged_registered_company_before_creating_target(tmp_path, damage, error):
    root, _ = _company_root(tmp_path)
    archive = create_backup(root, tmp_path / "backups", stored_storage_root="/storage")
    database_name = f"companies/{TENANT_ID}/stock_sync.db"
    if damage == "missing_database":
        _remove_archive_member_and_update_manifest(archive, database_name)
    elif damage == "malformed_database":
        _replace_database_and_update_manifest(archive, database_name)
    else:
        _remove_archive_member_and_update_manifest(archive, f"storage/companies/{TENANT_ID}/documents/contract.docx")

    for verify_only in (True, False):
        target = tmp_path / "untouched"
        with pytest.raises(RuntimeError, match=error):
            restore_backup(archive, target, verify_only=verify_only, stored_storage_root="/storage")
        assert not target.exists()


def test_restored_application_access(tmp_path, monkeypatch):
    from stock_sync_web.company_context import CompanyAccessDenied, CompanyRegistry
    from stock_sync_web.crm_allocation import CrmAllocationRepository

    def service_at(root):
        return WebStockSyncService(
            db=WebDatabase(db_path=root / "data/stock_sync.db"),
            commercial_offer_storage_dir=root / "storage/commercial_offers",
            document_storage_dir=root / "storage/documents",
            onec_enabled=True,
        )

    source = tmp_path / "source"
    monkeypatch.setattr(service_module, "ROOT_DIR", source)
    platform = service_at(source)
    registry = CompanyRegistry(platform)
    owner = {"id": platform.create_user(username="backup-owner", password="synthetic-owner-password",
                                        role="admin", full_name="Owner")}
    member = {"id": platform.create_user(username="backup-member", password="synthetic-member-password",
                                         role="user", full_name="Member")}
    outsider = {"id": platform.create_user(username="backup-outsider", password="synthetic-outsider-password",
                                           role="user", full_name="Outsider")}
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    company_id = registry.create_company(owner, name="SIRNICE", operation_key="restore-test")["id"]
    registry.set_membership(owner, company_id, member["id"], "manager")
    tenant = registry.resolve(owner, company_id).service
    for service, name in ((platform, "Legacy buyer"), (tenant, "Tenant buyer")):
        record = service.db.create_crm_client_card({"document_name": name, "inn": "1000000001", "kpp": "000001001"})
        assert record["id"] == 1
        is_tenant = service is tenant
        if is_tenant:
            CrmAllocationRepository(service.db).change(owner["id"], record["id"], member["id"], None)
        storage = source / "storage" if service is platform else source / "storage" / "companies" / company_id
        file = storage / "commercial_offers" / "offer.xlsx"
        file.write_text(name, encoding="utf-8")
        offer_id = service.db.create_commercial_offer(
            number="SYN-1", client_source="crm" if is_tenant else "manual", counterparty_id=None,
            crm_client_id=record["id"] if is_tenant else None,
            client_name=name, offer_date="2026-01-01", source_filename=None, source_path=None,
            output_path=str(file.relative_to(source)), notes="",
            lines=[{"row_no": 1, "article": "SYN-1", "name": name, "qty": 1, "price_vat": 1, "amount_vat": 1}],
            created_by_user_id=member["id"],
        )
        assert offer_id == 1

    archive = create_backup(source, tmp_path / "backups")
    restored_root = tmp_path / "restored"
    restore_backup(archive, restored_root)
    monkeypatch.setattr(service_module, "ROOT_DIR", restored_root)
    restored_registry = CompanyRegistry(service_at(restored_root))
    with pytest.raises(CompanyAccessDenied):
        restored_registry.resolve(outsider, company_id)
    for selected, expected_name in ((None, "Legacy buyer"), (company_id, "Tenant buyer")):
        context = restored_registry.resolve(member, selected)
        assert context.actor["role"] == "user"
        assert [row["document_name"] for row in context.service.db.list_crm_clients()] == [expected_name]
        file, _ = context.service.resolve_commercial_offer_file_for_user(
            offer_id=1, user_id=context.actor["id"], is_admin=False, kind="output",
        )
        assert file.read_text(encoding="utf-8") == expected_name


@pytest.mark.parametrize("damage,error", [
    ("swapped", "company database identity"),
    ("unbound", "company database identity"),
    ("incomplete", "company database schema"),
])
def test_recovery_rejects_replaced_tenant_database(tmp_path, monkeypatch, damage, error):
    from stock_sync_web.company_context import CompanyRegistry

    source = tmp_path / "source"
    platform = WebStockSyncService(
        db=WebDatabase(db_path=source / "data/stock_sync.db"),
        commercial_offer_storage_dir=source / "storage/commercial_offers",
        document_storage_dir=source / "storage/documents",
        onec_enabled=False,
    )
    registry = CompanyRegistry(platform)
    owner = {"id": platform.create_user(username="backup-owner", password="synthetic-owner-password",
                                        role="admin", full_name="Owner")}
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    company_id = registry.create_company(owner, name="SIRNICE", operation_key="restore-original")["id"]
    company_database = registry.resolve(owner, company_id).service.db.db_path
    other_id = registry.create_company(owner, name="Other", operation_key="restore-other")["id"]
    other_database = registry.resolve(owner, other_id).service.db.db_path
    archive = create_backup(source, tmp_path / "backups")

    replacement = tmp_path / "replacement.db"
    if damage == "swapped":
        replacement_payload = other_database.read_bytes()
    else:
        if damage == "unbound":
            WebDatabase(db_path=replacement)
        else:
            with sqlite3.connect(replacement) as conn:
                conn.execute("CREATE TABLE users (id INTEGER PRIMARY KEY)")
                conn.execute("CREATE TABLE company_database_identity (singleton INTEGER PRIMARY KEY, company_id TEXT NOT NULL)")
                conn.execute("INSERT INTO company_database_identity VALUES (1, ?)", (company_id,))
        replacement_payload = replacement.read_bytes()
    _replace_database_and_update_manifest(archive, f"companies/{company_id}/stock_sync.db", replacement_payload)
    existing_target = tmp_path / "existing"
    existing_target.mkdir()
    marker = existing_target / "keep.txt"
    marker.write_text("untouched", encoding="utf-8")
    with pytest.raises(RuntimeError, match=error):
        restore_backup(archive, existing_target)
    assert list(existing_target.iterdir()) == [marker]
    assert marker.read_text(encoding="utf-8") == "untouched"
    with pytest.raises(RuntimeError, match=error):
        restore_backup(archive, tmp_path / "never-created", verify_only=True)
    assert not (tmp_path / "never-created").exists()

    company_database.write_bytes(replacement_payload)
    with pytest.raises(RuntimeError, match=error):
        create_backup(source, tmp_path / "rejected-backups")
    assert not list((tmp_path / "rejected-backups").glob("*.tar.gz"))
    with pytest.raises(RuntimeError, match=error):
        registry.resolve(owner, company_id)
    with pytest.raises(RuntimeError, match=error):
        CompanyRegistry(platform).resolve(owner, company_id)
    assert company_database.read_bytes() == replacement_payload
