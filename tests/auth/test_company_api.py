from io import BytesIO

from PIL import Image

from stock_sync_web.assistant_extraction import ExtractionResult
from tests.auth.conftest import INITIAL_ADMIN_PASSWORD


def test_company_api_limits_membership_management_and_preserves_reviewed_seller(auth_api, monkeypatch):
    http = auth_api.client
    owner = auth_api.service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    owner_headers = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    for username in ("team-admin", "team-manager"):
        auth_api.service.create_user(
            username=username, password="synthetic-test-password", role="user", full_name=username,
        )
    reviewed = {
        "name": "SIRNICE",
        "operationKey": "create-company-api",
        "requisites": {
            "document_name": "ООО Синтетическая организация",
            "inn": "1000000001",
            "bank_account": "40702810000000000001",
        },
    }
    create = http.post("/api/companies", headers=owner_headers, json=reviewed)
    assert create.status_code == 200, create.text
    company = create.json()
    assert http.post("/api/companies", headers=owner_headers, json=reviewed).json() == company
    url = f"/api/companies/{company['id']}"
    assert http.get(f"{url}/seller", headers=owner_headers).json()["requisites"]["bank_account"] == "40702810000000000001"
    candidates = http.get(f"{url}/candidates", headers=owner_headers).json()["items"]
    admin = next(candidate for candidate in candidates if candidate["username"] == "team-admin")
    assert http.put(f"{url}/members/{admin['userId']}", json={"role": "admin"}, headers=owner_headers).status_code == 200

    admin_headers = auth_api.bearer(auth_api.login("team-admin", "synthetic-test-password"))
    roles = http.get("/api/companies", headers=admin_headers).json()
    assert roles["isOwner"] is False
    assert {item["name"]: item["role"] for item in roles["items"]} == {"СМ ТЕХНО": "manager", "SIRNICE": "admin"}
    assert http.get(f"{url}/candidates", headers=admin_headers).status_code == 403
    candidate = http.get(f"{url}/candidates?username=team-manager", headers=admin_headers).json()["items"][0]
    member_url = f"{url}/members/{candidate['userId']}"
    assert http.put(member_url, json={"role": "manager"}, headers=admin_headers).status_code == 404
    assert http.put(member_url, json={"role": "admin", "username": "team-manager"}, headers=admin_headers).status_code == 404
    assert http.put(member_url, json={"role": "manager", "username": "team-manager"}, headers=admin_headers).status_code == 200
    assert http.delete(f"{url}/members/{owner['id']}", headers=admin_headers).status_code == 403
    assert http.delete(member_url, headers=admin_headers).status_code == 200


def test_seller_pdf_preview_is_owner_only_and_reports_missing_fields(auth_api, monkeypatch):
    class PdfExtractor:
        def extract(self, request):
            assert request.kind == "requisites"
            assert len(request.image_paths) == 1
            assert request.image_paths[0].is_file()
            assert request.source_asset_ids == []
            return ExtractionResult(
                "requisites",
                {"full_name": "ООО Синтетическая организация", "bank_bik": "040000001"},
                missing_fields=["inn"],
            )

    owner = auth_api.service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    monkeypatch.setattr("stock_sync_web.company_api.create_document_extractor", lambda **_: PdfExtractor())
    auth_api.service.create_user(
        username="non-owner", password="synthetic-test-password", role="admin", full_name="Synthetic admin",
    )
    pdf = BytesIO()
    Image.new("RGB", (200, 100), "white").save(pdf, "PDF")
    files = {"file": ("sample.pdf", pdf.getvalue(), "application/pdf")}
    url = "/api/companies/seller-preview"
    denied = auth_api.bearer(auth_api.login("non-owner", "synthetic-test-password"))
    assert auth_api.client.post(url, headers=denied, files=files).status_code == 403
    valid = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    preview = auth_api.client.post(url, headers=valid, files=files)
    assert preview.status_code == 200, preview.text
    result = preview.json()
    assert result["requisites"]["document_name"] == "ООО Синтетическая организация"
    assert result["requisites"]["bank_bik"] == "040000001"
    assert result["missingFields"] == ["inn"]
    assert auth_api.client.get("/api/companies", headers=valid).json()["items"][0]["isLegacy"]
    assert len(auth_api.client.get("/api/companies", headers=valid).json()["items"]) == 1
