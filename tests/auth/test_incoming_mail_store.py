from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage

import pytest

from stock_sync_web.company_context import LEGACY_COMPANY_ID
from stock_sync_web.incoming_mail_reader import InboxBatch, InboxBoundary, MailReadError, ReceivedMessage


def message(subject, body, *, sender="orders@customer.example", message_id=None, in_reply_to=None):
    item = EmailMessage()
    item["From"] = sender
    item["To"] = "pilot@company.example"
    item["Subject"] = subject
    if message_id:
        item["Message-ID"] = message_id
    if in_reply_to:
        item["In-Reply-To"] = in_reply_to
    item.set_content(body)
    return item


class MailFixture:
    def __init__(self):
        self.mail = {}
        self.reads = []
        self.changed = set()
        self.before_return = None

    def boundary(self, account):
        return InboxBoundary(1, 10)

    def read(self, account, expected_uidvalidity, start_uid, enabled_at):
        self.reads.append((account.id, start_uid))
        if self.before_return:
            self.before_return()
        if account.id in self.changed:
            raise MailReadError("uidvalidity_changed")
        incoming = self.mail.get(account.id, {})
        end_uid = max(incoming, default=start_uid - 1) + 1
        return InboxBatch(
            expected_uidvalidity,
            tuple(ReceivedMessage(uid, enabled_at + timedelta(seconds=1), raw.as_bytes())
                  for uid, raw in sorted(incoming.items()) if uid >= start_uid),
            (),
            max(end_uid, start_uid),
        )


def setup(auth_api):
    from stock_sync_web.incoming_mail_store import IncomingMailStore
    from stock_sync_web.incoming_mail_worker import IncomingMailWorker

    registry = auth_api.service.company_registry
    with registry.db.transaction() as conn:
        admin_id = conn.execute("SELECT id FROM users WHERE username='admin'").fetchone()[0]
    ctx = registry.resolve({"id": admin_id}, LEGACY_COMPANY_ID)
    fixture = MailFixture()
    store = IncomingMailStore(registry)
    worker = IncomingMailWorker(store, read_batch=fixture.read, read_boundary=fixture.boundary)
    insert_mailbox(ctx, "one")
    return ctx, store, worker, fixture


def insert_mailbox(context, mailbox_id):
    with context.service.db.transaction() as conn:
        conn.execute(
            """INSERT INTO mail_accounts(id,company_id,owner_user_id,address,provider,encrypted_password,revision)
               VALUES (?,?,?,?,?,?,1)""",
            (mailbox_id, context.company_id, context.actor["id"], "pilot@company.example", "reg_ru", b"fixture-only"),
        )


def need_parts():
    return "Прошу подобрать подшипник.\nАртикул: BRG-201; Наименование: Подшипник; Количество: 3"


def test_processing_starts_only_after_enable_and_does_not_duplicate_on_restart(auth_api):
    from stock_sync_web.incoming_mail_worker import IncomingMailWorker

    ctx, store, worker, fixture = setup(auth_api)
    fixture.mail["one"] = {
        9: message("История", need_parts()),
        10: message("Запрос запчастей", need_parts(), message_id="<first@customer.example>"),
        11: message("Счёт", "Счёт на оплату"),
    }
    worker.poll_once()
    assert fixture.reads == []
    updated = worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    assert updated["enabled"] and updated["mailboxes"][0]["selected"]
    worker.poll_once()
    restarted = IncomingMailWorker(store, read_batch=fixture.read, read_boundary=fixture.boundary)
    restarted.poll_once()
    assert fixture.reads == [("one", 10), ("one", 12)]
    drafts = store.list_drafts(ctx)["drafts"]
    assert [draft["subject"] for draft in drafts] == ["Запрос запчастей"]
    worker.configure(ctx, enabled=False, mailbox_ids=[])
    worker.poll_once()
    assert fixture.reads == [("one", 10), ("one", 12)]
    detail = store.get_draft(ctx, drafts[0]["id"])
    assert detail["items"][0]["quantity"] == "3"


