"""Статус снабжения в списках, правила непрочитанных и обратные действия снабжения."""

from tests.auth.conftest import INITIAL_ADMIN_PASSWORD

PAST = "2000-01-01T00:00:00Z"
FUTURE = "2099-12-03T08:15:00Z"


def _team(auth_api, monkeypatch):
    api = auth_api.client
    service = auth_api.service
    owner = service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    registry = auth_api.api.get_company_registry()
    company = auth_api.api.LEGACY_COMPANY_ID
    people = {"admin": (owner["id"], auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD)))}
    for name, role in (("creator", "user"), ("colleague", "user"), ("supplier", "supplier"), ("other", "supplier")):
        user_id = service.create_user(username=name, password="synthetic-password", role=role, full_name=name)
        if role == "supplier":
            registry.set_membership(owner, company, user_id, role)
        people[name] = (user_id, auth_api.bearer(auth_api.login(name, "synthetic-password")))
    return api, service, owner, people


def _send(api, url, headers, key, **data):
    return api.post(url, headers=headers, data={"operation_key": key, **data})


def _listed(api, headers, request_id, **params):
    rows = api.get("/api/requests", headers=headers, params=params).json()["requests"]
    return next(row for row in rows if row["id"] == request_id)


def test_listing_exposes_supply_status_assignee_and_unread_rules(auth_api, monkeypatch):
    api, service, owner, people = _team(auth_api, monkeypatch)
    _, admin = people["admin"]
    _, creator = people["creator"]
    _, colleague = people["colleague"]
    supplier_id, supplier = people["supplier"]
    created = api.post("/api/requests", headers=creator, json={
        "contact_name": "Example", "contact_phone": "555-0101", "operation_key": "fields",
    }).json()["request"]
    request_id = created["id"]
    crm = f"/api/requests/{request_id}"
    supply = f"/api/supply/{request_id}"

    fresh = _listed(api, creator, request_id)
    assert fresh["supply_status"] is None
    assert fresh["assignee_name"] is None and fresh["answered_at"] is None
    assert fresh["answer_unread"] is False and fresh["unread_count"] == 0
    assert fresh["activity_at"] == fresh["updated_at"]

    assert _send(api, f"{crm}/handoff", creator, "hand", body="Нужен расчёт").status_code == 200
    # Сообщение передачи не считается непрочитанным ни у кого.
    assert _listed(api, colleague, request_id)["unread_count"] == 0
    assert _listed(api, admin, request_id)["unread_count"] == 0
    assert _listed(api, creator, request_id)["supply_status"] == "pending"

    assert api.post(f"{supply}/claim", headers=supplier).status_code == 200
    claimed = _listed(api, creator, request_id)
    assert claimed["supply_status"] == "claimed" and claimed["assignee_name"] == "supplier"

    question = _send(api, f"{supply}/messages", supplier, "ask", body="Уточните объём")
    assert question.status_code == 200, question.text
    assert _listed(api, creator, request_id)["unread_count"] == 1
    assert _listed(api, admin, request_id)["unread_count"] == 1
    # Переход к первому непрочитанному ведёт к вопросу снабжения, а не к сообщению передачи.
    assert _listed(api, admin, request_id)["first_unread_message_id"] == question.json()["message_id"]
    outsider = _listed(api, colleague, request_id)
    assert outsider["unread_count"] == 0 and outsider["answer_unread"] is False

    answer = _send(api, f"{supply}/answer", supplier, "answer", body="Готово")
    assert answer.status_code == 200, answer.text
    ready = _listed(api, creator, request_id)
    assert ready["supply_status"] == "answered" and ready["answered_at"]
    assert ready["answer_unread"] is True
    assert _listed(api, admin, request_id)["answer_unread"] is False
    assert _listed(api, colleague, request_id)["answer_unread"] is False
    messages = api.get(f"{crm}/messages", headers=creator).json()["messages"]
    assert ready["activity_at"] == max(ready["updated_at"], messages[-1]["created_at"])

    # Прочтение более раннего сообщения не гасит ответ, прочтение ответа гасит.
    assert api.post(f"{crm}/messages/read", headers=creator, json=question.json()).status_code == 200
    assert _listed(api, creator, request_id)["answer_unread"] is True
    assert api.post(f"{crm}/messages/read", headers=creator, json=answer.json()).status_code == 200
    seen = _listed(api, creator, request_id)
    assert seen["answer_unread"] is False and seen["unread_count"] == 0

    card = next(row for row in api.get("/api/supply", headers=supplier).json()["requests"] if row["id"] == request_id)
    assert card["assignee_user_id"] == supplier_id
    assert card["contact_phone"] == "555-0101"
    assert card["stage_name"] == "Новые"
    assert card["activity_at"] == ready["activity_at"]


