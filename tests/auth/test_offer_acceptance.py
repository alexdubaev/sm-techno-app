"""Согласие клиента по КП, проверка перед счётом и статус оплаты (обе компании, синтетические данные)."""

from stock_sync_web import offer_payments
from tests.auth.test_offer_actions import _mark_sent, _notification_rows, _offer, _queue
from tests.auth.test_request_lines import (
    COMPANIES, NOW, _add, _answer, _create_request, _hand_off, _seed_catalog, _stock_snapshot,
)
from tests.auth.test_request_offers import _ctx, _offer_body, _post_offer

ONEC_CONTOUR = "1С (чтения оплат в приложении нет)"
BANK_CONTOUR = "Банковские выписки и номер счёта в сделке — сопоставление не настроено"
NOT_CONNECTED = "Источник оплат для компании не подключён — сверка не выполняется"


def _request_offer(ctx, lines, key="accept-offer-0001"):
    request = _create_request(ctx, key=f"request-{key}")
    response = _post_offer(ctx, _offer_body(ctx, request["id"], key, lines=lines))
    assert response.status_code == 200, response.text
    return request, response.json()["offer"]


def _lines(ctx, offer_id):
    response = ctx.api.get(f"/api/commercial-offers/{offer_id}", headers=ctx.creator)
    assert response.status_code == 200, response.text
    return response.json()["lines"]


def _accept(ctx, offer_id, lines, key="acceptance-0001", headers=None, note=""):
    return ctx.api.post(f"/api/commercial-offers/{offer_id}/acceptance", headers=headers or ctx.creator, json={
        "operationKey": key, "lines": lines, "note": note,
    })


def _offer_rows(ctx, offer_id):
    with ctx.db.transaction() as conn:
        offer = tuple(conn.execute("SELECT * FROM commercial_offers WHERE id = ?", (offer_id,)).fetchone())
        lines = [tuple(row) for row in conn.execute(
            "SELECT * FROM commercial_offer_lines WHERE offer_id = ? ORDER BY id", (offer_id,),
        )]
    return offer, lines


