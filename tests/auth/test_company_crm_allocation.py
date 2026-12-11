from tests.auth.test_company_context import _owner


def test_manager_imports_to_personal_tabs_in_both_companies_with_current_access(auth_api, monkeypatch):
    from io import BytesIO

    from openpyxl import load_workbook

    from stock_sync_web.crm_allocation import CrmAllocationRepository
    from tests.test_crm_import import workbook

    owner, _ = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(owner, name="SIRNICE", operation_key="manager-import")
    db = registry._service(company["id"]).db
    actors = []
    password = "synthetic-import-password"
    for username in ("manager-import-first", "manager-import-second"):
        user_id = auth_api.service.create_user(username=username, password=password, role="user", full_name=username)
        registry.set_membership(owner, company["id"], user_id, "manager")
        actors.append((user_id, auth_api.bearer(auth_api.login(username, password))))
    (first, legacy_headers), (second, second_legacy_headers) = actors
    first_headers = {**legacy_headers, "X-Company-Id": company["id"]}
    second_headers = {**second_legacy_headers, "X-Company-Id": company["id"]}
    http = auth_api.client

    def upload(headers, rows, *, preview=False, **target):
        path = "/api/crm/import/preview" if preview else "/api/crm/import"
        return http.post(path, headers=headers, data=target, files={"file": ("sample.xlsx", workbook(rows))})

    title = "Новый клиент из файла"
    initial = {"Компания": title, "ИНН": "9900100001", "Телефон": "555-0101"}
    for headers in (legacy_headers, first_headers):
        peek = upload(headers, [initial], preview=True, newTabName="Из файла")
        assert peek.status_code == 200 and peek.json()["clientsToCreate"] == 1, peek.text
        assert http.get("/api/crm/clients", headers=headers).json()["items"] == []
        imported = upload(headers, [initial], newTabName="Из файла")
        assert imported.status_code == 200, imported.text
        tab_id = imported.json()["targetTab"]["id"]
        rows = http.get(f"/api/crm/clients?tabId={tab_id}", headers=headers).json()["items"]
        assert [row["documentName"] for row in rows] == [title]
        exported = http.get(f"/api/crm/export?scope=tab&tabId={tab_id}", headers=headers)
        assert exported.status_code == 200, exported.text
        book = load_workbook(BytesIO(exported.content), read_only=True)
        try:
            assert list(book["Клиенты"].values)[1][0] == title
        finally:
            book.close()
        repeat = upload(headers, [initial], targetTabId=tab_id)
        assert repeat.status_code == 200 and repeat.json()["clientsToCreate"] == 0, repeat.text

    client_id = rows[0]["id"]
    assert http.get(f"/api/crm/clients/{client_id}", headers=second_headers).status_code == 403
    wrong_company_row = {"__crm_client_id": client_id, "Компания": "Чужой экспорт", "ИНН": "9900100002"}
    wrong_company = upload(first_headers, [wrong_company_row], preview=True, targetTabId=tab_id)
    assert wrong_company.status_code == 200 and wrong_company.json()["clientsToCreate"] == 1

    own_changes = {**initial, "Компания": "Уточнённые реквизиты"}
    version = http.get(f"/api/crm/clients/{client_id}", headers=first_headers).json()["client"]["version"]
    updated = upload(first_headers, [own_changes], targetTabId=tab_id)
    assert updated.status_code == 200 and updated.json()["clientsToUpdate"] == 1
    assert http.get(f"/api/crm/clients/{client_id}", headers=first_headers).json()["client"]["version"] == version + 1

    next_edit = {**initial, "Компания": "Имя после передачи другому менеджеру"}
    planned_update = upload(first_headers, [next_edit], preview=True, targetTabId=tab_id)
    assert planned_update.status_code == 200 and planned_update.json()["clientsToUpdate"] == 1
    allocation = CrmAllocationRepository(db)
    allocation.change(owner["id"], client_id, second, first)

    private_preview = upload(first_headers, [{**initial, "__crm_client_id": client_id}], preview=True, targetTabId=tab_id)
    stale_preview = upload(first_headers, [{**initial, "__crm_client_id": client_id + 100}], preview=True, targetTabId=tab_id)
    assert private_preview.status_code == stale_preview.status_code == 200
    assert wrong_company.json() == private_preview.json() == stale_preview.json()
    denied = upload(first_headers, [next_edit], targetTabId=tab_id)
    assert denied.status_code == 409
    assert denied.json() == {
        "code": "conflict",
        "detail": "Импорт нельзя завершить из-за конфликта данных. Сверьте файл с администратором компании.",
    }
    assert http.get(f"/api/crm/clients/{client_id}", headers=second_headers).json()["client"]["documentName"] == own_changes["Компания"]
    assert http.get(f"/api/crm/clients/{client_id}", headers=legacy_headers).json()["client"]["documentName"] == title
    with db.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM crm_clients").fetchone()[0] == 1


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


