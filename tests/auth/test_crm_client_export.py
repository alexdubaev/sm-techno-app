from io import BytesIO

from openpyxl import load_workbook

from stock_sync_web.crm_allocation import CrmAllocationRepository
from stock_sync_web.crm_repository import CrmRepository
from tests.auth.test_company_context import _owner


def test_company_export_uses_current_assignment_and_keeps_personal_notes_separate(auth_api, monkeypatch):
    owner, _ = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(owner, name="SIRNICE", operation_key="crm-export-isolation")
    db = registry._service(company["id"]).db
    repo = CrmRepository(db)
    actors = []
    for username in ("export-first", "export-second", "export-nonmember"):
        actor_id = auth_api.service.create_user(
            username=username, password="synthetic-test-password", role="user", full_name=username,
        )
        if username != "export-nonmember":
            registry.set_membership(owner, company["id"], actor_id, "manager")
        headers = auth_api.bearer(auth_api.login(username, "synthetic-test-password"))
        actors.append((actor_id, {**headers, "X-Company-Id": company["id"]}))
    (first, first_headers), (second, second_headers), (_, forbidden_company) = actors
    target = db.create_crm_client_card({"document_name": "Общий клиент", "is_buyer": True, "notes": "Общие сведения", "contact_person": "Имя без номера"})["id"]
    unmanaged = db.create_crm_client_card({"document_name": "Свободный клиент", "is_buyer": True})["id"]
    supplier = db.create_crm_client_card({"document_name": "Поставщик", "is_buyer": False, "is_supplier": True})["id"]
    allocation = CrmAllocationRepository(db)
    allocation.change(owner["id"], target, first, None)
    tab = repo.get_work_tab_for_actor(actor_id=first, owner_id=first)["id"]
    repo.save_client_note_for_actor(actor_id=first, owner_id=first, client_id=target, body="Скрытая заметка")
    repo.add_event_for_actor(actor_id=first, owner_id=first, client_id=target, kind="call", body="Видимый звонок")
    repo.add_contact_for_actor(actor_id=first, owner_id=first, client_id=target, name="Контакт", phone="00123")

    http = auth_api.client
    path = "/api/crm/export"
    assert http.post(path, headers=forbidden_company, json={"clientIds": []}).status_code == 403
    assert http.post(path, headers=first_headers, json={"clientIds": [target, unmanaged]}).status_code == 403
    assert http.post(path, headers=first_headers, json={"clientIds": [supplier]}).status_code == 403
    assert http.post(path, headers=first_headers, json={"clientIds": [True]}).status_code == 400
    assert http.post(path, headers=first_headers, json={"clientIds": [target, target]}).status_code == 400

    allocation.change(owner["id"], target, second, first)
    assert http.post(path, headers=first_headers, json={"clientIds": [target]}).status_code == 403
    assert http.post(f"{path}?tabId={tab}", headers=second_headers, json={"clientIds": [target]}).status_code == 404
    assert http.get(f"{path}?scope=tab&tabId={tab}&ownerId={first}", headers=second_headers).status_code == 403
    response = http.post(path, headers=second_headers, json={"clientIds": [target]})
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    workbook = load_workbook(BytesIO(response.content))
    try:
        clients = list(workbook["Клиенты"].values)
        assert clients[1][:5] == ("Общий клиент", None, "00123", None, "Контакт")
        assert clients[1][clients[0].index("Личная заметка")] is None
        assert clients[1][clients[0].index("Общие сведения о клиенте")] == "Общие сведения"
        contact_rows = list(workbook["Контакты"].values)
        assert clients[1][clients[0].index("Контакт в карточке")] == "Имя без номера"
        assert [row[1:3] for row in contact_rows[1:]] == [("Контакт", "00123")]
        assert list(workbook["Звонки"].values)[1][2:4] == (None, "Видимый звонок")
    finally:
        workbook.close()

    # Previous allocations, personal notes and private tabs do not follow a reassignment.
    empty = http.get(f"{path}?scope=tab&tabId={tab}", headers=first_headers)
    assert empty.status_code == 200, empty.text
    workbook = load_workbook(BytesIO(empty.content))
    assert workbook["Клиенты"].max_row == 1
    workbook.close()

    with monkeypatch.context() as limits:
        limits.setattr(auth_api.api, "MAX_UPLOAD_BYTES", 64)
        oversized = http.post(path, headers=second_headers, content=b" " * 65)
        assert oversized.status_code == 413
