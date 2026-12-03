from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest

from stock_sync_web.company_context import LEGACY_COMPANY_ID
from tests.auth.conftest import INITIAL_ADMIN_PASSWORD


PASSWORD = "synthetic-observer-password"


@pytest.fixture
def observer_access(auth_api, monkeypatch):
    http = auth_api.client
    administrator = auth_api.service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(administrator["id"]))
    admin = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    response = http.post("/api/users", headers=admin, json={
        "username": "observation", "fullName": "Наблюдатель", "password": PASSWORD,
        "role": "observer",
    })
    assert response.status_code == 200, response.text
    user = response.json()["user"]
    assert user["role"] == "observer"
    seen = auth_api.bearer(auth_api.login("observation", PASSWORD))
    return http, admin, seen, user["id"]


def test_observer_must_receive_company_access_and_loses_it_in_current_session(observer_access):
    http, admin, observed, user_id = observer_access
    assert http.get("/api/auth/me", headers=observed).json()["user"]["role"] == "observer"
    assert http.get("/api/companies", headers=observed).json() == {"items": [], "isOwner": False}
    assert http.get("/api/meta", headers=observed).status_code == 403
    tenant = http.post("/api/companies", headers=admin, json={
        "name": "SIRNICE",
        "operationKey": "observer-test",
        "requisites": {"document_name": "ООО Синтетическая организация", "inn": "1000000001"},
    })
    assert tenant.status_code == 200, tenant.text
    tenant_id = tenant.json()["id"]
    grant = f"/api/companies/{tenant_id}/members/{user_id}"
    assert http.put(grant, headers=admin, json={"role": "observer"}).status_code == 200
    assert http.get("/api/meta", headers={**observed, "X-Company-Id": tenant_id}).status_code == 200
    assert http.get("/api/meta", headers=observed).status_code == 403
    assert http.put(f"/api/companies/{LEGACY_COMPANY_ID}/members/{user_id}",
                    headers=admin, json={"role": "observer"}).status_code == 200
    listed = http.get("/api/companies", headers=observed).json()
    assert {company["id"]: company["role"] for company in listed["items"]} == {
        LEGACY_COMPANY_ID: "observer", tenant_id: "observer",
    }
    assert http.delete(grant, headers=admin).status_code == 200
    assert http.get("/api/meta", headers={**observed, "X-Company-Id": tenant_id}).status_code == 403
    assert http.get("/api/meta", headers=observed).status_code == 200


def test_observer_reads_admin_data_but_cannot_write_or_reveal_credentials(observer_access, auth_api):
    http, admin, observer, user_id = observer_access
    endpoint = f"/api/companies/{LEGACY_COMPANY_ID}/members/{user_id}"
    assert http.put(endpoint, headers=admin, json={"role": "observer"}).status_code == 200
    auth_api.service.db.save_settings({"synthetic_private_key": "test-only-private-value"})
    person = http.post("/api/users", headers=admin, json={
        "username": "colleague", "password": PASSWORD,
        "role": "user", "onecUsername": "integration-user", "onecPassword": PASSWORD,
    }).json()["user"]
    users = http.get("/api/users", headers=observer)
    assert users.status_code == 200, users.text
    listed = next(user for user in users.json()["items"] if user["id"] == person["id"])
    assert listed["onecUsername"] == ""
    settings = http.get("/api/settings/system", headers=observer)
    assert settings.status_code == 200, settings.text
    assert "synthetic_private_key" not in settings.json()
    assert http.get("/api/crm/tabs", headers=observer, params={"ownerId": person["id"]}).status_code == 200
    assert http.get("/api/crm/primary-archive", headers=observer).status_code == 200
    assert http.get("/api/admin/dashboard/sales", headers=observer).status_code == 200
    assert http.get("/api/bank-statements/uploads", headers=observer).status_code == 200
    for method, url, payload in (
        ("POST", f"/api/users/{person['id']}/reveal-app-password", None),
        ("POST", f"/api/users/{person['id']}/reveal-onec-password", None),
        ("POST", "/api/crm/clients", {"documentName": "Should not exist", "isBuyer": True}),
        ("PATCH", f"/api/users/{person['id']}", {"role": "admin"}),
        ("DELETE", endpoint, None),
        ("PUT", "/api/settings/system", {"vat_percent": "0"}),
        ("POST", "/api/stock/shortcut-devices", {"label": "Read only"}),
        ("POST", "/api/manager/changes", {"kind": "sale", "version": 0}),
    ):
        response = http.request(method, url, headers=observer, json=payload)
        assert response.status_code == 403, (url, response.text)
    assert http.get("/api/companies", headers=observer).json()["items"][0]["role"] == "observer"
    assert http.post("/api/auth/logout", headers=observer).status_code == 200
    assert http.get("/api/auth/me", headers=observer).status_code == 401


