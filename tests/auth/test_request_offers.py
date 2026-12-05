"""КП из заявки: связь заявка ↔ КП, идемпотентность, история (обе компании, синтетические данные)."""

import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from tests.auth.test_request_lines import COMPANIES, _create_request, _hand_off, _setup, _stock_snapshot

PRICE_MISSING = "Укажите клиентскую цену в каждой строке"
OTHER_BODY = "Эта отправка уже сохранила другое КП."


def _ctx(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    if not legacy:
        ctx.db.save_settings({"local_seller_requisites": json.dumps(
            {"document_name": "ООО Синтетический продавец", "inn": "1000000001"},
        )})
    return ctx


def _offer_body(ctx, request_id, key="offer-key-0001", *, client_id=None, lines=None, **extra):
    return {
        "clientSource": "local",
        "clientId": ctx.client_id if client_id is None else client_id,
        "requestId": request_id,
        "operationKey": key,
        "notes": "",
        "lines": lines if lines is not None else [
            {"name": "Synthetic valve", "article": "SYN-100", "qty": 2, "priceVat": 150, "deliveryTime": "2 дня"},
        ],
        **extra,
    }


def _post_offer(ctx, body, headers=None):
    return ctx.api.post("/api/commercial-offers/from-draft", headers=headers or ctx.creator, json=body)


def _count(ctx, table):
    with ctx.db.transaction() as conn:
        return conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]


def _events(ctx, request_id):
    return [(event["kind"], event["body"]) for event in ctx.api.get(
        f"/api/requests/{request_id}", headers=ctx.creator,
    ).json()["events"]]


