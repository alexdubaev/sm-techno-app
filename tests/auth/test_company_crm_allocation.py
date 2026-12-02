from tests.auth.test_company_context import _owner


def test_assignment_controls_crm_pickers_documents_and_reminders(auth_api, monkeypatch):
    from tests.test_crm_import import workbook

    http = auth_api.client
    owner, legacy_headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(owner, name="SIRNICE", operation_key="test-crm-assignments")
    tenant = {"X-Company-Id": company["id"]}
    admin_headers = {**legacy_headers, **tenant}
    members = []
    for username in ("first-crm-manager", "second-crm-manager"):
        auth_api.service.create_user(username=username, password="synthetic-test-password", role="user", full_name=username)
        user = auth_api.service.db.get_user_by_username(username)
        registry.set_membership(owner, company["id"], user["id"], "manager")
        headers = auth_api.bearer(auth_api.login(username, "synthetic-test-password"))
        members.append((user["id"], {**headers, **tenant}))
    (first, first_headers), (second, second_headers) = members
    data = workbook([{"Компания": "Новая компания", "Город": "Казань", "Телефон": "555-0101"}],
                    [{"Компания": "Новая компания", "Контактное лицо": "Мария", "Телефон": "555-0101"}])
    upload = {"file": ("sample.xlsx", data, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}
    assert http.post("/api/crm/import", headers=first_headers, files=upload).status_code == 403
    response = http.post("/api/crm/import", headers=admin_headers, files=upload)
    assert response.status_code == 200, response.text
    rows = http.get("/api/crm/queue", headers=admin_headers).json()["items"]
    assert len(rows) == 1 and rows[0]["managerId"] is None
    client_id = rows[0]["id"]
    path = f"/api/crm/clients/{client_id}"
    assert http.get("/api/crm/queue", headers=first_headers).status_code == 403
    assert http.get("/api/crm/queue", headers=legacy_headers).status_code == 404
    assert http.get(path, headers=first_headers).status_code == 403
    assert http.get("/api/clients", headers=first_headers).json()["items"] == []
    assert http.put(f"{path}/allocation", headers=admin_headers, json={"managerId": first, "expectedManagerId": None}).status_code == 200

    work = next(tab for tab in http.get("/api/crm/tabs", headers=first_headers).json()["items"] if tab["systemKind"] == "work")
    assert work["name"] == "Обзвон"
    assert [row["id"] for row in http.get(f"/api/crm/clients?tabId={work['id']}", headers=first_headers).json()["items"]] == [client_id]
    assert [row["id"] for row in http.get("/api/clients", headers=first_headers).json()["items"]] == [client_id]
    assert http.get(f"{path}/contacts", headers=first_headers).json()["items"][0]["name"] == "Мария"
    attachment = http.post(f"{path}/document-assets", headers=first_headers, data={"role": "attachment"},
                           files={"file": ("sample.txt", b"private synthetic content", "text/plain")})
    assert attachment.status_code == 200, attachment.text
    download = f"/api/document-assets/{attachment.json()['id']}/download"
    assert http.get(download, headers=first_headers).content == b"private synthetic content"
    reminder = http.post(f"{path}/reminders", headers=first_headers, json={"dueAt": "2027-01-02T10:00:00Z"})
    assert reminder.status_code == 201, reminder.text
    assert http.get(download, headers=second_headers).status_code == 403
    assert http.get(f"{path}?ownerId={first}", headers=second_headers).status_code == 403

    assert http.put(f"{path}/allocation", headers=admin_headers, json={"managerId": second, "expectedManagerId": first}).status_code == 200
    assert http.get(path, headers=first_headers).status_code == 403
    assert http.get(download, headers=first_headers).status_code == 403
    assert http.get(f"{path}/documents", headers=first_headers).status_code == 403
    assert http.get("/api/clients", headers=first_headers).json()["items"] == []
    assert http.get("/api/crm/reminders", headers=first_headers).json()["items"] == []
    assert http.get(download, headers=second_headers).content == b"private synthetic content"
    assert http.get(f"{path}/contacts", headers=second_headers).json()["items"][0]["name"] == "Мария"

    assert http.put(f"{path}/allocation", headers=admin_headers, json={"managerId": None, "expectedManagerId": second}).status_code == 200
    assert http.get(path, headers=second_headers).status_code == 403
    params = {"managerIds": [second], "perManager": 1, "cityOrRegion": "Казань"}
    assert http.post("/api/crm/distribution/preview", headers=admin_headers, json=params).json()["available"] == 0
    assert http.post("/api/crm/distribution/preview", headers=admin_headers, json={**params, "includeReleased": True}).json()["available"] == 1
    assert len(http.get(f"{path}/allocation", headers=admin_headers).json()["items"]) == 3
