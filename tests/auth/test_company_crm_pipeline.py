from datetime import date, timedelta

from tests.auth.test_company_context import _owner


def test_pipeline_counts_attempts_refusals_and_preserves_authorship(auth_api, monkeypatch):
    from tests.test_crm_import import workbook

    http = auth_api.client
    owner, legacy_headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(owner, name="SIRNICE", operation_key="test-crm-pipeline")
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


    calls = f"{path}/calls"
    report_url = "/api/crm/manager-activity"
    assert http.get(report_url, headers=first_headers).status_code == 403
    assert http.get(report_url, headers=legacy_headers).status_code == 404
    for payload in [
        {"outcome": "no_answer"},
        {"outcome": "refused", "reason": "Цена", "comment": "Дороже бюджета"},
        # Last: a later saved result closes earlier due reminders of the client.
        {"outcome": "reached", "comment": "Обещали КП", "followUpAt": "2022-01-02T10:00:00Z"},
    ]:
        response = http.post(calls, headers=first_headers, json=payload)
        assert response.status_code == 201, response.text
    deal_path = f"{path}/deals"
    created = http.post(deal_path, headers=first_headers, json={"title": "Станок", "amount": 125000})
    assert created.status_code == 201, created.text
    deal = created.json()["deal"]
    assert http.put(f"{deal_path}/{deal['id']}", headers=first_headers,
                    json={"stage": "won", "expectedVersion": deal["version"]}).status_code == 200
    opened = http.post(deal_path, headers=first_headers, json={"title": "Вторая сделка"}).json()["deal"]

    def funnel():
        return {row["id"]: row["metrics"]["stages"] for row in http.get(report_url, headers=admin_headers).json()["managers"]}

    before = funnel()
    assert before[first]["won"] == before[first]["contacted"] == 1
    assert http.put(f"{path}/allocation", headers=admin_headers,
                    json={"managerId": second, "expectedManagerId": first}).status_code == 200
    assert funnel() == before
    assert http.post(calls, headers=first_headers, json={"outcome": "no_answer"}).status_code == 403
    assert http.get(deal_path, headers=first_headers).status_code == 403
    won_deal = next(item for item in http.get(deal_path, headers=second_headers).json()["items"] if item["id"] == deal["id"])
    edited = http.put(f"{deal_path}/{deal['id']}", headers=second_headers, json={
        "stage": "won", "expectedVersion": won_deal["version"], "comment": "Обновили контакт",
    })
    assert edited.status_code == 200
    response = http.get(report_url, headers=admin_headers)
    assert response.status_code == 200, response.text
    report = response.json()
    assert {key: report["totals"][key] for key in ("attempts", "contacts", "refusals", "won", "wonAmount")} == {
        "attempts": 3, "contacts": 1, "refusals": 1, "won": 1, "wonAmount": 125000,
    }
    assert all(row["managerId"] == first for row in report["items"] if row["kind"] == "call")
    refusal = next(row for row in report["items"] if row["outcome"] == "refused")
    assert refusal["reason"] == "Цена" and refusal["comment"] == "Дороже бюджета"
    assert report["totals"]["overdue"] == 1
    by_manager = {row["id"]: row["metrics"] for row in report["managers"]}
    assert (by_manager[first]["won"], by_manager[second]["won"]) == (1, 0)
    assert won_deal["stage"] == "won" and won_deal["managerId"] == edited.json()["deal"]["managerId"] == first
    note = next(row for row in report["items"] if row["comment"] == "Обновили контакт")
    assert note["managerId"] == second
    assert http.get(report_url, headers=admin_headers, params={"managerId": second, "kind": "won"}).json()["items"] == []
    detail = {"managerId": first, "kind": "call", "pageSize": 2}
    page_one = http.get(report_url, headers=admin_headers, params=detail).json()
    page_two = http.get(report_url, headers=admin_headers, params={**detail, "page": 2}).json()
    assert page_one["totals"] == page_two["totals"] == report["totals"]
    assert page_one["page"] == {"number": 1, "size": 2, "hasNext": True}
    assert page_two["page"] == {"number": 2, "size": 2, "hasNext": False}
    items = page_one["items"] + page_two["items"]
    assert len({item["id"] for item in items}) == 3
    assert all(item["kind"] == "call" and item["managerId"] == first for item in items)
    assert http.get(report_url, headers=first_headers, params=detail).status_code == 403
    assert http.get(report_url, headers=admin_headers, params={**detail, "managerId": second}).json()["items"] == []
    assert http.get(report_url, headers=admin_headers, params={"includeItems": "false"}).json()["items"] == []
    assert any("Обещали КП" in row["body"] for row in http.get(f"{path}/events", headers=second_headers).json()["items"])
    assert http.put(f"{deal_path}/{opened['id']}", headers=second_headers,
                    json={"stage": "requested", "expectedVersion": opened["version"]}).status_code == 200
    after = funnel()
    assert after[first]["won"] == 1
    assert after[first]["contacted"] == after[second]["won"] == 0
    assert after[second]["requested"] == 1

    lost = http.put(f"{deal_path}/{opened['id']}", headers=second_headers,
                    json={"stage": "lost", "expectedVersion": opened["version"] + 1, "reason": "Сроки"}).json()["deal"]
    tomorrow = (date.fromisoformat(report["today"]) + timedelta(days=1)).isoformat()
    tomorrow_query = {"start": tomorrow, "end": tomorrow}
    with monkeypatch.context() as activity_clock:
        activity_clock.setattr("stock_sync_web.crm_pipeline.utc_now", lambda: tomorrow + "T09:00:00")
        for item, comment in ((edited.json()["deal"], "Повторная заметка"), (lost, "Уточнили сроки")):
            response = http.put(f"{deal_path}/{item['id']}", headers=second_headers,
                                json={"expectedVersion": item["version"], "comment": comment})
            assert response.status_code == 200
        filtered = http.get(report_url, headers=admin_headers, params=tomorrow_query).json()
        assert filtered["totals"]["won"] == filtered["totals"]["refusals"] == 0
        assert {row["comment"] for row in filtered["items"] if row["kind"] == "deal"} == {"Повторная заметка", "Уточнили сроки"}
        for kind in ("won", "refusals"):
            assert http.get(report_url, headers=admin_headers, params={**tomorrow_query, "kind": kind}).json()["items"] == []
        assert http.put(f"{deal_path}/{lost['id']}", headers=second_headers,
                        json={"stage": "won", "expectedVersion": lost["version"] + 1}).status_code == 200
        confirmed = http.get(report_url, headers=admin_headers, params={**tomorrow_query, "kind": "won"}).json()
        assert confirmed["totals"]["won"] == 1 and confirmed["items"][0]["managerId"] == second

    after = funnel()
    assert http.put(f"{path}/allocation", headers=admin_headers,
                    json={"managerId": None, "expectedManagerId": second}).status_code == 200
    assert funnel() == after


