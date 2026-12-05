import sqlite3
from secrets import token_urlsafe
from urllib.parse import parse_qs, urlsplit

import pytest

from stock_sync_web import request_notifications
from tests.auth.conftest import INITIAL_ADMIN_PASSWORD


@pytest.mark.parametrize("failure", ["recipient_lookup", "transport"])
def test_delivery_retries_only_before_an_unknown_send_outcome(auth_api, monkeypatch, failure):
    client = auth_api.client
    service = auth_api.service
    registry = auth_api.api.get_company_registry()
    owner = service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    admin = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    company = auth_api.api.LEGACY_COMPANY_ID
    supplier_id = service.create_user(
        username="supplier-retry", password="synthetic-user-password", role="supplier", full_name="Supplier",
    )
    registry.set_membership(owner, company, supplier_id, "supplier")
    supplier = auth_api.bearer(auth_api.login("supplier-retry", "synthetic-user-password"))
    config = request_notifications.Config("unused", "example_bot", "https://crm.example.test", "synthetic-bot")
    monkeypatch.setattr(request_notifications, "load_config", lambda: config)
    clock = [1_000_000_000]
    monkeypatch.setattr(request_notifications, "_now", lambda: clock[0])

    assert client.put("/api/requests/telegram/settings", headers=admin, json={"enabled": True}).status_code == 200
    link = client.post("/api/requests/telegram/link", headers=admin)
    assert link.status_code == 200
    nonce = parse_qs(urlsplit(link.json()["url"]).query)["start"][0]

    class Fake:
        def __init__(self):
            self.updates = [{"update_id": 1, "message": {
                "chat": {"id": 100, "type": "private"}, "from": {"id": 100, "is_bot": False},
                "text": f"/start {nonce}",
            }}]
            self.sends = []

        def get_updates(self, offset):
            updates, self.updates = self.updates, []
            return updates

        def send(self, chat_id, text):
            self.sends.append((chat_id, text))
            if failure == "transport" and len(self.sends) == 1:
                # The provider may already have accepted the send before the response was lost.
                raise request_notifications.TransportError()

    transport = Fake()
    worker = request_notifications.TelegramWorker(registry, config, transport)
    assert worker.tick()
    assert client.get("/api/requests/telegram/status", headers=admin).json()["linked"]
    response = client.post("/api/requests", headers=admin, json={
        "contact_name": "Synthetic contact", "operation_key": "telegram-retry",
    })
    assert response.status_code == 200
    request_id = response.json()["request"]["id"]
    assert client.post(f"/api/requests/{request_id}/handoff", headers=admin,
                       data={"operation_key": "handoff"}).status_code == 200
    assert client.post(f"/api/supply/{request_id}/claim", headers=supplier).status_code == 200

    if failure == "recipient_lookup":
        def fail_registry_read(*args):
            raise sqlite3.OperationalError("temporary registry read failure")

        with monkeypatch.context() as unavailable:
            unavailable.setattr(request_notifications, "_link", fail_registry_read)
            assert worker.tick()
        assert transport.sends == []
    else:
        assert worker.tick()
        assert len(transport.sends) == 1

    # A new worker claims the expired lease and sees only work safe to replay.
    clock[0] += 60
    restarted_worker = request_notifications.TelegramWorker(registry, config, transport)
    assert restarted_worker.tick()
    assert restarted_worker.tick()
    assert transport.sends == [(100, (
        f"Заявка №{request_id} · заявку взяли в работу\n"
        f"https://crm.example.test/requests?request={request_id}&companyId={company}"
    ))]
    with service.db.transaction() as conn:
        result = conn.execute("SELECT state, attempts FROM request_telegram_outbox").fetchone()
    assert tuple(result) == ("sent" if failure == "recipient_lookup" else "uncertain", 1)


