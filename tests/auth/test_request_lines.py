"""Позиции заявки, цены прайса и ответ снабжения ценами (обе компании, синтетические данные)."""

import json
import sqlite3
from types import SimpleNamespace

import pytest

from stock_sync_web.database import WebDatabase
from tests.auth.test_company_context import _owner

NEW_TABLES = {"request_line_batches", "request_lines", "request_offers", "commercial_offer_operations"}
MIGRATION = "2026-12-05-request-offers-v1"
COMPANIES = pytest.mark.parametrize("legacy", [True, False], ids=["sm-techno", "sirnice"])
PASSWORD = "synthetic-request-lines-password"
NOW = "2026-12-05T09:00:00"


def _setup(auth_api, monkeypatch, legacy):
    api = auth_api.client
    owner, admin_base = _owner(auth_api, monkeypatch)
    registry = auth_api.api.get_company_registry()
    company = auth_api.api.LEGACY_COMPANY_ID if legacy else registry.create_company(
        owner, name="SIRNICE", operation_key="request-lines-company",
    )["id"]
    admin = {**admin_base, "X-Company-Id": company}
    actors = {}
    for username, role in (
        ("creator", "user"), ("colleague", "user"), ("observer", "observer"), ("supplier", "supplier"),
    ):
        user_id = auth_api.service.create_user(username=username, password=PASSWORD, role=role, full_name=username)
        membership = {"user": "manager"}.get(role, role)
        if not legacy or role != "user":
            registry.set_membership(owner, company, user_id, membership)
        actors[username] = (user_id, {**auth_api.bearer(auth_api.login(username, PASSWORD)), "X-Company-Id": company})
    db = auth_api.service.db if legacy else registry.resolve(owner, company).service.db
    if legacy:
        created = api.post("/api/crm/clients", headers=actors["creator"][1], json={"documentName": "Synthetic buyer"})
        assert created.status_code == 201, created.text
        client_id = created.json()["client"]["id"]
    else:
        client_id = db.create_crm_client_card({"document_name": "Synthetic buyer"})["id"]
        allocated = api.put(f"/api/crm/clients/{client_id}/allocation", headers=admin, json={
            "managerId": actors["creator"][0], "expectedManagerId": None,
        })
        assert allocated.status_code == 200, allocated.text
    return SimpleNamespace(
        api=api, db=db, admin=admin, client_id=client_id, legacy=legacy,
        owner=owner, registry=registry, company=company, admin_base=admin_base,
        user_ids={name: user_id for name, (user_id, _) in actors.items()},
        **{name: headers for name, (_, headers) in actors.items()},
    )


def _item(conn, sku, name, price, *, brand="Synthetic brand", unit="шт"):
    return conn.execute(
        """INSERT INTO items(sku, sku_normalized, name, print_name, category_name, unit_name, price, is_local,
               created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?) RETURNING id""",
        (sku, sku.casefold(), f"{name} (program)", name, brand, unit, price, NOW, NOW),
    ).fetchone()[0]


def _seed_catalog(ctx):
    """СМ ТЕХНО: склады, остатки и цены склада; SIRNICE: только цены прайса."""
    ids = {}
    with ctx.db.transaction() as conn:
        ids["priced"] = _item(conn, "SYN-100", "Synthetic valve", 120.0)
        ids["unpriced"] = _item(conn, "SYN-200", "Synthetic pump", 0.0)
        if ctx.legacy:
            for name in ("Main", "Hidden"):
                ids[name] = conn.execute(
                    "INSERT INTO warehouses(name, is_active, created_at, updated_at) VALUES (?, 1, ?, ?) RETURNING id",
                    (name, NOW, NOW),
                ).fetchone()[0]
            balances = (
                (ids["priced"], ids["Main"], 4.0, 150.0), (ids["priced"], ids["Hidden"], 9.0, 200.0),
                (ids["unpriced"], ids["Main"], 2.0, 0.0),
            )
            conn.executemany(
                """INSERT INTO item_warehouse_balances(item_id, warehouse_id, quantity, price, updated_at)
                   VALUES (?, ?, ?, ?, ?)""", [(*row, NOW) for row in balances],
            )
            conn.execute("INSERT INTO stock_balances(item_id, quantity, updated_at) VALUES (?, 13, ?)", (ids["priced"], NOW))
            conn.execute(
                "INSERT INTO app_settings(key, value) VALUES (?, '0')", (f"warehouse_client_price:{ids['Hidden']}",),
            )
    return ids


