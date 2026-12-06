"""Доводка КП и заявок после ревью: скрытый склад, номера КП, ответ снабжения, права, границы компаний."""

import json
from datetime import datetime as real_datetime

import pytest

from tests.auth.test_request_lines import (
    COMPANIES, NOW, _add, _answer, _create_request, _hand_off, _item, _setup, _stock_snapshot,
)
from tests.auth.test_request_offers import _ctx, _events, _offer_body, _post_offer


def _hidden_only_item(ctx):
    """Товар с ценой прайса, все остатки которого на складе, исключённом из клиентского прайса."""
    with ctx.db.transaction() as conn:
        item_id = _item(conn, "SYN-HID", "Synthetic hidden valve", 300.0)
        open_item = _item(conn, "SYN-OPEN", "Synthetic open valve", 90.0)
        hidden = conn.execute(
            "INSERT INTO warehouses(name, is_active, created_at, updated_at) VALUES ('Hidden only', 1, ?, ?) RETURNING id",
            (NOW, NOW),
        ).fetchone()[0]
        conn.execute(
            "INSERT INTO item_warehouse_balances(item_id, warehouse_id, quantity, price, updated_at) VALUES (?, ?, 3, 310, ?)",
            (item_id, hidden, NOW),
        )
        conn.execute("INSERT INTO app_settings(key, value) VALUES (?, '0')", (f"warehouse_client_price:{hidden}",))
    return item_id, open_item, hidden


