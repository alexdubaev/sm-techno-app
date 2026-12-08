from datetime import datetime, timezone

import pytest

from stock_sync_web.company_context import LEGACY_COMPANY_ID
from stock_sync_web.database import WebDatabase
from stock_sync_web.incoming_mail_extraction import extract_incoming_mail
from stock_sync_web.incoming_mail_reader import InboxBoundary
from stock_sync_web.incoming_mail_store import IncomingMailStore
from stock_sync_web.incoming_mail_worker import IncomingMailWorker
from tests.auth.conftest import INITIAL_ADMIN_PASSWORD
from tests.auth.test_incoming_mail_store import MailFixture, insert_mailbox, message, need_parts


PASSWORD = "mail-activation-fixture-password"
BASE = "/api/incoming-mail"


def _settings(user_id, target_company):
    return f"{BASE}/admin/users/{user_id}/settings?targetCompanyId={target_company}"


def _enable(client, path, headers, mailbox_id):
    return client.put(path, headers=headers, json={"enabled": True, "mailboxIds": [mailbox_id]})


def _disable(client, path, headers):
    return client.put(path, headers=headers, json={"enabled": False, "mailboxIds": []})


def test_admin_activation_is_scoped_to_company_user_and_current_mailbox(auth_api, monkeypatch):
    registry = auth_api.service.company_registry
    owner = registry.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    other_company = registry.create_company(owner, name="SIRNICE", operation_key="mail-agent-scope")["id"]
    first = auth_api.service.create_user(username="first", password=PASSWORD, role="user", full_name="Первый")
    second = auth_api.service.create_user(username="second", password=PASSWORD, role="user", full_name="Второй")
    outsider = auth_api.service.create_user(username="outside", password=PASSWORD, role="admin", full_name="Администратор")
    tenant_admin = auth_api.service.create_user(username="tenantadmin", password=PASSWORD, role="user", full_name="Управляющий")
    registry.set_membership(owner, other_company, first, "manager")
    registry.set_membership(owner, other_company, tenant_admin, "admin")

    for user_id, company_id, box in (
        (first, LEGACY_COMPANY_ID, "primary-first"),
        (first, other_company, "secondary-first"),
        (second, LEGACY_COMPANY_ID, "primary-second"),
    ):
        insert_mailbox(registry.resolve({"id": user_id}, company_id), box)

    worker = auth_api.api.INCOMING_MAIL_WORKER
    mail = MailFixture()
    monkeypatch.setattr(worker, "read_boundary", mail.boundary)
    monkeypatch.setattr(worker, "read_batch", mail.read)
    monkeypatch.setattr(worker, "extract", extract_incoming_mail)
    observed_companies = []
    monkeypatch.setattr(auth_api.api.MAIL_BRIDGE, "observe_company",
                        lambda _token, company_id: observed_companies.append(company_id))
    auth = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    first_auth = auth_api.bearer(auth_api.login("first", PASSWORD))
    outsider_auth = auth_api.bearer(auth_api.login("outside", PASSWORD))
    tenant_admin_auth = auth_api.bearer(auth_api.login("tenantadmin", PASSWORD))
    client = auth_api.client
    primary = _settings(first, LEGACY_COMPANY_ID)
    secondary = _settings(first, other_company)
    another_user = _settings(second, LEGACY_COMPANY_ID)

    initial = client.get(primary, headers=auth)
    assert initial.status_code == 200 and initial.json()["enabled"] is False
    assert client.get(secondary, headers=outsider_auth).status_code == 403
    assert client.get(_settings(second, other_company), headers=auth).status_code == 403
    assert client.get(primary, headers=tenant_admin_auth).status_code == 403
    assert client.get(secondary, headers=tenant_admin_auth).status_code == 200
    assert _enable(client, primary, first_auth, "primary-first").status_code == 403
    assert _enable(client, BASE + "/settings", first_auth, "primary-first").status_code == 403
    assert _enable(client, primary, auth, "secondary-first").status_code == 422
    assert _enable(client, primary, auth, "primary-first").status_code == 200
    assert _enable(client, secondary, tenant_admin_auth, "secondary-first").status_code == 200
    assert _enable(client, another_user, auth, "primary-second").status_code == 200
    assert set(observed_companies) == {LEGACY_COMPANY_ID}

    for box in ("primary-first", "secondary-first", "primary-second"):
        mail.mail[box] = {10: message(box, need_parts())}
    assert worker.poll_once() == 3
    assert _disable(client, primary, auth).status_code == 200
    assert client.get(secondary, headers=auth).json()["enabled"] is True
    assert client.get(another_user, headers=auth).json()["enabled"] is True
    assert client.get(BASE + "/drafts", headers=first_auth).json()["drafts"][0]["subject"] == "primary-first"
    assert client.get(BASE + "/settings", headers=first_auth).json()["available"] is True

    primary_context = registry.resolve({"id": second}, LEGACY_COMPANY_ID)
    with primary_context.service.db.transaction(immediate=True) as conn:
        conn.execute("DELETE FROM mail_accounts WHERE id='primary-second'")
    insert_mailbox(primary_context, "replacement")
    assert client.get(another_user, headers=auth).json()["enabled"] is False
    worker.poll_once()
    assert ("replacement", 10) not in mail.reads

    mail.mail["secondary-first"][11] = message("Письмо при отзыве доступа", need_parts())
    mail.before_return = lambda: registry.remove_membership(owner, other_company, first)
    assert worker.poll_once() == 0
    assert client.get(BASE + "/drafts", headers={**first_auth, "X-Company-Id": other_company}).status_code == 403
    with registry.resolve(owner, other_company).service.db.transaction() as conn:
        assert conn.execute("SELECT COUNT(*) FROM incoming_mail_messages WHERE uid=11").fetchone()[0] == 0