def test_company_primary_archive_hides_clients_and_preserves_assignment_and_history(auth_api, monkeypatch):
    http = auth_api.client
    owner, legacy_headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(owner, name="SIRNICE", operation_key="test-primary-company-archive")
    tenant = {"X-Company-Id": company["id"]}
    admin_headers = {**legacy_headers, **tenant}
    username, password = "archive-crm-manager", "synthetic-test-password"
    manager_id = auth_api.service.create_user(username=username, password=password, role="user", full_name="Archive manager")
    registry.set_membership(owner, company["id"], manager_id, "manager")
    manager_headers = {**auth_api.bearer(auth_api.login(username, password)), **tenant}

    created = http.post("/api/crm/clients", headers=admin_headers, json={"documentName": "Клиент SIRNICE"})
    assert created.status_code == 201, created.text
    client_id = created.json()["client"]["id"]
    path = f"/api/crm/clients/{client_id}"
    archive_path = f"{path}/primary-archive"
    restore_path = f"{path}/primary-restore"
    archive_list = "/api/crm/primary-archive"
    active_list = "/api/crm/clients?primaryOnly=true"
    work_tab = created.json()["assignment"]["tabId"]
    assert http.get(f"/api/crm/clients?tabId={work_tab}", headers=admin_headers).json()["items"][0]["id"] == client_id

    db = registry._service(company["id"]).db
    db.create_crm_client_card({"document_name": "Поставщик SIRNICE", "is_supplier": True})
    db.create_crm_client_card({"document_name": "Неактивный клиент SIRNICE", "is_buyer": True, "is_inactive": True})
    with auth_api.service.db.transaction() as conn:
        counterparty = conn.execute(
            "INSERT INTO counterparties(onec_key, name, updated_at) VALUES ('archive-isolation', 'Клиент 1С', 't')"
        ).lastrowid
        conn.execute(
            """INSERT INTO crm_clients(id, name, linked_counterparty_id, created_at, updated_at)
               VALUES (?, 'Клиент 1С', ?, 't', 't')""",
            (client_id, counterparty),
        )

    assigned = http.put(f"{path}/allocation", headers=admin_headers,
                        json={"managerId": manager_id, "expectedManagerId": None})
    assert assigned.status_code == 200, assigned.text
    manager_client, = http.get(active_list, headers=manager_headers).json()["items"]
    assert manager_client["assignment"]["tabName"] == "Обзвон"
    manager_tab = f"/api/crm/clients?tabId={manager_client['assignment']['tabId']}"

    deal = http.post(f"{path}/deals", headers=manager_headers, json={"title": "Сделка по клиенту"})
    assert deal.status_code == 201, deal.text
    upload = http.post(f"{path}/document-assets", headers=manager_headers, data={"role": "attachment"},
                       files={"file": ("sample.txt", b"archive history", "text/plain")})
    assert upload.status_code == 200, upload.text
    download = f"/api/document-assets/{upload.json()['id']}/download"
    allocations = http.get(f"{path}/allocation", headers=admin_headers).json()["items"]
    with db.connect() as conn:
        sales_assignment, = conn.execute("SELECT * FROM crm_sales_assignments WHERE client_id = ?", (client_id,))
        sales_snapshot = dict(sales_assignment)

    assert http.get(archive_list, headers=admin_headers).json() == {"items": [], "activeCount": 1, "archivedCount": 0}
    assert http.get(archive_list, headers=manager_headers).status_code == 403
    assert http.post(archive_path, headers=manager_headers, json={}).status_code == 403
    archived = http.post(archive_path, headers=admin_headers, json={"reason": "  Дубликат  "})
    assert archived.status_code == 200, archived.text
    assert http.post(archive_path, headers=admin_headers, json={}).status_code == 409
    assert http.post(restore_path, headers=manager_headers).status_code == 403

    archive = http.get(archive_list, headers=admin_headers).json()
    archived_client, = archive["items"]
    assert (archive["activeCount"], archive["archivedCount"]) == (0, 1)
    assert archived_client["id"] == client_id
    assert archived_client["documentName"] == "Клиент SIRNICE"
    assert archived_client["linkedCounterpartyId"] is None
    assert archived_client["archiveReason"] == "Дубликат"
    assert archived_client["archivedByUserId"] == owner["id"]
    assert archived_client["archivedAt"]
    assert http.get(archive_list, headers=legacy_headers).json() == {"items": [], "activeCount": 1, "archivedCount": 0}
    assert http.get(active_list, headers=admin_headers).json()["items"] == []
    assert http.get("/api/crm/queue", headers=admin_headers).json()["items"] == []
    assert http.get(active_list, headers=manager_headers).json()["items"] == []
    assert http.get(manager_tab, headers=manager_headers).json()["items"] == []
    assert http.get(path, headers=admin_headers).status_code == 404
    assert http.get(download, headers=manager_headers).status_code == 403

    restored = http.post(restore_path, headers=admin_headers)
    assert restored.status_code == 200, restored.text
    assert http.post(restore_path, headers=admin_headers).status_code == 409
    assert http.get(archive_list, headers=admin_headers).json() == {"items": [], "activeCount": 1, "archivedCount": 0}
    queue_client, = http.get("/api/crm/queue", headers=admin_headers).json()["items"]
    assert (queue_client["id"], queue_client["managerId"]) == (client_id, manager_id)
    restored_client, = http.get(manager_tab, headers=manager_headers).json()["items"]
    assert restored_client["assignment"] == manager_client["assignment"]
    assert http.get(f"{path}/allocation", headers=admin_headers).json()["items"] == allocations
    assert http.get(f"{path}/deals", headers=manager_headers).json()["items"] == [deal.json()["deal"]]
    assert http.get(download, headers=manager_headers).content == b"archive history"
    with db.connect() as conn:
        restored_sales_assignment, = conn.execute("SELECT * FROM crm_sales_assignments WHERE client_id = ?", (client_id,))
        assert dict(restored_sales_assignment) == sales_snapshot


