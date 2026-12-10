import secrets
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from cryptography.fernet import Fernet

from stock_sync_web.company_context import LEGACY_COMPANY_ID
from tests.auth.conftest import INITIAL_ADMIN_PASSWORD


def test_mailbox_connect_requires_explicit_company(auth_api, monkeypatch):
    from stock_sync_web import mail_accounts as mail

    monkeypatch.setenv(mail.KEY_ENV, Fernet.generate_key().decode())
    monkeypatch.setattr(mail, "verify_connection", lambda *_: None)
    headers = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    payload = {"address": "personal@ya.ru", "password": "synthetic-password"}
    response = auth_api.client.post("/api/mail/account", headers=headers, json=payload)
    assert response.status_code == 400
    assert auth_api.client.get("/api/mail/account", headers=headers).json() == {"account": None}


def test_mailbox_cannot_be_connected_to_two_companies_for_the_same_user(auth_api, monkeypatch):
    from stock_sync_web import mail_accounts as mail

    owner = auth_api.service.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    monkeypatch.setenv(mail.KEY_ENV, Fernet.generate_key().decode())
    other = auth_api.api.get_company_registry().create_company(owner, name="Mail company", operation_key="mail-exclusive")["id"]
    auth = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    first, second = ({**auth, "X-Company-Id": company} for company in (LEGACY_COMPANY_ID, other))
    sync = Barrier(2, timeout=10)
    monkeypatch.setattr(mail, "verify_connection", lambda *_: sync.wait())
    route = "/api/mail/account"

    def connect(args):
        headers, address = args
        return auth_api.client.post(route, headers=headers, json={"address": address, "password": "synthetic-password"})

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(connect, [(first, "Personal@ya.ru"), (second, "personal@ya.ru")]))
    assert sorted(result.status_code for result in results) == [200, 409]
    connected, vacant = (first, second) if results[0].status_code == 200 else (second, first)
    assert auth_api.client.get(route, headers=vacant).json() == {"account": None}
    assert auth_api.client.get(route, headers=connected).json()["account"]["address"].lower() == "personal@ya.ru"
    monkeypatch.setattr(mail, "verify_connection", lambda *_: None)
    assert connect((vacant, "separate@yandex.ru")).status_code == 200


def test_personal_account_and_missing_configuration(auth_api, monkeypatch):
    headers = {**auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD)), "X-Company-Id": LEGACY_COMPANY_ID}
    api = auth_api.client
    assert api.get("/api/mail/account", headers=headers).json() == {"account": None}
    unread = api.get("/api/mail/unread", headers=headers)
    assert unread.json() == {"status": "unconfigured", "count": None, "accountId": None}
    assert unread.headers["cache-control"] == "no-store"
    secret = secrets.token_urlsafe(24)
    payload = {"address": "test@ya.ru", "password": secret}
    for key in (None, "invalid"):
        monkeypatch.delenv("SM_TECHNO_MAIL_CREDENTIAL_KEY", raising=False)
        if key:
            monkeypatch.setenv("SM_TECHNO_MAIL_CREDENTIAL_KEY", key)
        response = api.post("/api/mail/account", headers=headers, json=payload)
        assert response.status_code == 503
        assert secret not in response.text
    for invalid in ([secret], {**payload, "host": secret}, {"address": [secret], "password": secret}):
        response = api.post("/api/mail/account", headers=headers, json=invalid)
        assert response.status_code == 422 and secret not in response.text
    broken = api.put("/api/mail/account/password", headers={**headers, "Content-Type": "application/json"},
                     content=('{"password":"' + secret).encode())
    assert broken.status_code == 422 and secret not in broken.text
    assert api.get("/api/mail/account", headers=headers).json() == {"account": None}


