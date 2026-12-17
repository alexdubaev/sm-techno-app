from datetime import datetime, timedelta, timezone

import pytest

from stock_sync_web import incoming_mail_deepseek
from stock_sync_web.incoming_mail_triage import enrich_for_company
from stock_sync_web.request_board import RequestBoard
from tests.auth.conftest import INITIAL_ADMIN_PASSWORD
from tests.auth.test_incoming_mail_store import message, setup


@pytest.fixture
def intake(auth_api, monkeypatch):
    context, store, worker, mailbox = setup(auth_api)
    worker.configure(context, enabled=True, mailbox_ids=["one"])
    worker.enrich = enrich_for_company
    monkeypatch.setenv("SM_TECHNO_MAIL_REQUEST_TARGETS",
                       f"{context.company_id}:{context.actor['id']}:one:pilot@company.example")
    monkeypatch.setenv("SM_TECHNO_MAIL_REQUEST_FROM", "2020-01-01T00:00:00+00:00")
    monkeypatch.setenv("SM_TECHNO_INCOMING_MAIL_DEEPSEEK_ENABLED", "true")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "synthetic-only")
    calls = []

    def classifier(snippets, *args, intake=False):
        calls.append((intake, [item.text for item in snippets]))
        return {"classification": "parts_request", "items": []}

    monkeypatch.setattr(incoming_mail_deepseek, "_classify", classifier)
    mailbox.mail["one"] = {}
    return context, store, worker, mailbox.mail["one"], calls


