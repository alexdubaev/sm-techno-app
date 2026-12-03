from tests.auth.conftest import INITIAL_ADMIN_PASSWORD


def test_company_supplier_is_explicit_and_loses_access_in_open_session(auth_api, monkeypatch):
    platform = auth_api.service
    client = auth_api.client
    owner = platform.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    owner_headers = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    tenant = auth_api.api.get_company_registry().create_company(
        owner, name="Synthetic company", operation_key="supplier-test",
    )["id"]
    legacy = auth_api.api.LEGACY_COMPANY_ID
    password = "supplier-test-password"
    created = client.post("/api/users", headers=owner_headers, json={
        "username": "buyer", "appPassword": password, "role": "supplier", "fullName": "Buyer",
    })
    assert created.status_code == 200, created.text
    user_id = created.json()["user"]["id"]
    worker = auth_api.bearer(auth_api.login("buyer", password))
    assert client.get("/api/companies", headers=worker).json()["items"] == []
    assert client.get("/api/meta", headers=worker).status_code == 403
    for company_id in (legacy, tenant):
        url = f"/api/companies/{company_id}/members/{user_id}"
        response = client.put(url, headers=owner_headers, json={"role": "supplier"})
        assert response.status_code == 200, response.text
        headers = {**worker, "X-Company-Id": company_id}
        assert client.get("/api/meta", headers=headers).status_code == 403
        assert client.get(f"/api/companies/{company_id}/seller", headers=headers).status_code == 403
    assert {row["id"]: row["role"] for row in client.get("/api/companies", headers=worker).json()["items"]} == {
        legacy: "supplier", tenant: "supplier",
    }
    assert client.delete(f"/api/companies/{tenant}/members/{user_id}", headers=owner_headers).status_code == 200
    assert [row["id"] for row in client.get("/api/companies", headers=worker).json()["items"]] == [legacy]


def test_colleague_grant_is_per_company_current_and_admin_only(auth_api, monkeypatch):
    platform = auth_api.service
    client = auth_api.client
    owner = platform.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    owner_headers = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    registry = auth_api.api.get_company_registry()
    tenant = registry.create_company(owner, name="Synthetic company", operation_key="colleague-test")["id"]
    legacy = auth_api.api.LEGACY_COMPANY_ID
    password = "worker-test-password"
    user_id = platform.create_user(username="worker", password=password, role="user", full_name="Worker")
    actor = {"id": user_id}
    registry.set_membership(owner, tenant, user_id, "manager")
    worker = auth_api.bearer(auth_api.login("worker", password))
    assert registry.resolve(actor, tenant).can_view_colleague_requests is True
    assert registry.resolve(actor, legacy).can_view_colleague_requests is True
    url = f"/api/companies/{legacy}/members/{user_id}/requests-permissions"
    payload = {"canViewColleagueRequests": False}
    assert client.patch(url, headers=worker, json=payload).status_code == 403
    assert client.patch(url, headers=owner_headers, json=payload).status_code == 200
    assert registry.resolve(actor, legacy).can_view_colleague_requests is False
    assert registry.resolve(actor, tenant).can_view_colleague_requests is True
    members = client.get(f"/api/companies/{legacy}/members", headers=owner_headers).json()["items"]
    assert next(item for item in members if item["userId"] == user_id)["canViewColleagueRequests"] is False