def test_provider_login_and_inbox_status_without_sending(auth_api, monkeypatch, caplog):
    import imaplib
    import ssl
    from contextlib import contextmanager
    from stock_sync_web import mail_accounts as mail

    key = Fernet.generate_key()
    monkeypatch.setenv(mail.KEY_ENV, key.decode())
    secret = secrets.token_urlsafe(24)
    calls = []
    count = 8

    class IMAP:
        def login(self, username, password):
            assert username == f'"{address}"' and password == secret
            calls.append("imap-login")

        def status(self, name, attributes):
            assert (name, attributes) == ("INBOX", "(UNSEEN)")
            calls.append("status")
            if count is None:
                raise imaplib.IMAP4.error(secret)
            return "OK", [f'"INBOX" (UNSEEN {count})'.encode()]

    class SMTP:
        def login(self, username, password):
            assert username == address and password == secret
            calls.append("smtp-login")

    @contextmanager
    def open_imap(host, port, *, ssl_context, timeout):
        assert ssl_context.verify_mode == ssl.CERT_REQUIRED and ssl_context.check_hostname
        assert port == 993 and 0 < timeout <= 10
        calls.append(host)
        yield IMAP()

    @contextmanager
    def open_smtp(host, port, *, context, timeout):
        assert context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname
        assert port == 465 and 0 < timeout <= 10
        calls.append(host)
        yield SMTP()

    monkeypatch.setattr(mail.imaplib, "IMAP4_SSL", open_imap)
    monkeypatch.setattr(mail.smtplib, "SMTP_SSL", open_smtp)
    monkeypatch.setattr(mail, "lookup_mx", lambda domain: {"mx1.hosting.reg.ru", "mx2.hosting.reg.ru"})
    clock = [1000.0]
    monkeypatch.setattr("stock_sync_web.mail_api.monotonic", lambda: clock[0])
    headers = {**auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD)), "X-Company-Id": LEGACY_COMPANY_ID}
    api = auth_api.client
    for address, provider, imap, smtp in [
        ("test's-office@ya.ru", "yandex", "imap.yandex.ru", "smtp.yandex.ru"),
        ("test@example.test", "reg_ru", "mail.hosting.reg.ru", "mail.hosting.reg.ru"),
    ]:
        calls.clear()
        count = 8
        response = api.post("/api/mail/account", headers=headers, json={"address": address, "password": secret})
        assert response.status_code == 200 and secret not in response.text
        account = response.json()["account"]
        assert account == {"id": account["id"], "provider": provider, "address": address, "revision": 1}
        assert calls == [imap, "imap-login", "status", smtp, "smtp-login"]
        with auth_api.service.db.transaction() as conn:
            encrypted = conn.execute("SELECT encrypted_password FROM mail_accounts WHERE id=?", (account["id"],)).fetchone()[0]
        assert secret.encode() not in encrypted and Fernet(key).decrypt(encrypted) == secret.encode()
        for count, status in [(8, "ok"), (0, "ok"), (None, "unavailable")]:
            calls.clear()
            clock[0] += 31
            unread = api.get("/api/mail/unread", headers=headers)
            assert unread.json() == {"accountId": account["id"], "status": status, "count": count}
            assert calls == [imap, "imap-login", "status"]
            assert secret not in caplog.text
        assert api.delete("/api/mail/account", headers=headers).json() == {"account": None}


