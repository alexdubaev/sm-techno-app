"""Счётчики главной CRM: области видимости, сутки МСК, обе компании и изоляция (синтетические данные)."""

from contextlib import nullcontext
from dataclasses import replace
from datetime import datetime, timedelta, timezone

from stock_sync_web.crm_home_summary import CrmHomeSummary
from stock_sync_web.observer_access import observer_read_scope
from tests.auth.test_request_lines import COMPANIES, _setup as _base_setup

URL = "/api/crm/home-summary"
NOW = datetime(2030, 1, 15, 9, 0, tzinfo=timezone.utc)  # 12:00 МСК, 15 января


def _setup(auth_api, monkeypatch, legacy):
    ctx = _base_setup(auth_api, monkeypatch, legacy)
    with ctx.db.transaction() as conn:  # клиент-покупатель, как в рабочем списке CRM
        conn.execute("UPDATE crm_clients SET is_buyer = 1")
    return ctx


def _ts(day, hour, minute=0):
    return f"2030-01-{day:02d}T{hour:02d}:{minute:02d}:00"


def _call(ctx, author, at, client_id=None):
    with ctx.db.transaction() as conn:
        conn.execute(
            "INSERT INTO crm_events(owner_user_id, crm_client_id, author_user_id, kind, body, created_at, updated_at) "
            "VALUES (?, ?, ?, 'call', 'x', ?, ?)",
            (author, client_id or ctx.client_id, author, at, at),
        )


def _reminder(ctx, owner, due_at, status="active", completed_at=None, offer_id=None):
    with ctx.db.transaction() as conn:
        conn.execute(
            "INSERT INTO crm_reminders(owner_user_id, crm_client_id, due_at, status, completed_at, offer_id, "
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (owner, ctx.client_id, due_at, status, completed_at, offer_id, _ts(1, 0), _ts(1, 0)),
        )


def _offer(ctx, author, first_sent_at, number):
    with ctx.db.transaction() as conn:
        conn.execute(
            "INSERT INTO commercial_offers(number, client_name_snapshot, offer_date, output_path, created_by_user_id, "
            "first_sent_at, created_at, updated_at) VALUES (?, 'Synthetic buyer', '2030-01-10', 'x', ?, ?, ?, ?)",
            (number, author, first_sent_at, _ts(1, 0), _ts(1, 0)),
        )


def _summary(ctx, who, now=NOW):
    """Сводка от имени `who` (имя из _setup) в заданный момент."""
    context = ctx.registry.resolve(ctx.owner, ctx.company)
    actor = {"id": ctx.user_ids[who], "role": {"creator": "user", "colleague": "user", "observer": "observer",
                                                  "supplier": "supplier"}[who]}
    with observer_read_scope(actor["id"]) if who == "observer" else nullcontext():
        return CrmHomeSummary(replace(context, actor=actor)).build(now=now)


def _seed(ctx):
    me, other = ctx.user_ids["creator"], ctx.user_ids["colleague"]
    _call(ctx, me, _ts(15, 6))        # 09:00 МСК сегодня
    _call(ctx, me, _ts(14, 21, 30))   # 00:30 МСК 15 января: уже сегодня
    _call(ctx, me, _ts(14, 20, 59))   # 23:59 МСК 14 января: вчера
    _call(ctx, me, _ts(10, 10))
    _call(ctx, other, _ts(15, 7))
    _reminder(ctx, me, "2030-01-15T06:00:00Z")                                        # просрочено
    _reminder(ctx, me, "2030-01-15T17:00:00Z")                                        # сегодня 20:00 МСК
    _reminder(ctx, me, "2030-01-15T21:00:00Z")                                        # 00:00 МСК завтра: не сегодня
    _reminder(ctx, me, "2030-01-15T08:00:00Z", "completed", _ts(15, 8))
    _reminder(ctx, me, "2030-01-14T08:00:00Z", "completed", _ts(14, 20, 59))          # вчера по МСК
    _reminder(ctx, other, "2030-01-15T05:00:00Z")
    _offer(ctx, me, _ts(15, 5), "КП-1")
    _offer(ctx, other, _ts(15, 5), "КП-2")
    _offer(ctx, me, _ts(14, 20, 0), "КП-3")