def test_ambiguous_request_in_free_form_creates_review_draft(auth_api):
    ctx, store, worker, fixture = setup(auth_api)
    fixture.mail["one"] = {10: message("Добрый день", "Что по наличию муфты для станка?")}

    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    assert worker.poll_once() == 1
    assert worker.poll_once() == 0

    drafts = store.list_drafts(ctx)["drafts"]
    assert len(drafts) == 1
    detail = store.get_draft(ctx, drafts[0]["id"])
    assert detail["status"] == "review"
    assert detail["items"] == []
    assert detail["requestId"] is None
    assert detail["reviewFields"]


def test_broken_decoder_surfaces_one_review_and_continues(auth_api):
    ctx, store, worker, fixture = setup(auth_api)
    original = worker.extract
    def decode(raw):
        if b"broken@example.test" in raw:
            raise TypeError("decoder failed")
        return original(raw)
    worker.extract = decode
    fixture.mail["one"] = {
        10: message("Неясное письмо", "Файл", message_id="<broken@example.test>"),
        11: message("Заказ", need_parts()),
    }
    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    assert worker.poll_once() == 2
    assert worker.poll_once() == 0
    drafts = {item["subject"]: store.get_draft(ctx, item["id"]) for item in store.list_drafts(ctx)["drafts"]}
    assert drafts["Заказ"]["items"][0]["article"] == "BRG-201"
    assert "Проверьте оригинал" in " ".join(drafts["Неясное письмо"]["reviewFields"])


def test_plain_part_list_with_word_requisites_links_existing_client(auth_api):
    from io import BytesIO

    from docx import Document

    ctx, store, worker, fixture = setup(auth_api)
    seed = "990012345"
    inn = seed + str(sum(int(digit) * weight for digit, weight in zip(seed, (2, 4, 10, 3, 5, 9, 4, 6, 8))) % 11 % 10)
    existing = ctx.service.db.create_crm_client_card({"document_name": "ООО Синтетика", "inn": inn, "kpp": "990001001"})
    requisites = Document()
    for line in ("Организация: Общество с ограниченной ответственностью «Синтетика»", f"ИНН: {inn}", "КПП: 990001001"):
        requisites.add_paragraph(line)
    attachment = BytesIO()
    requisites.save(attachment)
    letter = message("Запрос запчастей", "Повод для письма — запчасти для машины.\n"
                     "— 001-0020 — 2 шт.;\n— RX7B123 — 1 шт.;\n"
                     "— 331-0796 — 6 шт.;\n— Кольцо уплотнительное SEAL42 — 4 шт.")
    letter.add_attachment(attachment.getvalue(), maintype="application", subtype="octet-stream", filename="company.docx")
    fixture.mail["one"] = {10: letter}

    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    assert worker.poll_once() == 1
    assert worker.poll_once() == 0
    draft = store.get_draft(ctx, store.list_drafts(ctx)["drafts"][0]["id"])

    assert draft["client"]["id"] == existing["id"]
    assert draft["requestId"] is None
    assert [(item["article"], item["quantity"], item["name"]) for item in draft["items"]] == [
        ("001-0020", "2", None), ("RX7B123", "1", None), ("331-0796", "6", None),
        ("SEAL42", "4", "Кольцо уплотнительное"),
    ]


def test_slow_attachment_processing_commits_only_the_finished_uid_window(auth_api, monkeypatch):
    from stock_sync_web import incoming_mail_worker as worker_module

    ctx, store, worker, fixture = setup(auth_api)
    fixture.mail["one"] = {10: message("Первый запрос", need_parts()), 11: message("Второй запрос", need_parts())}
    clock = iter((0, 60, 60, 60))
    monkeypatch.setattr(worker_module, "monotonic", lambda: next(clock))

    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    assert worker.poll_once() == 1
    assert worker.poll_once() == 1
    assert worker.poll_once() == 0
    assert fixture.reads == [("one", 10), ("one", 11), ("one", 12)]
    assert len(store.list_drafts(ctx)["drafts"]) == 2


