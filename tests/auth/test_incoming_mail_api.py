from datetime import datetime, timedelta, timezone
from threading import Event

import pytest
from fastapi.testclient import TestClient

from stock_sync_web.company_context import LEGACY_COMPANY_ID
from tests.auth.conftest import INITIAL_ADMIN_PASSWORD
from tests.auth.test_incoming_mail_store import MailFixture, insert_mailbox, message, need_parts


PILOT_PATH = "/api/incoming-mail"


@pytest.fixture
def pilot(auth_api, monkeypatch):
    registry = auth_api.service.company_registry
    owner = registry.db.get_user_by_username("admin")
    context = registry.resolve(owner, LEGACY_COMPANY_ID)
    insert_mailbox(context, "selected-mailbox")
    mail = MailFixture()
    monkeypatch.setenv("SM_TECHNO_INCOMING_MAIL_PILOT_USER_ID", str(owner["id"]))
    owner_headers = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))

    def patch_worker():
        worker = auth_api.api.INCOMING_MAIL_WORKER
        monkeypatch.setattr(worker, "read_boundary", mail.boundary)
        monkeypatch.setattr(worker, "read_batch", mail.read)
        return worker

    return context, owner_headers, mail, patch_worker


def test_pilot_routes_are_off_and_private_until_exact_owner_selects_mailbox(auth_api, pilot, monkeypatch):
    context, headers, mail, patch_worker = pilot
    client = auth_api.client
    settings = client.get(PILOT_PATH + "/settings", headers=headers)
    assert settings.status_code == 200
    worker = patch_worker()
    assert settings.json() == {
        "enabled": False,
        "mailboxes": [{
            "id": "selected-mailbox", "companyId": LEGACY_COMPANY_ID,
            "companyName": context.company_name, "address": "pilot@company.example",
            "selected": False, "status": "disabled",
        }],
    }
    assert settings.headers["cache-control"] == "no-store"
    private_denied = client.get(PILOT_PATH + "/settings")
    assert private_denied.status_code == 401
    assert private_denied.headers["cache-control"] == "no-store"

    registry = auth_api.service.company_registry
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(context.actor["id"]))
    second = registry.create_company(context.actor, name="SIRNICE", operation_key="pilot-api-tenant")
    tenant_context = registry.resolve(context.actor, second["id"])
    insert_mailbox(tenant_context, "unselected-mailbox")
    tenant_headers = {**headers, "X-Company-Id": second["id"]}
    auth_api.service.create_user(
        username="different-admin", password="different-fixture-password", role="admin",
        full_name="Другой администратор",
    )
    different_headers = auth_api.bearer(auth_api.login("different-admin", "different-fixture-password"))
    denied = client.get(PILOT_PATH + "/settings", headers=different_headers)
    assert denied.status_code == 403
    assert denied.headers["cache-control"] == "no-store"

    root = message("Запрос запчастей", need_parts())
    root.add_attachment(b"part details", maintype="text", subtype="plain", filename="Детали.txt")
    mail.mail["selected-mailbox"] = {10: root}
    mail.mail["unselected-mailbox"] = {10: message("Не выбранный ящик", need_parts())}
    worker.poll_once()
    assert mail.reads == []
    bad_select = client.put(
        PILOT_PATH + "/settings", headers=headers,
        json={"enabled": True, "mailboxIds": ["unknown-mailbox"]},
    )
    assert bad_select.status_code == 422
    enabled = client.put(
        PILOT_PATH + "/settings", headers=headers,
        json={"enabled": True, "mailboxIds": ["selected-mailbox"]},
    )
    assert enabled.status_code == 200 and enabled.json()["enabled"]
    worker.poll_once()
    assert mail.reads == [("selected-mailbox", 10)]
    listing = client.get(PILOT_PATH + "/drafts", headers=headers)
    assert listing.status_code == 200 and len(listing.json()["drafts"]) == 1
    draft_path = PILOT_PATH + "/drafts/" + listing.json()["drafts"][0]["id"]
    details = client.get(draft_path, headers=headers).json()
    attachment_path = draft_path + "/attachments/" + details["attachments"][0]["id"]
    attachment = client.get(attachment_path, headers=headers)
    assert attachment.status_code == 200 and attachment.content == b"part details"
    assert attachment.headers["content-disposition"].startswith("attachment; filename*=UTF-8''")
    assert attachment.headers["x-content-type-options"] == "nosniff"
    assert attachment.headers["cache-control"] == "no-store"
    for path in (draft_path, attachment_path):
        wrong_company = client.get(path, headers=tenant_headers)
        wrong_owner = client.get(path, headers=different_headers)
        assert wrong_company.status_code == 404 and wrong_owner.status_code == 403
        assert wrong_company.headers["cache-control"] == wrong_owner.headers["cache-control"] == "no-store"
    assert client.put(
        PILOT_PATH + "/settings", headers=tenant_headers,
        json={"enabled": True, "mailboxIds": ["selected-mailbox", "unselected-mailbox"]},
    ).status_code == 200
    worker.poll_once()
    assert mail.reads == [("selected-mailbox", 10), ("selected-mailbox", 11), ("unselected-mailbox", 10)]
    tenant_drafts = client.get(PILOT_PATH + "/drafts", headers=tenant_headers).json()["drafts"]
    assert [row["subject"] for row in tenant_drafts] == ["Не выбранный ящик"]
    disabled = client.put(
        PILOT_PATH + "/settings", headers=headers, json={"enabled": False, "mailboxIds": []},
    )
    assert disabled.status_code == 200 and not disabled.json()["enabled"]
    assert len(disabled.json()["mailboxes"]) == 2
    assert client.get(draft_path, headers=headers).status_code == 200
    monkeypatch.delenv("SM_TECHNO_INCOMING_MAIL_PILOT_USER_ID")
    assert client.get(draft_path, headers=headers).status_code == 403
    worker.poll_once()
    assert len(mail.reads) == 3