def test_observer_reads_tenant_documents_and_queued_jobs_without_business_writes(observer_access, auth_api, monkeypatch):
    from stock_sync_web.assistant_repository import AssistantRepository

    http, admin, observer, user_id = observer_access
    response = http.post("/api/companies", headers=admin, json={
        "name": "SIRNICE", "operationKey": "observer-documents",
        "requisites": {"document_name": "Synthetic company", "inn": "1000000001"},
    })
    assert response.status_code == 200
    company_id = response.json()["id"]
    company_header = {"X-Company-Id": company_id}
    as_admin, as_observer = {**admin, **company_header}, {**observer, **company_header}
    assert http.put(f"/api/companies/{company_id}/members/{user_id}",
                    headers=admin, json={"role": "observer"}).status_code == 200
    db = auth_api.api.get_company_registry()._service(company_id).db
    admin_id = auth_api.service.db.get_user_by_username("admin")["id"]
    card = db.create_crm_client_card({"document_name": "Synthetic client", "is_buyer": True})
    client = f"/api/crm/clients/{card['id']}"
    content = b"SYNTHETIC-ARTICLES"
    attachment = http.post(f"{client}/document-assets", headers=as_admin,
                           files={"file": ("sample.txt", content, "text/plain")},
                           data={"role": "attachment"})
    assert attachment.status_code == 200, attachment.text
    asset_id = attachment.json()["id"]
    jobs = AssistantRepository(db)
    job = jobs.create_job(admin_id, "articles", card["id"], [asset_id])
    scheduled = []
    monkeypatch.setattr(auth_api.api, "_schedule_document_extraction", lambda *args: scheduled.append(args))

    assert http.get(client, headers=as_observer).status_code == 200
    assert http.get(f"{client}/documents", headers=as_observer).json()["attachments"][0]["id"] == asset_id
    read = http.get(f"/api/document-assets/{asset_id}/download", headers=as_observer)
    assert read.status_code == 200 and read.content == content
    assert http.get(f"/api/document-assets/{asset_id}/download", headers=observer).status_code == 403
    job_url = f"/api/document-assistant/jobs/{job['id']}"
    assert http.get(job_url, headers=as_observer).json()["status"] == "queued"
    assert not scheduled
    assert jobs.get_job(job["id"])["version"] == job["version"]
    with db.transaction() as conn:
        assert not conn.execute("SELECT 1 FROM client_document_state WHERE crm_client_id=?", (card["id"],)).fetchone()
        assert not conn.execute("SELECT 1 FROM crm_sync_state WHERE crm_client_id=?", (card["id"],)).fetchone()


def test_observer_migration_preserves_existing_memberships_and_pre_migration_backup(auth_api, monkeypatch):
    from sqlite3 import connect
    from stock_sync_web.company_context import CompanyRegistry

    http = auth_api.client
    administrator = auth_api.service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(administrator["id"]))
    admin = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    colleague = auth_api.service.create_user(
        username="retained-manager", password=PASSWORD, role="user", full_name="Retained Manager",
    )
    company = http.post("/api/companies", headers=admin, json={
        "name": "SIRNICE", "operationKey": "observer-migration",
        "requisites": {"document_name": "Synthetic company", "inn": "1000000001"},
    }).json()["id"]
    assert http.put(f"/api/companies/{company}/members/{colleague}",
                    headers=admin, json={"role": "manager"}).status_code == 200
    db = auth_api.service.db
    with db.transaction(immediate=True) as conn:
        conn.execute("ALTER TABLE platform_company_memberships RENAME TO new_memberships")
        conn.execute("""CREATE TABLE platform_company_memberships (
                        company_id TEXT NOT NULL REFERENCES platform_companies(id),
                        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'revoked')),
                        PRIMARY KEY (company_id, user_id)
                    )""")
        conn.execute(
            "INSERT INTO platform_company_memberships SELECT company_id, user_id, role FROM new_memberships"
        )
        conn.execute("DROP TABLE new_memberships")
    with db.transaction() as conn:
        original = [tuple(row) for row in conn.execute(
            "SELECT * FROM platform_company_memberships ORDER BY company_id, user_id")]
        assert any(row[1:] == (colleague, "manager") for row in original)
        with connect(auth_api.data_dir / "pre-observer-backup.db") as backup:
            conn.backup(backup)

    recovered = CompanyRegistry(auth_api.service)
    auth_api.service.__dict__["company_registry"] = recovered
    for _ in range(2):
        CompanyRegistry(auth_api.service)
        with db.transaction() as conn:
            assert [tuple(row) for row in conn.execute(
                "SELECT company_id, user_id, role, can_view_colleague_requests FROM platform_company_memberships "
                "ORDER BY company_id, user_id")] == [(*row, 1) for row in original]
            assert not conn.execute("PRAGMA foreign_key_check").fetchall()

    created = http.post("/api/users", headers=admin, json={"username": "post-migration", "role": "observer", "password": PASSWORD})
    assert created.status_code == 200
    new_id = created.json()["user"]["id"]
    candidates = http.get(f"/api/companies/{company}/candidates", headers=admin).json()["items"]
    assert next(item for item in candidates if item["userId"] == new_id)["platformRole"] == "observer"
    assert http.put(f"/api/companies/{company}/members/{new_id}", headers=admin, json={"role": "observer"}).status_code == 200

    with connect(auth_api.data_dir / "pre-observer-backup.db") as backup:
        assert backup.execute("SELECT * FROM platform_company_memberships ORDER BY company_id, user_id").fetchall() == original
        assert not backup.execute("SELECT 1 FROM users WHERE role='observer'").fetchall()
        assert backup.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


