"""Закрытие КП «Выиграно / счёт выставлен» (R43): миграция CHECK, правило стадии, воронка (обе компании)."""

import sqlite3

import pytest

from stock_sync_web.database import WebDatabase
from tests.auth.test_offer_actions import _mark_sent, _offer, _plain_offer, _queue
from tests.auth.test_action_queue import _accept
from tests.auth.test_request_lines import COMPANIES
from tests.auth.test_request_offers import _ctx

MIGRATION = "2026-12-11-offer-close-won-v1"
OLD_CHECK = "reason TEXT NOT NULL CHECK (reason IN ('price','deadline','no_part','no_answer','not_fit'))"
NOW = "2026-12-05T09:00:00"


class _BeforeCloseWon(WebDatabase):
    WEB_MIGRATIONS = tuple(entry for entry in WebDatabase.WEB_MIGRATIONS if entry[0] != MIGRATION)


def _closures_sql(conn):
    return conn.execute("SELECT sql FROM sqlite_master WHERE name = 'commercial_offer_closures'").fetchone()[0]


def _insert_offer(conn, number):
    return conn.execute(
        """INSERT INTO commercial_offers(number, client_name_snapshot, offer_date, status, output_path, created_at,
               updated_at) VALUES (?, 'Synthetic buyer', '2026-12-05', 'Создано', 'out.xlsx', ?, ?)""", (number, NOW, NOW),
    ).lastrowid


def _downgrade_to_old_check(path, *, keep_record):
    """БД, какой она была до миграции: таблица закрытий со старым CHECK и двумя закрытиями."""
    conn = sqlite3.connect(path)
    with conn:
        first, second = _insert_offer(conn, "КП-1"), _insert_offer(conn, "КП-2")
        conn.execute("DROP TABLE commercial_offer_closures")
        conn.execute(f"""CREATE TABLE commercial_offer_closures (
            offer_id INTEGER PRIMARY KEY REFERENCES commercial_offers(id) ON DELETE CASCADE,
            {OLD_CHECK},
            note TEXT NOT NULL DEFAULT '',
            closed_by_user_id INTEGER,
            closed_by_name TEXT NOT NULL DEFAULT '',
            closed_at TEXT NOT NULL
        )""")
        conn.execute(
            "INSERT INTO commercial_offer_closures VALUES (?, 'price', 'Дорого', 7, 'creator', '2026-12-05T10:00:00')",
            (first,),
        )
        conn.execute(
            "INSERT INTO commercial_offer_closures VALUES (?, 'not_fit', '', NULL, '', '2026-12-05T11:00:00')",
            (second,),
        )
        if not keep_record:
            conn.execute("DELETE FROM web_schema_migrations WHERE version = ?", (MIGRATION,))
    rows = conn.execute("SELECT * FROM commercial_offer_closures ORDER BY offer_id").fetchall()
    conn.close()
    return rows


def _won_accepted_by_check(path):
    conn = sqlite3.connect(path)
    offer_id = conn.execute("SELECT id FROM commercial_offers ORDER BY id LIMIT 1").fetchone()[0]
    conn.execute("DELETE FROM commercial_offer_closures WHERE offer_id = ?", (offer_id,))
    conn.execute(
        "INSERT INTO commercial_offer_closures(offer_id, reason, closed_at) VALUES (?, 'won', ?)", (offer_id, NOW),
    )
    conn.commit()
    conn.close()


def test_clean_database_is_created_with_won_and_records_migration_once(tmp_path):
    path = tmp_path / "web.db"
    WebDatabase(path)
    WebDatabase(path)
    conn = sqlite3.connect(path)
    assert "'won'" in _closures_sql(conn)
    assert conn.execute("SELECT COUNT(*) FROM web_schema_migrations WHERE version = ?", (MIGRATION,)).fetchone() == (1,)
    conn.close()