def _iso(moment):
    return moment.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def test_saving_a_call_closes_stale_reminders_without_duplicates_or_touching_offer_callbacks(auth_api, monkeypatch):
    from datetime import datetime, timezone
    from tests.test_crm_import import workbook

    http = auth_api.client
    owner, legacy_headers = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(owner, name="SIRNICE", operation_key="test-call-reminders")
    tenant = {"X-Company-Id": company["id"]}
    admin_headers = {**legacy_headers, **tenant}
    ids = []
    for username in ("call-manager", "call-other"):
        auth_api.service.create_user(username=username, password="synthetic-test-password", role="user", full_name=username)
        user = auth_api.service.db.get_user_by_username(username)
        registry.set_membership(owner, company["id"], user["id"], "manager")
        ids.append((user["id"], {**auth_api.bearer(auth_api.login(username, "synthetic-test-password")), **tenant}))
    (manager, headers), (other, _) = ids
    data = workbook([{"Компания": "Клиент перезвонов", "Город": "Казань", "Телефон": "555-0102"}],
                    [{"Компания": "Клиент перезвонов", "Контактное лицо": "Мария", "Телефон": "555-0102"}])
    upload = {"file": ("sample.xlsx", data, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}
    assert http.post("/api/crm/import", headers=admin_headers, files=upload).status_code == 200
    client_id = http.get("/api/crm/queue", headers=admin_headers).json()["items"][0]["id"]
    path = f"/api/crm/clients/{client_id}"
    assert http.put(f"{path}/allocation", headers=admin_headers,
                    json={"managerId": manager, "expectedManagerId": None}).status_code == 200

    now = datetime.now(timezone.utc)
    db = registry._service(company["id"]).db
    offer = db.create_commercial_offer(
        number="SRN-CALL-1", client_source="local", counterparty_id=None, crm_client_id=client_id,
        client_name="Клиент перезвонов", offer_date="2026-12-10", source_filename=None, source_path=None,
        output_path="synthetic.xlsx", notes="",
        lines=[{"row_no": 1, "name": "Позиция", "qty": 1, "price_vat": 100, "amount_vat": 100}],
        created_by_user_id=manager)
    stamp = "2026-12-10T08:00:00"
    with db.transaction() as conn:
        def reminder(owner_id, due, offer_id=None):
            return conn.execute(
                """INSERT INTO crm_reminders(owner_user_id,crm_client_id,due_at,offer_id,created_at,updated_at)
                   VALUES(?,?,?,?,?,?)""", (owner_id, client_id, due, offer_id, stamp, stamp)).lastrowid
        overdue = reminder(manager, "2022-01-02T10:00:00Z")
        due_today = reminder(manager, _iso(now))
        future = reminder(manager, _iso(now + timedelta(days=5)))
        foreign = reminder(other, "2022-01-02T10:00:00Z")
        for_offer = reminder(manager, "2022-01-02T10:00:00Z", offer)

    def states():
        with db.connect() as conn:
            return {row["id"]: row["status"] for row in conn.execute("SELECT id,status FROM crm_reminders")}

    calls = f"{path}/calls"
    assert http.post(calls, headers=headers, json={"outcome": "no_answer"}).status_code == 201
    after_plain = states()
    assert after_plain[overdue] == after_plain[due_today] == "completed"
    assert after_plain[future] == "active"
    assert after_plain[foreign] == after_plain[for_offer] == "active"
    assert len(after_plain) == 5

    follow_up = _iso(now + timedelta(days=2))
    for _ in range(2):
        assert http.post(calls, headers=headers, json={"outcome": "no_answer", "followUpAt": follow_up}).status_code == 201
    final = states()
    assert final[future] == "cancelled"
    assert final[foreign] == final[for_offer] == "active"
    with db.connect() as conn:
        active = conn.execute(
            "SELECT due_at FROM crm_reminders WHERE owner_user_id=? AND offer_id IS NULL AND status='active'", (manager,)
        ).fetchall()
    assert [row["due_at"] for row in active] == [follow_up]
    events = http.get(f"{path}/events", headers=headers).json()["items"]
    assert events and {event["authorName"] for event in events} == {"call-manager"}
    assert http.get(f"{path}/events", headers=admin_headers).json()["items"][0]["authorName"] == "call-manager"
    listed = {row["id"]: row for row in http.get("/api/crm/clients", headers=headers).json()["items"]}
    assert listed[client_id]["lastContactOutcome"] == "no_answer"
    assert listed[client_id]["lastContactAt"] == max(event["createdAt"] for event in events)