def test_numbered_request_before_handoff_and_replay(auth_api, intake, monkeypatch):
    context, store, worker, inbox, calls = intake
    inbox[10] = message("Проценка", "Можете ли вы предложить гидронасос на экскаватор?\nТел. +7 (000) 123-45-67",
                        sender="Иван Петров <orders@example.org>", message_id="<order@customer.example>")
    assert worker.poll_once() == 1
    assert calls[0][0] and "гидронасос" in str(calls) and "123-45" not in str(calls)
    draft = store.list_drafts(context)["drafts"][0]
    rid = draft["requestId"]
    assert rid and draft["newClient"]
    headers = auth_api.bearer(auth_api.login("admin", INITIAL_ADMIN_PASSWORD))
    api = auth_api.client
    path = "/api/incoming-mail/drafts/" + draft["id"]
    request_path = f"/api/requests/{rid}"
    card = api.get(request_path, headers=headers).json()["request"]
    assert card["mail_draft"] == {"id": draft["id"], "status": "review"}
    assert card["stage_id"] == 1 and card["request_number"].startswith("CMT-")
    assert card["contact_phone"] == "+70001234567" and "orders@example.org" in card["contact_name"]
    assert card["client_id"] and "Иван" in card["contact_name"]
    with context.service.db.transaction() as conn:
        assert tuple(conn.execute("SELECT email,phone,crm_owner_user_id FROM crm_clients WHERE id=?",
                                  (card["client_id"],)).fetchone()) == ("orders@example.org", "+70001234567", context.actor["id"])
        assert not conn.execute("SELECT 1 FROM request_supply").fetchone()
        assert not conn.execute("SELECT 1 FROM request_lines").fetchone()
    edited = api.patch(path, headers=headers, json={"version": 1, "items": [
        {"article": "X-101", "name": "Насос", "quantity": "3"},
    ]})
    assert edited.status_code == 200, edited.text
    payload = {"version": edited.json()["version"], "confirmed": True, "clientId": card["client_id"]}
    from stock_sync_web.request_supply import RequestSupply
    from fastapi import HTTPException
    with pytest.raises(HTTPException, match="черновике"):
        RequestSupply(context, None).send(rid, "requests", "handoff", ("other", "x", None, [], None, []))
    with monkeypatch.context() as transient:
        def fail(*args, **kwargs):
            raise OSError("test")
        transient.setattr(RequestSupply, "send", fail)
        assert api.post(path + "/handoff", json=payload, headers=headers).status_code == 503
    assert store.get_draft(context, draft["id"])["status"] == "review"
    with context.service.db.transaction() as conn:
        assert not conn.execute("SELECT 1 FROM request_lines").fetchone()
    for _ in range(2):
        response = api.post(path + "/handoff", json=payload, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json()["requestId"] == rid and response.json()["status"] == "sent"
    with context.service.db.transaction() as conn:
        assert [tuple(r) for r in conn.execute("SELECT request_id,article,qty FROM request_lines")] == [(rid, "X-101", 3)]
        assert [r[0] for r in conn.execute("SELECT request_id FROM request_supply")] == [rid]
        assert [r[0] for r in conn.execute("SELECT id FROM customer_requests")] == [rid]


def test_distinct_orders_same_email_no_duplicates_and_rollback(intake, monkeypatch):
    context, store, worker, inbox, calls = intake
    inbox[10] = message("", "Выставьте КП на 2 ковша для погрузчика", message_id="<order@customer.example>")
    inbox[11] = inbox[10]
    inbox[12] = message("Re: запрос", "Процените RE573949", in_reply_to="<order@customer.example>")
    inbox[13] = message("Re: запрос", "Спасибо!", in_reply_to="<order@customer.example>")
    with monkeypatch.context() as transient:
        def fail(*args):
            raise OSError("failed")
        transient.setattr(RequestBoard, "allocate_number", fail)
        assert worker.poll_once() == 0
    with context.service.db.transaction() as conn:
        assert not conn.execute("SELECT 1 FROM crm_clients WHERE email='orders@customer.example'").fetchone()
        assert not conn.execute("SELECT 1 FROM incoming_mail_drafts").fetchone()
    assert worker.poll_once() == 2 and worker.poll_once() == 0
    drafts = store.list_drafts(context)["drafts"]
    assert len({d["requestId"] for d in drafts}) == 2
    assert sum(d["newClient"] for d in drafts) == 1
    assert len({store.get_draft(context, d["id"])["client"]["id"] for d in drafts}) == 1
    store.reject_draft(context, drafts[0]["id"], version=drafts[0]["version"])
    with context.service.db.transaction() as conn:
        assert conn.execute("SELECT archived_at FROM customer_requests WHERE id=?", (drafts[0]["requestId"],)).fetchone()[0]


@pytest.mark.parametrize("reason", ["disabled", "wrong_account", "future", "uncertain", "ordinary", "bulk", "provider_off"])
def test_no_auto_request_outside_scope_or_without_positive_decision(intake, monkeypatch, reason):
    context, store, worker, inbox, _ = intake
    inbox[10] = message("Запрос", "Прошу подобрать подшипник SKF6205 3 шт.")
    if reason == "disabled":
        monkeypatch.delenv("SM_TECHNO_MAIL_REQUEST_TARGETS")
    elif reason == "wrong_account":
        monkeypatch.setenv("SM_TECHNO_MAIL_REQUEST_TARGETS", f"{context.company_id}:999:one:pilot@company.example")
    elif reason == "future":
        monkeypatch.setenv("SM_TECHNO_MAIL_REQUEST_FROM", (datetime.now(timezone.utc) + timedelta(days=1)).isoformat())
    elif reason == "bulk":
        inbox[10]["Auto-Submitted"] = "auto-replied"
    elif reason == "provider_off":
        monkeypatch.delenv("DEEPSEEK_API_KEY")
    else:
        monkeypatch.setattr(incoming_mail_deepseek, "_classify", lambda *a, **k: {"classification": reason, "items": []})
    worker.poll_once()
    with context.service.db.transaction() as conn:
        assert not conn.execute("SELECT 1 FROM customer_requests").fetchone()
        assert not conn.execute("SELECT 1 FROM crm_clients WHERE email='orders@customer.example'").fetchone()



def test_distinct_organizations_and_free_form_inquiry(intake):
    context, store, worker, inbox, calls = intake
    for uid, sender in enumerate(("a", "b", "c"), 10):
        inbox[uid] = message("", "Подскажите, есть ли у вас возможность привезти гидронасос?",
                             sender=f"{sender}@customer.example")
    assert worker.poll_once() == 3
    assert len(calls) == 3
    with context.service.db.transaction() as conn:
        assert {r[0] for r in conn.execute(
            "SELECT c.email FROM customer_requests r JOIN crm_clients c ON r.client_id=c.id"
        )} == {"a@customer.example", "b@customer.example", "c@customer.example"}


def test_file_only_and_private_source_in_second_company(auth_api, intake, monkeypatch):
    from tests.auth.test_incoming_mail_store import insert_mailbox
    from stock_sync_web.incoming_mail_store import IncomingMailNotFound
    from stock_sync_web import incoming_mail_triage

    context, store, worker, _, _ = intake
    registry = auth_api.service.company_registry
    owner = registry.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(owner["id"]))
    cid = registry.create_company(owner, name="SIRNICE", operation_key="mail-request")["id"]
    tenant = registry.resolve(owner, cid)
    insert_mailbox(tenant, "two")
    worker.configure(tenant, enabled=True, mailbox_ids=["two"])
    monkeypatch.setenv("SM_TECHNO_MAIL_REQUEST_TARGETS", f"{cid}:{owner['id']}:two:pilot@company.example")
    monkeypatch.setenv("SM_TECHNO_INCOMING_MAIL_FILE_COMPANIES", cid)
    def classify(extraction, *args, **kwargs):
        assert extraction.auto_intake
        return {"kind": "request", "items": [{"article": "0012", "name": None, "quantity": None}],
                "requisites": {"inn": None, "kpp": None, "legal_name": None}, "unclear_files": []}
    monkeypatch.setattr(incoming_mail_triage, "classify_mail_files", classify)
    letter = message("", "")
    letter.add_attachment(b"0012", maintype="text", subtype="plain", filename="parts.txt")
    worker.read_batch.__self__.mail["two"] = {10: letter}
    assert worker.poll_once() == 1
    draft = store.list_drafts(tenant)["drafts"][0]
    assert store.list_drafts(context)["drafts"] == []
    with pytest.raises(IncomingMailNotFound):
        store.get_draft(context, draft["id"])
    other = auth_api.service.create_user(username="other", password="other-password-123",
                                         role="user", full_name="Другой")
    registry.set_membership(owner, cid, other, "admin")
    colleague = registry.resolve({"id": other}, cid)
    with tenant.service.db.transaction() as conn:
        row = conn.execute("SELECT * FROM customer_requests").fetchone()
        assert row["request_number"].startswith("SRN-")
        assert "mail_draft" not in RequestBoard(colleague).full_record(conn, row)
    with pytest.raises(IncomingMailNotFound):
        store.get_draft(colleague, draft["id"])
    detail = store.get_draft(tenant, draft["id"])
    assert detail["items"][0]["article"] == "0012" and detail["items"][0]["quantity"] is None
    assert detail["attachments"][0]["filename"] == "parts.txt"


