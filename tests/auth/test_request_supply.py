from concurrent.futures import ThreadPoolExecutor

from tests.auth.conftest import INITIAL_ADMIN_PASSWORD


def test_send_reconciles_own_operation_and_rejects_reuse_with_edited_payload(auth_api):
    api = auth_api.client
    admin = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    auth_api.service.create_user(username="second", password="synthetic-password", role="user", full_name="Second")
    second = auth_api.bearer(auth_api.login("second", "synthetic-password"))
    request_id = api.post("/api/requests", headers=second, json={
        "contact_name": "Example", "operation_key": "reconcile",
    }).json()["request"]["id"]
    crm = f"/api/requests/{request_id}"
    assert api.post(f"{crm}/handoff", headers=second, data={"operation_key": "handoff"}).status_code == 200
    lookup = f"{crm}/messages/operation"
    params = {"kind": "message", "operation_key": "retry"}
    original = {"operation_key": "retry", "body": "Original"}
    files = [("files", ("note.txt", b"first", "text/plain"))]
    sent = api.post(f"{crm}/messages", headers=admin, data=original, files=files)
    assert sent.status_code == 200, sent.text
    assert api.get(lookup, headers=admin, params=params).json() == sent.json()
    assert api.get(lookup, headers=second, params=params).json() == {"message_id": None}
    repeat = api.post(f"{crm}/messages", headers=admin, data=original, files=files)
    assert repeat.json() == sent.json()
    edited = api.post(f"{crm}/messages", headers=admin, data={**original, "body": "Edited"}, files=files)
    assert edited.status_code == 409
    same_name = [("files", ("note.txt", b"other", "text/plain"))]
    assert api.post(f"{crm}/messages", headers=admin, data=original, files=same_name).status_code == 409
    assert api.post(f"{crm}/messages", headers=admin, data={
        "operation_key": "edited", "body": "Edited",
    }, files=same_name).status_code == 200
    assert [message["body"] for message in api.get(f"{crm}/messages", headers=admin).json()["messages"]] == [
        "", "Original", "Edited",
    ]