def test_attachments_thread_updates_and_explicit_handoff(auth_api):
    from stock_sync_web.incoming_mail_store import IncomingMailInvalid

    ctx, store, worker, fixture = setup(auth_api)
    root = message("Запрос запчастей", need_parts(), message_id="<root@customer.example>")
    root.add_attachment(b"sample", maintype="text", subtype="plain", filename="details.txt")
    fixture.mail["one"] = {10: root}
    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    worker.poll_once()
    draft_id = store.list_drafts(ctx)["drafts"][0]["id"]
    details = store.get_draft(ctx, draft_id)
    attachment = store.get_attachment(ctx, draft_id, details["attachments"][0]["id"])
    assert attachment["content"] == b"sample"
    ctx.service.db.create_crm_client_card({"document_name": "ООО Сверка", "inn": "7707083893", "kpp": "773601001"})
    fixture.mail["one"][11] = message("Re: Запрос", "Уточнение\nИНН: 7707083893\nКПП: 773601001", message_id="<next@customer.example>",
                                       in_reply_to="<root@customer.example>")
    worker.poll_once()
    details = store.get_draft(ctx, draft_id)
    assert len(details["sources"]) == 2 and details["version"] == 2
    assert any("совпали с карточкой «ООО Сверка»" in field for field in details["reviewFields"])
    assert len(store.list_drafts(ctx)["drafts"]) == 1
    with pytest.raises(IncomingMailInvalid):
        store.reserve_handoff(ctx, draft_id, version=2)
    reserved = store.reserve_handoff(ctx, draft_id, version=2, confirmed=True)
    assert reserved["status"] == "transferring"
    store.finish_handoff(ctx, draft_id, request_id=71)
    fixture.mail["one"][12] = message("Re: Запрос", "После отправки", in_reply_to="<next@customer.example>")
    worker.poll_once()
    closed = store.get_draft(ctx, draft_id)
    assert closed["status"] == "sent" and len(closed["sources"]) == 2
    assert store.list_drafts(ctx)["stats"] == {"acceptedUnchanged": 1, "acceptedEdited": 0, "rejected": 0, "pending": 0}


def test_parallel_polls_create_one_local_client_and_two_distinct_drafts(auth_api):
    ctx, store, worker, fixture = setup(auth_api)
    seed = "990012345"
    inn = seed + str(sum(int(digit) * weight for digit, weight in zip(seed, (2, 4, 10, 3, 5, 9, 4, 6, 8))) % 11 % 10)
    body = need_parts() + f"\nИНН: {inn}\nКПП: 990001001\nОрганизация: ООО Пример"
    fixture.mail["one"] = {
        10: message("Запрос запчастей 1", body),
        11: message("Запрос запчастей 2", body),
    }
    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda _: worker.poll_once(), range(2)))
    drafts = store.list_drafts(ctx)["drafts"]
    assert len(drafts) == 2
    ids = {store.get_draft(ctx, d["id"])["client"]["id"] for d in drafts}
    assert len(ids) == 1
    with ctx.service.db.transaction() as conn:
        clients = conn.execute("SELECT linked_counterparty_id,sync_status,notes FROM crm_clients WHERE inn=?", (inn,)).fetchall()
    assert [tuple(row) for row in clients] == [(None, "local", "Новый, проверить")]


def test_disable_during_fetch_discards_results_and_uid_rollover_pauses_mailbox(auth_api):
    ctx, store, worker, fixture = setup(auth_api)
    fixture.mail["one"] = {10: message("Запрос запчастей", need_parts())}
    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    fixture.before_return = lambda: worker.configure(ctx, enabled=False, mailbox_ids=[])
    worker.poll_once()
    assert store.list_drafts(ctx)["drafts"] == []
    fixture.before_return = None
    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    fixture.changed.add("one")
    worker.poll_once()
    assert store.settings(ctx)["mailboxes"][0]["status"] == "paused"
    worker.poll_once()
    assert len(fixture.reads) == 2