def test_private_opt_in_and_company_delivery(auth_api, monkeypatch):
    client = auth_api.client
    service = auth_api.service
    registry = auth_api.api.get_company_registry()
    owner = service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    admin = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    base = "/api/requests/telegram"
    response = client.get(f"{base}/status", headers=admin)
    assert response.status_code == 200
    assert response.json() == {"configured": False, "enabled": False, "linked": False}
    assert client.put(f"{base}/settings", headers=admin, json={"enabled": True}).status_code == 409
    with monkeypatch.context() as environment:
        environment.setenv("SM_TECHNO_REQUEST_TELEGRAM_BOT_TOKEN", f"1:{token_urlsafe(32)}")
        environment.setenv("SM_TECHNO_REQUEST_TELEGRAM_BOT_USERNAME", "example_bot")
        for invalid in ("http://crm.example.test", "https://crm.example.test@other.test", "https://crm.example.test/root"):
            environment.setenv("SM_TECHNO_REQUEST_TELEGRAM_SITE_ORIGIN", invalid)
            assert not client.get(f"{base}/status", headers=admin).json()["configured"]
        environment.setenv("SM_TECHNO_REQUEST_TELEGRAM_SITE_ORIGIN", "https://crm.example.test")
        assert client.get(f"{base}/status", headers=admin).json()["configured"]

    from stock_sync_web.request_notifications import Config, TelegramWorker, TransportError

    # Lifespan starts without configuration. Every provider call below uses this fake.
    config = Config("unused", "example_bot", "https://crm.example.test", "synthetic-bot")
    monkeypatch.setattr("stock_sync_web.request_notifications.load_config", lambda: config)

    class Fake:
        def __init__(self):
            self.updates = []
            self.sent = []
            self.fail = False
            self.polls = 0

        def get_updates(self, offset):
            self.polls += 1
            updates, self.updates = self.updates, []
            return updates

        def send(self, chat_id, text):
            if self.fail:
                self.fail = False
                raise TransportError(retry_after=1)
            self.sent.append((chat_id, text))

    transport = Fake()
    clock = [1_000_000_000]
    monkeypatch.setattr("stock_sync_web.request_notifications._now", lambda: clock[0])
    worker = TelegramWorker(registry, config, transport)
    assert worker.tick() is False
    assert transport.polls == 0

    primary = auth_api.api.LEGACY_COMPANY_ID
    other = registry.create_company(owner, name="Other", operation_key="telegram-other")["id"]

    def account(name, role, companies=()):
        user_id = service.create_user(username=name, password="synthetic-user-password", role=role, full_name=name)
        for company in companies:
            registry.set_membership(owner, company, user_id, "supplier")
        return user_id, auth_api.bearer(auth_api.login(name, "synthetic-user-password"))

    _, creator = account("creator-telegram", "user")
    _, supplier = account("supplier-telegram", "supplier", (primary,))
    second_id, second = account("second-telegram", "supplier", (primary,))
    _, outsider = account("outsider-telegram", "supplier", (other,))
    other_headers = {**admin, "X-Company-Id": other}
    outsider = {**outsider, "X-Company-Id": other}

    def enable(headers, value=True):
        return client.put(f"{base}/settings", headers=headers, json={"enabled": value})

    def create(key):
        return client.post("/api/requests", headers=creator, json={
            "contact_name": "Private Name", "contact_phone": "555-0101", "operation_key": key,
        }).json()["request"]["id"]

    pdf = [("files", ("secret-name.pdf", b"%PDF-1.4\n%%EOF\n", "application/pdf"))]

    def handoff(request_id):
        return client.post(f"/api/requests/{request_id}/handoff", headers=creator,
                           data={"operation_key": "hand", "body": "Private description"}, files=pdf)

    assert handoff(create("before")).status_code == 200
    assert enable(creator).status_code == 403
    assert enable(supplier).status_code == 403
    assert enable(admin).status_code == enable(other_headers).status_code == 200

    update_id = 0

    def link(headers, chat, *, private=True, nonce=None):
        nonlocal update_id
        if nonce is None:
            response = client.post(f"{base}/link", headers=headers)
            assert response.status_code == 200, response.text
            assert response.headers["cache-control"] == "no-store"
            nonce = parse_qs(urlsplit(response.json()["url"]).query)["start"][0]
        update_id += 1
        transport.updates.append({"update_id": update_id, "message": {
            "chat": {"id": chat, "type": "private" if private else "group"},
            "from": {"id": chat, "is_bot": False}, "text": f"/start {nonce}",
        }})
        return nonce

    link(creator, 100)
    supplier_nonce = link(supplier, 200, private=False)
    link(second, 201)
    link(outsider, 300)
    worker.tick()
    assert not client.get(f"{base}/status", headers=supplier).json()["linked"]
    link(supplier, 200, nonce=supplier_nonce)
    worker.tick()
    assert client.get(f"{base}/status", headers=supplier).json()["linked"]
    link(supplier, 999, nonce=supplier_nonce)
    worker.tick()
    assert transport.sent == []
    assert TelegramWorker(registry, config, transport).tick() is False
    link(other_headers, 200)
    worker.tick()
    assert not client.get(f"{base}/status", headers=other_headers).json()["linked"]
    link(other_headers, 301)
    clock[0] += 601
    worker.tick()
    assert not client.get(f"{base}/status", headers=other_headers).json()["linked"]

    tenant_request = client.post("/api/requests", headers=other_headers, json={
        "contact_name": "Other company", "contact_phone": "555-0101", "operation_key": "tenant",
    }).json()["request"]["id"]
    assert client.post(f"/api/requests/{tenant_request}/handoff", headers=other_headers,
                       data={"operation_key": "other-hand"}, files=pdf).status_code == 200
    worker.tick()
    assert len(transport.sent) == 1
    assert transport.sent[0][0] == 300
    assert f"/supply?request={tenant_request}&companyId={other}" in transport.sent[0][1]
    transport.sent.clear()

    request_id = create("after")
    assert handoff(request_id).status_code == 200
    worker.tick()
    assert {chat for chat, text in transport.sent} == {200, 201}
    assert all(f"https://crm.example.test/supply?request={request_id}&companyId={primary}" in text
               for chat, text in transport.sent)
    assert all("Private" not in text and "secret-name" not in text for chat, text in transport.sent)

    supply = f"/api/supply/{request_id}"
    assert client.post(f"{supply}/claim", headers=supplier).status_code == 200
    assert client.post(f"{supply}/messages", headers=supplier,
                       data={"operation_key": "ask", "body": "Secret question"}).status_code == 200
    transport.fail = True
    worker.tick()
    clock[0] += 5
    worker.tick()
    for _ in range(2):
        assert client.post(f"{supply}/answer", headers=supplier,
                           data={"operation_key": "answer", "body": "Secret answer"}, files=pdf).status_code == 200
    worker.tick()
    worker.tick()
    notices = [text for chat, text in transport.sent if chat == 100]
    assert len(notices) == 3 and sum("готовый ответ" in text for text in notices) == 1
    assert sum("взяли в работу" in text for text in notices) == 1
    # Сообщение менеджера получает только исполнитель, ссылка ведёт в снабжение.
    assert client.post(f"/api/requests/{request_id}/messages", headers=creator,
                       data={"operation_key": "follow-up", "body": "Secret follow-up"}).status_code == 200
    worker.tick()
    assert [chat for chat, text in transport.sent[-1:]] == [200]
    assert "новое сообщение менеджера" in transport.sent[-1][1]
    assert f"https://crm.example.test/supply?request={request_id}&companyId={primary}" in transport.sent[-1][1]
    assert "Secret" not in transport.sent[-1][1]
    notices = [text for chat, text in transport.sent if chat == 100]
    assert all(f"https://crm.example.test/requests?request={request_id}&companyId={primary}" in text
               and "Secret" not in text for text in notices)

    # Исполнитель снял заявку до доставки: уже поставленное уведомление о сообщении менеджера не уходит.
    released = create("released")
    assert handoff(released).status_code == 200
    assert client.post(f"/api/supply/{released}/claim", headers=supplier).status_code == 200
    worker.tick()
    delivered = len(transport.sent)
    assert client.post(f"/api/requests/{released}/messages", headers=creator,
                       data={"operation_key": "late", "body": "Secret late"}).status_code == 200
    manager_outbox = """SELECT o.user_id, o.state FROM request_telegram_outbox o
        JOIN request_notification_events n ON n.id = o.event_id
        WHERE n.request_id = ? AND n.kind = 'manager_message'"""
    with service.db.transaction() as conn:
        assert [row["state"] for row in conn.execute(manager_outbox, (released,))] == ["pending"]
    assert client.post(f"/api/supply/{released}/release", headers=supplier).status_code == 200
    worker.tick()
    assert len(transport.sent) == delivered
    with service.db.transaction() as conn:
        assert [row["state"] for row in conn.execute(manager_outbox, (released,))] == ["skipped"]

    assert handoff(create("revoked")).status_code == 200
    registry.remove_membership(owner, primary, second_id)
    assert client.delete(f"{base}/link", headers=supplier).status_code == 200
    worker.tick()
    assert len(transport.sent) == delivered
    link(supplier, 200)
    worker.tick()
    assert handoff(create("disable")).status_code == 200
    assert enable(admin, False).status_code == 200
    assert enable(admin).status_code == 200
    worker.tick()
    assert len(transport.sent) == delivered
    assert enable(admin, False).status_code == enable(other_headers, False).status_code == 200
    polls = transport.polls
    assert worker.tick() is False
    assert transport.polls == polls

    config = Config("unused", "replacement_bot", "https://crm.example.test", "synthetic-replacement")
    assert client.get(f"{base}/status", headers=supplier).json()["linked"] is False
    assert enable(admin).status_code == 200
    response = client.post(f"{base}/link", headers=supplier)
    assert response.status_code == 200
    assert urlsplit(response.json()["url"]).path == "/replacement_bot"