def test_answer_retry_cannot_confirm_or_finalize_a_different_cycle(auth_api):
    api = auth_api.client
    admin = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    request_id = api.post("/api/requests", headers=admin, json={
        "contact_name": "Example", "operation_key": "answer-cycles",
    }).json()["request"]["id"]
    crm = f"/api/requests/{request_id}"
    supply = f"/api/supply/{request_id}"
    first_handoff = api.post(f"{crm}/handoff", headers=admin, data={"operation_key": "handoff"})
    assert first_handoff.status_code == 200
    assert api.get(f"{crm}/messages/operation", headers=admin, params={
        "kind": "handoff", "operation_key": "handoff",
    }).json() == first_handoff.json()
    assert api.post(f"{crm}/handoff", headers=admin, data={"operation_key": "second-handoff"}).status_code == 409
    assert api.post(f"{supply}/claim", headers=admin).status_code == 200

    def answer(key, body, expected):
        return api.post(f"{supply}/answer", headers=admin, data={
            "operation_key": key, "body": body, "expected_answer_id": str(expected),
        })

    first = answer("first", "First text answer", 0)
    assert first.status_code == 200, first.text
    first_id = first.json()["message_id"]
    assert api.get(f"{supply}/messages/operation", headers=admin, params={
        "kind": "answer", "operation_key": "first",
    }).json() == first.json()
    assert api.post(f"{crm}/supply/reopen", headers=admin, json={
        "operation_key": "reopen", "body": "Clarification",
    }).status_code == 200
    assert answer("first", "First text answer", 0).json() == first.json()
    assert answer("first", "Changed answer", first_id).status_code == 409
    assert answer("delayed-old-form", "First text answer", 0).status_code == 409
    assert api.get(f"{supply}/messages", headers=admin).json()["can_answer"]
    assert answer("new-cycle", "Second text answer", first_id).status_code == 200
    assert answer("second-finalization", "Another answer", first_id).status_code == 409
    assert [m["body"] for m in api.get(f"{supply}/messages", headers=admin).json()["messages"] if m["kind"] == "answer"] == [
        "First text answer", "Second text answer",
    ]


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
    question = send(f"{supply}/messages", winner, "ask", body="question")
    assert question.status_code == 200, question.text
    assert send(f"{supply}/messages", winner, "ask", body="question").status_code == 200
    row = api.get("/api/requests", headers=creator).json()["requests"][0]
    assert row["request_number"] == "CMT-0001"
    assert row["unread_count"] == 1 and row["supply_status"] == "claimed"
    assert row["due_at"] == "2099-12-03T08:15:00+00:00"
    assert row["first_unread_message_id"] == question.json()["message_id"]
    assert api.get("/api/requests", headers=creator).json()["requests"][0] == row
    # Передача не считается непрочитанной и первым непрочитанным не бывает (ADR 0010).
    assert api.get("/api/supply", headers=winner).json()["requests"][0]["first_unread_message_id"] is None
    assert api.get("/api/requests", headers={"X-Company-Id": "invalid", **creator}).status_code == 403
    assert api.post(f"{crm}/messages/read", headers=creator, json=question.json()).status_code == 200
    own_message = send(f"{crm}/messages", creator, "own", body="follow-up")
    assert own_message.status_code == 200, own_message.text
    assert api.get("/api/requests", headers=creator).json()["requests"][0]["first_unread_message_id"] is None
    seen = api.get(f"{crm}/messages", headers=observer).json()
    assert seen["personal_message_count"] == 3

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
    assert [m["kind"] for m in thread["messages"]] == ["handoff", "message", "message", "answer"]
    row = api.get("/api/requests", headers=creator).json()["requests"][0]
    assert row["unread_count"] == 1
    assert row["first_unread_message_id"] == thread["messages"][-1]["id"]
    assert thread["messages"][-1]["body"] == "Ответ снабжения получен."
    assert thread["messages"][-1]["files"] == []
    assert api.get(f'{crm}/files/{thread["messages"][0]["files"][0]["id"]}', headers=creator).content == pdf
    private_thread = api.get(f"{supply}/messages", headers=admin).json()
    private_file = private_thread["messages"][-1]["files"][0]["id"]
    assert api.get(f"{supply}/files/{private_file}", headers=admin).content == pdf
    file_url = f"{crm}/files/{private_file}"
    assert api.get(file_url, headers=observer).status_code == 404
    assert api.get(file_url, headers=winner).status_code == 403
    assert api.get(file_url, headers={"X-Company-Id": "invalid", **creator}).status_code == 403
    last_id = thread["messages"][-1]["id"]
    assert api.post(f"{crm}/messages/read", headers=observer, json={"message_id": last_id}).status_code == 403
    assert api.post(f"{crm}/messages/read", headers=creator, json={"message_id": last_id}).status_code == 200
    assert api.get("/api/requests", headers=creator).json()["requests"][0]["unread_count"] == 0
    # Коллега-менеджер не участвует в заявке: непрочитанных у него нет.
    assert api.get("/api/requests", headers=colleague).json()["requests"][0]["unread_count"] == 0
    with service.db.transaction() as conn:
        assert [row["kind"] for row in conn.execute(
            "SELECT kind FROM request_notification_events WHERE request_id = ? ORDER BY id", (request_id,),
        )] == ["supply_requested", "supply_claimed", "supplier_message", "manager_message", "supply_answered"]
    assert api.delete(crm, headers=admin, params={"confirm": True}).status_code == 200
    assert api.get(file_url, headers=creator).status_code == 404


def test_supply_handoff_and_text_answer_without_attachments(auth_api):
    api = auth_api.client
    admin = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    created = api.post("/api/requests", headers=admin, json={
        "contact_name": "Example", "contact_phone": "555-0101", "operation_key": "no-files-create",
    })
    request_id = created.json()["request"]["id"]
    crm = f"/api/requests/{request_id}"
    supply = f"/api/supply/{request_id}"

    def send(url, key, **data):
        return api.post(url, headers=admin, data={"operation_key": key, **data})

    sent = send(f"{crm}/handoff", "handoff")
    assert sent.status_code == 200, sent.text
    assert send(f"{crm}/handoff", "handoff").json() == sent.json()
    assert send(f"{crm}/handoff", "new-handoff").status_code == 409
    queue = api.get("/api/supply", headers=admin).json()["requests"]
    assert [(row["id"], row["supply_status"], row["due_at"]) for row in queue] == [(request_id, "pending", None)]
    assert api.post(f"{supply}/claim", headers=admin).status_code == 200
    assert send(f"{supply}/messages", "empty-chat").status_code == 422
    assert send(f"{supply}/answer", "empty-answer").status_code == 422
    answer = send(f"{supply}/answer", "text-answer", body="Result")
    assert answer.status_code == 200, answer.text
    assert send(f"{supply}/answer", "text-answer", body="Result").json() == answer.json()
    thread = api.get(f"{crm}/messages", headers=admin).json()
    assert thread["supply"]["due_at"] is None
    assert [(message["kind"], message["body"], message["files"]) for message in thread["messages"]] == [
        ("handoff", "", []), ("answer", "Ответ снабжения получен.", []),
    ]
