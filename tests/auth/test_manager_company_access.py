import sqlite3
from io import BytesIO

import pytest
from openpyxl import load_workbook

from stock_sync_web.crm_allocation import CrmAllocationRepository

from tests.auth.test_company_context import _owner


PASSWORD = "synthetic-manager-password"


@pytest.fixture
def company_access(auth_api, monkeypatch):
    owner, owner_headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    legacy = auth_api.api.LEGACY_COMPANY_ID
    sirnice = registry.create_company(owner, name="SIRNICE", operation_key="manager-company-access")["id"]
    return owner, owner_headers, registry, legacy, sirnice


def create_manager(http, admin, username, access=None):
    return http.post("/api/users", headers=admin, json={
        "username": username, "role": "user", "password": PASSWORD,
        **({"managerCompanyAccess": access} if access is not None else {}),
    })


def assert_companies(auth_api, headers, expected):
    response = auth_api.client.get("/api/companies", headers=headers)
    assert response.status_code == 200
    assert {company["id"] for company in response.json()["items"]} == set(expected)


def test_new_manager_has_only_selected_companies(auth_api, company_access, monkeypatch):
    _, admin, registry, legacy, sirnice = company_access
    http = auth_api.client
    write = registry._persist_membership
    checked = []

    def assert_uncommitted(conn, company_id, user_id, role, **options):
        if company_id == legacy and role == "revoked":
            with sqlite3.connect(auth_api.service.db.db_path) as independent:
                assert independent.execute("SELECT id FROM users WHERE id=?", (user_id,)).fetchone() is None
                checked.append(user_id)
        write(conn, company_id, user_id, role, **options)

    monkeypatch.setattr(registry, "_persist_membership", assert_uncommitted)
    for username, ids in (("manager-sirnice", [sirnice]), ("manager-legacy", [legacy]),
                          ("manager-both", [legacy, sirnice])):
        response = create_manager(http, admin, username, dict.fromkeys(ids, True))
        assert response.status_code == 200, response.text
        user = response.json()["user"]
        assert user["managerCompanyAccess"] == {key: key in ids for key in (legacy, sirnice)}
        assert_companies(auth_api, auth_api.bearer(auth_api.login(username, PASSWORD)), ids)
    assert len(checked) == 1

    rejected = create_manager(http, admin, "manager-rollback", {sirnice: True, "unknown": True})
    assert rejected.status_code == 403
    assert auth_api.service.db.get_user_by_username("manager-rollback") is None


