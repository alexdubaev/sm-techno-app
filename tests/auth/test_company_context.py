from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from zipfile import ZipFile

import pytest
from docx import Document
from openpyxl import Workbook, load_workbook

from stock_sync_web.company_context import CompanyRegistry
from tests.auth.conftest import INITIAL_ADMIN_PASSWORD
from tests.support.bank_statement_fixture import SYNTHETIC_OWNER_INN, make_statement


def _owner(auth_api, monkeypatch):
    actor = auth_api.service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(actor["id"]))
    return actor, auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))


def test_temporary_offer_seller_is_text_only_and_scoped_to_one_company(auth_api, monkeypatch):
    actor, headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(actor, name="SIRNICE", operation_key="fallback-company")
    other = registry.create_company(actor, name="Other company", operation_key="other-company")
    monkeypatch.setenv("SM_TECHNO_OFFER_SELLER_FALLBACK_COMPANY_ID", company["id"])
    # Production reads the option on startup, before the company service is cached.
    registry = CompanyRegistry(auth_api.service)
    monkeypatch.setattr(auth_api.service, "company_registry", registry)
    selected = {**headers, "X-Company-Id": company["id"]}
    draft = {
        "clientName": "Синтетический покупатель",
        "lines": [{"article": "SYN-01", "name": "Позиция SIRNICE", "qty": 2, "priceVat": 138.5}],
    }

    def download(response):
        assert response.status_code == 200, response.text
        offer_id = response.json()["offer"]["id"]
        result = auth_api.client.get(f"/api/commercial-offers/{offer_id}/download/output", headers=selected)
        assert result.status_code == 200, result.text
        return result.content

    legacy = load_workbook(auth_api.service.commercial_offer_template_path, read_only=True, data_only=True)
    try:
        expected = tuple(legacy["КП"][f"E{row}"].value for row in range(1, 6))
    finally:
        legacy.close()
    assert expected[0] and expected[1]

    def check_offer(content, seller_name=expected[0], exact_seller=False):
        book = load_workbook(BytesIO(content), data_only=True)
        try:
            sheet = book["КП"]
            assert sheet["E1"].value == seller_name
            if exact_seller:
                assert tuple(sheet[f"E{row}"].value for row in range(1, 6)) == expected
            assert "Синтетический покупатель" in sheet["A9"].value
            assert sheet["B13"].value == "SYN-01"
            assert sheet["F13"].value == 138.5
        finally:
            book.close()
        with ZipFile(BytesIO(content)) as archive:
            assert not any(name.startswith(("xl/media/", "xl/drawings/")) for name in archive.namelist())

    result = auth_api.client.post("/api/commercial-offers/from-draft", headers=selected, json=draft)
    check_offer(download(result), exact_seller=True)

    source = Workbook()
    source.active.append(["Артикул", "Наименование", "Количество", "Цена с НДС"])
    source.active.append(["SYN-01", "Позиция SIRNICE", 2, 138.5])
    stream = BytesIO()
    source.save(stream)
    source.close()
    imported = auth_api.client.post(
        "/api/commercial-offers/from-excel", headers=selected,
        data={"clientName": draft["clientName"]}, files={"file": ("KP-test.xlsx", stream.getvalue())},
    )
    check_offer(download(imported), exact_seller=True)

    rejected = auth_api.client.post(
        "/api/commercial-offers/from-draft", headers={**headers, "X-Company-Id": other["id"]}, json=draft,
    )
    assert rejected.status_code == 400
    assert "ИНН продавца" in rejected.json()["detail"]

    tenant = registry.resolve(actor, company["id"]).service
    with pytest.raises(ValueError, match="ИНН продавца"):
        tenant._document_seller()
    tenant.db.save_settings({"local_seller_requisites": json.dumps({"document_name": "Свой продавец", "inn": "7712345678"})})
    configured = auth_api.client.post("/api/commercial-offers/from-draft", headers=selected, json=draft)
    check_offer(download(configured), seller_name="Свой продавец")