def test_transition_to_observer_does_not_restore_old_company_privileges(observer_access, auth_api):
    http, admin, _, _ = observer_access
    account = http.post("/api/users", headers=admin, json={
        "username": "role-transition", "password": PASSWORD, "role": "user",
    }).json()["user"]
    user_id = account["id"]
    company = http.post("/api/companies", headers=admin, json={
        "name": "SIRNICE", "operationKey": "observer-transition",
        "requisites": {"document_name": "Synthetic company", "inn": "1000000001"},
    }).json()["id"]
    member = f"/api/companies/{company}/members/{user_id}"
    assert http.put(member, headers=admin, json={"role": "admin"}).status_code == 200
    session = auth_api.bearer(auth_api.login(account["username"], PASSWORD))
    tenant = {**session, "X-Company-Id": company}
    assert http.get("/api/settings/system", headers=tenant).status_code == 200

    assert http.patch(f"/api/users/{user_id}", headers=admin, json={"role": "observer"}).status_code == 200
    assert http.get("/api/companies", headers=session).json()["items"] == []
    assert http.get("/api/settings/system", headers=tenant).status_code == 403
    assert http.patch(f"/api/users/{user_id}", headers=admin, json={"fullName": "Observer edited"}).json()["user"]["role"] == "observer"
    assert http.patch(f"/api/users/{user_id}", headers=admin, json={"role": "user"}).status_code == 200
    assert http.get("/api/settings/system", headers=tenant).status_code == 403



def test_profile_patch_does_not_overwrite_a_concurrently_changed_role(observer_access, auth_api, monkeypatch):
    http, admin, _, _ = observer_access
    created = http.post("/api/users", headers=admin, json={
        "username": "profile-edit", "password": PASSWORD, "role": "user",
    })
    user_id = created.json()["user"]["id"]
    account_url = f"/api/users/{user_id}"
    membership_url = f"/api/companies/{LEGACY_COMPANY_ID}/members/{user_id}"
    profile_ready = Event()
    role_saved = Event()
    update = auth_api.service.update_user_account

    def pause_profile_update(**kwargs):
        if kwargs["full_name"] == "Updated profile":
            profile_ready.set()
            assert role_saved.wait(10)
        return update(**kwargs)

    monkeypatch.setattr(auth_api.service, "update_user_account", pause_profile_update)
    with ThreadPoolExecutor(max_workers=1) as pool:
        profile = pool.submit(http.patch, account_url, headers=admin, json={"fullName": "Updated profile"})
        try:
            assert profile_ready.wait(10)
            assert http.patch(account_url, headers=admin, json={"role": "observer"}).status_code == 200
            assert http.put(membership_url, headers=admin, json={"role": "observer"}).status_code == 200
        finally:
            role_saved.set()
        updated = profile.result(timeout=10)
    assert updated.status_code == 200, updated.text
    assert updated.json()["user"]["role"] == "observer"
    assert updated.json()["user"]["fullName"] == "Updated profile"
    observer = auth_api.bearer(auth_api.login("profile-edit", PASSWORD))
    assert http.get("/api/companies", headers=observer).json()["items"][0]["role"] == "observer"


def test_observer_can_read_sales_history_and_snapshots_without_manager_write_access(observer_access, auth_api):
    http, admin, observer, user_id = observer_access
    assert http.put(f"/api/companies/{LEGACY_COMPANY_ID}/members/{user_id}", headers=admin,
                    json={"role": "observer"}).status_code == 200
    created = http.post("/api/users", headers=admin, json={
        "username": "history-seller", "password": PASSWORD, "role": "user",
    })
    assert created.status_code == 200, created.text
    seller = auth_api.bearer(auth_api.login("history-seller", PASSWORD))
    month = "2026-10"
    manager_id = http.get("/api/manager/dashboard", headers=seller, params={"month": month}).json()["account"]["id"]
    base = {"managerId": manager_id, "month": month, "reason": "Synthetic history"}
    terms = {**base, "version": 0, "kind": "terms", "plan": 1000, "fixed": 200, "rate": 100, "mode": "plan"}
    close = {**base, "version": 1, "kind": "close"}
    for change in (terms, close):
        assert http.post("/api/manager/changes", headers=admin, json=change).status_code == 200
    snapshots = f"/api/manager/snapshots?managerId={manager_id}&month={month}"
    snapshot_id = http.get(snapshots, headers=admin).json()[0]["id"]
    for path in (f"/api/manager/history?managerId={manager_id}&month={month}", snapshots,
                 f"/api/manager/snapshots/{snapshot_id}"):
        expected = http.get(path, headers=admin)
        assert expected.status_code == 200
        result = http.get(path, headers=observer)
        assert result.status_code == 200, result.text
        assert result.json() == expected.json()
        assert http.get(path, headers=seller).status_code == 403
    assert http.post("/api/manager/changes", headers=observer, json=close).status_code == 403