def test_handoff_requires_explicit_owner_choice_and_replays_committed_transfer(auth_api, pilot, monkeypatch):
    from stock_sync_web import request_supply

    context, headers, mail, patch_worker = pilot
    client = auth_api.client
    worker = patch_worker()
    card = context.service.db.create_crm_client_card({
        "name": "Проверочный клиент", "document_name": "Проверочный клиент", "email": "orders@customer.example",
    })
    mail.mail["selected-mailbox"] = {10: message("Запрос запчастей", need_parts())}
    assert client.put(
        PILOT_PATH + "/settings", headers=headers,
        json={"enabled": True, "mailboxIds": ["selected-mailbox"]},
    ).status_code == 200
    worker.poll_once()
    queue = client.get(PILOT_PATH + "/drafts", headers=headers).json()
    draft_path = PILOT_PATH + "/drafts/" + queue["drafts"][0]["id"]
    draft = client.get(draft_path, headers=headers).json()
    assert draft["matchKind"] == "suggested_address"
    assert draft["suggestedClient"]["id"] == card["id"]
    handoff_path = draft_path + "/handoff"
    for invalid in (
        {"version": draft["version"]},
        {"version": draft["version"], "confirmed": False, "clientId": card["id"]},
        {"version": draft["version"], "confirmed": "true", "clientId": card["id"]},
        {"version": draft["version"], "confirmed": True},
    ):
        rejected = client.post(handoff_path, json=invalid, headers=headers)
        assert rejected.status_code == 422
        assert rejected.headers["cache-control"] == "no-store"
    with context.service.db.transaction() as conn:
        assert conn.execute("SELECT COUNT(*) FROM customer_requests").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM request_supply").fetchone()[0] == 0

    due = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat(timespec="seconds")
    payload = {"version": draft["version"], "confirmed": True, "clientId": card["id"], "dueAt": due}
    store = auth_api.api.INCOMING_MAIL_STORE
    finish = store.finish_handoff
    with monkeypatch.context() as transient:
        def skip_finish(*args, **kwargs):
            raise OSError("Temporary SQLite write issue")

        transient.setattr(store, "finish_handoff", skip_finish)
        failed = client.post(handoff_path, json=payload, headers=headers)
        assert failed.status_code == 503
    assert store.finish_handoff == finish

    class AfterDeadline(datetime):
        @classmethod
        def now(cls, tz=None):
            return super().now(tz) + timedelta(days=2)

    monkeypatch.setattr(request_supply, "datetime", AfterDeadline)
    sent = client.post(handoff_path, json=payload, headers=headers)
    assert sent.status_code == 200, sent.text
    sent_draft = sent.json()
    assert sent_draft["status"] == "sent"
    replay = client.post(handoff_path, json=payload, headers=headers)
    assert replay.status_code == 200
    assert replay.json()["requestId"] == sent_draft["requestId"]
    with context.service.db.transaction() as conn:
        request = conn.execute("SELECT id,client_id,title FROM customer_requests").fetchall()
        assert [tuple(row) for row in request] == [(sent_draft["requestId"], card["id"], "Запрос запчастей")]
        assert conn.execute("SELECT COUNT(*) FROM request_supply").fetchone()[0] == 1
        assert [row["body"] for row in conn.execute(
            "SELECT body FROM request_messages WHERE kind='handoff'",
        )] == ["Позиции из подготовленной заявки."]
        assert [tuple(row) for row in conn.execute(
            "SELECT article,qty,needs_supply FROM request_lines WHERE request_id=?", (sent_draft["requestId"],),
        )] == [("BRG-201", 3, 1)]
        assert conn.execute("SELECT COUNT(*) FROM request_attachments").fetchone()[0] == 0


