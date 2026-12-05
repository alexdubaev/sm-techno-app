from tests.auth.conftest import INITIAL_ADMIN_PASSWORD


def test_request_board_lifecycle_and_current_colleague_permission(auth_api, monkeypatch):
    api = auth_api.client
    service = auth_api.service
    admin = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    users = {}
    for username in ("creator", "colleague", "observer"):
        role = "observer" if username == "observer" else "user"
        user_id = service.create_user(username=username, password="synthetic-password", role=role, full_name=username)
        users[username] = (user_id, auth_api.bearer(auth_api.login(username, "synthetic-password")))
    creator_id, creator = users["creator"]
    colleague_id, colleague = users["colleague"]
    observer_id, observer = users["observer"]
    owner = service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    company = auth_api.api.LEGACY_COMPANY_ID
    auth_api.api.get_company_registry().set_membership(owner, company, observer_id, "observer")
    base = "/api/requests"
    initial = api.get(f"{base}/stages", headers=observer)
    assert initial.status_code == 200 and [s["name"] for s in initial.json()["stages"]] == ["Новые"]
    stage = api.post(f"{base}/stages", headers=admin, json={"name": "Уточнение"}).json()["stage"]
    payload = {"contact_name": "Example", "operation_key": "create-example"}
    created = api.post(base, headers=creator, json=payload)
    assert created.status_code == 200, created.text
    request = created.json()["request"]
    assert request["creator_user_id"] == creator_id
    assert request["contact_phone"] == ""
    listed = api.get(base, headers=creator).json()["requests"][0]
    assert listed["id"] == request["id"]
    assert listed["due_at"] is None
    assert listed["first_unread_message_id"] is None
    assert api.post(base, headers=creator, json={"operation_key": "anonymous"}).status_code == 422
    url = f'{base}/{request["id"]}'
    assert api.post(base, headers=creator, json=payload).json()["request"]["id"] == request["id"]
    assert api.patch(f"{url}/stage", headers=colleague, json={"stage_id": stage["id"]}).status_code == 403
    assert api.patch(f"{url}/stage", headers=creator, json={"stage_id": stage["id"]}).status_code == 200
    assert api.post(f"{url}/archive", headers=creator, json={"reason": "  "}).status_code == 422
    assert api.post(f"{url}/archive", headers=creator, json={"reason": "Закрыта"}).status_code == 200
    assert api.get(base, headers=creator).json()["requests"] == []
    history = api.get(url, headers=observer).json()["events"]
    assert [event["kind"] for event in history] == ["created", "stage_changed", "archived"]
    assert {event["actor_user_id"] for event in history} == {creator_id}
    assert api.get(url, headers=colleague).status_code == 200
    permission = f"/api/companies/{company}/members/{colleague_id}/requests-permissions"
    assert api.patch(permission, headers=admin, json={"canViewColleagueRequests": False}).status_code == 200
    assert api.get(url, headers=colleague).status_code == 404
    assert api.get(base, headers=colleague, params={"archived": True}).json()["requests"] == []
    assert api.delete(url, headers=creator, params={"confirm": True}).status_code == 403
    assert api.delete(url, headers=admin, params={"confirm": True}).status_code == 200
    assert api.get(url, headers=admin).status_code == 404