def test_doc_seller(auth_api, monkeypatch):
    from tests.document_assistant.test_clients_contracts import FIELDS
    from tests.document_assistant.test_specifications import generate, setup_invoice

    seller = {
        "document_name": "ООО Вектор",
        "inn": "7712345678",
        "bank_account": "40702810000000000001",
        "signer_name": "Петров Петр Петрович",
        "signer_position": "Директор",
    }
    actor, legacy_headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(actor, name="SIRNICE", operation_key="document-fallback")
    other = registry.create_company(actor, name="Other company", operation_key="document-no-fallback")
    monkeypatch.setenv("SM_TECHNO_OFFER_SELLER_FALLBACK_COMPANY_ID", company["id"])
    monkeypatch.setenv("SM_TECHNO_DOCUMENT_SELLER_FALLBACK_JSON", json.dumps(seller))
    registry = CompanyRegistry(auth_api.service)
    monkeypatch.setattr(auth_api.service, "company_registry", registry)
    tenant = registry.resolve(actor, company["id"]).service
    headers = {**legacy_headers, "X-Company-Id": company["id"]}
    http = auth_api.client

    def succeeded(response):
        assert response.status_code == 200, response.text
        return response.json()

    def check_document(document_id, seller_name, expected_text):
        response = http.get(f"/api/documents/{document_id}/download", headers=headers)
        assert response.status_code == 200, response.text
        docx = Document(BytesIO(response.content))
        text = "\n".join([
            *(paragraph.text for paragraph in docx.paragraphs),
            *(cell.text for table in docx.tables for row in table.rows for cell in row.cells),
        ])
        assert seller_name in text and expected_text in text
        with ZipFile(BytesIO(response.content)) as archive:
            assert not any(name.startswith("word/media/") for name in archive.namelist())

    created = succeeded(http.post("/api/clients", headers=headers, json={
        "documentName": "ООО Маяк", "inn": "7701234509", "kpp": FIELDS["kpp"],
    }))
    client = {"clientSource": "local", "clientId": created["client"]["id"], "documentDate": "2026-12-16"}
    contract = succeeded(http.post("/api/documents", headers=headers, json={
        **client, "documentType": "contract", "number": "Д-16",
    }))["document"]
    check_document(contract["id"], seller["document_name"], seller["bank_account"])

    offer = succeeded(http.post("/api/commercial-offers/from-draft", headers=headers, json={
        **client, "lines": [{"article": "SYN-01", "name": "Позиция из КП", "qty": 2, "priceVat": 138.5}],
    }))["offer"]
    specification = {**client, "documentType": "specification", "commercialOfferId": offer["id"], "number": "СП-16"}
    from_offer = succeeded(http.post("/api/documents", headers=headers, json=specification))["document"]
    check_document(from_offer["id"], seller["document_name"], "Позиция из КП")

    created = succeeded(http.post("/api/clients", headers=headers, json={
        "documentName": FIELDS["document_name"], "inn": FIELDS["inn"], "kpp": FIELDS["kpp"],
    }))
    users = {user: {"headers": headers, "id": actor["id"]} for user in ("alice", "boris")}
    invoice = (http, tenant, users, created["client"]["id"])
    job, _ = setup_invoice(invoice, monkeypatch)
    from_invoice = succeeded(generate(invoice, job, documentDate="2026-12-16"))
    check_document(from_invoice["id"], seller["document_name"], "SYN-795")

    with pytest.raises(ValueError, match="ИНН продавца"):
        registry.resolve(actor, other["id"]).service._document_seller()
    tenant.db.save_settings({"local_seller_requisites": json.dumps({"document_name": "Свой продавец", "inn": "7711111111"})})
    own_seller = succeeded(http.post("/api/documents", headers=headers, json={
        **specification, "number": "СП-17",
    }))["document"]
    check_document(own_seller["id"], "Свой продавец", "Позиция из КП")


