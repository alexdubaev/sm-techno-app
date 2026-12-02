from concurrent.futures import ThreadPoolExecutor

import pytest

from stock_sync_web.database import WebDatabase


def test_allocation_is_atomic_and_replays(tmp_path):
    from stock_sync_web.crm_allocation import AllocationConflict, CrmAllocationRepository
    db = WebDatabase(tmp_path / "crm.db")
    db.initialize()
    admin = db.create_user(username="admin-test", password="test-pass", role="admin")
    managers = [db.create_user(username=f"user-{i}", password="test-pass", role="user") for i in range(3)]
    with db.transaction() as conn:
        conn.executemany("INSERT INTO crm_clients(name,city,created_at,updated_at) VALUES (?,?, 't', 't')",
                         [(f"Client-{i}", "Санкт-Петербург") for i in range(30)] + [("Outside", "Москва")])
    repo = CrmAllocationRepository(db)
    payload = dict(managerIds=managers, perManager=10, cityOrRegion="санкт-петербург")
    assert repo.preview(admin, payload)["available"] == 30

    def commit(key):
        try:
            return repo.commit(admin, payload, key)
        except AllocationConflict as exc:
            return exc.detail

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(commit, ["first", "second"]))
    success = next(result for result in results if "allocations" in result)
    failure = next(result for result in results if "allocations" not in result)
    assert failure["available"] == 0
    assert {row["managerId"]: len(row["clientIds"]) for row in success["allocations"]} == dict.fromkeys(managers, 10)
    ids = [client for row in success["allocations"] for client in row["clientIds"]]
    assert set(ids) == set(range(1, 31))
    assert commit("first" if results[0] == success else "second") == success

def test_queue_import_uses_company_cards_and_detects_replay(tmp_path):
    from stock_sync_web.crm_allocation import CrmAllocationRepository
    from stock_sync_web.crm_repository import CrmRepository
    from tests.test_crm_import import workbook

    db = WebDatabase(tmp_path / "intake.db")
    db.initialize()
    db.crm_allocation_enabled = True
    admin = db.create_user(username="admin-a", password="test-pass", role="admin")
    another_admin = db.create_user(username="admin-b", password="test-pass", role="admin")
    manager = db.create_user(username="user-a", password="test-pass", role="user")
    crm = CrmRepository(db)
    content = workbook([{"Компания": "Новая компания", "Город": "Казань"}],
                       [{"Компания": "Новая компания", "Контактное лицо": "Мария", "Телефон": "555-0101"}])
    preview = crm.preview_excel_import_for_actor(actor_id=admin, owner_id=admin, content=content)
    assert (preview["clientsToCreate"], preview["clientsToAssign"], preview["contactsToCreate"]) == (1, 0, 1)
    crm.import_excel_for_actor(actor_id=admin, owner_id=admin, content=content)
    flows = CrmAllocationRepository(db)
    assert [row["name"] for row in flows.queue(admin)["items"]] == ["Новая компания"]
    repeat = crm.import_excel_for_actor(actor_id=another_admin, owner_id=another_admin, content=content)
    assert (repeat["clientsToCreate"], repeat["unchangedClients"], repeat["contactsToCreate"]) == (0, 1, 0)
    with pytest.raises(PermissionError):
        crm.preview_excel_import_for_actor(actor_id=manager, owner_id=manager, content=content)

def test_transfer_day_receipt_requires_manual_adjudication_and_preserves_posted_sales(bank, monkeypatch):
    from datetime import datetime, timezone
    from stock_sync_web import crm_allocation
    from stock_sync_web.bank_assignment_repository import BankAssignmentRepository
    from tests.support.bank_statement_fixture import make_statement

    db, ledger, admin, first, managers, first_account, account, clients = bank
    db.crm_allocation_enabled = True
    second_user = db.create_user(username="second-manager", password="test-pass", role="user")
    second_account = managers.dashboard(db.get_user_by_id(second_user), None, "2026-11")["account"]["id"]
    managers.mutate(admin, second_account, "2026-11", dict(kind="terms", version=0, plan=0, fixed=0,
                    rate=1000, mode="always", reason="Тестовые условия"))
    current_time = datetime(2026, 11, 5, 6, tzinfo=timezone.utc)

    class TestClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return current_time.astimezone(tz)

    def selection(op):
        return dict(operationId=op["id"], version=op["version"], fingerprint=op["fingerprint"])

    monkeypatch.setattr(crm_allocation, "datetime", TestClock)
    allocations = crm_allocation.CrmAllocationRepository(db)
    for client_id in clients[:2]:
        allocations.change(admin["id"], client_id, first["id"], None)
    upload = ledger.upload(admin, account, "migration-bank.xlsx", make_statement())
    posted = next(op for op in upload["operations"] if op["clientId"] == clients[0])
    pending = next(op for op in upload["operations"] if op["clientId"] == clients[1])
    ledger.commit(admin, [selection(posted)], "before-client-transfer")

    current_time = datetime(2026, 11, 6, 7, tzinfo=timezone.utc)
    for client_id in clients[:2]:
        allocations.change(admin["id"], client_id, second_user, first["id"])
    with db.transaction() as conn:
        resolve = BankAssignmentRepository.resolve_payment_assignment
        assert resolve(conn, clients[1], "2026-11-05")["assignment"]["manager_id"] == first_account
        assert resolve(conn, clients[1], "2026-11-06")["assignment"] is None
        assert resolve(conn, clients[1], "2026-11-07")["assignment"]["manager_id"] == second_account
    refreshed = {op["id"]: op for op in ledger.refresh_upload(admin, upload["id"])["operations"]}
    assert refreshed[posted["id"]]["managerId"] == first_account
    pending = refreshed[pending["id"]]
    assert pending["status"] == "manager_missing" and pending["companyCanConfirm"]
    ledger.commit(admin, [selection(pending)], "company-only-same-day")
    proposal = ledger.preview_sale_manager(admin, "bank", pending["id"], {"managerId": second_account})
    assert proposal["canSave"], proposal["problem"]
    result = ledger.assign_sale_manager(admin, "bank", pending["id"], dict(managerId=second_account,
        proposalToken=proposal["token"], idempotencyKey="resolved-same-day"))
    assert result["managerId"] == second_account
    assert managers.dashboard(first, None, "2026-11")["summary"]["count"] == 1
    assert len(allocations.history(admin["id"], clients[1])) == 2


from tests.test_bank_repository import bank
