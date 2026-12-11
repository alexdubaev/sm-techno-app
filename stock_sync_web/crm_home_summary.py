"""Счётчики главной страницы CRM: сделано сегодня, напоминания, звонки за неделю, давность контактов.

Только чтение. Администратор и наблюдатель видят компанию целиком, менеджер — только свою работу,
снабжение не допускается. Сутки считаются по МСК, время в базе — UTC: события и КП хранятся наивной
строкой `ГГГГ-ММ-ДДTЧЧ:ММ:СС`, срок напоминания — с суффиксом `Z`, поэтому все сравнения идут по
первым 19 символам. Звонок — событие `crm_events.kind = 'call'` (как «последний контакт» в списке клиентов).
"""

from __future__ import annotations

from datetime import datetime, time, timedelta, timezone
from typing import Any

from fastapi import HTTPException

from stock_sync_web.company_context import CompanyContext
from stock_sync_web.crm_allocation import CrmAllocationRepository
from stock_sync_web.observer_access import can_view_admin_data

STALE_DAYS = 30
WEEK_DAYS = 7
_FORMAT = "%Y-%m-%dT%H:%M:%S"


def _utc(value: datetime) -> str:
    return value.astimezone(timezone.utc).strftime(_FORMAT)


class CrmHomeSummary:
    def __init__(self, context: CompanyContext):
        self.context = context
        self.db = context.service.db
        self.actor = context.actor
        self.actor_id = int(context.actor["id"])
        self.role = context.actor.get("role")

    def build(self, *, now: datetime | None = None) -> dict[str, Any]:
        if self.role not in {"admin", "user", "observer"}:
            raise HTTPException(403, "Главная CRM недоступна.")
        company_wide = can_view_admin_data(self.actor)
        if not company_wide and self.role != "user":
            raise HTTPException(403, "Главная CRM недоступна.")
        now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
        zone = self.context.timezone
        today = now.astimezone(zone).date()

        def day_start(day):
            return datetime.combine(day, time.min, zone)

        lo, hi = _utc(day_start(today)), _utc(day_start(today + timedelta(days=1)))
        week_lo = _utc(day_start(today - timedelta(days=WEEK_DAYS - 1)))
        now_text, stale_before = _utc(now), _utc(now - timedelta(days=STALE_DAYS))
        offset = int(day_start(today).utcoffset().total_seconds())  # МСК без перехода на летнее время
        me = self.actor_id

        with self.db.connect() as conn:
            allocation = bool(self.db.crm_allocation_enabled)
            scope_sql, scope_params = (
                CrmAllocationRepository.client_scope(conn, me, "c.id") if allocation and not company_wide
                else ("1=1", ())
            )

            author = "" if company_wide else " AND e.author_user_id = ?"
            by_day = {row[0]: int(row[1]) for row in conn.execute(
                f"""SELECT substr(datetime(substr(e.created_at, 1, 19), '{offset:+d} seconds'), 1, 10), COUNT(*)
                    FROM crm_events e
                    WHERE e.kind = 'call' AND substr(e.created_at, 1, 19) >= ? AND substr(e.created_at, 1, 19) < ?{author}
                    GROUP BY 1""",
                (week_lo, hi, *(() if company_wide else (me,))),
            )}

            owner = "" if company_wide else " AND r.owner_user_id = ?"
            owner_params = () if company_wide else (me,)
            reminders_done = conn.execute(
                f"""SELECT COUNT(*) FROM crm_reminders r
                    WHERE r.status = 'completed' AND substr(r.completed_at, 1, 19) >= ?
                      AND substr(r.completed_at, 1, 19) < ?{owner}""",
                (lo, hi, *owner_params),
            ).fetchone()[0]
            # Перезвоны по КП (offer_id) уже стоят в очереди «Требует действия» — здесь только напоминания по клиентам.
            due, overdue = conn.execute(
                f"""SELECT COALESCE(SUM(substr(r.due_at, 1, 19) < ?), 0), COALESCE(SUM(substr(r.due_at, 1, 19) < ?), 0)
                    FROM crm_reminders r JOIN crm_clients c ON c.id = r.crm_client_id
                    WHERE r.status = 'active' AND r.offer_id IS NULL AND c.crm_archived_at IS NULL
                      AND ({scope_sql}){owner}""",
                (hi, now_text, *scope_params, *owner_params),
            ).fetchone()

            sender = "" if company_wide else " AND COALESCE(o.first_sent_by_user_id, o.created_by_user_id) = ?"
            offers_sent = conn.execute(
                f"""SELECT COUNT(*) FROM commercial_offers o
                    WHERE substr(o.first_sent_at, 1, 19) >= ? AND substr(o.first_sent_at, 1, 19) < ?{sender}""",
                (lo, hi, *(() if company_wide else (me,))),
            ).fetchone()[0]

            clients = self._clients(conn, allocation, company_wide, scope_sql, scope_params, stale_before)

        calls = by_day.get(today.isoformat(), 0)
        days = [today - timedelta(days=offset_days) for offset_days in range(WEEK_DAYS - 1, -1, -1)]
        done = calls + int(reminders_done) + int(offers_sent)
        return {
            "scope": "company" if company_wide else "mine",
            "generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "today": {
                "calls": calls, "reminders_done": int(reminders_done), "offers_sent": int(offers_sent),
                "done": done, "reminders_due": int(due), "reminders_overdue": int(overdue),
            },
            "week": {
                "calls": sum(by_day.get(day.isoformat(), 0) for day in days),
                "calls_by_day": [{"date": day.isoformat(), "count": by_day.get(day.isoformat(), 0)} for day in days],
            },
            "clients": clients,
        }

    def _clients(self, conn, allocation, company_wide, scope_sql, scope_params, stale_before) -> dict[str, int]:
        """Клиенты в области видимости и давность последнего звонка (как `lastContactAt` в списке клиентов)."""
        base = "c.is_buyer = 1 AND COALESCE(c.is_inactive, 0) = 0 AND c.crm_archived_at IS NULL"
        active_assignment = (
            "EXISTS (SELECT 1 FROM crm_assignments a WHERE a.crm_client_id = c.id AND a.archived_at IS NULL{owner})"
        )
        params: list[Any] = []
        calls_owner = ""
        if allocation:
            visible = f"({scope_sql})"
            params.extend(scope_params)
        elif company_wide:
            visible = f"(c.linked_counterparty_id IS NOT NULL OR {active_assignment.format(owner='')})"
        else:
            visible = active_assignment.format(owner=" AND a.owner_user_id = ?")
            params.append(self.actor_id)
            calls_owner = " AND owner_user_id = ?"
        last_params = [self.actor_id] if calls_owner else []
        row = conn.execute(
            f"""SELECT COUNT(*),
                       COALESCE(SUM(l.at IS NULL), 0),
                       COALESCE(SUM(l.at IS NOT NULL AND substr(l.at, 1, 19) < ?), 0)
                FROM crm_clients c
                LEFT JOIN (SELECT crm_client_id, MAX(created_at) AS at FROM crm_events
                           WHERE kind = 'call'{calls_owner} GROUP BY crm_client_id) l ON l.crm_client_id = c.id
                WHERE {base} AND {visible}""",
            (stale_before, *last_params, *params),
        ).fetchone()
        return {"total": int(row[0]), "stale_30d": int(row[2]), "never_contacted": int(row[1])}