def test_open_session_rechecks_company_and_existing_membership_choice(auth_api, company_access):
    owner, admin, registry, legacy, sirnice = company_access
    http = auth_api.client
    response = create_manager(http, admin, "manager-session", {legacy: True, sirnice: True})
    assert response.status_code == 200, response.text
    user_id = response.json()["user"]["id"]
    manager = auth_api.bearer(auth_api.login("manager-session", PASSWORD))
    target = http.post("/api/crm/clients", headers={**manager, "X-Company-Id": legacy},
                       json={"documentName": "Синтетическая карточка"})
    assert target.status_code == 201, target.text
    client_id = target.json()["client"]["id"]
    tenant_db = registry.resolve(owner, sirnice).service.db
    allowed = tenant_db.create_crm_client_card({"document_name": "Клиент SIRNICE", "is_buyer": True})
    CrmAllocationRepository(tenant_db).change(owner["id"], allowed["id"], user_id, None)
    account_url = f"/api/users/{user_id}"
    device = http.post("/api/stock/shortcut-devices", headers=manager, json={"label": "Synthetic iPhone"})
    assert device.status_code == 200
    device_id = device.json()["device"]["id"]
    edited = http.patch(account_url, headers=admin, json={"fullName": "Тестовый менеджер", "onecUsername": "still-present"})
    assert edited.status_code == 200
    assert_companies(auth_api, manager, [legacy, sirnice])
    registry.set_requests_permissions(owner, legacy, user_id, can_view_colleague_requests=False)

    removed = http.patch(account_url, headers=admin, json={"managerCompanyAccess": {legacy: False}})
    assert removed.status_code == 200, removed.text
    assert removed.json()["user"]["fullName"] == "Тестовый менеджер"
    assert removed.json()["user"]["onecUsername"] == "still-present"
    assert removed.json()["user"]["isActive"]
    assert_companies(auth_api, manager, [sirnice])
    with auth_api.service.db.connect() as conn:
        assert conn.execute("SELECT revoked_at FROM app_shortcut_devices WHERE id=?", (device_id,)).fetchone()[0]
    for route in ("/api/crm/clients", f"/api/crm/clients/{client_id}", "/api/crm/export?scope=all"):
        assert http.get(route, headers={**manager, "X-Company-Id": legacy}).status_code == 403
    assert http.post("/api/crm/export", headers={**manager, "X-Company-Id": legacy},
                     json={"clientIds": [client_id]}).status_code == 403
    tenant = {**manager, "X-Company-Id": sirnice}
    visible = http.get("/api/crm/clients?primaryOnly=true", headers=tenant)
    assert visible.status_code == 200 and [row["id"] for row in visible.json()["items"]] == [allowed["id"]]
    for export in (
        http.get("/api/crm/export?scope=all", headers=tenant),
        http.post("/api/crm/export", headers=tenant, json={"clientIds": [allowed["id"]]}),
    ):
        assert export.status_code == 200
        book = load_workbook(BytesIO(export.content), read_only=True)
        try:
            assert [row[0] for row in book["Клиенты"].iter_rows(min_row=2, values_only=True)] == ["Клиент SIRNICE"]
        finally:
            book.close()

    assert http.delete(f"/api/companies/{legacy}/members/{user_id}", headers=admin).status_code == 200
    denied_device = http.post("/api/stock/shortcut-devices", headers=manager, json={"label": "After revocation"})
    assert denied_device.status_code == 403
    restored = http.patch(account_url, headers=admin, json={"managerCompanyAccess": {legacy: True}})
    assert restored.status_code == 200
    assert_companies(auth_api, manager, [legacy, sirnice])
    staff = auth_api.service.db.get_user_by_username("manager-session")
    assert not registry.resolve(staff, legacy).can_view_colleague_requests
    assert http.get(f"/api/crm/clients/{client_id}", headers={**manager, "X-Company-Id": legacy}).status_code == 200


def test_delegated_admin_cannot_change_other_company_or_protected_roles(auth_api, company_access):
    _, admin, _, legacy, sirnice = company_access
    http = auth_api.client
    auth_api.service.create_user(username="only-legacy-admin", password=PASSWORD, role="admin", full_name="")
    delegated = auth_api.bearer(auth_api.login("only-legacy-admin", PASSWORD))
    created = create_manager(http, admin, "manager-private-other-company", {sirnice: True})
    assert created.status_code == 200
    user_id = created.json()["user"]["id"]
    result = http.get("/api/users", headers=delegated)
    assert result.status_code == 200
    entry = next(user for user in result.json()["items"] if user["id"] == user_id)
    assert entry["managerCompanyAccess"] == {legacy: False}
    assert http.patch(f"/api/users/{user_id}", headers=delegated, json={
        "managerCompanyAccess": {legacy: True},
    }).status_code == 403
    response = http.patch(f"/api/users/{user_id}", headers=delegated, json={
        "managerCompanyAccess": {legacy: True, sirnice: False},
        "managerCompanyUsername": "manager-private-other-company",
    })
    assert response.status_code == 403
    assert_companies(auth_api, auth_api.bearer(auth_api.login("manager-private-other-company", PASSWORD)), [sirnice])
    denied = create_manager(http, delegated, "manager-denied-other-company", {sirnice: True})
    assert denied.status_code == 403
    assert auth_api.service.db.get_user_by_username("manager-denied-other-company") is None

    observer = auth_api.service.create_user(username="protected-observer", password=PASSWORD, role="observer", full_name="")
    for protected_id in (observer, auth_api.api.CompanyRegistry.owner_user_id()):
        assert http.patch(f"/api/users/{protected_id}", headers=admin,
                          json={"managerCompanyAccess": {legacy: False}}).status_code == 403
