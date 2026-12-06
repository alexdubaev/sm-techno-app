"""Действия по КП: первая отправка, перезвон, закрытие (обе компании, синтетические данные)."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Barrier

from stock_sync_web.database import WebDatabase
from tests.auth.test_request_lines import COMPANIES, _create_request, _stock_snapshot
from tests.auth.test_request_offers import _ctx, _offer_body, _post_offer

MIGRATION = "2026-12-06-offer-actions-v1"
NOW = "2026-12-05T09:00:00"
OLD_FIRST_SEND = "2026-01-01T00:00:00"


def _iso(delta):
    return (datetime.now(timezone.utc) + delta).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _plain_offer(ctx, headers=None, client_id=None):
    """КП из каталога без заявки (путь «из остатков/прайса»)."""
    body = _offer_body(ctx, None, client_id=client_id)
    del body["requestId"], body["operationKey"]
    response = _post_offer(ctx, body, headers)
    assert response.status_code == 200, response.text
    return response.json()["offer"]


def _request_offer(ctx, key="offer-actions-0001", *, with_deal=False):
    request = _create_request(ctx, key=f"request-{key}")
    if with_deal:
        deal = ctx.api.post(f"/api/requests/{request['id']}/deal", headers=ctx.creator)
        assert deal.status_code == 200, deal.text
        request["deal_id"] = deal.json()["deal"]["id"]
    response = _post_offer(ctx, _offer_body(ctx, request["id"], key))
    assert response.status_code == 200, response.text
    return request, response.json()["offer"]


def _offer(ctx, offer_id, headers=None):
    response = ctx.api.get(f"/api/commercial-offers/{offer_id}", headers=headers or ctx.creator)
    assert response.status_code == 200, response.text
    return response.json()["offer"]


def _mark_sent(ctx, offer_id, headers=None):
    response = ctx.api.post(
        f"/api/commercial-offers/{offer_id}/mark-sent", headers=headers or ctx.creator, json={"sentTo": "Buyer"},
    )
    assert response.status_code == 200, response.text
    return response.json()["offer"]


def _schedule(ctx, offer_id, due_at, *, key="callback-key-0001", headers=None, **extra):
    return ctx.api.post(f"/api/commercial-offers/{offer_id}/callback", headers=headers or ctx.creator, json={
        "dueAt": due_at, "operationKey": key, **extra,
    })


def _reminders(ctx, offer_id=None):
    with ctx.db.transaction() as conn:
        rows = conn.execute(
            "SELECT * FROM crm_reminders WHERE (? IS NULL OR offer_id = ?) ORDER BY id", (offer_id, offer_id),
        ).fetchall()
    return [dict(row) for row in rows]


def _notification_rows(ctx):
    with ctx.db.transaction() as conn:
        return conn.execute("SELECT COUNT(*) FROM request_notification_events").fetchone()[0]


# --- B0: миграция ------------------------------------------------------------------------------

class _BeforeOfferActions(WebDatabase):
    WEB_MIGRATIONS = tuple(entry for entry in WebDatabase.WEB_MIGRATIONS if entry[0] != MIGRATION)


def _columns(conn, table):
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}


def test_migration_backfills_first_send_from_request_event_or_legacy_mark_once(tmp_path):
    path = tmp_path / "web.db"
    _BeforeOfferActions(path)
    conn = sqlite3.connect(path)
    with conn:
        assert "first_sent_at" not in _columns(conn, "commercial_offers")
        offers = {}
        for number, sent_at in (("КП-MARK", "2026-12-05T12:00:00"), ("КП-LEGACY", "2026-11-01T08:00:00"),
                                ("КП-DRAFT", None)):
            offers[number] = conn.execute(
                """INSERT INTO commercial_offers(number, client_name_snapshot, offer_date, status, sent_at, output_path,
                       created_at, updated_at) VALUES (?, 'Synthetic buyer', '2026-12-05', ?, ?, 'out.xlsx', ?, ?)""",
                (number, "Отправлено" if sent_at else "Создано", sent_at, NOW, NOW),
            ).lastrowid
        request_id = conn.execute(
            """INSERT INTO customer_requests(creator_user_id, creator_name, stage_id, contact_name, contact_phone, title,
                   created_at, updated_at, operation_key) VALUES (7, 'creator', 1, 'Buyer', '', 'Old', ?, ?, 'old-key')""",
            (NOW, NOW),
        ).lastrowid
        conn.execute("INSERT INTO request_offers(offer_id, request_id, created_at) VALUES (?, ?, ?)",
                     (offers["КП-MARK"], request_id, NOW))
        # Повторная отметка перезаписала sent_at; событие хранит время первой.
        for created_at in ("2026-12-05T10:00:00", "2026-12-05T11:00:00"):
            conn.execute(
                """INSERT INTO request_events(request_id, kind, body, actor_user_id, actor_name, created_at)
                   VALUES (?, 'offer_sent', 'КП-MARK', 7, 'creator', ?)""", (request_id, created_at),
            )
    conn.close()

    for _ in range(2):
        WebDatabase(path)
    conn = sqlite3.connect(path)
    rows = {row[0]: row[1:] for row in conn.execute(
        "SELECT number, first_sent_at, first_sent_by_user_id, first_sent_source FROM commercial_offers",
    )}
    assert rows == {
        "КП-MARK": ("2026-12-05T10:00:00", 7, "mark"),
        "КП-LEGACY": ("2026-11-01T08:00:00", None, "legacy"),
        "КП-DRAFT": (None, None, None),
    }
    assert {"offer_id", "result"} <= _columns(conn, "crm_reminders")
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master")}
    assert {"commercial_offer_closures", "commercial_offer_acceptances", "commercial_offer_acceptance_lines",
            "crm_reminders_one_active_per_offer", "commercial_offer_acceptances_one_active"} <= tables
    assert conn.execute("SELECT COUNT(*) FROM web_schema_migrations WHERE version = ?", (MIGRATION,)).fetchone() == (1,)
    conn.close()


# --- B2: первая отправка -----------------------------------------------------------------------

@COMPANIES
def test_download_and_save_do_not_mark_sent_and_first_send_is_written_once(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    plain = _plain_offer(ctx)
    request, linked = _request_offer(ctx, with_deal=True)
    deal_id = request["deal_id"]

    for offer in (plain, linked):
        assert (offer["stage"], offer["firstSentAt"], offer["sentAt"]) == ("draft", None, "")
        assert ctx.api.get(f"/api/commercial-offers/{offer['id']}/download/output", headers=ctx.creator).status_code == 200
        after = _offer(ctx, offer["id"])
        assert (after["stage"], after["firstSentAt"], after["sentAt"], after["canWrite"]) == ("draft", None, "", True)

    def activity():
        with ctx.db.transaction() as conn:
            return conn.execute("SELECT COUNT(*) FROM crm_deal_activity WHERE deal_id = ?", (deal_id,)).fetchone()[0]

    activity_before = activity()
    first = _mark_sent(ctx, linked["id"])
    assert first["stage"] == "sent" and first["firstSentAt"] == first["sentAt"]
    activity_after_first = activity()
    assert activity_after_first == activity_before + (0 if legacy else 1)
    with ctx.db.transaction() as conn:
        conn.execute("UPDATE commercial_offers SET first_sent_at = ? WHERE id = ?", (OLD_FIRST_SEND, linked["id"]))
        # Прежняя защита от дубля активности сделки срабатывала только в ту же секунду.
        conn.execute("UPDATE crm_deal_activity SET at = ? WHERE deal_id = ?", (OLD_FIRST_SEND, deal_id))
        source = conn.execute(
            "SELECT first_sent_source, first_sent_by_user_id FROM commercial_offers WHERE id = ?", (linked["id"],),
        ).fetchone()
    assert tuple(source) == ("mark", ctx.user_ids["creator"])
    again = _mark_sent(ctx, linked["id"])
    assert again["firstSentAt"] == OLD_FIRST_SEND and again["sentAt"]
    assert activity() == activity_after_first
    events = ctx.api.get(f"/api/requests/{request['id']}", headers=ctx.creator).json()["events"]
    assert [event["kind"] for event in events].count("offer_sent") == 1
    # Список журнала отдаёт те же поля.
    journal = {row["id"]: row for row in ctx.api.get("/api/commercial-offers", headers=ctx.creator).json()["items"]}
    assert (journal[plain["id"]]["stage"], journal[linked["id"]]["stage"]) == ("draft", "sent")
    assert journal[linked["id"]]["firstSentAt"] == OLD_FIRST_SEND
    assert journal[linked["id"]]["closure"] is None and journal[linked["id"]]["acceptedAt"] is None
    assert _notification_rows(ctx) == 0


# --- B1/B2: перезвон по КП ---------------------------------------------------------------------

@COMPANIES
def test_callback_is_one_active_reminder_per_offer_with_reschedule_history(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    offer = _plain_offer(ctx)
    _mark_sent(ctx, offer["id"])
    stock_before = _stock_snapshot(ctx.db)
    first_due, second_due = _iso(timedelta(days=2)), _iso(timedelta(days=3))

    created = _schedule(ctx, offer["id"], first_due)
    assert created.status_code == 200, created.text
    callback = created.json()["callback"]
    assert (callback["dueAt"], callback["assigneeId"], callback["status"], callback["history"]) == (
        first_due, ctx.user_ids["creator"], "active", [],
    )
    assert callback["assigneeName"] == "creator" and callback["result"] == ""
    repeat = _schedule(ctx, offer["id"], first_due)
    assert repeat.status_code == 200 and repeat.json()["callback"] == callback
    moved = _schedule(ctx, offer["id"], second_due).json()["callback"]
    assert (moved["id"], moved["dueAt"]) == (callback["id"], second_due)
    assert [(item["oldDueAt"], item["newDueAt"]) for item in moved["history"]] == [(first_due, second_due)]
    rows = _reminders(ctx, offer["id"])
    assert [(row["status"], row["owner_user_id"], row["crm_client_id"]) for row in rows] == [
        ("active", ctx.user_ids["creator"], ctx.client_id),
    ]
    # Перезвон — обычное напоминание CRM: он виден в напоминаниях карточки клиента.
    listed = ctx.api.get("/api/crm/reminders", headers=ctx.creator)
    assert listed.status_code == 200, listed.text
    assert callback["id"] in {item["id"] for item in listed.json()["items"]}
    assert _offer(ctx, offer["id"])["callback"]["id"] == callback["id"]

    # Два одновременных запроса по другому КП оставляют один активный перезвон.
    other = _plain_offer(ctx)
    barrier = Barrier(2, timeout=10)

    def submit(index):
        barrier.wait()
        return _schedule(ctx, other["id"], first_due, key=f"callback-race-{index:04d}")

    with ThreadPoolExecutor(2) as pool:
        outcomes = list(pool.map(submit, range(2)))
    assert [outcome.status_code for outcome in outcomes] == [200, 200], [outcome.text for outcome in outcomes]
    assert outcomes[0].json()["callback"]["id"] == outcomes[1].json()["callback"]["id"]
    assert [row["status"] for row in _reminders(ctx, other["id"])] == ["active"]

    # Исполнитель: менеджер — только себя, admin — сотрудника, который видит КП.
    denied = _schedule(ctx, offer["id"], first_due, assigneeId=ctx.user_ids["colleague"])
    assert denied.status_code == 403, denied.text
    assigned = _schedule(ctx, offer["id"], first_due, headers=ctx.admin, assigneeId=ctx.owner["id"])
    assert assigned.status_code == 200, assigned.text
    assert (assigned.json()["callback"]["id"], assigned.json()["callback"]["assigneeId"]) == (
        callback["id"], ctx.owner["id"],
    )
    # Версия после двух правок не возвращается к первой: старый expectedUpdatedAt отклоняется.
    stale = ctx.api.post(f"/api/commercial-offers/{offer['id']}/callback/complete", headers=ctx.admin, json={
        "result": "Позвонили", "expectedUpdatedAt": callback["updatedAt"],
    })
    assert stale.status_code == 409, stale.text
    assert _schedule(ctx, offer["id"], first_due, headers=ctx.admin,
                     assigneeId=ctx.user_ids["supplier"]).status_code == 422
    assert _schedule(ctx, offer["id"], "2026-12-10T10:00:00").status_code == 422
    assert _schedule(ctx, offer["id"], first_due, key="bad key").status_code == 422

    assert _schedule(ctx, offer["id"], first_due, headers=ctx.observer).status_code == 403
    assert _schedule(ctx, offer["id"], first_due, headers=ctx.colleague).status_code in {403, 404}
    assert _schedule(ctx, offer["id"], first_due, headers=ctx.supplier).status_code == 403

    # КП без клиента CRM: перезвон привязать не к кому.
    manual = _post_offer(ctx, {
        "clientSource": "manual", "clientName": "Walk-in buyer", "notes": "",
        "lines": [{"name": "Synthetic valve", "article": "SYN-100", "qty": 1, "priceVat": 100}],
    }, ctx.admin)
    assert manual.status_code == 200, manual.text
    orphan = _schedule(ctx, manual.json()["offer"]["id"], first_due, headers=ctx.admin)
    assert (orphan.status_code, orphan.json()["detail"]) == (409, "У КП нет клиента CRM — перезвон привязать не к кому.")
    assert _stock_snapshot(ctx.db) == stock_before
    assert _notification_rows(ctx) == 0


@COMPANIES
def test_complete_callback_requires_result_version_and_participant(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    offer = _plain_offer(ctx)
    _mark_sent(ctx, offer["id"])
    callback = _schedule(ctx, offer["id"], _iso(timedelta(hours=-1))).json()["callback"]
    path = f"/api/commercial-offers/{offer['id']}/callback/complete"

    def complete(headers, result="Договорились созвониться после оплаты", version=None):
        return ctx.api.post(path, headers=headers, json={
            "result": result, "expectedUpdatedAt": callback["updatedAt"] if version is None else version,
        })

    empty = complete(ctx.creator, result="  ")
    assert (empty.status_code, empty.json()["detail"]) == (422, "Опишите результат")
    assert complete(ctx.creator, result="x" * 501).status_code == 422
    stale = complete(ctx.creator, version="2000-01-01T00:00:00")
    assert (stale.status_code, stale.json()["detail"]) == (409, "Перезвон изменён, обновите страницу")
    assert complete(ctx.observer).status_code == 403
    assert complete(ctx.colleague).status_code in {403, 404}
    done = complete(ctx.creator)
    assert done.status_code == 200, done.text
    assert (done.json()["callback"]["status"], done.json()["callback"]["result"]) == (
        "completed", "Договорились созвониться после оплаты",
    )
    again = complete(ctx.creator, version=done.json()["callback"]["updatedAt"])
    assert (again.status_code, again.json()["detail"]) == (409, "Активного перезвона нет")
    after = _offer(ctx, offer["id"])
    assert after["callback"] is None
    # Последний выполненный перезвон виден на КП: когда, кто исполнитель, результат.
    last = after["lastCallback"]
    assert (last["id"], last["status"], last["result"], last["assigneeName"]) == (
        callback["id"], "completed", "Договорились созвониться после оплаты", "creator",
    )
    assert last["completedAt"] == done.json()["callback"]["completedAt"] and last["completedAt"]

    # Новый перезвон с переносом: активный несёт историю переносов, прошлый выполненный остаётся на КП.
    first_due, second_due = _iso(timedelta(days=2)), _iso(timedelta(days=4))
    _schedule(ctx, offer["id"], first_due, key="callback-key-0002")
    moved = _schedule(ctx, offer["id"], second_due, key="callback-key-0003").json()["callback"]
    current = _offer(ctx, offer["id"])
    assert current["callback"]["id"] == moved["id"] and current["callback"]["completedAt"] is None
    assert [(item["oldDueAt"], item["newDueAt"]) for item in current["callback"]["history"]] == [(first_due, second_due)]
    assert current["lastCallback"]["id"] == callback["id"]
    journal = {row["id"]: row for row in ctx.api.get("/api/commercial-offers", headers=ctx.creator).json()["items"]}
    assert journal[offer["id"]]["lastCallback"]["result"] == "Договорились созвониться после оплаты"
    # Второй выполненный перезвон становится последним.
    finished = complete(ctx.creator, result="Перезвонили, ждут счёт", version=moved["updatedAt"])
    assert finished.status_code == 200, finished.text
    assert _offer(ctx, offer["id"])["lastCallback"]["result"] == "Перезвонили, ждут счёт"


def _second_admin(auth_api, ctx):
    from tests.auth.test_request_lines import PASSWORD

    user_id = auth_api.service.create_user(username="deputy", password=PASSWORD, role="admin", full_name="deputy")
    if not ctx.legacy:
        ctx.registry.set_membership(ctx.owner, ctx.company, user_id, "admin")
    return user_id, {**auth_api.bearer(auth_api.login("deputy", PASSWORD)), "X-Company-Id": ctx.company}


def _assignees(ctx, offer_id, headers=None):
    return ctx.api.get(f"/api/commercial-offers/{offer_id}/callback-assignees", headers=headers or ctx.admin)


@COMPANIES
def test_admin_assigned_callback_keeps_owner_who_sees_offer_and_can_act(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    deputy_id, deputy = _second_admin(auth_api, ctx)
    offer = _plain_offer(ctx)
    _mark_sent(ctx, offer["id"])
    path = f"/api/commercial-offers/{offer['id']}/callback/complete"
    not_visible = "Исполнитель не видит это КП"

    # Выбор admin — только сотрудники компании с ролью admin/менеджер, которые видят КП.
    listed = _assignees(ctx, offer["id"])
    assert listed.status_code == 200, listed.text
    assert {row["user_id"] for row in listed.json()["assignees"]} == {
        ctx.owner["id"], deputy_id, ctx.user_ids["creator"],
    }
    assert {row["name"] for row in listed.json()["assignees"]} >= {"deputy", "creator"}
    for headers in (ctx.creator, ctx.colleague, ctx.observer, ctx.supplier):
        assert _assignees(ctx, offer["id"], headers).status_code == 403
    for name in ("colleague", "observer", "supplier"):
        rejected = _schedule(ctx, offer["id"], _iso(timedelta(days=1)), headers=ctx.admin, assigneeId=ctx.user_ids[name])
        assert (rejected.status_code, rejected.json()["detail"]) == (422, not_visible), name

    assigned = _schedule(ctx, offer["id"], _iso(timedelta(days=1)), headers=ctx.admin, assigneeId=deputy_id)
    assert assigned.status_code == 200, assigned.text
    # Перенос без assigneeId — и автором, и admin, и самим исполнителем — оставляет исполнителя.
    by_author = _schedule(ctx, offer["id"], _iso(timedelta(days=2)), key="callback-key-0002")
    assert by_author.status_code == 200, by_author.text
    assert by_author.json()["callback"]["assigneeId"] == deputy_id
    by_admin = _schedule(ctx, offer["id"], _iso(timedelta(days=3)), headers=ctx.admin, key="callback-key-0003")
    assert by_admin.json()["callback"]["assigneeId"] == deputy_id
    by_owner = _schedule(ctx, offer["id"], _iso(timedelta(days=4)), headers=deputy, key="callback-key-0004")
    assert by_owner.status_code == 200 and by_owner.json()["callback"]["assigneeId"] == deputy_id

    if not legacy:
        # SIRNICE: клиента передали коллеге — он видит КП, admin назначает ему перезвон чужого КП.
        moved = ctx.api.put(f"/api/crm/clients/{ctx.client_id}/allocation", headers=ctx.admin, json={
            "managerId": ctx.user_ids["colleague"], "expectedManagerId": ctx.user_ids["creator"],
        })
        assert moved.status_code == 200, moved.text
        ids = {row["user_id"] for row in _assignees(ctx, offer["id"]).json()["assignees"]}
        assert ctx.user_ids["colleague"] in ids and ctx.user_ids["creator"] not in ids
        given = _schedule(ctx, offer["id"], _iso(timedelta(days=4)), headers=ctx.admin, key="callback-key-0005",
                          assigneeId=ctx.user_ids["colleague"])
        assert given.status_code == 200, given.text
        # Исполнитель — не автор КП — переносит (исполнитель прежний) и завершает.
        moved_by_owner = _schedule(ctx, offer["id"], _iso(timedelta(days=5)), headers=ctx.colleague,
                                   key="callback-key-0006")
        assert moved_by_owner.status_code == 200, moved_by_owner.text
        callback = moved_by_owner.json()["callback"]
        assert callback["assigneeId"] == ctx.user_ids["colleague"] and callback["history"]
        taken = _schedule(ctx, offer["id"], _iso(timedelta(days=5)), headers=ctx.colleague, key="callback-key-0007",
                          assigneeId=ctx.user_ids["creator"])
        assert taken.status_code == 403, taken.text
        done = ctx.api.post(path, headers=ctx.colleague, json={
            "result": "Клиент просит перезвонить", "expectedUpdatedAt": callback["updatedAt"],
        })
        assert done.status_code == 200, done.text
        assert done.json()["callback"]["status"] == "completed"
        # Без активного перезвона коллега, который не пишет КП, новый не назначает.
        assert _schedule(ctx, offer["id"], _iso(timedelta(days=6)), headers=ctx.colleague,
                         key="callback-key-0008").status_code == 403
    else:
        done = ctx.api.post(path, headers=deputy, json={
            "result": "Клиент просит перезвонить", "expectedUpdatedAt": by_owner.json()["callback"]["updatedAt"],
        })
        assert done.status_code == 200, done.text

    # Отозванный сотрудник компании не исполнитель.
    ctx.registry.remove_membership(ctx.owner, ctx.company, deputy_id)
    assert deputy_id not in {row["user_id"] for row in _assignees(ctx, offer["id"]).json()["assignees"]}
    revoked = _schedule(ctx, offer["id"], _iso(timedelta(days=7)), headers=ctx.admin, key="callback-key-0009",
                        assigneeId=deputy_id)
    assert (revoked.status_code, revoked.json()["detail"]) == (422, not_visible)
    assert _notification_rows(ctx) == 0


@COMPANIES
def test_first_send_time_equals_mark_time(auth_api, monkeypatch, legacy):
    from stock_sync_web import offer_actions

    ctx = _ctx(auth_api, monkeypatch, legacy)
    offer = _plain_offer(ctx)
    # Отдельные часы модуля не должны давать первой отправке своё время: оно берётся из отметки.
    monkeypatch.setattr(offer_actions, "utc_now", lambda: "2000-01-01T00:00:00")
    first = _mark_sent(ctx, offer["id"])
    assert first["firstSentAt"] == first["sentAt"] != "2000-01-01T00:00:00"


# --- закрытие и сценарий A+B -------------------------------------------------------------------

def _queue(ctx, headers=None, **params):
    response = ctx.api.get("/api/crm/action-queue", headers=headers or ctx.creator, params=params)
    assert response.status_code == 200, response.text
    return response.json()


def _buckets(queue):
    return {item["key"]: item["bucket"] for item in queue["items"]}


@COMPANIES
def test_closing_offer_a_keeps_draft_b_and_its_callback(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    offer_a, offer_b = _plain_offer(ctx), _plain_offer(ctx)
    _mark_sent(ctx, offer_a["id"])
    callback_a = _schedule(ctx, offer_a["id"], _iso(timedelta(days=3))).json()["callback"]
    callback_b = _schedule(ctx, offer_b["id"], _iso(timedelta(days=4)), key="callback-b-0001").json()["callback"]
    keys = {"a": f"offer:{offer_a['id']}", "b": f"offer:{offer_b['id']}"}
    queue = _buckets(_queue(ctx))
    assert (queue[keys["a"]], queue[keys["b"]]) == ("contact_due", "offer_not_sent")

    done = ctx.api.post(f"/api/commercial-offers/{offer_a['id']}/callback/complete", headers=ctx.creator, json={
        "result": "Клиент думает", "expectedUpdatedAt": callback_a["updatedAt"],
    })
    assert done.status_code == 200, done.text
    assert _offer(ctx, offer_b["id"])["callback"] == callback_b
    assert _buckets(_queue(ctx))[keys["a"]] == "contact_due"
    renewed = _schedule(ctx, offer_a["id"], _iso(timedelta(days=5)), key="callback-a-0002").json()["callback"]
    assert renewed["id"] != callback_a["id"]

    close_path = f"/api/commercial-offers/{offer_a['id']}/close"
    assert ctx.api.post(close_path, headers=ctx.creator, json={"reason": "cheap"}).status_code == 422
    assert ctx.api.post(close_path, headers=ctx.creator, json={"reason": "price", "note": "x" * 501}).status_code == 422
    assert ctx.api.post(close_path, headers=ctx.colleague, json={"reason": "price"}).status_code in {403, 404}
    assert ctx.api.post(close_path, headers=ctx.observer, json={"reason": "price"}).status_code == 403
    closed = ctx.api.post(close_path, headers=ctx.creator, json={"reason": "price", "note": "Дорого"})
    assert closed.status_code == 200, closed.text
    offer = closed.json()["offer"]
    assert (offer["stage"], offer["closure"]["reason"], offer["closure"]["note"], offer["callback"]) == (
        "closed", "price", "Дорого", None,
    )
    assert offer["closure"]["closedByName"] == "creator" and offer["closure"]["closedAt"]
    statuses = {row["id"]: row["status"] for row in _reminders(ctx)}
    assert (statuses[renewed["id"]], statuses[callback_b["id"]]) == ("cancelled", "active")
    assert _offer(ctx, offer_b["id"])["callback"] == callback_b
    same = ctx.api.post(close_path, headers=ctx.creator, json={"reason": "price"})
    assert same.status_code == 200 and same.json()["offer"]["closure"] == offer["closure"]
    other = ctx.api.post(close_path, headers=ctx.creator, json={"reason": "deadline"})
    assert (other.status_code, other.json()["detail"]) == (409, "КП уже закрыто")
    blocked = _schedule(ctx, offer_a["id"], _iso(timedelta(days=1)), key="callback-a-0003")
    assert (blocked.status_code, blocked.json()["detail"]) == (409, "КП закрыто")
    queue = _buckets(_queue(ctx))
    assert keys["a"] not in queue and queue[keys["b"]] == "offer_not_sent"

    assert ctx.api.post(f"/api/commercial-offers/{offer_a['id']}/reopen", headers=ctx.colleague).status_code in {403, 404}
    reopened = ctx.api.post(f"/api/commercial-offers/{offer_a['id']}/reopen", headers=ctx.creator)
    assert reopened.status_code == 200, reopened.text
    assert (reopened.json()["offer"]["stage"], reopened.json()["offer"]["closure"]) == ("sent", None)
    assert _buckets(_queue(ctx))[keys["a"]] == "contact_due"
    observed = _offer(ctx, offer_a["id"], headers=ctx.observer)
    assert (observed["stage"], observed["canWrite"]) == ("sent", False)
    assert _notification_rows(ctx) == 0
