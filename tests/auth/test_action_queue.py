"""Очередь «Требует действия»: группы, порядок, счётчики и видимость (обе компании, синтетические данные)."""

from datetime import datetime, timedelta, timezone

import pytest

from stock_sync_web.action_queue import ActionQueue
from tests.auth.test_offer_actions import (
    _buckets, _iso, _mark_sent, _notification_rows, _plain_offer, _queue, _request_offer, _schedule,
)
from tests.auth.test_request_lines import COMPANIES, _answer, _create_request, _hand_off, _stock_snapshot
from tests.auth.test_request_offers import _ctx

ACCEPTED_AT = "2026-12-05T15:00:00"


def _accept(ctx, offer_id, status="active", key="accept-key-0001"):
    """Сохранённое согласие (API согласия — отдельный таск; очередь только читает строку)."""
    with ctx.db.transaction() as conn:
        conn.execute(
            """INSERT INTO commercial_offer_acceptances(offer_id, status, actor_user_id, actor_name, operation_key,
                   payload_hash, accepted_at) VALUES (?, ?, ?, 'creator', ?, 'hash', ?)""",
            (offer_id, status, ctx.user_ids["creator"], key, ACCEPTED_AT),
        )


def _answered_request(ctx, key):
    request = _create_request(ctx, key=key)
    _hand_off(ctx, request["id"])
    answered = _answer(ctx, request["id"], f"answer-{key}", body="Цена 100, срок 2 дня")
    assert answered.status_code == 200, answered.text
    return request