def test_foreign_admin_and_other_company_cannot_read_private_sources(auth_api, monkeypatch):
    from stock_sync_web.incoming_mail_store import IncomingMailNotFound

    ctx, store, worker, fixture = setup(auth_api)
    registry = store.registry
    actor = registry.db.get_user_by_username("admin")
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(ctx.actor["id"]))
    tenant = registry.create_company(actor, name="SIRNICE", operation_key="isolated-pilot")
    other_company = registry.resolve(actor, tenant["id"])
    insert_mailbox(other_company, "two")
    another = auth_api.service.create_user(
        username="other", password="other-test-password", role="admin", full_name="Другой администратор",
    )
    another_context = registry.resolve({"id": another}, LEGACY_COMPANY_ID)
    fixture.mail["one"] = {10: message("Запрос запчастей", need_parts())}
    fixture.mail["two"] = {10: message("Запрос запчастей другой компании", need_parts())}
    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    worker.poll_once()
    assert fixture.reads == [("one", 10)]
    draft_id = store.list_drafts(ctx)["drafts"][0]["id"]
    with pytest.raises(IncomingMailNotFound):
        store.get_draft(another_context, draft_id)
    with pytest.raises(IncomingMailNotFound):
        store.get_draft(other_company, draft_id)
    worker.configure(other_company, enabled=True, mailbox_ids=["two"])
    worker.poll_once()
    assert fixture.reads == [("one", 10), ("one", 11), ("two", 10)]
    assert len(store.list_drafts(ctx)["drafts"]) == len(store.list_drafts(other_company)["drafts"]) == 1


def test_repeated_settings_preserve_cursor_and_reenable_uses_new_boundary(auth_api):
    ctx, store, worker, fixture = setup(auth_api)
    fixture.mail["one"] = {10: message("Запрос запчастей", need_parts())}
    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    worker.poll_once()
    first = store.configuration_snapshot(ctx)
    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    assert first == store.configuration_snapshot(ctx)
    worker.configure(ctx, enabled=False, mailbox_ids=[])
    worker.read_boundary = lambda account: InboxBoundary(1, 15)
    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    worker.poll_once()
    assert fixture.reads == [("one", 10), ("one", 15)]
    assert len(store.list_drafts(ctx)["drafts"]) == 1


def test_email_suggestion_needs_explicit_confirmation_and_replacement_counts_as_edit(auth_api):
    from stock_sync_web.incoming_mail_store import IncomingMailInvalid

    ctx, store, worker, fixture = setup(auth_api)
    original_client = ctx.service.db.create_crm_client_card({
        "document_name": "ООО Покупатель", "email": "orders@customer.example",
    })
    replacement = ctx.service.db.create_crm_client_card({
        "document_name": "ООО Другой покупатель", "email": "orders@another.example",
    })
    fixture.mail["one"] = {10: message("Запрос запчастей", need_parts())}
    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    worker.poll_once()
    draft_id = store.list_drafts(ctx)["drafts"][0]["id"]
    draft = store.get_draft(ctx, draft_id)
    assert draft["client"] is None
    assert draft["suggestedClient"]["id"] == original_client["id"]
    with pytest.raises(IncomingMailInvalid):
        store.reserve_handoff(ctx, draft_id, version=1, confirmed=True)
    stale = store.reserve_handoff(ctx, draft_id, version=1, confirmed=True, client_id=replacement["id"])
    assert stale["client"]["id"] == replacement["id"]
    assert store.list_drafts(ctx)["stats"]["acceptedEdited"] == 0
    store.finish_handoff(ctx, draft_id, request_id=71)
    store.reserve_handoff(ctx, draft_id, version=1, confirmed=True, client_id=replacement["id"])
    assert store.list_drafts(ctx)["stats"]["acceptedEdited"] == 1


def test_incomplete_items_do_not_reserve_and_remain_editable(auth_api):
    from stock_sync_web.incoming_mail_store import IncomingMailInvalid, request_line_inputs

    ctx, store, worker, fixture = setup(auth_api)
    fixture.mail["one"] = {
        10: message("Запрос запчастей", "Прошу подобрать подшипник.\nАртикул: BRG-201"),
    }
    worker.configure(ctx, enabled=True, mailbox_ids=["one"])
    worker.poll_once()
    draft_id = store.list_drafts(ctx)["drafts"][0]["id"]
    with pytest.raises(IncomingMailInvalid):
        store.reserve_handoff(ctx, draft_id, version=1, confirmed=True)
    assert store.get_draft(ctx, draft_id)["status"] == "review"
    amended = store.edit_draft(ctx, draft_id, version=1, items=[{"article": "BRG-201", "quantity": "3"}])
    assert amended["items"][0]["name"] is None
    assert request_line_inputs(amended["items"])[0].name == "BRG-201"
    assert store.reserve_handoff(ctx, draft_id, version=amended["version"], confirmed=True)["status"] == "transferring"
