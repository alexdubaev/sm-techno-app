"""Воронка КП руководителя на фиксированном наборе (обе компании отдельно, синтетические данные)."""

from datetime import datetime, timedelta, timezone

from stock_sync_web import offer_payments
from tests.auth.test_offer_actions import _mark_sent, _schedule
from tests.auth.test_request_lines import COMPANIES, _answer, _create_request, _hand_off
from tests.auth.test_request_offers import _ctx, _offer_body, _post_offer

PERIOD = {"start": "2026-11-02", "end": "2026-11-08"}
METRICS = ("supply_response", "answer_to_send", "sent_chains", "accepted", "paid_conversion", "no_next_step",
           "loss_reasons", "no_contact_share")


def _future(days):
    return (datetime.now(timezone.utc) + timedelta(days=days)).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _offer(ctx, qty, *, request_id=None, key=None, headers=None, manual=False):
    lines = [{"name": "Synthetic valve", "article": "SYN-100", "qty": qty, "priceVat": 100}]
    if manual:
        body = {"clientSource": "manual", "clientName": "Walk-in buyer", "notes": "", "lines": lines}
    else:
        body = _offer_body(ctx, request_id, key or "funnel-offer-0000", lines=lines)
        if request_id is None:
            del body["requestId"], body["operationKey"]
    response = _post_offer(ctx, body, headers)
    assert response.status_code == 200, response.text
    return response.json()["offer"]


def _request(ctx, key, handed_off_at, answered_at=None):
    request = _create_request(ctx, key=f"funnel-request-{key}")
    _hand_off(ctx, request["id"])
    if answered_at:
        assert _answer(ctx, request["id"], f"funnel-answer-{key}", body="Есть в наличии").status_code == 200
    with ctx.db.transaction() as conn:
        conn.execute("UPDATE request_supply SET sent_at = ? WHERE request_id = ?", (handed_off_at, request["id"]))
        conn.execute("UPDATE request_messages SET created_at = ? WHERE request_id = ? AND kind = 'answer'",
                     (answered_at, request["id"]))
    return request


def _sent(ctx, offer, at, source="mark", headers=None):
    _mark_sent(ctx, offer["id"], headers)
    with ctx.db.transaction() as conn:
        conn.execute("UPDATE commercial_offers SET first_sent_at = ?, sent_at = ?, first_sent_source = ? WHERE id = ?",
                     (at, at, source, offer["id"]))


def _close(ctx, offer, reason, at):
    closed = ctx.api.post(f"/api/commercial-offers/{offer['id']}/close", headers=ctx.creator, json={"reason": reason})
    assert closed.status_code == 200, closed.text
    with ctx.db.transaction() as conn:
        conn.execute("UPDATE commercial_offer_closures SET closed_at = ? WHERE offer_id = ?", (at, offer["id"]))


def _dataset(ctx):
    """R1: ответ за 2 ч, КП O1a (legacy, закрыто «price») и O1b (перезвон); R2: ответ за 6 ч, черновик;
    R3: без ответа; R4: передана до периода. P1 — без заявки, legacy, закрыто «deadline»; P2 — черновик;
    P3 — отправлено до периода, без шага; P4 — admin, ручной клиент, согласие."""
    r1 = _request(ctx, "r1", "2026-11-02T07:00:00", "2026-11-02T09:00:00")
    r2 = _request(ctx, "r2", "2026-11-03T07:00:00", "2026-11-03T13:00:00")
    _request(ctx, "r3", "2026-11-04T07:00:00")
    _request(ctx, "r4", "2026-10-20T07:00:00", "2026-10-20T08:00:00")
    o1a = _offer(ctx, 3, request_id=r1["id"], key="funnel-offer-o1a")
    o1b = _offer(ctx, 4, request_id=r1["id"], key="funnel-offer-o1b")
    _offer(ctx, 5, request_id=r2["id"], key="funnel-offer-o2")
    p1, _p2, p3 = _offer(ctx, 2), _offer(ctx, 6), _offer(ctx, 7)
    p4 = _offer(ctx, 8, headers=ctx.admin, manual=True)
    _sent(ctx, o1a, "2026-11-02T13:00:00", source="legacy")
    _sent(ctx, o1b, "2026-11-03T09:00:00")
    _sent(ctx, p1, "2026-11-05T10:00:00", source="legacy")
    _sent(ctx, p3, "2026-10-01T10:00:00")
    _sent(ctx, p4, "2026-11-07T10:00:00", headers=ctx.admin)
    assert _schedule(ctx, o1b["id"], _future(2)).status_code == 200
    _close(ctx, o1a, "price", "2026-11-04T10:00:00")
    _close(ctx, p1, "deadline", "2026-11-06T10:00:00")
    line = ctx.api.get(f"/api/commercial-offers/{p4['id']}", headers=ctx.admin).json()["lines"][0]
    accepted = ctx.api.post(f"/api/commercial-offers/{p4['id']}/acceptance", headers=ctx.admin, json={
        "operationKey": "funnel-accept-p4", "lines": [{"lineId": line["id"], "qty": 8}],
    })
    assert accepted.status_code == 200, accepted.text
    return {"r1": r1, "o1a": o1a, "o1b": o1b, "p1": p1, "p3": p3, "p4": p4}


def _funnel(ctx, headers=None, **params):
    response = ctx.api.get("/api/crm/offer-funnel", headers=headers or ctx.admin, params={**PERIOD, **params})
    assert response.status_code == 200, response.text
    return response.json()