def test_invalid_proposed_position_cannot_discard_inquiry_or_invent_items(intake, monkeypatch):
    context, store, worker, inbox, _ = intake
    inbox[10] = message("", "Можете ли вы предложить гидронасос на экскаватор?")
    monkeypatch.setattr(incoming_mail_deepseek, "_classify", lambda *a, **k: {
        "classification": "parts_request",
        "items": [{"source_id": 1, "article": "INVENTED", "name": None, "quantity": "9"}],
    })
    assert worker.poll_once() == 1
    draft = store.list_drafts(context)["drafts"][0]
    assert draft["requestId"] and store.get_draft(context, draft["id"])["items"] == []


def test_conflicting_addresses_require_a_choice(intake):
    context, store, worker, inbox, _ = intake
    for name in ("Первый", "Второй"):
        context.service.db.create_crm_client_card({"document_name": name, "email": "orders@customer.example"})
    inbox[10] = message("", "Прошу проценить AB-421")
    assert worker.poll_once() == 1
    draft = store.list_drafts(context)["drafts"][0]
    detail = store.get_draft(context, draft["id"])
    assert draft["requestId"] and not draft["newClient"] and not detail["client"]
    assert detail["matchKind"] == "multiple" and len(detail["clientCandidates"]) == 2


@pytest.mark.parametrize("subject,body,reply,want", [
    pytest.param("", "Во сколько обойдётся гидронасос?", False,
                 ["Во сколько обойдётся гидронасос?"], id="price-outside-parts-dictionary"),
    pytest.param("", "Во сколько обойдется экскаватор?", False,
                 ["Во сколько обойдется экскаватор?"], id="price-without-yo"),
    pytest.param("", "Во сколько начнётся ремонт?", False, [], id="time-is-not-price"),
    pytest.param("Фильтр", "Во сколько обойдётся фильтр?", False,
                 ["Во сколько обойдётся фильтр?"], id="price-in-plain-language"),
    pytest.param("Re: Запрос цены", "Да, согласен.\n\n> Нужен фильтр.",
                 True, [], id="agreement-with-quote"),
    pytest.param("Re: Запрос цены", "Подскажите цену фильтра.\n\n> Нужен насос.",
                 False, ["Подскажите цену фильтра."], id="new-demand-in-reply"),
    pytest.param("Запрос цены", "Спасибо.", True, [], id="reply-header-only"),
    pytest.param("Детали", "RE573949 10 шт.", False, ["RE573949 10 шт."], id="part-and-quantity"),
    pytest.param("Спасибо", "Спасибо!\n\n-- \nОтдел поставок", False, [], id="signature-is-not-demand"),
])
def test_mail_intake_edges(intake, subject, body, reply, want):
    context, store, worker, inbox, calls = intake
    kw = {"in_reply_to": "<old@example.test>"} if reply else {}
    inbox[10] = message(subject, body, **kw)
    worker.poll_once()

    assert calls == ([(True, want)] if want else [])
    ids = [d["requestId"] for d in store.list_drafts(context)["drafts"] if d.get("requestId")]
    assert len(ids) == int(bool(want))
