import secrets
from concurrent.futures import ThreadPoolExecutor

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from tests.auth.conftest import INITIAL_ADMIN_PASSWORD


@pytest.fixture
def mailbox(auth_api, monkeypatch):
    from stock_sync_web import mail_accounts as mail

    key = secrets.token_urlsafe(32)
    password = secrets.token_urlsafe(24)
    monkeypatch.setenv(mail.KEY_ENV, Fernet.generate_key().decode())
    monkeypatch.setenv("SM_TECHNO_MAIL_BRIDGE_SECRET", key)
    monkeypatch.setenv("SM_TECHNO_MAIL_ORIGIN", "https://mail.example.test")
    monkeypatch.setenv("SM_TECHNO_MAIL_CRM_ORIGIN", "https://crm.example.test")
    monkeypatch.setattr(mail, "verify_connection", lambda *_: None)
    headers = {**auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD)), "X-Company-Id": auth_api.api.LEGACY_COMPANY_ID}
    payload = {"address": "test@ya.ru", "password": password}
    assert auth_api.client.post("/api/mail/account", headers=headers, json=payload).status_code == 200
    with TestClient(auth_api.api.MAIL_BRIDGE.private_app):
        yield auth_api, headers, {"X-Mail-Bridge-Key": key}, password


def test_private_single_redemption_and_live_lease(mailbox):
    auth, headers, key, password = mailbox
    response = auth.client.post("/api/mail/launch", headers=headers)
    assert response.status_code == 200
    launch = response.json()
    assert launch == {"launchUrl": "https://mail.example.test/webmail/", "ticket": launch["ticket"]}
    assert response.headers["cache-control"] == "no-store"
    private = TestClient(auth.api.MAIL_BRIDGE.private_app)
    url = "/_internal/mail/redeem"
    claim = {"ticket": launch["ticket"]}
    assert auth.client.post(url, headers=key, json=claim).status_code == 404
    assert private.post(url, json=claim).status_code == 403
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: private.post(url, headers=key, json=claim), range(2)))
    assert sorted(result.status_code for result in results) == [200, 403]
    grant = next(result.json() for result in results if result.status_code == 200)
    assert grant == {"mailbox": "test@ya.ru", "provider": "yandex", "lease": grant["lease"], "password": password}
    check = lambda: private.post("/_internal/mail/check", headers=key, json={"lease": grant["lease"]})
    assert check().json() == {"mailbox": "test@ya.ru", "provider": "yandex"}
    assert auth.client.put("/api/mail/account/password", headers=headers,
                           json={"password": secrets.token_urlsafe(24)}).status_code == 200
    assert check().status_code == 403

def test_successful_check_slides_the_lease_deadline_and_revocation_still_wins(mailbox, monkeypatch):
    from stock_sync_web import mail_bridge

    auth, headers, key, _ = mailbox
    private = TestClient(auth.api.MAIL_BRIDGE.private_app)
    clock = [100.0]
    monkeypatch.setattr(mail_bridge, "monotonic", lambda: clock[0])
    ticket = auth.client.post("/api/mail/launch", headers=headers).json()["ticket"]
    lease = private.post("/_internal/mail/redeem", headers=key, json={"ticket": ticket}).json()["lease"]
    check = lambda: private.post("/_internal/mail/check", headers=key, json={"lease": lease}).status_code
    # Each check lands inside the window of the previous one, so the lease outlives the first 30 minutes.
    for _ in range(4):
        clock[0] += 1500
        assert check() == 200
    # Without a check for longer than the window the lease is gone.
    clock[0] += 1801
    assert check() == 403
    ticket = auth.client.post("/api/mail/launch", headers=headers).json()["ticket"]
    lease = private.post("/_internal/mail/redeem", headers=key, json={"ticket": ticket}).json()["lease"]
    clock[0] += 1500
    assert check() == 200
    # A renewed lease is still closed at once when the mailbox access is withdrawn.
    assert auth.client.delete("/api/mail/account", headers=headers).status_code == 200
    clock[0] += 10
    assert check() == 403