@COMPANIES
def test_funnel_metrics_on_fixed_dataset_match_their_lists(auth_api, monkeypatch, legacy):
    monkeypatch.setattr(offer_payments, "_SOURCES", {})
    ctx = _ctx(auth_api, monkeypatch, legacy)
    data = _dataset(ctx)
    funnel = _funnel(ctx)
    assert (funnel["start"], funnel["end"], funnel["company_name"]) == (
        "2026-11-02", "2026-11-08", "СМ ТЕХНО" if legacy else "SIRNICE",
    )
    metrics = {metric["id"]: metric for metric in funnel["metrics"]}
    assert tuple(metrics) == METRICS
    view = {
        key: (metric["value"], metric["count"], metric["denominator"], metric["sum"], metric["state"])
        for key, metric in metrics.items()
    }
    assert view == {
        "supply_response": (4.0, 2, 3, None, "ok"),
        "answer_to_send": (24.0, 1, 2, None, "ok"),
        "sent_chains": (3, 3, None, 400.0 + 200.0 + 800.0, "ok"),
        "accepted": (1, 1, 3, 800.0, "ok"),
        "paid_conversion": (None, 0, 3, None, "unverified"),
        "no_next_step": (1, 1, None, 700.0, "ok"),
        "loss_reasons": (2, 2, None, 300.0 + 200.0, "ok"),
        "no_contact_share": (66.67, 2, 3, None, "ok"),
    }
    assert (metrics["supply_response"]["median_hours"], metrics["supply_response"]["avg_hours"]) == (4.0, 4.0)
    assert metrics["loss_reasons"]["breakdown"] == [
        {"key": "price", "label": "Цена", "count": 1, "sum": 300.0},
        {"key": "deadline", "label": "Срок", "count": 1, "sum": 200.0},
    ]
    assert all(metric["label"] and metric["period_basis"] and metric["source"] for metric in metrics.values())
    coverage = funnel["coverage"]
    assert (coverage["sent_offers"], coverage["legacy_first_sent"]) == (5, 2)
    assert coverage["requests_since"] and coverage["request_offer_links_since"] and coverage["note"]

    for key, metric in metrics.items():
        listed = _funnel(ctx, metric=key, items=1)["items"]
        assert len(listed) == metric["count"], key
    sent = _funnel(ctx, metric="sent_chains", items=1)["items"]
    assert sorted((item["kind"], item["offer_id"], item["amount"]) for item in sent) == sorted([
        ("chain", data["o1b"]["id"], 400.0), ("chain", data["p1"]["id"], 200.0), ("chain", data["p4"]["id"], 800.0),
    ])
    r1_chain, = [item for item in sent if item["request_id"] == data["r1"]["id"]]
    assert (r1_chain["request_number"], r1_chain["at"], r1_chain["client_name"]) == (
        data["r1"]["request_number"], "2026-11-02T13:00:00", "Synthetic buyer",
    )
    answer, = _funnel(ctx, metric="answer_to_send", items=1)["items"]
    assert (answer["request_id"], answer["value_hours"], answer["responsible_name"]) == (data["r1"]["id"], 24.0, "creator")
    idle, = _funnel(ctx, metric="no_next_step", items=1)["items"]
    assert idle["offer_id"] == data["p3"]["id"]
    price, = _funnel(ctx, metric="loss_reasons", items=1, reason="price")["items"]
    assert price["offer_id"] == data["o1a"]["id"]

    own = {metric["id"]: metric["count"] for metric in _funnel(ctx, responsible_id=ctx.user_ids["creator"])["metrics"]}
    assert (own["sent_chains"], own["no_contact_share"], own["no_next_step"], own["supply_response"]) == (2, 1, 1, 2)
    assert _funnel(ctx, start="2026-12-01", end="2026-12-07")["metrics"][2]["count"] == 0


@COMPANIES
def test_funnel_access_period_and_company_isolation(auth_api, monkeypatch, legacy):
    monkeypatch.setattr(offer_payments, "_SOURCES", {})
    ctx = _ctx(auth_api, monkeypatch, legacy)
    _dataset(ctx)
    path = "/api/crm/offer-funnel"
    assert ctx.api.get(path, headers=ctx.creator, params=PERIOD).status_code == 403
    assert ctx.api.get(path, headers=ctx.supplier, params=PERIOD).status_code == 403
    assert _funnel(ctx, ctx.observer)["metrics"][2]["count"] == 3
    for params in (
        {"start": "2026-11-01", "end": "2026-02-01"}, {"start": "2026-01-01", "end": "2026-04-03"},
        {"start": "02.11.2026", "end": "2026-11-08"}, {**PERIOD, "items": 1}, {**PERIOD, "metric": "x", "items": 1},
    ):
        assert ctx.api.get(path, headers=ctx.admin, params=params).status_code == 422, params
    # 92 дня включительно — предел.
    assert ctx.api.get(path, headers=ctx.admin, params={"start": "2026-01-01", "end": "2026-04-02"}).status_code == 200

    # Источник оплат компании меняет только её конверсию.
    class Paid:
        name = "Заглушка банка"

        def status(self, conn, offer_id, acceptance):
            return {"state": "reconciled" if acceptance else "expected"}

    offer_payments.register_payment_source(ctx.company, Paid())
    paid = _funnel(ctx)["metrics"][4]
    assert (paid["value"], paid["count"], paid["denominator"], paid["state"]) == (33.33, 1, 3, "ok")

    other = auth_api.api.LEGACY_COMPANY_ID if not legacy else ctx.registry.create_company(
        ctx.owner, name="Other company", operation_key="funnel-other-company",
    )["id"]
    foreign = ctx.api.get(path, headers={**ctx.admin_base, "X-Company-Id": other}, params=PERIOD)
    assert foreign.status_code == 200, foreign.text
    assert all(metric["count"] == 0 for metric in foreign.json()["metrics"])
    assert foreign.json()["metrics"][4]["state"] == "unverified"