@pytest.mark.parametrize("keep_record", [False, True])
def test_old_check_is_rebuilt_keeping_every_row_and_the_offer_link(tmp_path, keep_record):
    path = tmp_path / "web.db"
    WebDatabase(path)
    before = _downgrade_to_old_check(path, keep_record=keep_record)
    assert len(before) == 2

    WebDatabase(path)

    conn = sqlite3.connect(path)
    assert conn.execute("SELECT * FROM commercial_offer_closures ORDER BY offer_id").fetchall() == before
    assert "'won'" in _closures_sql(conn)
    assert [row[2] for row in conn.execute("PRAGMA foreign_key_list(commercial_offer_closures)")] == ["commercial_offers"]
    assert conn.execute("SELECT COUNT(*) FROM web_schema_migrations WHERE version = ?", (MIGRATION,)).fetchone() == (1,)
    assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    conn.close()
    _won_accepted_by_check(path)  # новый CHECK принимает won, а старая строка не мешает перестройке


def test_rebuild_is_idempotent_on_repeat_runs(tmp_path):
    path = tmp_path / "web.db"
    WebDatabase(path)
    before = _downgrade_to_old_check(path, keep_record=False)
    WebDatabase(path)
    conn = sqlite3.connect(path)
    sql_after_first = _closures_sql(conn)
    conn.close()

    for _ in range(2):
        WebDatabase(path)

    conn = sqlite3.connect(path)
    assert _closures_sql(conn) == sql_after_first
    assert conn.execute("SELECT * FROM commercial_offer_closures ORDER BY offer_id").fetchall() == before
    assert conn.execute("SELECT COUNT(*) FROM web_schema_migrations WHERE version = ?", (MIGRATION,)).fetchone() == (1,)
    assert "commercial_offer_closures_next" not in {row[0] for row in conn.execute("SELECT name FROM sqlite_master")}
    conn.close()


def test_present_check_recognises_only_the_rebuilt_table(tmp_path):
    path = tmp_path / "web.db"
    WebDatabase(path)
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    assert WebDatabase._migration_target_is_present(conn, MIGRATION) is True
    conn.close()
    _downgrade_to_old_check(path, keep_record=True)
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    assert WebDatabase._migration_target_is_present(conn, MIGRATION) is False
    conn.close()


# --- правило стадии и воронка ------------------------------------------------------------------

def _close_path(offer):
    return f"/api/commercial-offers/{offer['id']}/close"


@COMPANIES
def test_won_closes_only_an_accepted_offer_and_leaves_the_queue(auth_api, monkeypatch, legacy):
    ctx = _ctx(auth_api, monkeypatch, legacy)
    draft, sent, accepted = (_plain_offer(ctx) for _ in range(3))
    for offer in (sent, accepted):
        _mark_sent(ctx, offer["id"])
    _accept(ctx, accepted["id"])

    for offer in (draft, sent):
        refused = ctx.api.post(_close_path(offer), headers=ctx.creator, json={"reason": "won"})
        assert (refused.status_code, refused.json()["detail"]) == (
            422, "Выиграно можно отметить только для согласованного КП",
        )
        assert _offer(ctx, offer["id"])["closure"] is None
    assert ctx.api.post(_close_path(sent), headers=ctx.creator, json={"reason": "price"}).status_code == 200

    won = ctx.api.post(_close_path(accepted), headers=ctx.creator, json={"reason": "won", "note": "Счёт выставлен"})
    assert won.status_code == 200, won.text
    offer = won.json()["offer"]
    assert (offer["stage"], offer["closure"]["reason"], offer["closure"]["note"]) == ("closed", "won", "Счёт выставлен")
    # Повтор той же причины безопасен; другая причина по закрытому КП — по-прежнему конфликт.
    assert ctx.api.post(_close_path(accepted), headers=ctx.creator, json={"reason": "won"}).status_code == 200
    assert ctx.api.post(_close_path(accepted), headers=ctx.creator, json={"reason": "price"}).status_code == 409
    assert f"offer:{accepted['id']}" not in {item["key"] for item in _queue(ctx)["items"]}
    # Снятие закрытия возвращает КП в «Согласовано».
    reopened = ctx.api.post(f"/api/commercial-offers/{accepted['id']}/reopen", headers=ctx.creator)
    assert reopened.json()["offer"]["stage"] == "accepted"