def test_mx_and_company_profiles_do_not_redirect_existing_credentials(auth_api, monkeypatch):
    from stock_sync_web import mail_accounts as mail

    headers = {**auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD)), "X-Company-Id": LEGACY_COMPANY_ID}
    secret = secrets.token_urlsafe(24)
    payload = {"address": "User@Example.Test", "password": secret}
    monkeypatch.setenv(mail.KEY_ENV, Fernet.generate_key().decode())
    calls = []
    monkeypatch.setattr(mail, "verify_connection", lambda address, password, provider: calls.append(provider))
    api = auth_api.client
    for records in [set(), {"."}, {"mx1.hosting.reg.ru", "mx.yandex.net"}, {"mx.yandex.net", "unknown.test"}]:
        monkeypatch.setattr(mail, "lookup_mx", lambda domain: records)
        assert api.post("/api/mail/account", headers=headers, json=payload).status_code == 422
    assert calls == []
    profile = "/api/mail/domain-profiles/example.test"
    assert api.put(profile, headers=headers, json={"provider": "smtp.example.test"}).status_code == 422
    assert api.put(profile, headers=headers, json={"provider": "reg_ru"}).status_code == 200
    initial = api.post("/api/mail/account", headers=headers, json=payload).json()["account"]
    assert initial["address"] == "User@example.test"
    assert api.post("/api/mail/account", headers=headers, json=payload).status_code == 409
    assert api.put(profile, headers=headers, json={"provider": "yandex"}).status_code == 200
    updated = api.put("/api/mail/account/password", headers=headers, json={"password": secret}).json()["account"]
    assert updated == {**initial, "revision": 2} and calls == ["reg_ru", "reg_ru"]
    api.delete("/api/mail/account", headers=headers)
    replacement = api.post("/api/mail/account", headers=headers, json=payload).json()["account"]
    assert replacement["provider"] == "yandex" and replacement["id"] != initial["id"]


def test_company_and_owner_isolation(auth_api, monkeypatch):
    from stock_sync_web import mail_accounts as mail

    api = auth_api.client
    service = auth_api.service
    admin = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    owner = service.db.get_user_by_username("admin")
    secret = secrets.token_urlsafe(24)
    monkeypatch.setenv(mail.KEY_ENV, Fernet.generate_key().decode())
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    monkeypatch.setattr(mail, "verify_connection", lambda *_: None)
    registry = auth_api.api.get_company_registry()
    company = registry.create_company(owner, name="Mail company", operation_key="mail-isolation")["id"]
    manager_id = service.create_user(username="manager", password=secret, role="user", full_name="Manager")
    manager = {**auth_api.bearer(auth_api.login("manager", secret)), "X-Company-Id": LEGACY_COMPANY_ID}
    second = {**manager, "X-Company-Id": company}
    account = "/api/mail/account"
    profiles = "/api/mail/domain-profiles/example.test"
    initial = api.post(account, headers=manager, json={"address": "manager@ya.ru", "password": secret}).json()["account"]
    assert api.get(account, headers=second).status_code == 403
    registry.set_membership(owner, company, manager_id, "manager")
    for headers in [admin, second]:
        assert api.get(account, headers=headers, params={"ownerId": manager_id}).json() == {"account": None}
        assert api.put(account + "/password", headers=headers, json={"password": secret}).status_code == 404
        assert api.delete(account, headers=headers).json() == {"account": None}
    assert api.get(account, headers=manager).json() == {"account": initial}
    assert api.put(profiles, headers=second, json={"provider": "reg_ru"}).status_code == 403
    registry.set_membership(owner, company, manager_id, "supplier")
    assert api.get(account, headers=second).status_code == 403
    registry.remove_membership(owner, company, manager_id)
    assert api.get("/api/mail/unread", headers=second).status_code == 403
    observer_id = service.create_user(username="observer", password=secret, role="observer", full_name="Observer")
    registry.set_membership(owner, auth_api.api.LEGACY_COMPANY_ID, observer_id, "observer")
    observer = auth_api.bearer(auth_api.login("observer", secret))
    assert api.get(account, headers=observer).status_code == 403
    assert api.post(account, headers=observer, json={"address": "observe@ya.ru", "password": secret}).status_code == 403
    assert api.get(account).status_code == 401