def test_listing_filters_by_client_with_existing_visibility(auth_api, monkeypatch):
    api, service, owner, people = _team(auth_api, monkeypatch)
    _, admin = people["admin"]
    _, creator = people["creator"]
    card = service.db.create_crm_client_card({"name": "Label", "document_name": "Клиент для фильтра"},
                                             owner_user_id=owner["id"])
    linked = api.post("/api/requests", headers=admin, json={"client_id": card["id"], "operation_key": "with-client"})
    assert linked.status_code == 200, linked.text
    api.post("/api/requests", headers=admin, json={"contact_name": "Без клиента", "operation_key": "no-client"})
    api.post("/api/requests", headers=creator, json={"contact_name": "Чужая", "operation_key": "creator-own"})
    rows = api.get("/api/requests", headers=admin, params={"client_id": card["id"]}).json()["requests"]
    assert [row["id"] for row in rows] == [linked.json()["request"]["id"]]
    mine = api.get("/api/requests", headers=creator, params={"client_id": card["id"], "mine": True}).json()
    assert mine["requests"] == []
    assert api.get("/api/requests", headers=admin, params={"client_id": 0}).status_code == 422


def test_release_reopen_due_and_restore(auth_api, monkeypatch):
    api, service, owner, people = _team(auth_api, monkeypatch)
    _, admin = people["admin"]
    _, creator = people["creator"]
    _, colleague = people["colleague"]
    _, supplier = people["supplier"]
    _, other = people["other"]
    request_id = api.post("/api/requests", headers=creator, json={
        "contact_name": "Example", "operation_key": "actions",
    }).json()["request"]["id"]
    crm = f"/api/requests/{request_id}"
    supply = f"/api/supply/{request_id}"

    past = _send(api, f"{crm}/handoff", creator, "hand-past", due_at=PAST)
    assert past.status_code == 422 and past.json()["detail"] == "Срок ответа уже прошёл"
    assert api.patch(f"{crm}/supply/due", headers=creator, json={"due_at": FUTURE}).status_code == 409
    assert _send(api, f"{crm}/handoff", creator, "hand").status_code == 200

    # Срок меняют создатель или admin, только в будущее.
    due = f"{crm}/supply/due"
    assert api.patch(due, headers=colleague, json={"due_at": FUTURE}).status_code == 403
    assert api.patch(due, headers=supplier, json={"due_at": FUTURE}).status_code == 403
    rejected = api.patch(due, headers=creator, json={"due_at": PAST})
    assert rejected.status_code == 422 and rejected.json()["detail"] == "Срок ответа уже прошёл"
    changed = api.patch(due, headers=creator, json={"due_at": FUTURE})
    assert changed.status_code == 200, changed.text
    assert changed.json()["supply"]["due_at"] == "2099-12-03T08:15:00+00:00"
    assert api.patch(due, headers=admin, json={"due_at": None}).json()["supply"]["due_at"] is None
    thread = api.get(f"{crm}/messages", headers=creator).json()
    assert thread["can_change_due"] is True and thread["can_reopen"] is False and thread["can_release"] is False

    # Снять с себя может исполнитель или admin и только до ответа.
    assert api.post(f"{supply}/release", headers=supplier).status_code == 409
    assert api.post(f"{supply}/claim", headers=supplier).status_code == 200
    assert api.get(f"{supply}/messages", headers=supplier).json()["can_release"] is True
    assert api.get(f"{supply}/messages", headers=other).json()["can_release"] is False
    assert api.post(f"{supply}/release", headers=other).status_code == 403
    assert api.post(f"{supply}/release", headers=creator).status_code == 403
    released = api.post(f"{supply}/release", headers=supplier)
    assert released.status_code == 200, released.text
    assert released.json()["supply"]["assignee_name"] is None and released.json()["supply"]["claimed_at"] is None
    assert _listed(api, creator, request_id)["supply_status"] == "pending"
    assert api.post(f"{supply}/claim", headers=other).status_code == 200
    assert api.post(f"{supply}/release", headers=admin).status_code == 200
    assert api.post(f"{supply}/claim", headers=supplier).status_code == 200

    # Повторный запрос ответа возвращает заявку тому же исполнителю.
    reopen = f"{crm}/supply/reopen"
    assert api.post(reopen, headers=creator, json={"body": "Ещё", "operation_key": "early"}).status_code == 409
    assert _send(api, f"{supply}/answer", supplier, "answer", body="Готово").status_code == 200
    assert api.post(f"{supply}/release", headers=supplier).status_code == 409
    assert api.patch(due, headers=creator, json={"due_at": FUTURE}).status_code == 409
    assert api.get(f"{crm}/messages", headers=creator).json()["can_reopen"] is True
    assert api.post(reopen, headers=colleague, json={"body": "Ещё", "operation_key": "c"}).status_code == 403
    assert api.post(reopen, headers=creator, json={"body": "  ", "operation_key": "blank"}).status_code == 422
    payload = {"body": "Добавьте доставку", "operation_key": "again"}
    reopened = api.post(reopen, headers=creator, json=payload)
    assert reopened.status_code == 200, reopened.text
    state = reopened.json()["supply"]
    assert state["answered_at"] is None and state["assignee_name"] == "supplier"
    assert api.post(reopen, headers=creator, json=payload).status_code == 200
    thread = api.get(f"{crm}/messages", headers=creator).json()
    assert [(m["kind"], m["body"]) for m in thread["messages"]][-1] == ("message", "Добавьте доставку")
    assert sum(m["body"] == "Добавьте доставку" for m in thread["messages"]) == 1
    assert _listed(api, creator, request_id)["supply_status"] == "claimed"
    assert api.get(f"{supply}/messages", headers=supplier).json()["can_answer"] is True
    assert _send(api, f"{supply}/answer", supplier, "answer-2", body="С доставкой").status_code == 200

    # Возврат из архива.
    restore = f"{crm}/restore"
    assert api.post(restore, headers=creator).status_code == 409
    assert api.post(f"{crm}/archive", headers=creator, json={"reason": "Закрыта"}).status_code == 200
    assert api.post(reopen, headers=creator, json={"body": "Ещё", "operation_key": "archived"}).status_code == 409
    assert api.post(restore, headers=colleague).status_code == 403
    assert api.post(restore, headers=supplier).status_code == 403
    restored = api.post(restore, headers=creator)
    assert restored.status_code == 200, restored.text
    assert restored.json()["request"]["archived_at"] is None and restored.json()["request"]["can_write"] is True
    assert _listed(api, creator, request_id)["archived_at"] is None

    events = [event["kind"] for event in api.get(crm, headers=creator).json()["events"]]
    assert events.count("due_changed") == 2
    assert events.count("released") == 2
    assert events.count("reopened") == 1
    assert events[-2:] == ["archived", "restored"]