def test_large_company_client_list_keeps_contact_and_assignment_data_in_a_fixed_connection_budget(auth_api, monkeypatch):
    http = auth_api.client
    owner, legacy_headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(owner, name="SIRNICE", operation_key="test-large-crm-list")
    tenant = {"X-Company-Id": company["id"]}
    admin_headers = {**legacy_headers, **tenant}
    username, password = "large-crm-manager", "synthetic-test-password"
    manager_id = auth_api.service.create_user(username=username, password=password, role="user", full_name="Manager")
    registry.set_membership(owner, company["id"], manager_id, "manager")
    manager_headers = {**auth_api.bearer(auth_api.login(username, password)), **tenant}
    db = registry._service(company["id"]).db
    with db.transaction() as conn:
        conn.executemany(
            """INSERT INTO crm_clients(name, document_name, is_buyer, created_at, updated_at)
               VALUES (?, ?, 1, 't', 't')""",
            ((f"Synthetic client {i:04d}", f"Synthetic client {i:04d}") for i in range(1200)),
        )
        client_id = conn.execute("SELECT MIN(id) FROM crm_clients").fetchone()[0]
        conn.execute("UPDATE crm_clients SET region = ? WHERE id = ?", ("Татарстан", client_id))
        conn.execute(
            """INSERT INTO crm_contacts(owner_user_id, crm_client_id, name, phone, created_at, updated_at)
               VALUES (?, ?, 'Synthetic contact', '+79000000001', 't', 't')""",
            (owner["id"], client_id),
        )
        conn.execute("INSERT INTO crm_sync_state(crm_client_id, version, updated_at) VALUES (?, 7, 't')", (client_id,))
    assigned = http.put(f"/api/crm/clients/{client_id}/allocation", headers=admin_headers,
                        json={"managerId": manager_id, "expectedManagerId": None})
    assert assigned.status_code == 200, assigned.text

    connect = db.connect
    connections = 0

    def counted_connect():
        nonlocal connections
        connections += 1
        return connect()

    with monkeypatch.context() as patch:
        patch.setattr(db, "connect", counted_connect)
        response = http.get("/api/crm/clients?primaryOnly=true", headers=admin_headers)
    assert response.status_code == 200, response.text
    rows = response.json()["items"]
    assert len(rows) == 1200
    assert rows[0]["version"] == 7
    assert rows[0]["region"] == "Татарстан"
    assert rows[0]["contacts"][0]["phone"] == "+79000000001"
    assert rows[0]["assignment"] is None
    assert rows[1]["version"] == 1
    assert "region" not in rows[1]
    assert connections <= 20, f"list opened {connections} tenant connections for {len(rows)} cards"

    response = http.get("/api/crm/clients?primaryOnly=true", headers=manager_headers)
    assert response.status_code == 200, response.text
    item, = response.json()["items"]
    assert item["id"] == client_id and item["version"] == 7
    assert item["assignment"]["tabName"] == "Обзвон"
    assert item["contacts"][0]["phone"] == "+79000000001"
    assert item["region"] == "Татарстан"
    detail = http.get(f"/api/crm/clients/{client_id}", headers=manager_headers)
    assert detail.status_code == 200, detail.text
    assert detail.json()["client"]["region"] == "Татарстан"