@COMPANIES
def test_offer_from_request_is_linked_both_ways_idempotent_and_recorded(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    request = _create_request(ctx)
    request_id = request["id"]
    assert request["request_number"].startswith("CMT-" if legacy else "SRN-")
    with ctx.db.transaction() as conn:
        # Название в программе не должно попасть в КП: клиент печатается документным наименованием.
        conn.execute("UPDATE crm_clients SET name = 'Program alias' WHERE id = ?", (ctx.client_id,))
    stock_before = _stock_snapshot(ctx.db)
    body = _offer_body(ctx, request_id)
    barrier = Barrier(2, timeout=10)

    def submit(_):
        barrier.wait()
        return _post_offer(ctx, body)

    with ThreadPoolExecutor(2) as pool:
        outcomes = list(pool.map(submit, range(2)))
    assert [outcome.status_code for outcome in outcomes] == [200, 200], [outcome.text for outcome in outcomes]
    offer = outcomes[0].json()["offer"]
    assert outcomes[1].json() == outcomes[0].json()
    assert offer["number"].startswith("КП-")
    assert offer["status"] == "Создано"
    assert offer["clientName"] == "Synthetic buyer"
    assert (offer["requestId"], offer["requestNumber"]) == (request_id, request["request_number"])
    assert _count(ctx, "commercial_offers") == _count(ctx, "request_offers") == 1

    replay = _post_offer(ctx, body)
    assert replay.status_code == 200 and replay.json() == outcomes[0].json()
    changed = _post_offer(ctx, _offer_body(ctx, request_id, lines=[
        {"name": "Synthetic valve", "article": "SYN-100", "qty": 3, "priceVat": 150},
    ]))
    assert changed.status_code == 409 and changed.json()["detail"] == OTHER_BODY
    assert _count(ctx, "commercial_offers") == 1

    journal = ctx.api.get("/api/commercial-offers", headers=ctx.creator).json()["items"]
    assert [(row["id"], row["requestId"], row["requestNumber"]) for row in journal] == [
        (offer["id"], request_id, request["request_number"]),
    ]
    detail = ctx.api.get(f"/api/commercial-offers/{offer['id']}", headers=ctx.creator).json()["offer"]
    assert (detail["requestId"], detail["requestNumber"]) == (request_id, request["request_number"])
    assert _events(ctx, request_id)[-1] == ("offer_created", f"Создано КП {offer['number']}")

    latest = {"id": offer["id"], "number": offer["number"], "status": "Создано", "sent_at": None}
    record = ctx.api.get(f"/api/requests/{request_id}", headers=ctx.creator).json()["request"]
    assert (record["offer_count"], record["latest_offer"]) == (1, latest)
    listed, = ctx.api.get("/api/requests", headers=ctx.creator).json()["requests"]
    assert (listed["offer_count"], listed["latest_offer"]) == (1, latest)

    offers_path = f"/api/requests/{request_id}/offers"
    own = ctx.api.get(offers_path, headers=ctx.creator)
    assert own.status_code == 200, own.text
    created_at = own.json()["offers"][0]["created_at"]
    assert own.json() == {
        "offers": [{
            "id": offer["id"], "number": offer["number"], "status": "Создано", "sent_at": None,
            "total_amount": 300.0, "line_count": 1, "created_at": created_at,
            "created_by_name": "creator", "can_open": True,
        }],
        "can_create": True, "create_blocker": None,
    }
    observed = ctx.api.get(offers_path, headers=ctx.observer)
    assert observed.status_code == 200, observed.text
    assert observed.json()["offers"][0]["can_open"] is True
    assert (observed.json()["can_create"], observed.json()["create_blocker"]) == (False, "read_only")
    colleague = ctx.api.get(offers_path, headers=ctx.colleague).json()
    assert colleague["offers"][0]["can_open"] is False
    assert (colleague["can_create"], colleague["create_blocker"]) == (False, "read_only")

    _hand_off(ctx, request_id)
    assert ctx.api.get(offers_path, headers=ctx.supplier).status_code == 403
    queue = ctx.api.get("/api/supply", headers=ctx.supplier).json()["requests"]
    assert [row["id"] for row in queue] == [request_id]
    assert all(row.get("latest_offer") is None and not row.get("offer_count") for row in queue)

    sent = ctx.api.post(f"/api/commercial-offers/{offer['id']}/mark-sent", headers=ctx.creator, json={"sentTo": "Buyer"})
    assert sent.status_code == 200, sent.text
    assert _events(ctx, request_id)[-1] == ("offer_sent", f"КП {offer['number']} отмечено отправленным")
    record = ctx.api.get(f"/api/requests/{request_id}", headers=ctx.creator).json()["request"]
    assert record["latest_offer"]["status"] == "Отправлено" and record["latest_offer"]["sent_at"]
    assert _stock_snapshot(ctx.db) == stock_before

    assert ctx.api.delete(f"/api/commercial-offers/{offer['id']}", headers=ctx.admin).status_code == 200
    reopened = ctx.api.get(f"/api/requests/{request_id}", headers=ctx.creator)
    assert reopened.status_code == 200, reopened.text
    assert (reopened.json()["request"]["offer_count"], reopened.json()["request"]["latest_offer"]) == (0, None)
    assert ctx.api.get(offers_path, headers=ctx.creator).json()["offers"] == []
    assert _count(ctx, "request_offers") == _count(ctx, "commercial_offer_operations") == 0
    assert ("offer_created", f"Создано КП {offer['number']}") in _events(ctx, request_id)


@COMPANIES
def test_offer_from_request_checks_request_client_rights_and_prices(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    request_id = _create_request(ctx)["id"]

    without_client = ctx.api.post("/api/requests", headers=ctx.creator, json={
        "operation_key": "request-without-client", "contact_name": "Contact only",
    }).json()["request"]["id"]
    response = _post_offer(ctx, _offer_body(ctx, without_client, "offer-no-client"))
    assert (response.status_code, response.json()["detail"]) == (409, "Привяжите клиента к заявке.")
    blocked = ctx.api.get(f"/api/requests/{without_client}/offers", headers=ctx.creator).json()
    assert (blocked["can_create"], blocked["create_blocker"]) == (False, "no_client")

    if legacy:
        other = ctx.api.post("/api/crm/clients", headers=ctx.creator, json={"documentName": "Other buyer"})
        assert other.status_code == 201, other.text
        other_client = other.json()["client"]["id"]
    else:
        other_client = ctx.db.create_crm_client_card({"document_name": "Other buyer"})["id"]
    response = _post_offer(ctx, _offer_body(ctx, request_id, "offer-other-client", client_id=other_client))
    assert (response.status_code, response.json()["detail"]) == (409, "Клиент КП должен совпадать с клиентом заявки.")
    manual = _offer_body(ctx, request_id, "offer-manual-client", clientSource="manual", clientName="Synthetic buyer")
    assert _post_offer(ctx, manual).status_code == 409

    response = _post_offer(ctx, _offer_body(ctx, request_id, "offer-colleague"), headers=ctx.colleague)
    assert response.status_code == 403, response.text
    assert _post_offer(ctx, _offer_body(ctx, 999999, "offer-missing")).status_code == 404

    unpriced = _offer_body(ctx, request_id, "offer-unpriced", lines=[
        {"name": "Synthetic valve", "article": "SYN-100", "qty": 2, "priceVat": 150},
        {"name": "Synthetic pump", "article": "SYN-200", "qty": 1, "priceVat": None},
    ])
    response = _post_offer(ctx, unpriced)
    assert (response.status_code, response.json()["detail"]) == (422, PRICE_MISSING)
    keyless = _offer_body(ctx, request_id)
    del keyless["operationKey"]
    assert _post_offer(ctx, keyless).status_code == 422
    assert _post_offer(ctx, _offer_body(ctx, request_id, "bad key")).status_code == 422

    archived = ctx.api.post(f"/api/requests/{request_id}/archive", headers=ctx.creator, json={"reason": "Done"})
    assert archived.status_code == 200, archived.text
    response = _post_offer(ctx, _offer_body(ctx, request_id, "offer-archived"))
    assert (response.status_code, response.json()["detail"]) == (409, "Заявка в архиве.")
    blocked = ctx.api.get(f"/api/requests/{request_id}/offers", headers=ctx.creator).json()
    assert (blocked["can_create"], blocked["create_blocker"]) == (False, "archived")
    assert _count(ctx, "commercial_offers") == _count(ctx, "commercial_offer_operations") == 0


@COMPANIES
def test_offer_from_request_attaches_to_request_deal_without_offer(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    request_id = _create_request(ctx)["id"]
    deal = ctx.api.post(f"/api/requests/{request_id}/deal", headers=ctx.creator)
    assert deal.status_code == 200, deal.text
    deal_id = deal.json()["deal"]["id"]

    def deal_state():
        with ctx.db.transaction() as conn:
            offer_id = conn.execute("SELECT offer_id FROM crm_deals WHERE id = ?", (deal_id,)).fetchone()[0]
            activity = conn.execute("SELECT COUNT(*) FROM crm_deal_activity WHERE deal_id = ?", (deal_id,)).fetchone()[0]
        return offer_id, activity

    _, activity_before = deal_state()
    first = _post_offer(ctx, _offer_body(ctx, request_id, "offer-deal-first"))
    assert first.status_code == 200, first.text
    first_id = first.json()["offer"]["id"]
    assert deal_state() == (first_id, activity_before + 1)

    second = _post_offer(ctx, _offer_body(ctx, request_id, "offer-deal-second"))
    assert second.status_code == 200, second.text
    assert second.json()["offer"]["id"] != first_id
    assert deal_state() == (first_id, activity_before + 1)
    offers = ctx.api.get(f"/api/requests/{request_id}/offers", headers=ctx.creator).json()["offers"]
    assert [row["id"] for row in offers] == [second.json()["offer"]["id"], first_id]
    record = ctx.api.get(f"/api/requests/{request_id}", headers=ctx.creator).json()["request"]
    assert (record["offer_count"], record["latest_offer"]["id"]) == (2, second.json()["offer"]["id"])