@pytest.mark.parametrize("event", ["switch", "logout", "delete", "role", "expired_session", "expired_lease"])
def test_open_lease_revalidates_current_company_session(mailbox, monkeypatch, event):
    from stock_sync_web import mail_bridge

    auth, headers, key, _ = mailbox
    private = TestClient(auth.api.MAIL_BRIDGE.private_app)
    now = 100
    monkeypatch.setattr(mail_bridge, "monotonic", lambda: now)
    ticket = auth.client.post("/api/mail/launch", headers=headers).json()["ticket"]
    lease = private.post("/_internal/mail/redeem", headers=key, json={"ticket": ticket}).json()["lease"]
    check = lambda: private.post("/_internal/mail/check", headers=key, json={"lease": lease})
    assert check().status_code == 200
    if event == "switch":
        other = auth.bearer(auth.login("admin", INITIAL_ADMIN_PASSWORD))
        assert auth.client.post("/api/mail/revoke", headers=other).status_code == 200
        assert check().status_code == 200
        assert auth.client.post("/api/mail/revoke", headers=headers).status_code == 200
    elif event == "logout":
        assert auth.client.post("/api/auth/logout", headers=headers).status_code == 200
    elif event == "delete":
        assert auth.client.delete("/api/mail/account", headers=headers).status_code == 200
    elif event == "role":
        registry = auth.api.get_company_registry()
        with registry.db.transaction() as conn:
            conn.execute("INSERT INTO platform_company_memberships(company_id,user_id,role) VALUES(?,?,'revoked')",
                         (auth.api.LEGACY_COMPANY_ID, auth.service.db.get_user_by_username("admin")["id"]))
    elif event == "expired_session":
        with auth.service.db.transaction() as conn:
            conn.execute("UPDATE app_sessions SET expires_at='2001-01-01T00:00:00'")
    else:
        now += 1801
    assert check().status_code == 403


def test_ticket_expiry_runtime_configuration_and_body_limits(mailbox, monkeypatch):
    from stock_sync_web import mail_bridge

    auth, headers, key, _ = mailbox
    now = 100
    monkeypatch.setattr(mail_bridge, "monotonic", lambda: now)
    claim = {"ticket": auth.client.post("/api/mail/launch", headers=headers).json()["ticket"]}
    now += 46
    private = TestClient(auth.api.MAIL_BRIDGE.private_app)
    assert private.post("/_internal/mail/redeem", headers=key, json=claim).status_code == 403
    for url in ["http://mail.example.test", "https://crm.example.test", "https://mail.example.test/other"]:
        monkeypatch.setenv("SM_TECHNO_MAIL_ORIGIN", url)
        assert auth.client.post("/api/mail/launch", headers=headers).status_code == 503
    for client, route in [(auth.client, "/api/mail/account"), (private, "/_internal/mail/check")]:
        result = client.post(route, content=iter([b' ' * 8192] * 3),
                             headers={**headers, "Content-Type": "application/json"})
        assert result.status_code == 413 and result.headers["cache-control"] == "no-store"


def test_unstarted_private_listener_keeps_crm_available_and_refuses_launch(auth_api, monkeypatch):
    headers = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    monkeypatch.setenv("SM_TECHNO_MAIL_BRIDGE_SECRET", secrets.token_urlsafe(32))
    monkeypatch.setenv("SM_TECHNO_MAIL_ORIGIN", "https://mail.example.test")
    monkeypatch.setenv("SM_TECHNO_MAIL_CRM_ORIGIN", "https://crm.example.test")
    assert auth_api.client.get("/api/mail/account", headers=headers).status_code == 200
    assert auth_api.client.post("/api/mail/launch", headers=headers).status_code == 503


def test_other_company_request_closes_grant_when_switch_revoke_is_unavailable(mailbox, monkeypatch):
    auth, headers, key, _ = mailbox
    owner = auth.service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    company = auth.api.get_company_registry().create_company(owner, name="Scope", operation_key="bridge-switch")["id"]
    grant = auth.client.post("/api/mail/launch", headers=headers).json()
    private = TestClient(auth.api.MAIL_BRIDGE.private_app)
    lease = private.post("/_internal/mail/redeem", headers=key, json={"ticket": grant["ticket"]}).json()["lease"]
    response = auth.client.get("/api/crm/tabs", headers={**headers, "X-Company-Id": company})
    assert response.status_code == 200
    assert private.post("/_internal/mail/check", headers=key, json={"lease": lease}).status_code == 403