def test_unknown_company_cannot_read_or_write_legacy_data(auth_api, monkeypatch):
    _, headers = _owner(auth_api, monkeypatch)
    headers["X-Company-Id"] = "f" * 32
    reads = auth_api.client.get("/api/clients", headers=headers)
    writes = auth_api.client.post("/api/clients", json={"name": "Forbidden"}, headers=headers)
    assert reads.status_code == writes.status_code == 403


def test_membership_revocation_applies_to_open_session_and_direct_links(auth_api, monkeypatch):
    actor, headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(actor, name="SIRNICE", operation_key="create-test")
    company_id = company["id"]
    user_id = auth_api.service.create_user(
        username="worker", password="worker-test-password", role="user", full_name="Worker",
    )
    registry.set_membership(actor, company_id, user_id, "admin")
    manager_headers = auth_api.bearer(auth_api.login("worker", "worker-test-password"))
    selected = {**manager_headers, "X-Company-Id": company_id}

    assert auth_api.client.get("/api/settings/system", headers=selected).status_code == 200
    assert auth_api.client.get("/api/settings/system", headers=manager_headers).status_code == 403
    assert auth_api.client.get(f"/api/settings/system?companyId={company_id}", headers=manager_headers).status_code == 200
    assert auth_api.client.get("/api/settings/system?companyId=unknown", headers=selected).status_code == 403

    registry.remove_membership(actor, company_id, user_id)
    revoked = auth_api.client.get(f"/api/settings/system?companyId={company_id}", headers=manager_headers)
    unknown = auth_api.client.get("/api/settings/system?companyId=unknown", headers=manager_headers)
    assert revoked.status_code == unknown.status_code == 403
    assert revoked.json() == unknown.json()
    assert auth_api.client.get("/api/meta", headers=manager_headers).status_code == 200


def test_tenant_routes_keep_colliding_clients_assets_and_jobs_separate(auth_api, monkeypatch):
    from stock_sync_web.assistant_extraction import ExtractionResult

    class SyntheticExtractor:
        timeout = 30

        def extract(self, request):
            article = "TENANT" if any("TENANT-42" in text for text in request.texts) else "LEGACY"
            return ExtractionResult("articles", {"rows": [
                {"article": article, "requested_qty": "1", "source_row": 1},
            ]})

    monkeypatch.setattr("stock_sync_web.assistant_extraction.create_document_extractor", lambda **_: SyntheticExtractor())
    actor, legacy_headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(actor, name="SIRNICE", operation_key="create-multiple")
    tenant_headers = {**legacy_headers, "X-Company-Id": company["id"]}

    legacy_card = auth_api.service.db.create_crm_client_card({
        "document_name": "Legacy client", "inn": "1000000001", "kpp": "000001001",
    })
    http = auth_api.client
    response = http.post("/api/clients", headers=tenant_headers, json={
        "documentName": "Tenant client", "inn": "1000000001", "kpp": "000001001",
    })
    assert response.status_code == 200, response.text
    assert response.json()["client"]["id"] == legacy_card["id"]
    assert response.json()["sync"]["status"] == "local"

    def company_clients(headers):
        response = http.get("/api/clients", headers=headers)
        assert response.status_code == 200, response.text
        return [item["documentName"] for item in response.json()["items"]]

    with ThreadPoolExecutor(max_workers=2) as workers:
        assert list(workers.map(company_clients, [legacy_headers, tenant_headers])) == [
            ["Legacy client"], ["Tenant client"],
        ]

    def intake(headers, content):
        response = http.post("/api/document-assistant/intake", headers=headers,
                             data={"kind": "articles"}, files={"file": ("articles.txt", content, "text/plain")})
        assert response.status_code == 200, response.text
        return response.json()["id"]

    legacy_asset = intake(legacy_headers, b"LEGACY-42")
    tenant_asset = intake(tenant_headers, b"TENANT-42")
    assert tenant_asset == legacy_asset
    download = f"/api/document-assets/{tenant_asset}/download"
    assert http.get(download, headers=legacy_headers).content == b"LEGACY-42"
    assert http.get(f"{download}?companyId={company['id']}", headers=legacy_headers).content == b"TENANT-42"
    response = http.post("/api/document-assistant/jobs", headers=tenant_headers, json={
        "kind": "articles", "assetIds": [tenant_asset],
    })
    assert response.status_code == 200, response.text
    job_url = f"/api/document-assistant/jobs/{response.json()['id']}"
    job = http.get(job_url, headers=tenant_headers).json()
    assert job["status"] == "review", job
    assert job["result"]["payload"]["rows"][0]["article"] == "TENANT"
    assert http.get(job_url, headers=legacy_headers).status_code == 404