@COMPANIES
def test_funnel_counts_won_as_agreed_and_not_as_loss(auth_api, monkeypatch, legacy):
    from stock_sync_web import offer_payments
    from tests.auth import test_offer_funnel as funnel_tests

    monkeypatch.setattr(offer_payments, "_SOURCES", {})
    ctx = _ctx(auth_api, monkeypatch, legacy)
    data = funnel_tests._dataset(ctx)
    before = {m["id"]: m for m in funnel_tests._funnel(ctx)["metrics"]}
    assert (before["accepted"]["count"], before["accepted"]["denominator"], before["accepted"]["sum"]) == (1, 3, 800.0)

    # Согласованное КП закрыто как выигранное: остаётся «Согласовано», в потери не попадает.
    closed = ctx.api.post(_close_path(data["p4"]), headers=ctx.admin, json={"reason": "won"})
    assert closed.status_code == 200, closed.text
    with ctx.db.transaction() as conn:
        conn.execute("UPDATE commercial_offer_closures SET closed_at = '2026-11-07T12:00:00' WHERE offer_id = ?",
                     (data["p4"]["id"],))
    after = funnel_tests._funnel(ctx)
    metrics = {m["id"]: m for m in after["metrics"]}
    assert (metrics["accepted"]["count"], metrics["accepted"]["sum"]) == (1, 800.0)
    assert (metrics["loss_reasons"]["count"], [row["key"] for row in metrics["loss_reasons"]["breakdown"]]) == (
        2, ["price", "deadline"],
    )
    listed = funnel_tests._funnel(ctx, metric="accepted", items=1)["items"]
    assert [item["offer_id"] for item in listed] == [data["p4"]["id"]]
    # «Выиграно» — не причина потери: фильтр списка потерь её не принимает.
    refused = ctx.api.get("/api/crm/offer-funnel", headers=ctx.admin, params={
        **funnel_tests.PERIOD, "metric": "loss_reasons", "items": 1, "reason": "won",
    })
    assert refused.status_code == 422


@COMPANIES
def test_request_offer_block_reports_stage_and_closure_reason(auth_api, monkeypatch, legacy):
    from tests.auth.test_offer_actions import _request_offer

    ctx = _ctx(auth_api, monkeypatch, legacy)
    request, offer = _request_offer(ctx)

    def block():
        response = ctx.api.get(f"/api/requests/{request['id']}/offers", headers=ctx.creator)
        assert response.status_code == 200, response.text
        (item,) = response.json()["offers"]
        return item["stage"], item["closure_reason"]

    assert block() == ("draft", None)
    _mark_sent(ctx, offer["id"])
    assert block() == ("sent", None)
    _accept(ctx, offer["id"])
    assert block() == ("accepted", None)
    assert ctx.api.post(_close_path(offer), headers=ctx.creator, json={"reason": "won"}).status_code == 200
    assert block() == ("closed", "won")
    # Наблюдатель видит ту же стадию (чтение).
    observed = ctx.api.get(f"/api/requests/{request['id']}/offers", headers=ctx.observer).json()["offers"][0]
    assert (observed["stage"], observed["closure_reason"]) == ("closed", "won")
    # Причина закрытия чужого КП (can_open=false) не раскрывается, стадия остаётся видимой.
    foreign = ctx.api.get(f"/api/requests/{request['id']}/offers", headers=ctx.colleague).json()["offers"][0]
    assert (foreign["can_open"], foreign["stage"], foreign["closure_reason"]) == (False, "closed", None)