def _ledger(ctx):
    """Остатки, резервы и заказы: проверка перед счётом не должна их трогать."""
    snapshot = _stock_snapshot(ctx.db)
    with ctx.db.transaction() as conn:
        for table in ("orders", "order_lines"):
            snapshot[table] = [tuple(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY 1")]
    return snapshot


TEN_LINES = [
    {"name": "Synthetic valve", "article": "SYN-100", "qty": 10, "priceVat": 150, "deliveryTime": "2 дня"},
    {"name": "Synthetic pump", "article": "SYN-200", "qty": 3, "priceVat": 90},
]


@COMPANIES
def test_acceptance_records_selected_lines_once_without_changing_offer(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    request, offer = _request_offer(ctx, TEN_LINES)
    first, second = _lines(ctx, offer["id"])
    seven = [{"lineId": first["id"], "qty": 7}]

    draft = _accept(ctx, offer["id"], seven)
    assert (draft.status_code, draft.json()["detail"]) == (409, "Сначала отметьте отправку")
    _mark_sent(ctx, offer["id"])
    before = _offer_rows(ctx, offer["id"])
    payment_before = ctx.api.get(f"/api/commercial-offers/{offer['id']}/acceptance", headers=ctx.creator).json()["payment"]

    for body, detail in (
        ([], "Отметьте хотя бы одну строку"),
        ([{"lineId": first["id"], "qty": 11}], "Количество больше, чем в КП"),
        ([{"lineId": 999999, "qty": 1}], "Строка не из этого КП"),
    ):
        rejected = _accept(ctx, offer["id"], body)
        assert (rejected.status_code, rejected.json()["detail"]) == (422, detail)
    assert _accept(ctx, offer["id"], [{"lineId": first["id"], "qty": 0}]).status_code == 422
    assert _accept(ctx, offer["id"], seven, key="bad key").status_code == 422
    assert _accept(ctx, offer["id"], seven, headers=ctx.observer).status_code == 403
    assert _accept(ctx, offer["id"], seven, headers=ctx.supplier).status_code == 403
    assert _accept(ctx, offer["id"], seven, headers=ctx.colleague).status_code in {403, 404}

    created = _accept(ctx, offer["id"], seven, note="Берут 7 штук")
    assert created.status_code == 200, created.text
    acceptance = created.json()["acceptance"]
    assert (acceptance["lineCount"], acceptance["offerLineCount"], acceptance["note"], acceptance["actorName"]) == (
        1, 2, "Берут 7 штук", "creator",
    )
    assert acceptance["acceptedAt"] and acceptance["totalAccepted"] == 1050.0
    line, = acceptance["lines"]
    assert (line["offerLineId"], line["rowNo"], line["article"], line["name"], line["qtyOffered"], line["qtyAccepted"],
            line["priceVat"]) == (first["id"], 1, "SYN-100", "Synthetic valve", 10.0, 7.0, 150.0)
    # КП и его строки не изменились; оплата от согласия не меняется.
    assert _offer_rows(ctx, offer["id"]) == before
    assert created.json()["payment"] == payment_before
    assert created.json()["check"]["lines"][0]["offerLineId"] == first["id"]

    replay = _accept(ctx, offer["id"], seven, note="Берут 7 штук")
    assert replay.status_code == 200 and replay.json()["acceptance"]["id"] == acceptance["id"]
    other_body = _accept(ctx, offer["id"], [{"lineId": first["id"], "qty": 6}], note="Берут 7 штук")
    assert (other_body.status_code, other_body.json()["detail"]) == (409, "Эта отправка уже записала другое согласие.")
    second_key = _accept(ctx, offer["id"], [{"lineId": second["id"], "qty": 3}], key="acceptance-0002")
    assert (second_key.status_code, second_key.json()["detail"]) == (
        409, "Согласие уже записано — отмените его, чтобы записать новое",
    )

    detail = _offer(ctx, offer["id"])
    assert (detail["stage"], detail["acceptedAt"]) == ("accepted", acceptance["acceptedAt"])
    assert {item["key"]: item["bucket"] for item in _queue(ctx)["items"]}[f"offer:{offer['id']}"] == "accepted_no_invoice"
    events = ctx.api.get(f"/api/requests/{request['id']}", headers=ctx.creator).json()["events"]
    assert [(event["kind"], event["body"]) for event in events].count(("offer_accepted", offer["number"])) == 1

    path = f"/api/commercial-offers/{offer['id']}/acceptance"
    observed = ctx.api.get(path, headers=ctx.observer)
    assert observed.status_code == 200 and observed.json()["acceptance"]["id"] == acceptance["id"]
    assert ctx.api.get(path, headers=ctx.supplier).status_code == 403
    assert ctx.api.get(path, headers=ctx.colleague).status_code in {403, 404}

    revoke = f"{path}/revoke"
    assert ctx.api.post(revoke, headers=ctx.observer, json={"acceptanceId": acceptance["id"]}).status_code == 403
    assert ctx.api.post(revoke, headers=ctx.colleague, json={"acceptanceId": acceptance["id"]}).status_code in {403, 404}
    revoked = ctx.api.post(revoke, headers=ctx.creator, json={"acceptanceId": acceptance["id"]})
    assert revoked.status_code == 200, revoked.text
    assert (revoked.json()["acceptance"], revoked.json()["check"]) == (None, None)
    assert revoked.json()["payment"] == payment_before
    assert _offer(ctx, offer["id"])["stage"] == "sent"
    again = ctx.api.post(revoke, headers=ctx.creator, json={"acceptanceId": acceptance["id"]})
    assert again.status_code == 409, again.text
    renewed = _accept(ctx, offer["id"], [{"lineId": second["id"], "qty": 3}], key="acceptance-0002")
    assert renewed.status_code == 200, renewed.text
    assert renewed.json()["acceptance"]["id"] != acceptance["id"]
    assert ctx.api.get(path, headers=ctx.creator).json()["acceptance"]["id"] == renewed.json()["acceptance"]["id"]
    assert _offer_rows(ctx, offer["id"]) == before

    closed = ctx.api.post(f"/api/commercial-offers/{offer['id']}/close", headers=ctx.admin, json={"reason": "price"})
    assert closed.status_code == 200, closed.text
    assert _offer(ctx, offer["id"])["stage"] == "closed"
    after_close = ctx.api.post(revoke, headers=ctx.admin, json={"acceptanceId": renewed.json()["acceptance"]["id"]})
    assert after_close.status_code == 200, after_close.text
    late = _accept(ctx, offer["id"], seven, key="acceptance-0003")
    assert (late.status_code, late.json()["detail"]) == (409, "КП закрыто")
    assert _notification_rows(ctx) == 0


@COMPANIES
def test_invoice_check_compares_agreed_price_and_stock_without_writing(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    ids = _seed_catalog(ctx)
    request = _create_request(ctx, key="request-invoice-check")
    if legacy:
        with ctx.db.transaction() as conn:
            ids["Closed"] = conn.execute(
                "INSERT INTO warehouses(name, is_active, created_at, updated_at) VALUES ('Closed', 0, ?, ?) RETURNING id",
                (NOW, NOW),
            ).fetchone()[0]
            conn.execute(
                "INSERT INTO item_warehouse_balances(item_id, warehouse_id, quantity, price, updated_at) VALUES (?, ?, 5, 80, ?)",
                (ids["unpriced"], ids["Closed"], NOW),
            )
            # Резерв приложения (счёт в работе) на 2 шт. из 4 на складе Main.
            counterparty_id = conn.execute(
                "INSERT INTO counterparties(onec_key, name, updated_at) VALUES ('syn-cp', 'Synthetic cp', ?) RETURNING id",
                (NOW,),
            ).fetchone()[0]
            order_id = conn.execute(
                """INSERT INTO orders(local_number, counterparty_id, order_date, status, created_at, updated_at)
                   VALUES ('LOC-SYN-1', ?, '2026-12-05', 'reserved', ?, ?) RETURNING id""", (counterparty_id, NOW, NOW),
            ).fetchone()[0]
            conn.execute(
                "INSERT INTO order_reservations(order_id, item_id, warehouse_id, quantity, created_at) VALUES (?, ?, ?, 2, ?)",
                (order_id, ids["priced"], ids["Main"], NOW),
            )
        request_line = {"source": "stock", "item_id": ids["priced"], "warehouse_id": ids["Main"], "qty": 3,
                         "needs_supply": True}
        lines = [
            {"name": "Synthetic valve", "article": "SYN-100", "qty": 3, "priceVat": 150,
             "itemId": ids["priced"], "warehouseId": ids["Main"], "warehouseName": "Main"},
            {"name": "Synthetic valve", "article": "SYN-100", "qty": 1, "priceVat": 180,
             "itemId": ids["priced"], "warehouseId": ids["Hidden"], "warehouseName": "Hidden"},
            {"name": "Synthetic pump", "article": "SYN-200", "qty": 1, "priceVat": 80,
             "itemId": ids["unpriced"], "warehouseId": ids["Closed"], "warehouseName": "Closed"},
            {"name": "Custom bracket", "article": "BR-1", "qty": 2, "priceVat": 10},
        ]
    else:
        request_line = {"source": "catalog", "item_id": ids["priced"], "qty": 3, "needs_supply": True}
        lines = [
            {"name": "Synthetic valve", "article": "SYN-100", "qty": 3, "priceVat": 100, "itemId": ids["priced"]},
            {"name": "Custom bracket", "article": "BR-1", "qty": 2, "priceVat": 10},
        ]
    added = _add(ctx, request["id"], [request_line])
    assert added.status_code == 200, added.text
    _hand_off(ctx, request["id"])
    answered = _answer(ctx, request["id"], "answer-check", quotes=[{
        "line_id": added.json()["lines"][0]["id"], "purchase_price_vat": 90, "delivery_time": "5 дней", "note": "",
    }])
    assert answered.status_code == 200, answered.text
    offer = _post_offer(ctx, _offer_body(ctx, request["id"], "offer-check", lines=lines))
    assert offer.status_code == 200, offer.text
    offer = offer.json()["offer"]
    _mark_sent(ctx, offer["id"])
    offer_lines = _lines(ctx, offer["id"])
    accepted = _accept(ctx, offer["id"], [{"lineId": line["id"], "qty": line["qty"]} for line in offer_lines])
    assert accepted.status_code == 200, accepted.text

    before = _ledger(ctx)
    response = ctx.api.get(f"/api/commercial-offers/{offer['id']}/acceptance", headers=ctx.creator)
    assert response.status_code == 200, response.text
    check = response.json()["check"]
    assert check["generatedAt"]
    rows = {row["offerLineId"]: row for row in check["lines"]}
    assert list(rows) == [line["id"] for line in offer_lines]
    view = [
        (row["agreedPriceVat"], row["currentPriceVat"], row["warehouseQty"], row["appReservedQty"],
         row["totalStockQty"], row["confirmed"], row["supplyDeliveryTime"], sorted(row["flags"]))
        for row in rows.values()
    ]
    if legacy:
        assert view == [
            (150.0, 150.0, 4.0, 2.0, 13.0, "supply_answer", "5 дней", ["qty_short"]),
            (180.0, 200.0, 9.0, 0.0, 13.0, "supply_answer", "5 дней", ["price_changed"]),
            (80.0, None, None, None, 2.0, "needs_check", "", ["warehouse_missing"]),
            (10.0, None, None, None, None, "needs_check", "", ["no_data"]),
        ]
        first = rows[offer_lines[0]["id"]]
        assert (first["source"], first["sourceUpdatedAt"], first["warehouseName"]) == ("Импорт остатков", NOW, "Main")
    else:
        assert view == [
            (100.0, 120.0, None, None, None, "supply_answer", "5 дней", ["no_data", "price_changed"]),
            (10.0, None, None, None, None, "needs_check", "", ["no_data"]),
        ]
        assert rows[offer_lines[0]["id"]]["source"] == "Каталог (SIRNICE, остатков по складам нет)"
        assert rows[offer_lines[0]["id"]]["sourceUpdatedAt"] == NOW
    assert _ledger(ctx) == before
    observed = ctx.api.get(f"/api/commercial-offers/{offer['id']}/acceptance", headers=ctx.observer)
    assert observed.status_code == 200 and observed.json()["check"]["lines"] == check["lines"]


class _StubSource:
    name = "Заглушка банка"

    def __init__(self, result):
        self.result = result
        self.calls = []

    def status(self, conn, offer_id, acceptance):
        self.calls.append((offer_id, None if acceptance is None else acceptance["id"]))
        return self.result


@COMPANIES
def test_payment_is_unverified_without_source_and_passes_stub_states(auth_api, monkeypatch, legacy):
    monkeypatch.setattr(offer_payments, "_SOURCES", {})
    ctx = _ctx(auth_api, monkeypatch, legacy)
    _, offer = _request_offer(ctx, TEN_LINES, key="payment-offer-0001")
    path = f"/api/commercial-offers/{offer['id']}/acceptance"
    unverified = {
        "state": "unverified", "source": ONEC_CONTOUR if legacy else BANK_CONTOUR, "reason": NOT_CONNECTED,
        "expectedAmount": None, "paidAmount": None, "unmatchedReceipts": [],
    }
    assert ctx.api.get(path, headers=ctx.creator).json() == {"acceptance": None, "check": None, "payment": unverified}
    _mark_sent(ctx, offer["id"])
    assert ctx.api.get(path, headers=ctx.creator).json()["payment"] == unverified
    line = _lines(ctx, offer["id"])[0]
    accepted = _accept(ctx, offer["id"], [{"lineId": line["id"], "qty": 10}])
    assert accepted.json()["payment"] == unverified

    receipts = [{"amount": 500.0, "date": "2026-12-06", "purpose": "Оплата без номера счёта"}]
    for state, paid in (("expected", None), ("partial", 700.0), ("reconciled", 1500.0)):
        stub = _StubSource({
            "state": state, "reason": f"Синтетика: {state}", "expectedAmount": 1500.0, "paidAmount": paid,
            "unmatchedReceipts": receipts if state == "partial" else [],
        })
        offer_payments.register_payment_source(ctx.company, stub)
        payment = ctx.api.get(path, headers=ctx.creator).json()["payment"]
        assert payment == {
            "state": state, "source": "Заглушка банка", "reason": f"Синтетика: {state}", "expectedAmount": 1500.0,
            "paidAmount": paid, "unmatchedReceipts": receipts if state == "partial" else [],
        }
        assert stub.calls == [(offer["id"], accepted.json()["acceptance"]["id"])]
    # Источник другой компании на эту не влияет.
    monkeypatch.setattr(offer_payments, "_SOURCES", {"other-company": stub})
    assert ctx.api.get(path, headers=ctx.creator).json()["payment"] == unverified