def test_bank_uploads_and_inactive_members_remain_in_company(auth_api, monkeypatch):
    actor, legacy_headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(actor, name="SIRNICE", operation_key="bank-company",
                                      organization={"name": "Tenant bank owner", "inn": SYNTHETIC_OWNER_INN})
    tenant_headers = {**legacy_headers, "X-Company-Id": company["id"]}
    auth_api.service.db.upsert_organizations([{
        "onec_key": "legacy-bank", "name": "Legacy bank owner", "inn": SYNTHETIC_OWNER_INN,
    }])
    http = auth_api.client
    files = [
        (legacy_headers, "legacy.xlsx", make_statement()),
        (tenant_headers, "tenant.xlsx", make_statement(extra_blank_rows=1)),
    ]
    upload_ids = []
    for headers, name, raw in files:
        upload = http.post("/api/bank-statements/uploads", headers=headers, files={"file": (name, raw)})
        assert upload.status_code == 200, upload.text
        upload_ids.append(upload.json()["id"])
        private_file = http.get(f"/api/bank-statements/uploads/{upload_ids[-1]}/file", headers=headers)
        assert private_file.status_code == 200, private_file.text
        assert private_file.content == raw
    assert upload_ids[0] == upload_ids[1]

    user_id = auth_api.service.create_user(
        username="tenant-worker", password="worker-test-password", role="user", full_name="Worker",
    )
    registry.set_membership(actor, company["id"], user_id, "manager")
    registry.remove_membership(actor, auth_api.api.LEGACY_COMPANY_ID, user_id)
    worker_headers = auth_api.bearer(auth_api.login("tenant-worker", "worker-test-password"))
    assert http.get("/api/meta", headers=worker_headers).status_code == 403
    assert http.get("/api/meta", headers={**worker_headers, "X-Company-Id": company["id"]}).status_code == 200
    assert http.get("/api/auth/me", headers=worker_headers).status_code == 200

    auth_api.service.db.update_user_account(user_id, role="user", is_active=False)
    managers = http.get("/api/manager/managers", headers=tenant_headers)
    assert managers.status_code == 200, managers.text
    assert any(item["userId"] == user_id and item["active"] is False for item in managers.json())


def test_company_creation_failure_and_parallel_retry_publish_once(auth_api, monkeypatch):
    actor, _ = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    original = registry._new_service

    def fail_after_database_initialization(company_id):
        original(company_id)
        raise OSError("isolated temporary storage failure")

    with monkeypatch.context() as broken:
        broken.setattr(registry, "_new_service", fail_after_database_initialization)
        with pytest.raises(OSError):
            registry.create_company(actor, name="SIRNICE", operation_key="create-retry")
    assert len(registry.list_for_user(actor)) == 1
    assert not list((auth_api.data_dir / "companies").glob("*/stock_sync.db"))

    with ThreadPoolExecutor(max_workers=2) as workers:
        results = list(workers.map(lambda _: registry.create_company(
            actor, name="SIRNICE", operation_key="create-retry",
        ), range(2)))
    assert results[0] == results[1]
    assert len(registry.list_for_user(actor)) == 2