def test_claim_and_manager_message_create_notification_events(auth_api, monkeypatch):
    api, service, owner, people = _team(auth_api, monkeypatch)
    creator_id, creator = people["creator"]
    supplier_id, supplier = people["supplier"]
    request_id = api.post("/api/requests", headers=creator, json={
        "contact_name": "Example", "operation_key": "notify",
    }).json()["request"]["id"]
    crm = f"/api/requests/{request_id}"
    supply = f"/api/supply/{request_id}"
    assert _send(api, f"{crm}/handoff", creator, "hand").status_code == 200
    assert _send(api, f"{crm}/messages", creator, "before-claim", body="Есть вопрос").status_code == 200
    assert api.post(f"{supply}/claim", headers=supplier).status_code == 200
    assert api.post(f"{supply}/claim", headers=supplier).status_code == 200
    assert _send(api, f"{crm}/messages", creator, "after-claim", body="Срочно").status_code == 200
    assert api.post(f"{crm}/supply/reopen", headers=creator, json={"body": "x", "operation_key": "k"}).status_code == 409
    with service.db.transaction() as conn:
        rows = [tuple(row) for row in conn.execute(
            "SELECT kind, recipient_user_id FROM request_notification_events WHERE request_id = ? ORDER BY id",
            (request_id,),
        )]
    assert rows == [
        ("supply_requested", None), ("supply_claimed", creator_id), ("manager_message", supplier_id),
    ]


