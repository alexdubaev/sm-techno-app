from io import BytesIO

from openpyxl import Workbook, load_workbook

from stock_sync_web.assistant_extraction import ExtractionResult
from tests.auth.conftest import INITIAL_ADMIN_PASSWORD


def test_company_request_previews_catalog_rows_before_offer_is_marked_sent(auth_api, monkeypatch):
    def extract(self, request):
        assert request.kind == "articles"
        assert any("00001" in text for text in request.texts)
        return ExtractionResult("articles", {"rows": [
            {"article": "00001", "requested_qty": "25", "source_row": 1},
            {"article": "00001", "requested_qty": "25", "source_row": 2},
            {"article": "MISSING", "requested_qty": "5", "source_row": 3},
        ]})

    owner = auth_api.service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    monkeypatch.setattr("stock_sync_web.assistant_extraction.CodexDocumentExtractor.extract", extract)
    headers = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    http = auth_api.client
    company = http.post("/api/companies", headers=headers, json={
        "name": "SIRNICE", "operationKey": "catalog-company",
        "requisites": {"document_name": "ООО Каталог", "inn": "1000000001"},
    })
    assert company.status_code == 200, company.text
    company_id = company.json()["id"]
    company_headers = {**headers, "X-Company-Id": company_id}
    username, password = "catalog-manager", "isolated-test-password"
    manager_id = auth_api.service.create_user(
        username=username, password=password, role="user", full_name="Тестовый менеджер",
    )
    auth_api.api.get_company_registry().set_membership(owner, company_id, manager_id, "manager")
    manager_headers = {**auth_api.bearer(auth_api.login(username, password)), "X-Company-Id": company_id}

    price = Workbook()
    price.active.append(["Артикул", "Наименование"])
    price.active.append(["00001", "Товар без остатка"])
    source = BytesIO()
    price.save(source)
    files = {"file": ("catalog.xlsx", source.getvalue())}
    preview = http.post("/api/price/import/preview", headers=company_headers, files=files)
    assert preview.status_code == 200, preview.text
    committed = http.post("/api/price/import", headers=company_headers, files=files,
                          data={"planHash": preview.json()["planHash"]})
    assert committed.status_code == 200, committed.text
    catalog = http.get("/api/stock/catalog?search=00001", headers=company_headers).json()["items"]
    assert [(item["sku"], item["quantity"]) for item in catalog] == [("00001", 0)]

    client = http.post("/api/clients", headers=company_headers, json={
        "documentName": "ООО Тестовый клиент", "inn": "7707083893", "kpp": "770701001",
    })
    assert client.status_code == 200, client.text
    client_id = client.json()["client"]["id"]
    asset = http.post(f"/api/crm/clients/{client_id}/document-assets", headers=company_headers,
                      data={"role": "attachment"}, files={"file": ("request.txt", b"00001, 25")})
    assert asset.status_code == 200, asset.text
    source_job = http.post("/api/document-assistant/jobs", headers=company_headers,
                           json={"kind": "articles", "clientId": client_id, "assetIds": [asset.json()["id"]]})
    assert source_job.status_code == 200, source_job.text
    job_id = source_job.json()["id"]
    job = http.get(f"/api/document-assistant/jobs/{job_id}", headers=company_headers).json()
    assert job["status"] == "review", job
    confirmed = http.post(f"/api/document-assistant/jobs/{job_id}/confirm", headers=company_headers,
                          json={"version": job["version"], "operationKey": "catalog-article-review",
                                "action": "review", "fields": job["result"]["payload"]})
    assert confirmed.status_code == 200, confirmed.text

    crm_url = f"/api/crm/clients/{client_id}"
    preview_body = {"articlesJobId": job_id, "preview": True}
    assert http.post(f"{crm_url}/article-offers", headers=manager_headers, json=preview_body).status_code == 403
    assigned = http.put(f"{crm_url}/allocation", headers=company_headers,
                        json={"managerId": manager_id, "expectedManagerId": None})
    assert assigned.status_code == 200, assigned.text
    picked = http.post(f"{crm_url}/article-offers", headers=manager_headers, json=preview_body)
    assert picked.status_code == 200, picked.text
    assert picked.json()["offer"] is None
    assert [row["status"] for row in picked.json()["articleResolution"]] == ["matched", "duplicate", "not_found"]
    line, = picked.json()["draftLines"]
    assert (line["qty"], line["priceVat"], line["warehouseId"]) == (25, 0, None)
    assert http.get("/api/commercial-offers", headers=company_headers).json()["items"] == []

    line["priceVat"] = 150
    result = http.post("/api/commercial-offers/from-draft", headers=manager_headers, json={
        "clientSource": "local", "clientId": client_id, "lines": [line],
    })
    assert result.status_code == 200, result.text
    offer = result.json()["offer"]
    url = f"/api/commercial-offers/{offer['id']}"
    sent = http.post(f"{url}/mark-sent", headers=manager_headers, json={"sentTo": "Тестовый клиент"})
    assert sent.status_code == 200, sent.text
    assert sent.json()["offer"]["status"] == "Отправлено"
    file = http.get(f"{url}/download/output", headers=manager_headers)
    assert file.status_code == 200, file.text if file.status_code != 200 else "available"
    assert http.get(f"{url}/download/output", headers=headers).status_code == 404
    workbook = load_workbook(BytesIO(file.content))
    try:
        assert workbook["КП"]["E1"].value == "ООО Каталог"
        assert workbook["КП"]["F13"].value == 150
    finally:
        workbook.close()
