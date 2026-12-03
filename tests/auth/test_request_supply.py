from concurrent.futures import ThreadPoolExecutor

from tests.auth.conftest import INITIAL_ADMIN_PASSWORD


def test_supply_lifecycle_acceptance_and_private_thread(auth_api, monkeypatch):
    api = auth_api.client
    service = auth_api.service
    owner = service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    admin = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    company = auth_api.api.LEGACY_COMPANY_ID
    registry = auth_api.api.get_company_registry()

    def actor(name, role):
        password = "test-user-password"
        user_id = service.create_user(username=name, password=password, role=role, full_name=name)
        if role in {"supplier", "observer"}:
            registry.set_membership(owner, company, user_id, role)
        return auth_api.bearer(auth_api.login(name, password))

    creator, colleague, observer, first, second = (
        actor("creator", "user"), actor("colleague", "user"), actor("observer", "observer"),
        actor("first", "supplier"), actor("second", "supplier"),
    )
    created = api.post("/api/requests", headers=creator, json={
        "contact_name": "Example", "contact_phone": "555-0101", "operation_key": "test-create",
    })
    request_id = created.json()["request"]["id"]
    crm = f"/api/requests/{request_id}"
    supply = f"/api/supply/{request_id}"
    pdf = b"%PDF-1.4\n%%EOF\n"
    assert api.get("/api/supply", headers=creator).status_code == 403
    assert api.get(f"{supply}/messages", headers=first).status_code == 404

    def send(url, headers, key, *, body="", files=(), **extra):
        return api.post(url, headers=headers, data={"operation_key": key, "body": body, **extra}, files=files)

    handoff = [("files", ("test.pdf", pdf, "application/pdf"))]
    assert send(f"{crm}/handoff", creator, "handoff", files=handoff, due_at="not-a-date").status_code == 422
    sent = send(f"{crm}/handoff", creator, "handoff", files=handoff, due_at="2099-12-03T08:15:00Z")
    assert sent.status_code == 200, sent.text
    sent = send(f"{crm}/handoff", creator, "handoff", files=handoff, due_at="2099-12-03T08:15:00Z")
    assert sent.status_code == 200, sent.text

    with ThreadPoolExecutor(2) as pool:
        statuses = list(pool.map(lambda h: api.post(f"{supply}/claim", headers=h).status_code, [first, second]))
    assert sorted(statuses) == [200, 409]
    winner, other = (first, second) if statuses[0] == 200 else (second, first)
    assert send(f"{supply}/messages", other, "forbidden", body="question").status_code == 403
    assert send(f"{crm}/messages", colleague, "forbidden", body="question").status_code == 403
    assert send(f"{supply}/messages", winner, "ask", body="question").status_code == 200
    assert send(f"{supply}/messages", winner, "ask", body="question").status_code == 200
    row = api.get("/api/requests", headers=creator).json()["requests"][0]
    assert row["unread_count"] == 1 and row["supply_status"] == "claimed"
    seen = api.get(f"{crm}/messages", headers=observer).json()
    assert seen["personal_message_count"] == 2

    winner_name = "first" if winner == first else "second"
    registry.remove_membership(owner, company, service.db.get_user_by_username(winner_name)["id"])
    assert send(f"{supply}/answer", winner, "reply", body="result", files=handoff).status_code == 403
    assert api.get(f"{supply}/messages", headers=admin).json()["can_answer"]
    assert send(f"{supply}/answer", admin, "reply", body="result", files=handoff).status_code == 200
    assert send(f"{supply}/answer", admin, "reply", body="result", files=handoff).status_code == 200
    observed_board = api.get("/api/requests", headers=observer)
    assert observed_board.headers["cache-control"] == "no-store"
    assert observed_board.json()["requests"][0]["personal_message_count"] - seen["personal_message_count"] == 1
    thread = api.get(f"{crm}/messages", headers=creator).json()
    assert [m["kind"] for m in thread["messages"]] == ["handoff", "message", "answer"]
    file_url = f'{crm}/files/{thread["messages"][-1]["files"][0]["id"]}'
    downloaded = api.get(file_url, headers=observer)
    assert downloaded.content == pdf, ascii(downloaded.text)
    assert api.get(file_url, headers=winner).status_code == 403
    assert api.get(file_url, headers={"X-Company-Id": "invalid", **creator}).status_code == 403
    last_id = thread["messages"][-1]["id"]
    assert api.post(f"{crm}/messages/read", headers=observer, json={"message_id": last_id}).status_code == 403
    assert api.post(f"{crm}/messages/read", headers=creator, json={"message_id": last_id}).status_code == 200
    assert api.get("/api/requests", headers=creator).json()["requests"][0]["unread_count"] == 0
    assert api.get("/api/requests", headers=colleague).json()["requests"][0]["unread_count"] == 3
    with service.db.transaction() as conn:
        assert [row["kind"] for row in conn.execute(
            "SELECT kind FROM request_notification_events WHERE request_id = ? ORDER BY id", (request_id,),
        )] == ["supply_requested", "supplier_message", "supply_answered"]
    assert api.delete(crm, headers=admin, params={"confirm": True}).status_code == 200
    assert api.get(file_url, headers=creator).status_code == 404