def test_company_admin_cannot_enumerate_or_add_guessed_platform_accounts(auth_api, monkeypatch):
    owner, _ = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company_id = registry.create_company(owner, name="SIRNICE", operation_key="directory")["id"]
    admin_id = auth_api.service.create_user(
        username="tenant-admin", password="worker-test-password", role="user", full_name="Tenant admin",
    )
    manager_id = auth_api.service.create_user(
        username="candidate", password="worker-test-password", role="user", full_name="Candidate",
    )
    registry.set_membership(owner, company_id, admin_id, "admin")
    admin = {"id": admin_id}

    with pytest.raises(PermissionError):
        registry.list_account_candidates(admin, company_id)
    assert registry.list_account_candidates(admin, company_id, username="CANDIDATE")[0]["userId"] == manager_id
    assert registry.list_account_candidates(admin, company_id, username="missing") == []
    with pytest.raises(LookupError):
        registry.set_membership(admin, company_id, manager_id, "manager")
    added = registry.set_membership(admin, company_id, manager_id, "manager", username="candidate")
    assert added["role"] == "manager"
    with pytest.raises(PermissionError):
        registry.set_membership(admin, company_id, manager_id, "admin")


@pytest.mark.parametrize(("canonical_role", "old_override"), [("user", "admin"), ("admin", "manager")])
def test_legacy_open_session_uses_canonical_role_for_crm(auth_api, monkeypatch, canonical_role, old_override):
    from stock_sync_web.crm_repository import CrmRepository

    _, owner_headers = _owner(auth_api, monkeypatch)
    auth_api.api.get_company_registry()
    legacy_id = auth_api.api.LEGACY_COMPANY_ID
    db = auth_api.service.db
    client_owner = db.create_user(username="client-owner", password="worker-test-password")
    starting_role = "admin" if canonical_role == "user" else "user"
    staff_id = db.create_user(username="staff", password="worker-test-password", role=starting_role)
    staff_headers = {**auth_api.bearer(auth_api.login("staff", "worker-test-password")), "X-Company-Id": legacy_id}
    card, _, _ = CrmRepository(db).create_local_lead_for_actor(
        actor_id=client_owner, owner_id=client_owner, values={"document_name": "Private client"},
        initial_contact={}, initial_comment="",
    )
    client_url = f"/api/crm/clients/{card['id']}"
    owner_query = f"?ownerId={client_owner}"
    http = auth_api.client
    assert http.get(client_url + owner_query, headers=staff_headers).status_code == (200 if starting_role == "admin" else 403)

    # Compatibility with pre-fix registry files that persisted an overriding role.
    with db.transaction() as conn:
        conn.execute(
            "INSERT INTO platform_company_memberships (company_id, user_id, role) VALUES (?, ?, ?)",
            (legacy_id, staff_id, old_override),
        )
    response = http.patch(f"/api/users/{staff_id}", headers=owner_headers, json={"role": canonical_role})
    assert response.status_code == 200, response.text

    expected = 200 if canonical_role == "admin" else 403
    assert http.get("/api/settings/system", headers=staff_headers).status_code == expected
    assert http.get(client_url + owner_query, headers=staff_headers).status_code == expected
    archive = http.post(client_url + "/local-archive" + owner_query, headers=staff_headers,
                        json={"reason": "Synthetic archive", "expectedVersion": 1})
    assert archive.status_code == expected, archive.text


def test_legacy_membership_can_restore_access_but_not_change_role(auth_api, monkeypatch):
    owner, _ = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    legacy_id = auth_api.api.LEGACY_COMPANY_ID
    staff_id = auth_api.service.db.create_user(username="staff", password="worker-test-password", role="user")
    staff_headers = auth_api.bearer(auth_api.login("staff", "worker-test-password"))
    with pytest.raises(ValueError, match="Пользователи"):
        registry.set_membership(owner, legacy_id, staff_id, "admin")
    assert auth_api.client.get("/api/settings/system", headers=staff_headers).status_code == 403
    registry.remove_membership(owner, legacy_id, staff_id)
    assert auth_api.client.get("/api/meta", headers=staff_headers).status_code == 403
    candidate = registry.list_account_candidates(owner, legacy_id, username="staff")[0]
    assert candidate["platformRole"] == "manager"
    registry.set_membership(owner, legacy_id, staff_id, candidate["platformRole"])
    assert auth_api.client.get("/api/meta", headers=staff_headers).status_code == 200