def test_rejected_and_competing_password_changes(auth_api, monkeypatch):
    import imaplib
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from stock_sync_web import mail_accounts as mail

    headers = {**auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD)), "X-Company-Id": LEGACY_COMPANY_ID}
    key = Fernet.generate_key()
    monkeypatch.setenv(mail.KEY_ENV, key.decode())
    monkeypatch.setattr(mail, "inbox_count", lambda *_: 2)
    from unittest.mock import MagicMock
    monkeypatch.setattr(mail.smtplib, "SMTP_SSL", MagicMock())
    original = secrets.token_urlsafe(24)
    api = auth_api.client
    account = api.post("/api/mail/account", headers=headers, json={"address": "test@ya.ru", "password": original}).json()["account"]

    def reject(*_):
        raise imaplib.IMAP4.error(original)
    monkeypatch.setattr(mail, "inbox_count", reject)
    url = "/api/mail/account/password"
    assert api.put(url, headers=headers, json={"password": original}).status_code == 422
    with auth_api.service.db.transaction() as conn:
        row = conn.execute("SELECT encrypted_password, revision FROM mail_accounts").fetchone()
        assert row["revision"] == 1 and Fernet(key).decrypt(row["encrypted_password"]).decode() == original
    barrier = Barrier(2)
    monkeypatch.setattr(mail, "verify_connection", lambda *_: barrier.wait(5))
    secrets_to_try = [secrets.token_urlsafe(24), secrets.token_urlsafe(24)]
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda value: api.put(url, headers=headers, json={"password": value}), secrets_to_try))
    assert sorted(result.status_code for result in results) == [200, 409]
    winner = next(i for i, result in enumerate(results) if result.status_code == 200)
    assert results[winner].json()["account"] == {**account, "revision": 2}
    with auth_api.service.db.transaction() as conn:
        encrypted = conn.execute("SELECT encrypted_password FROM mail_accounts").fetchone()[0]
        assert Fernet(key).decrypt(encrypted).decode() == secrets_to_try[winner]


def test_unread_count_is_cached_for_thirty_seconds_and_reset_with_the_mailbox(auth_api, monkeypatch):
    from stock_sync_web import mail_accounts as mail

    headers = {**auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD)), "X-Company-Id": LEGACY_COMPANY_ID}
    api = auth_api.client
    monkeypatch.setenv(mail.KEY_ENV, Fernet.generate_key().decode())
    monkeypatch.setattr(mail, "verify_connection", lambda *_: None)
    reads = []
    counts = iter([5, 2, 7, 9, 11])
    monkeypatch.setattr(mail, "read_inbox_status", lambda account: reads.append(account.id) or next(counts))
    clock = [1000.0]
    monkeypatch.setattr("stock_sync_web.mail_api.monotonic", lambda: clock[0])
    connect = lambda: api.post("/api/mail/account", headers=headers,
                               json={"address": "cache@ya.ru", "password": secrets.token_urlsafe(24)})
    unread = lambda: api.get("/api/mail/unread", headers=headers).json()["count"]

    first = connect().json()["account"]["id"]
    assert [unread(), unread()] == [5, 5] and len(reads) == 1
    clock[0] += 29
    assert unread() == 5 and len(reads) == 1
    clock[0] += 2
    assert unread() == 2 and len(reads) == 2
    # A new password revision never serves the count read with the old credentials.
    assert api.put("/api/mail/account/password", headers=headers,
                   json={"password": secrets.token_urlsafe(24)}).status_code == 200
    assert unread() == 7 and len(reads) == 3
    assert api.delete("/api/mail/account", headers=headers).status_code == 200
    assert api.get("/api/mail/unread", headers=headers).json()["status"] == "unconfigured"
    second = connect().json()["account"]["id"]
    assert second != first and unread() == 9 and reads[-1] == second


def test_unavailable_unread_is_not_cached(auth_api, monkeypatch):
    from stock_sync_web import mail_accounts as mail

    headers = {**auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD)), "X-Company-Id": LEGACY_COMPANY_ID}
    api = auth_api.client
    monkeypatch.setenv(mail.KEY_ENV, Fernet.generate_key().decode())
    monkeypatch.setattr(mail, "verify_connection", lambda *_: None)
    results = iter([None, 4])
    monkeypatch.setattr(mail, "read_inbox_status", lambda account: next(results))
    api.post("/api/mail/account", headers=headers, json={"address": "down@ya.ru", "password": secrets.token_urlsafe(24)})
    assert api.get("/api/mail/unread", headers=headers).json()["status"] == "unavailable"
    assert api.get("/api/mail/unread", headers=headers).json()["count"] == 4