def _stock_snapshot(db):
    with db.transaction() as conn:
        return {
            table: [tuple(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY 1")]
            for table in ("stock_balances", "item_warehouse_balances", "order_reservations")
        }


def _create_request(ctx, key="request-lines-main", **extra):
    response = ctx.api.post("/api/requests", headers=ctx.creator, json={
        "operation_key": key, "client_id": ctx.client_id, "title": "Synthetic request", **extra,
    })
    assert response.status_code == 200, response.text
    return response.json()["request"]


def _add(ctx, request_id, lines, key="add-lines-0001", headers=None):
    return ctx.api.post(f"/api/requests/{request_id}/lines", headers=headers or ctx.creator, json={
        "operation_key": key, "lines": lines,
    })


def _answer(ctx, request_id, key, *, quotes=None, body="", files=()):
    data = {"operation_key": key, "body": body}
    if quotes is not None:
        data["line_quotes"] = json.dumps(quotes)
    return ctx.api.post(f"/api/supply/{request_id}/answer", headers=ctx.supplier, data=data, files=files)


def _hand_off(ctx, request_id):
    sent = ctx.api.post(f"/api/requests/{request_id}/handoff", headers=ctx.creator, data={"operation_key": "handoff-0001"})
    assert sent.status_code == 200, sent.text
    assert ctx.api.post(f"/api/supply/{request_id}/claim", headers=ctx.supplier).status_code == 200


def _events(ctx, request_id):
    return [(event["kind"], event["body"]) for event in ctx.api.get(
        f"/api/requests/{request_id}", headers=ctx.creator,
    ).json()["events"]]


def test_migration_adds_tables_to_existing_data_once(tmp_path):
    path = tmp_path / "web.db"
    WebDatabase(path)
    conn = sqlite3.connect(path)
    with conn:
        for table in NEW_TABLES:
            conn.execute(f"DROP TABLE IF EXISTS {table}")
        conn.execute("DELETE FROM web_schema_migrations WHERE version = ?", (MIGRATION,))
        conn.execute(
            """INSERT INTO customer_requests(creator_user_id, creator_name, stage_id, contact_name, contact_phone,
                   title, created_at, updated_at, operation_key, request_number)
               VALUES (1, 'Old', 1, 'Contact', '', 'Old request', ?, ?, 'old-request', 'CMT-0007')""", (NOW, NOW),
        )
        conn.execute(
            """INSERT INTO commercial_offers(number, client_name_snapshot, offer_date, output_path, created_at, updated_at)
               VALUES ('КП-OLD', 'Old buyer', '2026-12-01', 'offers/old.xlsx', ?, ?)""", (NOW, NOW),
        )
    conn.close()

    for _ in range(2):
        database = WebDatabase(path)
        with database.transaction() as conn:
            tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            assert NEW_TABLES <= tables
            assert database._migration_target_is_present(conn, MIGRATION)
            assert conn.execute("SELECT version FROM web_schema_migrations WHERE version = ?", (MIGRATION,)).fetchall()
            assert conn.execute("SELECT title, request_number FROM customer_requests").fetchall()[0][:] == (
                "Old request", "CMT-0007",
            )
            assert conn.execute("SELECT number FROM commercial_offers").fetchone()[0] == "КП-OLD"


@COMPANIES
def test_migration_is_present_in_each_company(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    with ctx.db.transaction() as conn:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        assert NEW_TABLES <= tables
        assert WebDatabase._migration_target_is_present(conn, MIGRATION)


@COMPANIES
def test_server_resolves_price_stock_and_supply_flag(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    ids = _seed_catalog(ctx)
    request = _create_request(ctx)
    before = _stock_snapshot(ctx.db)
    if legacy:
        lines = [
            {"source": "stock", "item_id": ids["priced"], "warehouse_id": ids["Main"], "qty": 6, "price_vat": 1},
            {"source": "price", "item_id": ids["priced"], "warehouse_id": ids["Hidden"], "qty": 1},
            {"source": "stock", "item_id": ids["unpriced"], "warehouse_id": ids["Main"], "qty": 1},
            {"source": "catalog", "item_id": ids["priced"], "qty": 2},
            {"source": "manual", "name": "Custom bracket", "article": "BR-1", "brand": "Local", "qty": 3},
        ]
        expected = [
            (150.0, "warehouse", False, 4.0, "Main"), (None, "none", True, 9.0, "Hidden"),
            (None, "none", True, 2.0, "Main"), (120.0, "catalog", False, 13.0, ""), (None, "none", True, None, ""),
        ]
    else:
        lines = [
            {"source": "catalog", "item_id": ids["priced"], "qty": 6, "price_vat": 1},
            {"source": "catalog", "item_id": ids["unpriced"], "qty": 1},
            {"source": "manual", "name": "Custom bracket", "article": "BR-1", "brand": "Local", "qty": 3},
        ]
        expected = [
            (120.0, "catalog", False, None, ""), (None, "none", True, None, ""), (None, "none", True, None, ""),
        ]
    added = _add(ctx, request["id"], lines)
    assert added.status_code == 200, added.text
    result = added.json()["lines"]
    assert [
        (line["sale_price_vat"], line["price_source"], line["needs_supply"], line["stock_qty_snapshot"],
         line["warehouse_name"]) for line in result
    ] == expected
    assert added.json()["added_ids"] == [line["id"] for line in result]
    assert [line["position"] for line in result] == list(range(1, len(lines) + 1))
    first = result[0]
    assert (first["name"], first["article"], first["brand"], first["unit_name"], first["qty"]) == (
        "Synthetic valve", "SYN-100", "Synthetic brand", "шт", 6.0,
    )
    assert (result[-1]["name"], result[-1]["article"], result[-1]["item_id"]) == ("Custom bracket", "BR-1", None)
    assert _stock_snapshot(ctx.db) == before
    missing = {"source": "stock", "item_id": ids["unpriced"], "warehouse_id": 999, "qty": 1}
    rejected = _add(ctx, request["id"], [missing], key="add-lines-0002")
    assert rejected.status_code == 422
    assert rejected.json()["detail"] == "Склад позиции не найден"
    assert _events(ctx, request["id"])[-1] == ("lines_added", str(len(lines)))
    listed = ctx.api.get("/api/requests", headers=ctx.creator).json()["requests"][0]
    detail = ctx.api.get(f"/api/requests/{request['id']}", headers=ctx.creator).json()["request"]
    need_supply = sum(1 for row in expected if row[2])
    for record in (listed, detail):
        assert (record["line_count"], record["lines_need_supply"]) == (len(lines), need_supply)
        assert (record["offer_count"], record["latest_offer"]) == (0, None)


@COMPANIES
def test_create_request_with_lines_is_atomic_and_idempotent(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    ids = _seed_catalog(ctx)
    lines = [{"source": "catalog", "item_id": ids["priced"], "qty": 2}]
    payload = {"operation_key": "create-with-lines-01", "client_id": ctx.client_id, "lines": lines}
    first = ctx.api.post("/api/requests", headers=ctx.creator, json=payload)
    assert first.status_code == 200, first.text
    request = first.json()["request"]
    assert request["title"] == "Позиции: 1 шт."
    assert request["line_count"] == 1
    replay = ctx.api.post("/api/requests", headers=ctx.creator, json=payload)
    assert replay.json()["request"]["id"] == request["id"]
    assert len(ctx.api.get(f"/api/requests/{request['id']}/lines", headers=ctx.creator).json()["lines"]) == 1
    assert [kind for kind, _ in _events(ctx, request["id"])] == ["created", "client_linked", "lines_added"]

    broken = ctx.api.post("/api/requests", headers=ctx.creator, json={
        **payload, "operation_key": "create-with-lines-02", "lines": [*lines, {"source": "catalog", "item_id": 999, "qty": 1}],
    })
    assert broken.status_code == 422
    assert len(ctx.api.get("/api/requests", headers=ctx.creator).json()["requests"]) == 1


@COMPANIES
def test_line_operation_keys_and_limits(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    request = _create_request(ctx)
    manual = [{"source": "manual", "name": "Manual line", "qty": 1}]
    first = _add(ctx, request["id"], manual)
    assert first.status_code == 200, first.text
    assert _add(ctx, request["id"], manual).json() == first.json()
    conflict = _add(ctx, request["id"], [{**manual[0], "qty": 2}])
    assert conflict.status_code == 409
    assert conflict.json()["detail"] == "Эта отправка уже добавила другие позиции."
    too_many = _add(ctx, request["id"], manual * 101, key="add-lines-0101")
    assert too_many.status_code == 422
    assert too_many.json()["detail"] == "Слишком много позиций в заявке"
    for batch in range(2):
        assert _add(ctx, request["id"], manual * 100, key=f"add-lines-batch-{batch}").status_code == 200
    overflow = _add(ctx, request["id"], manual * 100, key="add-lines-overflow")
    assert overflow.status_code == 422
    assert overflow.json()["detail"] == "Слишком много позиций в заявке"
    assert _add(ctx, request["id"], manual, key="short").status_code == 422
    assert ctx.api.get(f"/api/requests/{request['id']}", headers=ctx.creator).json()["request"]["line_count"] == 201


@COMPANIES
def test_line_changes_follow_request_write_rights(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    request = _create_request(ctx)
    added = _add(ctx, request["id"], [
        {"source": "manual", "name": "First line", "qty": 1}, {"source": "manual", "name": "Second line", "qty": 1},
    ]).json()["lines"]
    path = f"/api/requests/{request['id']}/lines"
    line = f"{path}/{added[0]['id']}"
    changed = ctx.api.patch(line, headers=ctx.creator, json={"qty": 5, "needs_supply": False, "note": "Urgent"})
    assert changed.status_code == 200, changed.text
    assert (changed.json()["line"]["qty"], changed.json()["line"]["needs_supply"], changed.json()["line"]["note"]) == (
        5.0, False, "Urgent",
    )
    assert ctx.api.patch(line, headers=ctx.admin, json={"qty": 6}).status_code == 200
    for actor in (ctx.colleague, ctx.observer, ctx.supplier):
        assert ctx.api.patch(line, headers=actor, json={"qty": 7}).status_code == 403
        assert ctx.api.delete(line, headers=actor).status_code == 403
        assert _add(ctx, request["id"], [{"source": "manual", "name": "X", "qty": 1}], headers=actor).status_code == 403
    colleague_view = ctx.api.get(path, headers=ctx.colleague).json()
    assert colleague_view["can_edit"] is False and len(colleague_view["lines"]) == 2
    assert ctx.api.get(path, headers=ctx.creator).json()["can_edit"] is True
    assert ctx.api.patch(f"{path}/999999", headers=ctx.creator, json={"qty": 1}).status_code == 404
    assert ctx.api.delete(f"{path}/{added[1]['id']}", headers=ctx.creator).json() == {"ok": True}
    assert [kind_body for kind_body in _events(ctx, request["id"]) if kind_body[0].startswith("line")] == [
        ("lines_added", "2"), ("line_changed", "«First line»"),
        ("line_changed", "«First line»"), ("line_removed", "«Second line»"),
    ]
    archived = ctx.api.post(f"/api/requests/{request['id']}/archive", headers=ctx.creator, json={"reason": "Done"})
    assert archived.status_code == 200
    assert ctx.api.patch(line, headers=ctx.creator, json={"qty": 2}).status_code == 409
    assert ctx.api.delete(line, headers=ctx.creator).status_code == 409
    late = _add(ctx, request["id"], [{"source": "manual", "name": "Late", "qty": 1}], key="add-lines-late")
    assert late.status_code == 409 and late.json()["detail"] == "Заявка в архиве."


@COMPANIES
def test_supplier_reads_only_flagged_lines_without_sale_prices(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    ids = _seed_catalog(ctx)
    request = _create_request(ctx)
    _add(ctx, request["id"], [
        {"source": "catalog", "item_id": ids["priced"], "qty": 1},
        {"source": "catalog", "item_id": ids["priced"], "qty": 2, "needs_supply": True},
        {"source": "manual", "name": "Manual line", "qty": 1},
    ])
    path = f"/api/requests/{request['id']}/lines"
    assert ctx.api.get(path, headers=ctx.supplier).status_code == 404
    _hand_off(ctx, request["id"])
    supplier_view = ctx.api.get(path, headers=ctx.supplier).json()
    assert supplier_view["can_edit"] is False
    # Снабженцу виден общий счёт позиций: по нему форма ответа решает, нужна ли «Цена по заявке».
    assert supplier_view["line_count"] == 3
    assert [(line["qty"], line["sale_price_vat"], line["price_source"]) for line in supplier_view["lines"]] == [
        (2.0, None, None), (1.0, None, None),
    ]
    observed = ctx.api.get(path, headers=ctx.observer)
    assert observed.status_code == 200
    assert observed.json()["can_edit"] is False
    assert [line["sale_price_vat"] for line in observed.json()["lines"]] == [120.0, 120.0, None]


@COMPANIES
def test_supply_answer_records_purchase_quotes_once(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    ids = _seed_catalog(ctx)
    request = _create_request(ctx)
    lines = _add(ctx, request["id"], [
        {"source": "catalog", "item_id": ids["priced"], "qty": 1},
        {"source": "catalog", "item_id": ids["unpriced"], "qty": 2},
    ]).json()["lines"]
    _hand_off(ctx, request["id"])
    before = _stock_snapshot(ctx.db)
    unflagged = _answer(ctx, request["id"], "answer-wrong", quotes=[
        {"line_id": lines[0]["id"], "purchase_price_vat": 10, "delivery_time": "", "note": ""},
    ])
    assert unflagged.status_code == 422
    assert unflagged.json()["detail"] == "Позиция не запрошена у снабжения"
    null_line = _answer(ctx, request["id"], "answer-null", quotes=[
        {"line_id": None, "purchase_price_vat": 10, "delivery_time": "", "note": ""},
    ])
    assert null_line.status_code == 422 and null_line.json()["detail"] == "Укажите цену по позициям"
    quotes = [{"line_id": lines[1]["id"], "purchase_price_vat": 12500, "delivery_time": "5 дней", "note": "Под заказ"}]
    answered = _answer(ctx, request["id"], "answer-quotes", quotes=quotes)
    assert answered.status_code == 200, answered.text
    path = f"/api/requests/{request['id']}/lines"
    after = ctx.api.get(path, headers=ctx.creator).json()["lines"]
    assert [
        (line["sale_price_vat"], line["supply_purchase_price_vat"], line["supply_delivery_time"], line["supply_note"])
        for line in after
    ] == [(120.0, None, "", ""), (None, None, "5 дней", "")]
    supply_line, = ctx.api.get(path, headers=ctx.supplier).json()["lines"]
    assert (supply_line["supply_purchase_price_vat"], supply_line["supply_note"]) == (12500.0, "Под заказ")
    thread = ctx.api.get(f"/api/requests/{request['id']}/messages", headers=ctx.creator).json()["messages"]
    assert [(message["kind"], message["body"]) for message in thread] == [("handoff", ""), ("answer", "Ответ снабжения получен.")]
    assert _answer(ctx, request["id"], "answer-quotes", quotes=quotes).json() == answered.json()
    assert ctx.api.get(path, headers=ctx.creator).json()["lines"] == after
    changed = _answer(ctx, request["id"], "answer-quotes", quotes=[{**quotes[0], "purchase_price_vat": 1}])
    assert changed.status_code == 409
    assert ctx.api.get(path, headers=ctx.creator).json()["lines"] == after
    assert _stock_snapshot(ctx.db) == before


@COMPANIES
def test_answer_without_lines_creates_one_manual_quote_line(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    request = _create_request(ctx)
    _hand_off(ctx, request["id"])
    assert ctx.api.get(f"/api/requests/{request['id']}/lines", headers=ctx.supplier).json()["line_count"] == 0
    empty = _answer(ctx, request["id"], "answer-empty", quotes=[
        {"line_id": None, "purchase_price_vat": None, "delivery_time": "", "note": ""},
    ])
    assert empty.status_code == 422 and empty.json()["detail"] == "Добавьте текст ответа или файл."
    quote = [{"line_id": None, "purchase_price_vat": 990.5, "delivery_time": "Неделя", "note": ""}]
    answered = _answer(ctx, request["id"], "answer-single", quotes=quote)
    assert answered.status_code == 200, answered.text
    assert _answer(ctx, request["id"], "answer-single", quotes=quote).json() == answered.json()
    lines = ctx.api.get(f"/api/requests/{request['id']}/lines", headers=ctx.creator).json()["lines"]
    assert [(
        line["source"], line["name"], line["qty"], line["needs_supply"], line["sale_price_vat"], line["price_source"],
        line["supply_purchase_price_vat"], line["supply_delivery_time"],
    ) for line in lines] == [("manual", "Synthetic request", 1.0, True, None, "none", None, "Неделя")]
    assert _events(ctx, request["id"])[-1] == ("lines_added", "1")


@COMPANIES
def test_text_only_and_file_only_answers_still_work(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    for index, (body, files) in enumerate((
        ("Plain text answer", ()), ("", [("files", ("answer.pdf", b"%PDF-1.4\n%%EOF\n", "application/pdf"))]),
    )):
        request = _create_request(ctx, key=f"plain-answer-{index}")
        _hand_off(ctx, request["id"])
        answered = _answer(ctx, request["id"], f"plain-answer-{index}", body=body, files=files)
        assert answered.status_code == 200, answered.text
        assert ctx.api.get(f"/api/requests/{request['id']}/lines", headers=ctx.creator).json()["lines"] == []