def test_request_link_uses_company_client_permissions_and_document_name(auth_api, monkeypatch):
    api = auth_api.client
    service = auth_api.service
    owner = service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    auth = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    manager_id = service.create_user(username="manager", password="synthetic-password", role="user", full_name="Manager")
    manager = auth_api.bearer(auth_api.login("manager", "synthetic-password"))
    registry = auth_api.api.get_company_registry()
    company_id = registry.create_company(owner, name="Synthetic second company", operation_key="board-tenant")["id"]
    registry.set_membership(owner, company_id, manager_id, "manager")
    company = registry.resolve(owner, company_id)
    card = company.service.db.create_crm_client_card({
        "name": "Internal label", "document_name": "Карточка для документов",
    }, owner_user_id=owner["id"])
    other = {**manager, "X-Company-Id": company_id}
    base = "/api/requests"
    payload = {"contact_name": "Example", "contact_phone": "555-0101", "operation_key": "client-example"}
    created = api.post(base, headers=manager, json=payload).json()["request"]
    assert api.get(f'{base}/{created["id"]}', headers=other).status_code == 404
    assert api.get(f"{base}/clients", headers=other, params={"client_id": card["id"]}).status_code == 404
    company_admin = {**auth, "X-Company-Id": company_id}
    found = api.get(f"{base}/clients", headers=company_admin, params={"q": "КАРТОЧКА"}).json()["clients"]
    assert [client["id"] for client in found] == [card["id"]]
    linked_payload = {"client_id": card["id"], "operation_key": "linked-create"}
    assert api.post(base, headers=other, json=linked_payload).status_code == 404
    linked_create = api.post(base, headers=company_admin, json=linked_payload)
    assert linked_create.status_code == 200, linked_create.text
    linked_request = linked_create.json()["request"]
    assert linked_request["client_name"] == card["document_name"]
    assert linked_request["contact_name"] == card["document_name"]
    assert linked_request["contact_phone"] == ""
    repeated = api.post(base, headers=company_admin, json=linked_payload)
    assert repeated.json()["request"]["id"] == linked_request["id"]
    second_card = company.service.db.create_crm_client_card({
        "name": "Second internal label", "document_name": "Вторая карточка",
        "contact_person": "Second contact", "phone": "555-0123",
    }, owner_user_id=owner["id"])
    second = api.post(base, headers=company_admin, json={
        "client_id": second_card["id"], "operation_key": "second-linked-create",
    })
    assert second.status_code == 200, second.text
    assert second.json()["request"]["contact_name"] == "Second contact"
    assert second.json()["request"]["contact_phone"] == "555-0123"
    cleared = api.post(base, headers=company_admin, json={
        "client_id": second_card["id"], "contact_phone": "", "operation_key": "clear-linked-phone",
    })
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["request"]["contact_phone"] == ""
    other_request = api.post(base, headers=other, json=payload).json()["request"]
    url = f'{base}/{other_request["id"]}'
    assert api.patch(f"{url}/client", headers=other, json={"client_id": card["id"]}).status_code == 404
    linked = api.patch(f"{url}/client", headers={**auth, "X-Company-Id": company_id}, json={"client_id": card["id"]})
    assert linked.status_code == 200, linked.text
    visible = api.get(url, headers=other).json()
    assert visible["request"]["client_name"] == "Карточка для документов"
    assert visible["events"][-1]["body"] == "Карточка для документов"
    assert api.get(f'{base}/{created["id"]}', headers=manager).json()["request"]["client_id"] is None


def test_competing_stage_moves_check_the_original_stage_atomically(auth_api):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    api = auth_api.client
    admin = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    auth_api.service.create_user(
        username="manager", password="synthetic-password", role="user", full_name="Manager",
    )
    creator = auth_api.bearer(auth_api.login("manager", "synthetic-password"))
    initial = api.post("/api/requests", headers=creator, json={
        "contact_name": "Example", "operation_key": "move-precondition",
    }).json()["request"]
    first = api.post("/api/requests/stages", headers=admin, json={"name": "Уточнение"}).json()["stage"]["id"]
    second = api.post("/api/requests/stages", headers=admin, json={"name": "Завершение"}).json()["stage"]["id"]
    request_url = f'/api/requests/{initial["id"]}'
    starts = Barrier(2)

    def move(headers, target):
        starts.wait(timeout=5)
        return api.patch(f"{request_url}/stage", headers=headers, json={
            "stage_id": target, "expected_stage_id": initial["stage_id"],
        })

    with ThreadPoolExecutor(max_workers=2) as pool:
        manager_move = pool.submit(move, creator, first)
        admin_move = pool.submit(move, admin, second)
        attempts = [manager_move.result(), admin_move.result()]
    assert sorted(result.status_code for result in attempts) == [200, 409]
    winner = next(result.json()["request"]["stage_id"] for result in attempts if result.status_code == 200)
    latest = api.get(request_url, headers=creator).json()
    assert latest["request"]["stage_id"] == winner
    assert [event["kind"] for event in latest["events"]] == ["created", "stage_changed"]