def test_edits_and_rejection_are_company_local_and_version_checked(auth_api, pilot):
    context, headers, mail, patch_worker = pilot
    worker = patch_worker()
    client = auth_api.client
    mail.mail["selected-mailbox"] = {10: message("Запрос запчастей", need_parts())}
    assert client.put(
        PILOT_PATH + "/settings", headers=headers,
        json={"enabled": True, "mailboxIds": ["selected-mailbox"]},
    ).status_code == 200
    worker.poll_once()
    listing = client.get(PILOT_PATH + "/drafts", headers=headers).json()
    draft_path = PILOT_PATH + "/drafts/" + listing["drafts"][0]["id"]
    first = client.get(draft_path, headers=headers).json()
    past = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    expired = client.post(
        draft_path + "/handoff", headers=headers,
        json={"version": first["version"], "confirmed": True, "dueAt": past},
    )
    assert expired.status_code == 422
    changed = client.patch(draft_path, headers=headers, json={
        "version": first["version"], "items": [{**first["items"][0], "quantity": "5"}],
    })
    assert changed.status_code == 200
    edited = changed.json()
    assert edited["status"] == "review" and edited["items"][0]["quantity"] == "5"
    assert client.post(
        draft_path + "/reject", json={"version": first["version"]}, headers=headers,
    ).status_code == 409
    rejected = client.post(
        draft_path + "/reject", json={"version": edited["version"]}, headers=headers,
    )
    assert rejected.status_code == 200
    assert rejected.json()["status"] == "rejected" and rejected.json()["replySuggestion"]
    stats = client.get(PILOT_PATH + "/drafts", headers=headers).json()["stats"]
    assert stats == {"acceptedUnchanged": 0, "acceptedEdited": 0, "rejected": 1, "pending": 0}
    with context.service.db.transaction() as conn:
        assert conn.execute("SELECT COUNT(*) FROM customer_requests").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM request_supply").fetchone()[0] == 0


def test_pilot_validation_does_not_echo_draft_payload_or_cache_errors(auth_api, pilot):
    _, headers, _, _ = pilot
    client = auth_api.client
    path = PILOT_PATH + "/settings"
    malformed = client.put(path, headers=headers, json={"enabled": "private-mail-value", "mailboxIds": []})
    assert malformed.status_code == 422
    assert malformed.headers["cache-control"] == "no-store"
    assert "private-mail-value" not in malformed.text
    oversized = client.put(path, headers=headers, content=b" " * (1024 * 1024))
    assert oversized.status_code == 413
    assert oversized.headers["cache-control"] == "no-store"


def test_lifespan_polls_without_any_page_request(auth_api, pilot, monkeypatch):
    from stock_sync_web import incoming_mail_api

    _, _, _, patch_worker = pilot
    worker = patch_worker()
    called = Event()
    ticks = []

    def poll():
        ticks.append(True)
        if len(ticks) == 2:
            called.set()

    monkeypatch.setattr(incoming_mail_api, "_POLL_INTERVAL_SECONDS", 0.01)
    monkeypatch.setattr(worker, "poll_once", poll)
    with TestClient(auth_api.api.app):
        assert called.wait(timeout=3)