@COMPANIES
def test_manager_sees_only_own_activity_in_moscow_days(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    _seed(ctx)
    result = _summary(ctx, "creator")
    assert result["scope"] == "mine"
    assert result["generated_at"] == "2030-01-15T09:00:00Z"
    assert result["today"] == {
        "calls": 2, "reminders_done": 1, "offers_sent": 1, "done": 4, "reminders_due": 2, "reminders_overdue": 1,
    }
    days = result["week"]["calls_by_day"]
    assert [day["date"] for day in days] == [f"2030-01-{d:02d}" for d in range(9, 16)]
    assert {day["date"]: day["count"] for day in days if day["count"]} == {"2030-01-10": 1, "2030-01-14": 1, "2030-01-15": 2}
    assert result["week"]["calls"] == 4
    assert result["clients"] == {"total": 1, "stale_30d": 0, "never_contacted": 0}


@COMPANIES
def test_admin_and_observer_see_whole_company(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    _seed(ctx)
    for who in ("observer",):
        result = _summary(ctx, who)
        assert result["scope"] == "company"
        assert result["today"]["calls"] == 3 and result["today"]["offers_sent"] == 2
        assert result["today"]["reminders_due"] == 3 and result["today"]["reminders_overdue"] == 2
        assert result["clients"]["total"] == 1
    admin = ctx.api.get(URL, headers=ctx.admin)
    assert admin.status_code == 200, admin.text
    assert admin.json()["scope"] == "company"
    assert set(admin.json()) == {"scope", "generated_at", "today", "week", "clients"}
    colleague = _summary(ctx, "colleague")
    assert colleague["scope"] == "mine" and colleague["today"]["calls"] == 1
    assert colleague["clients"]["total"] == 0


@COMPANIES
def test_http_shape_roles_and_observer_access(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    assert ctx.api.get(URL, headers=ctx.supplier).status_code == 403
    manager = ctx.api.get(URL, headers=ctx.creator)
    assert manager.status_code == 200, manager.text
    body = manager.json()
    assert body["scope"] == "mine" and len(body["week"]["calls_by_day"]) == 7
    assert set(body["today"]) == {"calls", "reminders_done", "offers_sent", "done", "reminders_due", "reminders_overdue"}
    assert set(body["clients"]) == {"total", "stale_30d", "never_contacted"}
    observer = ctx.api.get(URL, headers=ctx.observer)
    assert observer.status_code == 200 and observer.json()["scope"] == "company"
    assert ctx.api.post(URL, headers=ctx.observer).status_code in {403, 405}


@COMPANIES
def test_client_contact_age_uses_last_call(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    me = ctx.user_ids["creator"]
    assert _summary(ctx, "creator")["clients"] == {"total": 1, "stale_30d": 0, "never_contacted": 1}
    _call(ctx, me, "2029-12-01T10:00:00")  # 45 дней назад
    assert _summary(ctx, "creator")["clients"] == {"total": 1, "stale_30d": 1, "never_contacted": 0}
    _call(ctx, me, "2029-12-20T10:00:00")  # 26 дней назад
    assert _summary(ctx, "creator")["clients"] == {"total": 1, "stale_30d": 0, "never_contacted": 0}


@COMPANIES
def test_companies_are_isolated(auth_api, monkeypatch, legacy):
    ctx = _setup(auth_api, monkeypatch, legacy)
    _seed(ctx)
    other_company = ctx.registry.create_company(ctx.owner, name="Other synthetic", operation_key="home-summary-other")
    other = ctx.api.get(URL, headers={**ctx.admin_base, "X-Company-Id": other_company["id"]})
    assert other.status_code == 200, other.text
    body = other.json()
    assert body["today"] == {
        "calls": 0, "reminders_done": 0, "offers_sent": 0, "done": 0, "reminders_due": 0, "reminders_overdue": 0,
    }
    assert body["clients"] == {"total": 0, "stale_30d": 0, "never_contacted": 0}
    assert body["week"]["calls"] == 0


@COMPANIES
def test_offer_callbacks_are_left_to_the_queue(auth_api, monkeypatch, legacy):
    """Перезвон по КП уже стоит в очереди «Требует действия»: в напоминаниях главной его нет, иначе он посчитается дважды."""
    ctx = _setup(auth_api, monkeypatch, legacy)
    me = ctx.user_ids["creator"]
    _offer(ctx, me, None, "KP-CB-1")
    with ctx.db.connect() as conn:
        offer_id = conn.execute("SELECT id FROM commercial_offers WHERE number = 'KP-CB-1'").fetchone()[0]
    _reminder(ctx, me, "2030-01-15T06:00:00Z", offer_id=offer_id)
    _reminder(ctx, me, "2030-01-15T07:00:00Z")
    today = _summary(ctx, "creator")["today"]
    assert today["reminders_overdue"] == 1 and today["reminders_due"] == 1
