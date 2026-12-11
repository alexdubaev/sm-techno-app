import pytest
import secrets
from fastapi.testclient import TestClient

from tests.auth.test_request_offers import COMPANIES, _ctx, _offer_body, _post_offer
from tests.auth.test_request_lines import _create_request


@COMPANIES
def test_reply_launch_cannot_use_unrelated_ready_offer(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    request_id = _create_request(ctx)["id"]
    offer = _post_offer(ctx, _offer_body(ctx, request_id))
    assert offer.status_code == 200, offer.text
    offer_id = offer.json()["offer"]["id"]

    response = ctx.api.post(f"/api/requests/{request_id}/offers/{offer_id}/reply", headers=ctx.creator)
    assert response.status_code == 409
    assert response.json()["detail"] == "Исходное письмо заявки недоступно для ответа."
    assert response.headers["cache-control"] == "no-store"

@COMPANIES
def test_reply_commitment_fences_fresh_leases_and_only_receipt_records_history(auth_api, monkeypatch, legacy):
    from datetime import datetime, timedelta, timezone

    from cryptography.fernet import Fernet
    from stock_sync_web import mail_accounts as accounts
    from tests.auth.test_incoming_mail_store import MailFixture, message, need_parts
    from tests.auth.test_request_lines import PASSWORD, _answer
    from tests.auth.test_request_offers import _events

    ctx = _ctx(auth_api, monkeypatch, legacy)
    key = secrets.token_urlsafe(32)
    monkeypatch.setenv(accounts.KEY_ENV, Fernet.generate_key().decode())
    monkeypatch.setenv("SM_TECHNO_MAIL_BRIDGE_SECRET", key)
    monkeypatch.setenv("SM_TECHNO_MAIL_ORIGIN", "https://mail.example.test")
    monkeypatch.setenv("SM_TECHNO_MAIL_CRM_ORIGIN", "https://crm.example.test")
    monkeypatch.setattr(accounts, "verify_connection", lambda *_: None)
    account = ctx.api.post("/api/mail/account", headers=ctx.creator, json={
        "address": "test@ya.ru", "password": secrets.token_urlsafe(24),
    })
    assert account.status_code == 200, account.text
    mailbox_id = account.json()["account"]["id"]
    fixture = MailFixture()
    worker = auth_api.api.INCOMING_MAIL_WORKER
    monkeypatch.setattr(worker, "read_boundary", fixture.boundary)
    monkeypatch.setattr(worker, "read_batch", fixture.read)
    settings = ctx.api.put(f"/api/incoming-mail/admin/users/{ctx.user_ids['creator']}/settings",
                           params={"targetCompanyId": ctx.company}, headers=ctx.admin,
                           json={"enabled": True, "mailboxIds": [mailbox_id]})
    assert settings.status_code == 200, settings.text
    original = message("Запрос запчастей", need_parts(), message_id="<quote-source@customer.example>",
                       in_reply_to="<prior@customer.example>")
    original["Reply-To"] = "Client <replies@customer.example>"
    fixture.mail[mailbox_id] = {10: original}
    worker.poll_once()
    draft, = ctx.api.get("/api/incoming-mail/drafts", headers=ctx.creator).json()["drafts"]
    handoff = ctx.api.post(f"/api/incoming-mail/drafts/{draft['id']}/handoff", headers=ctx.creator, json={
        "version": draft["version"], "clientId": ctx.client_id, "confirmed": True,
        "dueAt": (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat(timespec="seconds"),
    })
    assert handoff.status_code == 200, handoff.text
    request_id = handoff.json()["requestId"]
    assert ctx.api.post(f"/api/supply/{request_id}/claim", headers=ctx.supplier).status_code == 200
    response = _answer(ctx, request_id, "answer-reply-test", body="Синтетический ответ")
    assert response.status_code == 200, response.text
    response = _post_offer(ctx, _offer_body(ctx, request_id))
    assert response.status_code == 200, response.text
    offer = response.json()["offer"]
    launch_url = f"/api/requests/{request_id}/offers/{offer['id']}/reply"
    assert ctx.api.post(launch_url, headers=ctx.admin).status_code == 409
    private_key = {"X-Mail-Bridge-Key": key}
    second_session = {**auth_api.bearer(auth_api.login("creator", PASSWORD)), "X-Company-Id": ctx.company}

    with TestClient(auth_api.api.MAIL_BRIDGE.private_app) as private:
        def bridge(name, payload):
            return private.post("/_internal/mail/" + name, json=payload, headers=private_key)

        def prepare(headers, compose_id, path=launch_url):
            launched = ctx.api.post(path, headers=headers)
            assert launched.status_code == 200, launched.text
            redeemed = bridge("redeem", {"ticket": launched.json()["ticket"]}).json()
            assert redeemed["reply"] == {
                "uid": 10, "uidvalidity": 1, "messageId": "<quote-source@customer.example>",
                "address": "replies@customer.example",
                "references": "<prior@customer.example> <quote-source@customer.example>",
            }
            claim = {"lease": redeemed["lease"], "compose_id": compose_id}
            artifact = bridge("reply-compose", claim)
            assert artifact.status_code == 200, artifact.text
            # A renewed deadline must not change the grant the reply steps compare by value.
            assert bridge("check", {"lease": redeemed["lease"]}).status_code == 200
            content = artifact.json()
            return {**claim, "address": "replies@customer.example", "original_id": "<quote-source@customer.example>",
                    "references": redeemed["reply"]["references"], "filename": content["name"], "sha256": content["sha256"],
                    "outbound_id": f"<{compose_id}@mail.example>"}

        from stock_sync_web import incoming_mail_reply

        workbook = incoming_mail_reply._workbook
        revoked = prepare(ctx.creator, "56789abcdef01")

        def revoke_lease_on_read(context, offer_id):
            file = workbook(context, offer_id)
            assert ctx.api.post("/api/mail/revoke", headers=ctx.creator).status_code == 200
            return file

        with monkeypatch.context() as transient:
            transient.setattr(incoming_mail_reply, "_workbook", revoke_lease_on_read)
            assert bridge("reply-authorize", revoked).status_code == 403
        assert ctx.api.post(launch_url, headers=ctx.creator).status_code == 200

        stale = prepare(ctx.creator, "6789abcdef012")
        with ctx.registry.db.transaction() as conn:
            membership = ctx.registry._membership(conn, ctx.company, ctx.user_ids["creator"])

        def revoke_platform_access_on_read(context, offer_id):
            file = workbook(context, offer_id)
            with ctx.registry.db.transaction(immediate=True) as conn:
                conn.execute(
                    """INSERT INTO platform_company_memberships(company_id,user_id,role) VALUES(?,?,'revoked')
                       ON CONFLICT(company_id,user_id) DO UPDATE SET role='revoked'""",
                    (ctx.company, ctx.user_ids["creator"]),
                )
            return file

        with monkeypatch.context() as transient:
            transient.setattr(incoming_mail_reply, "_workbook", revoke_platform_access_on_read)
            assert bridge("reply-authorize", stale).status_code == 403
        with ctx.registry.db.transaction(immediate=True) as conn:
            if membership is None:
                conn.execute("DELETE FROM platform_company_memberships WHERE company_id=? AND user_id=?",
                             (ctx.company, ctx.user_ids["creator"]))
            else:
                conn.execute("UPDATE platform_company_memberships SET role=? WHERE company_id=? AND user_id=?",
                             (membership["role"], ctx.company, ctx.user_ids["creator"]))

        first = prepare(ctx.creator, "0123456789abc")
        next_claim = prepare(second_session, "123456789abcd")
        assert bridge("reply-authorize", {**first, "address": "buyer@other.example"}).status_code == 409
        permit = bridge("reply-authorize", first)
        assert permit.status_code == 200, permit.text
        assert bridge("reply-authorize", first).status_code == 409
        assert bridge("reply-authorize", next_claim).status_code == 409
        assert ctx.api.post(launch_url, headers=ctx.creator).status_code == 409
        assert not any(kind == "offer_emailed" for kind, _ in _events(ctx, request_id))
        receipt = {**permit.json(), "outbound_id": first["outbound_id"]}
        assert bridge("reply-delivered", {**receipt, "outbound_id": next_claim["outbound_id"]}).status_code == 403
        assert ctx.api.post("/api/mail/revoke", headers=ctx.creator).status_code == 200
        assert bridge("reply-delivered", receipt).status_code == 200
        assert bridge("reply-delivered", receipt).status_code == 200
        assert bridge("reply-rejected", receipt).status_code == 409

        with ctx.db.transaction() as conn:
            saved = conn.execute("SELECT status,sent_to,first_sent_source FROM commercial_offers WHERE id=?", (offer["id"],)).fetchone()
        assert tuple(saved) == ("Отправлено", "replies@customer.example", "smtp")
        assert [event for event in _events(ctx, request_id) if event[0] == "offer_emailed"] == [("offer_emailed", offer["number"])]
        detail = ctx.api.get(f"/api/commercial-offers/{offer['id']}", headers=ctx.creator).json()
        assert [record["recipient"] for record in detail["emailDeliveries"]] == ["replies@customer.example"]
        repeat = prepare(ctx.creator, "23456789abcde")
        rejected = bridge("reply-authorize", repeat)
        assert rejected.status_code == 200, rejected.text
        assert bridge("reply-rejected", {**rejected.json(), "outbound_id": repeat["outbound_id"]}).status_code == 200
        retry = prepare(ctx.creator, "3456789abcdef")
        second_receipt = bridge("reply-authorize", retry)
        assert second_receipt.status_code == 200
        assert bridge("reply-delivered", {**second_receipt.json(), "outbound_id": retry["outbound_id"]}).status_code == 200
        detail = ctx.api.get(f"/api/commercial-offers/{offer['id']}", headers=ctx.creator).json()
        assert len(detail["emailDeliveries"]) == 2

        manual_offer = _post_offer(ctx, _offer_body(ctx, request_id, key="manual-first-quote")).json()["offer"]
        manual_path = f"/api/commercial-offers/{manual_offer['id']}"
        assert ctx.api.post(manual_path + "/mark-sent", headers=ctx.creator, json={"sentTo": "Manual"}).status_code == 200
        assert "emailDeliveries" not in ctx.api.get(manual_path, headers=ctx.creator).json()
        followup = prepare(ctx.creator, "456789abcdef0", f"/api/requests/{request_id}/offers/{manual_offer['id']}/reply")
        followup_receipt = bridge("reply-authorize", followup)
        assert followup_receipt.status_code == 200
        assert bridge("reply-delivered", {**followup_receipt.json(), "outbound_id": followup["outbound_id"]}).status_code == 200
        assert [r["recipient"] for r in ctx.api.get(manual_path, headers=ctx.creator).json()["emailDeliveries"]] == ["replies@customer.example"]
        assert [event for event in _events(ctx, request_id) if event[0] in {"offer_sent", "offer_emailed"}] == [
            ("offer_emailed", offer["number"]), ("offer_emailed", offer["number"]),
            ("offer_sent", manual_offer["number"]), ("offer_emailed", manual_offer["number"]),
        ]