def test_disable_then_enable_during_extraction_discards_old_batch(auth_api):
    registry = auth_api.service.company_registry
    owner = registry.db.get_user_by_username("admin")
    company = registry.resolve(owner)
    insert_mailbox(company, "legacy-box")
    mail = MailFixture()
    store = IncomingMailStore(registry)

    def replace_activation(raw):
        worker.configure(company, enabled=False, mailbox_ids=[])
        worker.read_boundary = lambda _account: InboxBoundary(1, 21)
        worker.configure(company, enabled=True, mailbox_ids=["legacy-box"])
        return extract_incoming_mail(raw)

    worker = IncomingMailWorker(store, read_batch=mail.read, read_boundary=mail.boundary, extract=replace_activation)
    worker.configure(company, enabled=True, mailbox_ids=["legacy-box"])
    mail.mail["legacy-box"] = {10: message("Не сохранять", need_parts())}
    assert worker.poll_once() == 0
    assert store.list_drafts(company)["drafts"] == []
    with company.service.db.transaction() as conn:
        assert conn.execute("SELECT COUNT(*) FROM incoming_mail_messages").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM incoming_mail_cursors").fetchone()[0] == 0
    worker.extract = extract_incoming_mail
    mail.mail["legacy-box"][21] = message("Новое письмо", need_parts())
    assert worker.poll_once() == 1
    assert mail.reads == [("legacy-box", 10), ("legacy-box", 21)]


@pytest.mark.parametrize("authorized_owner", [True, False], ids=["configured", "dormant"])
def test_migration_preserves_only_the_authorized_pilot_and_its_tenant_cursor(auth_api, monkeypatch, authorized_owner):
    registry = auth_api.service.company_registry
    owner = registry.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    monkeypatch.setenv("SM_TECHNO_INCOMING_MAIL_PILOT_USER_ID", str(owner["id"] if authorized_owner else 999))
    company = registry.create_company(owner, name="SIRNICE", operation_key="mail-agent-migration")["id"]
    legacy = registry.resolve(owner)
    tenant = registry.resolve(owner, company)
    insert_mailbox(legacy, "legacy-box")
    insert_mailbox(tenant, "tenant-box")
    enabled_at = datetime(2026, 8, 1, tzinfo=timezone.utc).isoformat()

    with tenant.service.db.transaction(immediate=True) as conn:
        conn.execute(
            """INSERT INTO incoming_mail_cursors(company_id,owner_user_id,mailbox_id,activation_id,next_uid,status)
               VALUES (?,?,'tenant-box','existing-activation',17,'active')""",
            (company, owner["id"]),
        )
    with registry.db.transaction(immediate=True) as conn:
        conn.execute("DROP TABLE incoming_mail_activation")
        conn.execute("DELETE FROM web_schema_migrations WHERE version='2026-12-08-incoming-mail-activation-v1'")
        conn.execute("INSERT INTO incoming_mail_configuration VALUES (1,?,1,'generation')", (owner["id"],))
        conn.execute(
            """INSERT INTO incoming_mail_selected(mailbox_id,company_id,owner_user_id,activation_id,
               enabled_at,uidvalidity,start_uid) VALUES ('tenant-box',?,?,'existing-activation',?,1,10)""",
            (company, owner["id"], enabled_at),
        )
    WebDatabase(registry.db.db_path)

    store = IncomingMailStore(registry)
    mail = MailFixture()
    worker = IncomingMailWorker(store, read_batch=mail.read, read_boundary=mail.boundary)
    mail.mail["tenant-box"] = {16: message("Уже прочитано", need_parts()), 17: message("Следующее", need_parts())}
    assert store.settings(legacy)["enabled"] is False
    assert store.settings(tenant)["enabled"] is authorized_owner
    assert worker.poll_once() == int(authorized_owner)
    assert mail.reads == ([("tenant-box", 17)] if authorized_owner else [])
    assert [row["subject"] for row in store.list_drafts(tenant)["drafts"]] == (
        ["Следующее"] if authorized_owner else []
    )