def test_notice_kinds_migration_keeps_events_and_delivery_queue(tmp_path):
    import sqlite3

    from stock_sync_web.database import WebDatabase

    path = tmp_path / "requests.db"
    WebDatabase(path)
    old_events = """CREATE TABLE request_notification_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id INTEGER NOT NULL REFERENCES customer_requests(id) ON DELETE CASCADE,
        message_id INTEGER NOT NULL UNIQUE REFERENCES request_messages(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('supply_requested', 'supplier_message', 'supply_answered')),
        recipient_user_id INTEGER, created_at TEXT NOT NULL
    )"""
    with sqlite3.connect(path) as conn:
        conn.execute("PRAGMA foreign_keys = OFF")
        outbox_sql = conn.execute(
            "SELECT sql FROM sqlite_master WHERE name = 'request_telegram_outbox'").fetchone()[0]
        conn.execute("DROP TABLE request_telegram_outbox")
        conn.execute("DROP TABLE request_notification_events")
        conn.execute(old_events)
        conn.execute(outbox_sql)
        conn.execute("""INSERT INTO customer_requests(id, creator_user_id, creator_name, stage_id, contact_name,
            contact_phone, title, created_at, updated_at, operation_key)
            VALUES (7, 1, 'c', 1, 'n', '', '', '2026-12-01T00:00:00', '2026-12-01T00:00:00', 'k')""")
        conn.execute("INSERT INTO request_supply(request_id, sent_at) VALUES (7, '2026-12-01T00:00:00')")
        conn.execute("""INSERT INTO request_messages(id, request_id, kind, body, actor_user_id, actor_name,
            operation_key, created_at) VALUES (11, 7, 'handoff', '', 1, 'c', 'k', '2026-12-01T00:00:00')""")
        conn.execute("""INSERT INTO request_notification_events(id, request_id, message_id, kind, created_at)
            VALUES (5, 7, 11, 'supply_requested', '2026-12-01T00:00:00')""")
        conn.execute("""INSERT INTO request_telegram_outbox(event_id, user_id, settings_generation,
            link_generation, next_attempt) VALUES (5, 3, 's', 'l', 1)""")
        conn.execute("DELETE FROM web_schema_migrations WHERE version = '2026-12-04-request-notice-kinds-v1'")
    WebDatabase(path).initialize()
    with sqlite3.connect(path) as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        assert conn.execute("SELECT id, message_id, kind FROM request_notification_events").fetchall() == [
            (5, 11, "supply_requested")]
        assert conn.execute("SELECT event_id, user_id, state FROM request_telegram_outbox").fetchall() == [
            (5, 3, "pending")]
        assert {row[2] for row in conn.execute("PRAGMA foreign_key_list(request_telegram_outbox)")} == {
            "request_notification_events"}
        conn.execute("""INSERT INTO request_notification_events(request_id, message_id, kind, recipient_user_id,
            created_at) VALUES (7, NULL, 'supply_claimed', 1, '2026-12-02T00:00:00')""")
        assert conn.execute("SELECT MAX(id) FROM request_notification_events").fetchone()[0] == 6
        assert conn.execute("SELECT COUNT(*) FROM web_schema_migrations WHERE version = ?",
                            ("2026-12-04-request-notice-kinds-v1",)).fetchone()[0] == 1


def test_reopen_checks_the_specific_answer_seen_by_the_manager(auth_api, monkeypatch):
    api, _, _, people = _team(auth_api, monkeypatch)
    _, admin = people["admin"]
    _, creator = people["creator"]
    _, supplier = people["supplier"]
    request_id = api.post("/api/requests", headers=creator, json={
        "contact_name": "Example", "operation_key": "reopen-precondition",
    }).json()["request"]["id"]
    crm = f"/api/requests/{request_id}"
    supply = f"/api/supply/{request_id}"
    reopen = f"{crm}/supply/reopen"

    assert _send(api, f"{crm}/handoff", creator, "hand").status_code == 200
    assert api.post(f"{supply}/claim", headers=supplier).status_code == 200
    first = _send(api, f"{supply}/answer", supplier, "answer-one", body="Первый ответ").json()["message_id"]
    assert api.post(reopen, headers=admin, json={"body": "Уточните", "operation_key": "admin-reopen"}).status_code == 200
    second = _send(api, f"{supply}/answer", supplier, "answer-two", body="Второй ответ").json()["message_id"]

    clarification = {"body": "Уточнение менеджера", "operation_key": "manager-reopen", "expected_answer_id": first}
    stale = api.post(reopen, headers=creator, json=clarification)
    assert stale.status_code == 409, stale.text
    latest = api.get(f"{crm}/messages", headers=creator).json()
    assert latest["can_reopen"] is True
    assert latest["last_answer_id"] == second
    assert latest["messages"][-1]["body"] == "Ответ снабжения получен."

    # An ordinary chat message with the same key cannot satisfy the guarded reopen.
    assert _send(api, f"{crm}/messages", creator, clarification["operation_key"], body="Обычный чат").status_code == 200
    clarification["expected_answer_id"] = second
    reopened = api.post(reopen, headers=creator, json=clarification)
    assert reopened.status_code == 200, reopened.text
    assert reopened.json()["supply"]["answered_at"] is None
    assert api.get(f"{crm}/messages", headers=creator).json()["last_answer_id"] == second

    third = _send(api, f"{supply}/answer", supplier, "answer-three", body="Третий ответ").json()["message_id"]
    retried = api.post(reopen, headers=creator, json=clarification)
    assert retried.status_code == 200, retried.text
    assert retried.json()["supply"]["answered_at"] is not None
    assert api.post(reopen, headers=creator, json={**clarification, "body": "Дополнение"}).status_code == 409
    final = api.get(f"{crm}/messages", headers=creator).json()
    assert final["last_answer_id"] == third
    assert sum(message["body"] == clarification["body"] for message in final["messages"]) == 1