def _unassigned_manager(auth_api, monkeypatch, operation_key):
    owner, _ = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(owner, name="SIRNICE", operation_key=operation_key)
    manager_id = auth_api.service.create_user(
        username="review-manager", password="synthetic-test-password", role="user", full_name="Review manager",
    )
    registry.set_membership(owner, company["id"], manager_id, "manager")
    headers = auth_api.bearer(auth_api.login("review-manager", "synthetic-test-password"))
    return registry._service(company["id"]).db, manager_id, {**headers, "X-Company-Id": company["id"]}


def test_unassigned_client_contract_is_indistinguishable_from_no_accessible_match(auth_api, monkeypatch):
    db, manager_id, headers = _unassigned_manager(auth_api, monkeypatch, "review-contract-access")
    client = db.create_crm_client_card(dict(document_name="Synthetic client", inn="1000000001", kpp="000001001"))
    with db.transaction() as conn:
        contract_id = conn.execute("""INSERT INTO documents(document_type,number,crm_client_id,client_name_snapshot,
            document_date,output_path,created_at,updated_at) VALUES ('contract','SYN-121',?,'Synthetic client','2026-11-06','','t','t')""",
            (client["id"],)).lastrowid
        conn.execute("INSERT INTO client_document_state(crm_client_id,contract_document_id) VALUES (?,?)",
                     (client["id"], contract_id))
        conn.execute("""INSERT INTO document_assistant_jobs(id,actor_user_id,kind,input_asset_ids,status,result_json,created_at,updated_at)
            VALUES ('synthetic-review',?,'requisites','[]','review','{"payload":{}}','2026-11-05','2026-11-05')""",
            (manager_id,))
    base = "/api/document-assistant/jobs/synthetic-review"
    fields = dict(document_name="Synthetic client", full_name="Synthetic client", inn="1000000001", kpp="000001001")
    preview = auth_api.client.post(f"{base}/client-match", headers=headers, json=dict(version=1, fields=fields))
    assert preview.status_code == 200 and preview.json() == {"status": "not_found", "candidates": []}
    denied = []
    for inn, number in (("1000000001", "SYN-121"), ("1000000001", "DIFFERENT"), ("1000000002", "DIFFERENT")):
        confirmation = dict(version=1, fields=dict(fields, inn=inn, contract_number=number, contract_date="2026-11-06"),
                            operationKey="review-confirmation", action="generate_contract")
        denied.append(auth_api.client.post(f"{base}/confirm", headers=headers, json=confirmation))
    assert [response.status_code for response in denied] == [403, 403, 403], [response.text for response in denied]
    assert denied[0].json() == denied[1].json() == denied[2].json()


def test_company_manager_cannot_edit_or_enumerate_linked_primary_rows(auth_api, monkeypatch):
    db, manager_id, headers = _unassigned_manager(auth_api, monkeypatch, "review-primary-permissions")
    with db.transaction() as conn:
        for index in range(2):
            counterparty_id = conn.execute("""INSERT INTO counterparties(onec_key,name,updated_at)
                VALUES (?, 'Synthetic counterparty', 't')""", (f"synthetic-{index}",)).lastrowid
            conn.execute("""INSERT INTO crm_clients(name,linked_counterparty_id,created_at,updated_at)
                VALUES ('Synthetic client',?,'t','t')""", (counterparty_id,))
    http = auth_api.client
    preference = http.put("/api/crm/clients/1/primary-row-preference", headers=headers,
                          json={"colorKey": "blue", "expectedOrderVersion": 0})
    reorder = http.post("/api/crm/primary/reorder", headers=headers,
                        json={"clientId": 2, "beforeClientId": 1, "expectedOrderVersion": 0})
    assert (preference.status_code, reorder.status_code) == (403, 403), (preference.text, reorder.text)

    created = http.post("/api/crm/clients", headers=headers, json={"documentName": "Новый клиент менеджера"})
    assert created.status_code == 201, created.text
    data = created.json()
    client_id = data["client"]["id"]
    assert data["ownerId"] == manager_id and data["assignment"]["tabId"]
    assert http.get(f"/api/crm/clients/{client_id}", headers=headers).status_code == 200
    assert http.get("/api/crm/clients/1", headers=headers).status_code == 403