@COMPANIES
def test_hidden_warehouse_price_is_not_used_and_preview_matches_saved_lines(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    item_id, open_item, hidden = _hidden_only_item(ctx)
    lines = [
        {"source": "price", "item_id": item_id, "qty": 1},
        {"source": "stock", "item_id": item_id, "warehouse_id": hidden, "qty": 1},
        {"source": "catalog", "item_id": open_item, "qty": 2},
    ]
    preview = ctx.api.post("/api/requests/line-prices", headers=ctx.creator, json={"lines": lines})
    assert preview.status_code == 200, preview.text
    expected = [(None, "none", True), (None, "none", True), (90.0, "catalog", False)]
    assert [(row["sale_price_vat"], row["price_source"], row["needs_supply"]) for row in preview.json()["lines"]] == expected
    assert preview.json()["lines"][0]["name"] == "Synthetic hidden valve"

    request = _create_request(ctx)
    added = _add(ctx, request["id"], lines)
    assert added.status_code == 200, added.text
    assert [(row["sale_price_vat"], row["price_source"], row["needs_supply"]) for row in added.json()["lines"]] == expected

    missing = ctx.api.post("/api/requests/line-prices", headers=ctx.creator, json={
        "lines": [{"source": "catalog", "item_id": 999999, "qty": 1}],
    })
    assert missing.status_code == 200 and missing.json()["lines"][0]["error"] == "Товар позиции не найден"
    for role in ("supplier", "observer"):
        denied = ctx.api.post("/api/requests/line-prices", headers=getattr(ctx, role), json={"lines": lines})
        assert denied.status_code == 403, (role, denied.text)


@COMPANIES
def test_offers_saved_in_the_same_second_get_distinct_numbers(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    request = _create_request(ctx)

    class FrozenDatetime(real_datetime):
        @classmethod
        def now(cls, tz=None):
            return real_datetime(2026, 12, 6, 10, 0, 0)

    monkeypatch.setattr("stock_sync_web.service.datetime", FrozenDatetime)
    numbers = []
    for key in ("offer-same-second-1", "offer-same-second-2", "offer-same-second-3"):
        saved = _post_offer(ctx, _offer_body(ctx, request["id"], key))
        assert saved.status_code == 200, saved.text
        numbers.append(saved.json()["offer"]["number"])
    assert numbers == ["КП-20261206-100000", "КП-20261206-100000-2", "КП-20261206-100000-3"]
    replay = _post_offer(ctx, _offer_body(ctx, request["id"], "offer-same-second-2"))
    assert replay.json()["offer"]["number"] == numbers[1]
    journal = ctx.api.get("/api/commercial-offers", headers=ctx.creator).json()
    rows = journal["items"] if isinstance(journal, dict) and "items" in journal else journal.get("offers", journal)
    assert sorted(row["number"] for row in rows) == sorted(numbers)
    assert [body for kind, body in _events(ctx, request["id"]) if kind == "offer_created"] == numbers


@COMPANIES
def test_supply_answer_ignores_empty_quotes_and_replays_after_line_removal(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    with ctx.db.transaction() as conn:
        first = _item(conn, "SYN-Q1", "Synthetic quote one", 0.0)
        second = _item(conn, "SYN-Q2", "Synthetic quote two", 0.0)
    request = _create_request(ctx)
    lines = _add(ctx, request["id"], [
        {"source": "catalog", "item_id": first, "qty": 1}, {"source": "catalog", "item_id": second, "qty": 1},
    ]).json()["lines"]
    _hand_off(ctx, request["id"])
    quotes = [
        {"line_id": lines[0]["id"], "purchase_price_vat": 100, "delivery_time": "", "note": ""},
        {"line_id": lines[1]["id"], "purchase_price_vat": None, "delivery_time": "", "note": ""},
    ]
    answered = _answer(ctx, request["id"], "answer-empty-quote", quotes=quotes)
    assert answered.status_code == 200, answered.text
    path = f"/api/requests/{request['id']}/lines"
    stored = {row["id"]: row["supply_purchase_price_vat"] for row in ctx.api.get(path, headers=ctx.supplier).json()["lines"]}
    assert stored == {lines[0]["id"]: 100.0, lines[1]["id"]: None}

    # Менеджер удалил позицию с ценой; повтор того же ответа после сбоя сети возвращает прежнее сообщение.
    assert ctx.api.delete(f"{path}/{lines[0]['id']}", headers=ctx.creator).status_code == 200
    replay = _answer(ctx, request["id"], "answer-empty-quote", quotes=quotes)
    assert replay.status_code == 200 and replay.json() == answered.json()

    reopened = ctx.api.post(f"/api/requests/{request['id']}/supply/reopen", headers=ctx.creator, json={
        "body": "Уточните срок", "operation_key": "reopen-0001",
    })
    assert reopened.status_code == 200, reopened.text
    second_answer = _answer(ctx, request["id"], "answer-second", body="Срок уточняется", quotes=[
        {"line_id": lines[1]["id"], "purchase_price_vat": 55, "delivery_time": "", "note": ""},
    ])
    assert second_answer.status_code == 200, second_answer.text
    reopened = ctx.api.post(f"/api/requests/{request['id']}/supply/reopen", headers=ctx.creator, json={
        "body": "Ещё вопрос", "operation_key": "reopen-0002",
    })
    assert reopened.status_code == 200, reopened.text
    empty = _answer(ctx, request["id"], "answer-third", body="Цена прежняя", quotes=[
        {"line_id": lines[1]["id"], "purchase_price_vat": None, "delivery_time": "", "note": ""},
    ])
    assert empty.status_code == 200, empty.text
    assert ctx.api.get(path, headers=ctx.supplier).json()["lines"][0]["supply_purchase_price_vat"] == 55.0
    assert ctx.api.get(path, headers=ctx.creator).json()["lines"][0]["supply_purchase_price_vat"] is None


@COMPANIES
def test_empty_loose_quote_creates_no_line_and_message_limits_stay_strict(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    request = _create_request(ctx)
    _hand_off(ctx, request["id"])
    answered = _answer(ctx, request["id"], "answer-loose-empty", body="Нет в наличии", quotes=[
        {"line_id": None, "purchase_price_vat": None, "delivery_time": "", "note": ""},
    ])
    assert answered.status_code == 200, answered.text
    assert ctx.api.get(f"/api/requests/{request['id']}/lines", headers=ctx.creator).json()["lines"] == []
    oversized = ctx.api.post(f"/api/requests/{request['id']}/messages", headers=ctx.creator, data={
        "operation_key": "message-big", "body": "x", "line_quotes": "[" + " " * (100 * 1024) + "]",
    })
    assert oversized.status_code in {413, 422}, oversized.text


@COMPANIES
def test_offer_button_follows_client_access_and_sent_event_is_written_once(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    request = _create_request(ctx)
    detail_path = f"/api/requests/{request['id']}"
    offers_path = f"{detail_path}/offers"
    assert ctx.api.get(detail_path, headers=ctx.creator).json()["request"]["offer_create_blocker"] is None
    assert "offer_create_blocker" not in ctx.api.get(detail_path, headers=ctx.observer).json()["request"] or \
        ctx.api.get(detail_path, headers=ctx.observer).json()["request"]["offer_create_blocker"] == "read_only"

    saved = _post_offer(ctx, _offer_body(ctx, request["id"], "offer-sent-once"))
    assert saved.status_code == 200, saved.text
    offer = saved.json()["offer"]
    for _ in range(2):
        sent = ctx.api.post(f"/api/commercial-offers/{offer['id']}/mark-sent", headers=ctx.creator, json={"sentTo": "Buyer"})
        assert sent.status_code == 200, sent.text
    assert [kind for kind, _ in _events(ctx, request["id"])].count("offer_sent") == 1

    # Менеджер потерял доступ к карточке клиента: кнопки «Создать КП» нет, сохранение тоже не проходит.
    if legacy:
        with ctx.db.transaction() as conn:
            conn.execute(
                "UPDATE crm_clients SET crm_owner_user_id = ?, linked_counterparty_id = NULL WHERE id = ?",
                (ctx.user_ids["colleague"], ctx.client_id),
            )
    else:
        moved = ctx.api.put(f"/api/crm/clients/{ctx.client_id}/allocation", headers=ctx.admin, json={
            "managerId": ctx.user_ids["colleague"], "expectedManagerId": ctx.user_ids["creator"],
        })
        assert moved.status_code == 200, moved.text
    listing = ctx.api.get(offers_path, headers=ctx.creator)
    if listing.status_code == 200:
        assert (listing.json()["can_create"], listing.json()["create_blocker"]) == (False, "no_client_access")
        assert ctx.api.get(detail_path, headers=ctx.creator).json()["request"]["offer_create_blocker"] == "no_client_access"
    else:
        assert listing.status_code == 404  # SIRNICE: заявка клиента другого менеджера уже не видна
    assert _post_offer(ctx, _offer_body(ctx, request["id"], "offer-after-loss")).status_code in {403, 404, 409}


def test_request_offer_and_item_ids_do_not_cross_companies(auth_api, monkeypatch):
    cmt = _ctx(auth_api, monkeypatch, True)
    with cmt.db.transaction() as conn:
        cmt_item = _item(conn, "SYN-CMT", "Synthetic CMT item", 10.0)
    cmt_request = _create_request(cmt, key="request-cmt-boundary")
    srn_company = cmt.registry.create_company(cmt.owner, name="SIRNICE", operation_key="boundary-sirnice")["id"]
    cmt.registry.set_membership(cmt.owner, srn_company, cmt.user_ids["creator"], "manager")
    srn_db = cmt.registry.resolve(cmt.owner, srn_company).service.db
    srn_db.save_settings({"local_seller_requisites": json.dumps(
        {"document_name": "ООО Синтетический продавец", "inn": "1000000001"},
    )})
    srn_client = srn_db.create_crm_client_card({"document_name": "Synthetic SRN buyer"})["id"]
    srn_admin = {**cmt.admin_base, "X-Company-Id": srn_company}
    allocated = cmt.api.put(f"/api/crm/clients/{srn_client}/allocation", headers=srn_admin, json={
        "managerId": cmt.user_ids["creator"], "expectedManagerId": None,
    })
    assert allocated.status_code == 200, allocated.text
    srn = {**cmt.creator, "X-Company-Id": srn_company}
    srn_request = cmt.api.post("/api/requests", headers=srn, json={
        "operation_key": "request-srn-boundary", "client_id": srn_client, "title": "SRN request",
    }).json()["request"]
    assert srn_request["request_number"].startswith("SRN-")
    before = _stock_snapshot(cmt.db)

    # Раздельные БД: тот же id заявки при выбранной СМ ТЕХНО и SIRNICE даёт заявку своей компании или 404.
    for headers, prefix in ((cmt.creator, "CMT-"), (srn, "SRN-")):
        for request_id in {cmt_request["id"], srn_request["id"]}:
            seen = cmt.api.get(f"/api/requests/{request_id}", headers=headers)
            assert seen.status_code in {200, 404}, seen.text
            if seen.status_code == 200:
                assert seen.json()["request"]["request_number"].startswith(prefix)
    assert cmt.api.get(f"/api/requests/{srn_request['id'] + 1000}", headers=srn).status_code == 404

    # Товар СМ ТЕХНО в заявке SIRNICE: сервер ищет товар только в БД выбранной компании.
    with srn_db.transaction() as conn:
        assert conn.execute("SELECT COUNT(*) FROM items WHERE id = ?", (cmt_item,)).fetchone()[0] == 0
    foreign_item = _add(cmt, srn_request["id"], [{"source": "catalog", "item_id": cmt_item, "qty": 1}], headers=srn)
    assert foreign_item.status_code == 422 and foreign_item.json()["detail"] == "Товар позиции не найден"

    # Id клиентов локальны для БД компании: клиент, который не является клиентом заявки SIRNICE, не привязывается.
    foreign_client = cmt.client_id if cmt.client_id != srn_client else srn_client + 1000
    crossed = _post_offer(cmt, {**_offer_body(cmt, srn_request["id"], "offer-cross-company"), "clientId": foreign_client},
                          headers=srn)
    assert crossed.status_code == 409 and crossed.json()["detail"] == "Клиент КП должен совпадать с клиентом заявки."
    assert _stock_snapshot(cmt.db) == before