@COMPANIES
def test_queue_groups_orders_and_counts_by_offer_stage(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    with ctx.db.transaction() as conn:
        # Название в программе не попадает в очередь: клиент — документное наименование.
        conn.execute("UPDATE crm_clients SET name = 'Program alias' WHERE id = ?", (ctx.client_id,))
    stock_before = _stock_snapshot(ctx.db)
    answered = _answered_request(ctx, "queue-answer-01")
    with_offer = _answered_request(ctx, "queue-answer-02")
    archived = _answered_request(ctx, "queue-answer-03")
    assert ctx.api.post(f"/api/requests/{archived['id']}/archive", headers=ctx.creator,
                        json={"reason": "Done"}).status_code == 200
    from tests.auth.test_request_offers import _offer_body, _post_offer
    linked = _post_offer(ctx, _offer_body(ctx, with_offer["id"], "queue-linked-01")).json()["offer"]
    draft = _plain_offer(ctx)
    no_date, overdue, future, closed, accepted, revoked = (_plain_offer(ctx) for _ in range(6))
    for offer in (no_date, overdue, future, closed, accepted, revoked):
        _mark_sent(ctx, offer["id"])
    _schedule(ctx, overdue["id"], _iso(timedelta(hours=-2)))
    _schedule(ctx, future["id"], _iso(timedelta(days=3)), key="callback-future-01")
    assert ctx.api.post(f"/api/commercial-offers/{closed['id']}/close", headers=ctx.creator,
                        json={"reason": "no_answer"}).status_code == 200
    _accept(ctx, accepted["id"])
    _accept(ctx, revoked["id"], status="revoked", key="accept-key-0002")
    notices_before = _notification_rows(ctx)  # уведомления снабжения выше — прежние, очередь новых не пишет

    queue = _queue(ctx)
    items = {item["key"]: item for item in queue["items"]}
    assert _buckets(queue) == {
        f"request:{answered['id']}": "answer_no_offer",
        f"offer:{linked['id']}": "offer_not_sent",
        f"offer:{draft['id']}": "offer_not_sent",
        f"offer:{overdue['id']}": "contact_due",
        f"offer:{no_date['id']}": "contact_due",
        f"offer:{revoked['id']}": "contact_due",
        f"offer:{future['id']}": "contact_due",
        f"offer:{accepted['id']}": "accepted_no_invoice",
    }
    contact_due = [item["key"] for item in queue["items"] if item["bucket"] == "contact_due"]
    # Просроченные → без даты (по давности отправки) → будущие.
    assert contact_due == [f"offer:{overdue['id']}", f"offer:{no_date['id']}", f"offer:{revoked['id']}",
                           f"offer:{future['id']}"]
    assert queue["counts"] == {
        "answer_no_offer": 1, "offer_not_sent": 2, "contact_due": 4, "accepted_no_invoice": 1,
        "contact_due_urgent": 3,
    }
    assert queue["stuck_count"] == 1  # просрочен только перезвон с истёкшим сроком

    request_item = items[f"request:{answered['id']}"]
    assert request_item["request"] == {"id": answered["id"], "number": answered["request_number"]}
    assert request_item["client"] == {"id": ctx.client_id, "name": "Synthetic buyer", "source": "local"}
    assert (request_item["primary_action"], request_item["urgent"], request_item["can_write"]) == ("create_offer", True, True)
    assert request_item["responsible"] == {"user_id": ctx.user_ids["creator"], "name": "creator"}
    answer_at = [event for event in ctx.api.get(f"/api/requests/{answered['id']}/messages",
                                                headers=ctx.creator).json()["messages"] if event["kind"] == "answer"]
    assert request_item["since"] == answer_at[0]["created_at"]

    linked_item = items[f"offer:{linked['id']}"]
    assert linked_item["request"] == {"id": with_offer["id"], "number": with_offer["request_number"]}
    assert linked_item["offer"] == {"id": linked["id"], "number": linked["number"], "total_amount": 300.0,
                                    "stage": "draft", "first_sent_at": None}
    assert (linked_item["primary_action"], linked_item["since"]) == ("mark_sent", linked["createdAt"])
    no_date_item = items[f"offer:{no_date['id']}"]
    assert (no_date_item["due_at"], no_date_item["overdue"], no_date_item["urgent"], no_date_item["callback"]) == (
        None, False, True, None,
    )
    assert no_date_item["primary_action"] == "schedule_callback"
    assert no_date_item["since"] == no_date_item["offer"]["first_sent_at"]
    overdue_item, future_item = items[f"offer:{overdue['id']}"], items[f"offer:{future['id']}"]
    assert (overdue_item["overdue"], overdue_item["urgent"], overdue_item["primary_action"]) == (True, True, "callback")
    assert (future_item["overdue"], future_item["urgent"], future_item["primary_action"]) == (False, False, "callback")
    assert future_item["callback"]["dueAt"] == future_item["due_at"]
    accepted_item = items[f"offer:{accepted['id']}"]
    assert (accepted_item["primary_action"], accepted_item["since"], accepted_item["offer"]["stage"]) == (
        "check_invoice", ACCEPTED_AT, "accepted",
    )
    assert queue["can_filter_responsible"] is False

    stuck = _queue(ctx, only_stuck=1)
    assert set(_buckets(stuck)) == {f"offer:{overdue['id']}"}
    one = _queue(ctx, bucket="contact_due")
    assert {item["bucket"] for item in one["items"]} == {"contact_due"} and one["counts"] == queue["counts"]
    assert ctx.api.get("/api/crm/action-queue", headers=ctx.creator, params={"bucket": "other"}).status_code == 422
    assert _stock_snapshot(ctx.db) == stock_before
    assert _notification_rows(ctx) == notices_before


@COMPANIES
def test_queue_visibility_for_manager_admin_observer_and_supplier(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    answered = _answered_request(ctx, "queue-visibility-01")
    sent = _plain_offer(ctx)
    _mark_sent(ctx, sent["id"])
    draft = _plain_offer(ctx)
    own_keys = {f"request:{answered['id']}", f"offer:{sent['id']}", f"offer:{draft['id']}"}

    assert set(_buckets(_queue(ctx))) == own_keys
    # Коллега-менеджер не видит чужие записи и не фильтрует по ответственному.
    colleague = _queue(ctx, ctx.colleague, responsible_id=ctx.user_ids["creator"])
    assert (colleague["items"], colleague["responsibles"], colleague["can_filter_responsible"]) == ([], [], False)
    assert ctx.api.get("/api/crm/action-queue", headers=ctx.supplier).status_code == 403

    observed = _queue(ctx, ctx.observer)
    assert set(_buckets(observed)) == own_keys
    assert {item["can_write"] for item in observed["items"]} == {False}
    assert observed["can_filter_responsible"] is True

    # Admin назначает перезвон другому сотруднику, который видит КП: ответственный — исполнитель перезвона.
    assignee = ctx.owner["id"]
    assigned = _schedule(ctx, sent["id"], _iso(timedelta(days=2)), headers=ctx.admin, assigneeId=assignee)
    assert assigned.status_code == 200, assigned.text
    assignee_name = assigned.json()["callback"]["assigneeName"]
    admin = _queue(ctx, ctx.admin)
    assert set(_buckets(admin)) == own_keys
    assert {item["can_write"] for item in admin["items"]} == {True}
    assert admin["responsibles"] == sorted([
        {"user_id": assignee, "name": assignee_name},
        {"user_id": ctx.user_ids["creator"], "name": "creator"},
    ], key=lambda person: (person["name"].casefold(), person["user_id"]))
    filtered = _queue(ctx, ctx.admin, responsible_id=assignee)
    assert set(_buckets(filtered)) == {f"offer:{sent['id']}"}
    assert filtered["counts"]["contact_due"] == 1 and filtered["counts"]["offer_not_sent"] == 0
    # Менеджеру параметр ответственного не сужает и не расширяет выдачу.
    assert set(_buckets(_queue(ctx, responsible_id=assignee))) == own_keys

    # Другая компания изолирована: КП и заявки этой компании там не видны.
    other_company = ctx.registry.create_company(ctx.owner, name="Other synthetic", operation_key="queue-other-company")
    other = ctx.api.get("/api/crm/action-queue", headers={**ctx.admin_base, "X-Company-Id": other_company["id"]})
    assert other.status_code == 200, other.text
    assert other.json()["items"] == []


@COMPANIES
def test_contact_due_today_ends_at_moscow_midnight(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    now = datetime(2030, 1, 15, 9, 0, tzinfo=timezone.utc)  # 12:00 МСК
    offers = {name: _plain_offer(ctx) for name in ("overdue", "no_date", "today", "after_midnight")}
    for offer in offers.values():
        _mark_sent(ctx, offer["id"])
    with ctx.db.transaction() as conn:
        # Первая отправка «в тот же день», что и условное «сейчас» теста: иначе она вне горизонта 30 дней.
        conn.execute("UPDATE commercial_offers SET first_sent_at = '2030-01-14T09:00:00', sent_at = '2030-01-14T09:00:00'")
    due = {
        "overdue": "2030-01-15T08:00:00Z",
        "today": "2030-01-15T20:59:00Z",          # 23:59 МСК
        "after_midnight": "2030-01-15T21:30:00Z",  # 00:30 МСК следующего дня
    }
    for name, due_at in due.items():
        assert _schedule(ctx, offers[name]["id"], due_at, key=f"callback-{name}-x1").status_code == 200

    context = ctx.registry.resolve(ctx.owner, ctx.company)
    queue = ActionQueue(context).build(bucket="contact_due", now=now)
    order = [item["key"] for item in queue["items"]]
    assert order == [f"offer:{offers[name]['id']}" for name in ("overdue", "no_date", "today", "after_midnight")]
    urgent = {item["key"]: (item["overdue"], item["urgent"]) for item in queue["items"]}
    assert [urgent[f"offer:{offers[name]['id']}"] for name in ("overdue", "no_date", "today", "after_midnight")] == [
        (True, True), (False, True), (False, True), (False, False),
    ]
    assert queue["counts"]["contact_due_urgent"] == 3
    stuck = ActionQueue(context).build(only_stuck=True, now=now)
    assert {item["key"] for item in stuck["items"]} == {f"offer:{offers['overdue']['id']}"}


def _naive(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%S")


@COMPANIES
def test_queue_horizon_is_thirty_days_except_callback_and_acceptance(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    now = datetime.now(timezone.utc).replace(microsecond=0)
    inside, outside = timedelta(days=30) - timedelta(minutes=1), timedelta(days=30) + timedelta(minutes=1)

    old_request, edge_request, new_request = (_answered_request(ctx, f"horizon-answer-{n}") for n in "abc")
    names = ("draft_old", "draft_edge", "draft_new", "sent_old", "sent_edge_out", "sent_edge_in", "sent_new",
             "sent_old_callback", "accepted_old", "draft_old_callback")
    offers = {name: _plain_offer(ctx) for name in names}
    for name, offer in offers.items():
        if name.startswith(("sent", "accepted")):
            _mark_sent(ctx, offer["id"])
    assert _schedule(ctx, offers["sent_old_callback"]["id"], _iso(timedelta(days=2)), key="horizon-callback-1").status_code == 200
    _accept(ctx, offers["accepted_old"]["id"])
    # Черновик с активным перезвоном виден при любой давности, как и любое КП с перезвоном.
    assert _schedule(ctx, offers["draft_old_callback"]["id"], _iso(timedelta(days=2)),
                     key="horizon-callback-2").status_code == 200

    age = {"draft_old": outside * 2, "draft_edge": inside, "draft_new": timedelta(days=1), "sent_old": outside * 2,
           "sent_edge_out": outside, "sent_edge_in": inside, "sent_new": timedelta(days=1),
           "sent_old_callback": outside * 3, "accepted_old": outside * 3, "draft_old_callback": outside * 3}
    with ctx.db.transaction() as conn:
        for name, delta in age.items():
            stamp = _naive(now - delta)
            if name.startswith("draft"):
                conn.execute("UPDATE commercial_offers SET created_at = ? WHERE id = ?", (stamp, offers[name]["id"]))
            else:
                conn.execute("UPDATE commercial_offers SET first_sent_at = ?, sent_at = ? WHERE id = ?",
                             (stamp, stamp, offers[name]["id"]))
        conn.execute("UPDATE commercial_offers SET created_at = ? WHERE id = ?",
                     (_naive(now - outside * 3), offers["accepted_old"]["id"]))
        for request, delta in ((old_request, outside), (edge_request, outside), (new_request, timedelta(days=1))):
            stamp = _naive(now - delta)
            conn.execute("UPDATE request_messages SET created_at = ? WHERE request_id = ? AND kind = 'answer'",
                         (stamp, request["id"]))
            conn.execute("UPDATE request_supply SET answered_at = ? WHERE request_id = ?", (stamp, request["id"]))
        # Граница: ответ ровно внутри горизонта виден, на минуту старше — нет.
        stamp = _naive(now - inside)
        conn.execute("UPDATE request_messages SET created_at = ? WHERE request_id = ? AND kind = 'answer'",
                     (stamp, edge_request["id"]))
        conn.execute("UPDATE request_supply SET answered_at = ? WHERE request_id = ?", (stamp, edge_request["id"]))

    context = ctx.registry.resolve(ctx.owner, ctx.company)
    queue = ActionQueue(context).build(now=now)
    keys = {item["key"] for item in queue["items"]}
    assert keys == {
        f"request:{edge_request['id']}", f"request:{new_request['id']}",
        f"offer:{offers['draft_edge']['id']}", f"offer:{offers['draft_new']['id']}",
        f"offer:{offers['sent_edge_in']['id']}", f"offer:{offers['sent_new']['id']}",
        f"offer:{offers['sent_old_callback']['id']}", f"offer:{offers['accepted_old']['id']}",
        f"offer:{offers['draft_old_callback']['id']}",
    }
    assert queue["counts"] == {"answer_no_offer": 2, "offer_not_sent": 3, "contact_due": 3, "accepted_no_invoice": 1,
                               "contact_due_urgent": 2}
    # Просроченных перезвонов нет: перезвон через 2 дня и отправки без срока не просрочены.
    assert queue["stuck_count"] == 0
    assert ActionQueue(context).build(only_stuck=True, now=now)["items"] == []


def _link_onec_offers(ctx, offer_ids):
    """КП из 1С: контрагент без `crm_client_id`, карточка связана с контрагентом. {offer_id: crm_client_id}."""
    linked = {}
    with ctx.db.transaction() as conn:
        for number, offer_id in enumerate(offer_ids, start=1):
            counterparty = conn.execute(
                "INSERT INTO counterparties(onec_key, name, updated_at) VALUES (?, ?, '2026-12-05T09:00:00')",
                (f"synthetic-cp-{number}", f"Synthetic counterparty {number}"),
            ).lastrowid
            client = conn.execute(
                "INSERT INTO crm_clients(name, linked_counterparty_id, created_at, updated_at) "
                "VALUES (?, ?, '2026-12-05T09:00:00', '2026-12-05T09:00:00')",
                (f"Synthetic linked {number}", counterparty),
            ).lastrowid
            conn.execute(
                "UPDATE commercial_offers SET client_source = 'onec', counterparty_id = ?, crm_client_id = NULL "
                "WHERE id = ?", (counterparty, offer_id),
            )
            linked[offer_id] = client
    return linked


@COMPANIES
def test_queue_resolves_onec_clients_in_one_batch_without_reading_completed_callbacks(
    auth_api, monkeypatch, legacy,
):
    if not legacy:
        pytest.skip("Клиенты из 1С есть только у СМ ТЕХНО")
    from stock_sync_web.assistant_repository import AssistantRepository
    from stock_sync_web.offer_actions import OfferActions

    ctx = _ctx(auth_api, monkeypatch, legacy)
    offers = [_plain_offer(ctx) for _ in range(3)]
    for offer in offers[1:]:
        _mark_sent(ctx, offer["id"])
    unlinked = _plain_offer(ctx)
    linked = _link_onec_offers(ctx, [offer["id"] for offer in offers])
    with ctx.db.transaction() as conn:  # КП из 1С без карточки CRM: клиент остаётся неизвестным
        conn.execute("UPDATE commercial_offers SET client_source = 'onec', counterparty_id = NULL, crm_client_id = NULL "
                     "WHERE id = ?", (unlinked["id"],))

    def forbidden(*_args, **_kwargs):
        raise AssertionError("очередь не должна читать КП поштучно или выполненные перезвоны")

    monkeypatch.setattr(AssistantRepository, "resolve_document_client_id", forbidden)
    monkeypatch.setattr(OfferActions, "last_completed_for", forbidden)
    queue = _queue(ctx)

    ids = {item["offer"]["id"]: item["client"]["id"] for item in queue["items"] if item["offer"]}
    assert ids == {**linked, unlinked["id"]: None}


@COMPANIES
def test_queue_only_overdue_filter_counts_expired_callbacks_and_nothing_else(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    _answered_request(ctx, "overdue-answer-01")
    draft, no_date, overdue, future = (_plain_offer(ctx) for _ in range(4))
    for offer in (no_date, overdue, future):
        _mark_sent(ctx, offer["id"])
    _schedule(ctx, overdue["id"], _iso(timedelta(hours=-2)))
    _schedule(ctx, future["id"], _iso(timedelta(days=3)), key="callback-future-02")

    queue = _queue(ctx)
    assert queue["stuck_count"] == 1
    only = _queue(ctx, only_stuck=1)
    assert set(_buckets(only)) == {f"offer:{overdue['id']}"}
    assert queue["stuck_count"] == len(only["items"])


@COMPANIES
def test_queue_loads_states_only_for_open_offers_inside_the_horizon(auth_api, monkeypatch, legacy):
    from stock_sync_web.offer_actions import OfferActions

    ctx = _ctx(auth_api, monkeypatch, legacy)
    fresh, closed, old_draft, old_sent, old_with_callback = (_plain_offer(ctx) for _ in range(5))
    for offer in (closed, old_sent, old_with_callback):
        _mark_sent(ctx, offer["id"])
    assert _schedule(ctx, old_with_callback["id"], _iso(timedelta(days=2)), key="prefilter-callback").status_code == 200
    assert ctx.api.post(f"/api/commercial-offers/{closed['id']}/close", headers=ctx.creator,
                        json={"reason": "price"}).status_code == 200
    stamp = _naive(datetime.now(timezone.utc) - timedelta(days=90))
    with ctx.db.transaction() as conn:
        conn.execute("UPDATE commercial_offers SET created_at = ? WHERE id = ?", (stamp, old_draft["id"]))
        for offer in (old_sent, old_with_callback):
            conn.execute("UPDATE commercial_offers SET first_sent_at = ?, sent_at = ? WHERE id = ?",
                         (stamp, stamp, offer["id"]))

    asked = []
    original = OfferActions.states

    def spy(self, conn, offer_ids, **kwargs):
        asked.extend(int(offer_id) for offer_id in offer_ids)
        return original(self, conn, offer_ids, **kwargs)

    monkeypatch.setattr(OfferActions, "states", spy)
    queue = _queue(ctx)

    assert set(asked) == {fresh["id"], old_with_callback["id"]}
    assert set(_buckets(queue)) == {f"offer:{fresh['id']}", f"offer:{old_with_callback['id']}"}


@COMPANIES
def test_queue_by_responsible_is_for_admin_and_observer_only_and_ignores_filters(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    _answered_request(ctx, "by-responsible-answer")
    silent, late, draft = (_plain_offer(ctx) for _ in range(3))
    for offer in (silent, late):
        _mark_sent(ctx, offer["id"])
    assert _schedule(ctx, late["id"], _iso(timedelta(hours=-3)), key="by-responsible-late").status_code == 200
    creator = {
        "user_id": ctx.user_ids["creator"], "name": "creator", "overdue_callbacks": 1, "sent_without_contact": 1,
        "answers_without_offer": 1, "offers_in_work": 3,
    }

    assert "by_responsible" not in _queue(ctx)
    for headers in (ctx.admin, ctx.observer):
        assert _queue(ctx, headers)["by_responsible"] == [creator]
    # Сводка считается по всей очереди: фильтры списка её не сужают.
    narrowed = _queue(ctx, ctx.admin, only_stuck=1, responsible_id=ctx.user_ids["creator"], bucket="contact_due")
    assert narrowed["by_responsible"] == [creator]
    assert draft["id"]