def test_release_rejects_an_assignment_replaced_since_the_card_was_opened(auth_api, monkeypatch):
    api, _, _, people = _team(auth_api, monkeypatch)
    _, admin = people["admin"]
    _, creator = people["creator"]
    _, supplier = people["supplier"]
    _, other = people["other"]
    request_id = api.post("/api/requests", headers=creator, json={
        "contact_name": "Example", "operation_key": "release-precondition",
    }).json()["request"]["id"]
    crm = f"/api/requests/{request_id}"
    supply = f"/api/supply/{request_id}"

    assert _send(api, f"{crm}/handoff", creator, "hand").status_code == 200
    assert api.post(f"{supply}/claim", headers=supplier).status_code == 200
    first_claim = api.get(crm, headers=admin).json()["events"][-1]["id"]
    previous = api.get(f"{supply}/messages", headers=admin).json()
    assert api.post(f"{supply}/release", headers=supplier).status_code == 200
    assert api.post(f"{supply}/claim", headers=other).status_code == 200

    stale = api.post(f"{supply}/release", headers=admin, json={"expected_claim_event_id": first_claim})
    assert stale.status_code == 409, stale.text
    assert previous["claim_event_id"] == first_claim
    latest = api.get(f"{supply}/messages", headers=admin).json()
    assert latest["supply"]["assignee_name"] == "other"
    assert latest["claim_event_id"] != first_claim
    current = {"expected_claim_event_id": latest["claim_event_id"]}
    assert api.post(f"{supply}/release", headers=supplier, json=current).status_code == 403
    released = api.post(f"{supply}/release", headers=admin, json=current)
    assert released.status_code == 200, released.text
    assert released.json()["supply"]["assignee_name"] is None

    assert api.post(f"{supply}/claim", headers=supplier).status_code == 200
    stale = api.post(f"{supply}/release", headers=supplier, json={"expected_claim_event_id": first_claim})
    assert stale.status_code == 409
    assert api.get(f"{supply}/messages", headers=supplier).json()["supply"]["assignee_name"] == "supplier"


def test_queue_reads_one_snapshot_when_a_request_is_deleted(auth_api, monkeypatch):
    from stock_sync_web import request_supply

    api, service, _, people = _team(auth_api, monkeypatch)
    _, creator = people["creator"]
    _, supplier = people["supplier"]
    request_id = api.post("/api/requests", headers=creator, json={
        "contact_name": "Example", "operation_key": "queue-snapshot",
    }).json()["request"]["id"]
    assert _send(api, f"/api/requests/{request_id}/handoff", creator, "hand").status_code == 200
    with service.db.transaction() as conn:
        assert conn.execute("PRAGMA journal_mode = WAL").fetchone()[0] == "wal"

    load_supply_state = request_supply.add_supply_state

    def delete_before_loading_state(conn, rows, actor_id, role):
        if rows:
            with service.db.transaction(immediate=True) as concurrent:
                concurrent.execute("DELETE FROM customer_requests WHERE id = ?", (request_id,))
        return load_supply_state(conn, rows, actor_id, role)

    monkeypatch.setattr(request_supply, "add_supply_state", delete_before_loading_state)
    before_delete = api.get("/api/supply", headers=supplier)
    assert before_delete.status_code == 200, before_delete.text
    assert [row["id"] for row in before_delete.json()["requests"]] == [request_id]
    assert before_delete.json()["requests"][0]["supply_status"] == "pending"
    assert api.get("/api/supply", headers=supplier).json()["requests"] == []
