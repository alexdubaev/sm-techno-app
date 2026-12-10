"""Очередь «Требует действия»: ответы снабжения без КП и КП по стадиям.

Своих правил видимости нет: КП — `list_commercial_offers_for_user`, заявки — права `RequestBoard`
(менеджер видит только свои заявки). Стадия КП — `offer_actions.offer_stage`. Только чтение.
"""

from __future__ import annotations

from datetime import datetime, time, timedelta, timezone
from typing import Any

from fastapi import HTTPException

from stock_sync_desktop.database import utc_now
from stock_sync_web.company_context import CompanyContext
from stock_sync_web.observer_access import can_view_admin_data
from stock_sync_web.offer_actions import OfferActions, offer_crm_client_ids, offer_stage
from stock_sync_web.request_board import RequestBoard

ACTION_BUCKETS = ("answer_no_offer", "offer_not_sent", "contact_due", "accepted_no_invoice")
BUCKET_LIMIT = 200
# Свежесть записей: ответы снабжения, черновики и отправки старше этого срока остаются только в журнале.
# Активный перезвон и согласие видны при любой давности.
QUEUE_HORIZON_DAYS = 30
_STAGE_BUCKET = {"draft": "offer_not_sent", "sent": "contact_due", "accepted": "accepted_no_invoice"}
_PRIMARY = {
    "answer_no_offer": "create_offer", "offer_not_sent": "mark_sent", "accepted_no_invoice": "check_invoice",
}
_CLIENT_SOURCES = {"local", "onec", "manual"}


def _instant(value: str) -> datetime:
    moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if moment.tzinfo is None:  # время в базе — наивная UTC-строка
        return moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc)


def _fresh(value: str | None, cutoff: datetime) -> bool:
    return bool(value) and _instant(value) >= cutoff


def _since(value: str | None) -> str:
    return value or ""


class ActionQueue:
    def __init__(self, context: CompanyContext):
        self.context = context
        self.service = context.service
        self.db = context.service.db
        self.actor = context.actor
        self.actor_id = int(context.actor["id"])
        self.role = context.actor.get("role")
        self.board = RequestBoard(context)
        self.actions = OfferActions(context.service)

    def _company_wide(self) -> bool:
        return self.role in {"admin", "observer"}

    # --- записи -----------------------------------------------------------------------------------

    def _request_items(self, conn, cutoff: datetime) -> list[dict[str, Any]]:
        conditions = ["r.archived_at IS NULL", "s.answered_at IS NOT NULL",
                      "NOT EXISTS (SELECT 1 FROM request_offers o WHERE o.request_id = r.id)"]
        params: list[Any] = []
        if not self._company_wide():
            # Менеджер: только свои заявки (как фильтр «Мои»).
            conditions.append("r.creator_user_id = ?")
            params.append(self.actor_id)
        rows = conn.execute(
            f"""SELECT r.*, s.answered_at,
                       COALESCE(NULLIF(c.document_name, ''), NULLIF(c.full_name, ''), c.name) AS crm_client_name,
                       (SELECT MIN(m.created_at) FROM request_messages m
                        WHERE m.request_id = r.id AND m.kind = 'answer') AS first_answer_at
                FROM customer_requests r
                JOIN request_supply s ON s.request_id = r.id
                LEFT JOIN crm_clients c ON c.id = r.client_id
                WHERE {' AND '.join(conditions)}""",
            params,
        ).fetchall()
        rows = [row for row in rows if _fresh(row["first_answer_at"] or row["answered_at"], cutoff)]
        return [
            {
                "key": f"request:{row['id']}",
                "bucket": "answer_no_offer",
                "request": {"id": int(row["id"]), "number": row["request_number"] or ""},
                "offer": None,
                "client": {
                    "id": int(row["client_id"]) if row["client_id"] is not None else None,
                    "name": row["crm_client_name"] or row["client_name"] or row["contact_name"] or "",
                    "source": "local" if row["client_id"] is not None else "manual",
                },
                "responsible": {"user_id": int(row["creator_user_id"]), "name": row["creator_name"] or ""},
                "due_at": None,
                "overdue": False,
                "urgent": True,
                "since": _since(row["first_answer_at"] or row["answered_at"]),
                "callback": None,
                "primary_action": "create_offer",
                "can_write": self.role != "observer" and self.board._can_write(row),
            }
            for row in rows
        ]

    @staticmethod
    def _candidate_offer_ids(conn, cutoff: datetime) -> set[int]:
        """КП, которые могут попасть в очередь, отобранные в SQL: не закрытые, а старше горизонта — только с
        активным перезвоном или согласием. Дата с запасом в сутки (формат строки в базе может быть разным),
        точное правило горизонта остаётся за `_fresh`."""
        margin = (cutoff - timedelta(days=1)).strftime("%Y-%m-%d")
        return {int(row[0]) for row in conn.execute(
            """SELECT co.id FROM commercial_offers co
               WHERE NOT EXISTS (SELECT 1 FROM commercial_offer_closures c WHERE c.offer_id = co.id)
                 AND (substr(COALESCE(NULLIF(co.first_sent_at, ''), NULLIF(co.sent_at, ''), co.created_at), 1, 10) >= ?
                      OR EXISTS (SELECT 1 FROM crm_reminders r WHERE r.offer_id = co.id AND r.status = 'active')
                      OR EXISTS (SELECT 1 FROM commercial_offer_acceptances a
                                 WHERE a.offer_id = co.id AND a.status = 'active'))""",
            (margin,),
        )}

    def _offer_items(self, conn, now: datetime, day_end: datetime, cutoff: datetime) -> list[dict[str, Any]]:
        candidates = self._candidate_offer_ids(conn, cutoff)
        rows = [row for row in self.service.list_commercial_offers_for_user(
            user_id=self.actor_id, is_admin=can_view_admin_data(self.actor),
        ) if int(row["id"]) in candidates]
        states = self.actions.states(conn, [row["id"] for row in rows], with_last=False)
        items = []
        kept = []
        for row in rows:
            state = states[int(row["id"])]
            stage = offer_stage({
                "closure": state["closure"], "accepted_at": state["accepted_at"],
                "first_sent_at": row.get("first_sent_at"), "sent_at": row.get("sent_at"),
            })
            bucket = _STAGE_BUCKET.get(stage)
            if bucket is None:
                continue
            callback = state["callback"]
            first_sent_at = row.get("first_sent_at") or row.get("sent_at") or None
            # Горизонт не действует на КП с активным перезвоном (любой стадии) и с активным согласием.
            if callback is None and bucket != "accepted_no_invoice":
                anchor = row.get("created_at") if bucket == "offer_not_sent" else first_sent_at
                if not _fresh(anchor, cutoff):
                    continue
            due_at = callback["dueAt"] if callback else None
            overdue = bool(due_at) and _instant(due_at) < now
            if bucket == "contact_due":
                urgent = due_at is None or _instant(due_at) <= day_end
                primary = "callback" if callback else "schedule_callback"
                since = first_sent_at
            else:
                urgent = True
                primary = _PRIMARY[bucket]
                since = row.get("created_at") if bucket == "offer_not_sent" else state["accepted_at"]
            if callback:
                responsible = {"user_id": callback["assigneeId"], "name": callback["assigneeName"]}
            else:
                author = row.get("created_by_user_id")
                responsible = {"user_id": int(author) if author is not None else None,
                               "name": row.get("created_by_name") or ""}
            source = row.get("client_source") or "manual"
            kept.append(row)
            items.append({
                "key": f"offer:{row['id']}",
                "bucket": bucket,
                "request": ({"id": int(row["request_id"]), "number": row.get("request_number") or ""}
                            if row.get("request_id") else None),
                "offer": {
                    "id": int(row["id"]), "number": row.get("number") or "",
                    "total_amount": float(row.get("total_amount") or 0), "stage": stage,
                    "first_sent_at": first_sent_at,
                },
                "client": {
                    "id": None,
                    "name": row.get("client_name_snapshot") or "",
                    "source": source if source in _CLIENT_SOURCES else "manual",
                },
                "responsible": responsible,
                "due_at": due_at,
                "overdue": overdue,
                "urgent": urgent,
                "since": _since(since),
                "callback": callback,
                "primary_action": primary,
                "can_write": self.role != "observer" and OfferActions.can_write(self.actor, row),
            })
        # Связи клиентов — одним запросом на всю очередь, а не по запросу на карточку.
        client_ids = offer_crm_client_ids(self.db, kept)
        for item in items:
            item["client"]["id"] = client_ids.get(item["offer"]["id"])
        return items

    # --- порядок и фильтры ------------------------------------------------------------------------

    @staticmethod
    def _stuck(item) -> bool:
        """Просрочено: у перезвона по КП истёк срок. Записи без срока (нет ответа, не отправлено, нет даты) — нет."""
        return item["bucket"] == "contact_due" and bool(item["overdue"])

    @staticmethod
    def _by_responsible(items) -> list[dict[str, Any]]:
        """Сводка «менеджер × просрочки» по всей очереди компании (до фильтров), по именам."""
        rows: dict[int, dict[str, Any]] = {}
        for item in items:
            user_id = item["responsible"]["user_id"]
            if user_id is None:
                continue
            row = rows.setdefault(user_id, {
                "user_id": user_id, "name": item["responsible"]["name"], "overdue_callbacks": 0,
                "sent_without_contact": 0, "answers_without_offer": 0, "offers_in_work": 0,
            })
            if item["bucket"] == "answer_no_offer":
                row["answers_without_offer"] += 1
                continue
            row["offers_in_work"] += 1
            if item["bucket"] == "contact_due":
                if item["overdue"]:
                    row["overdue_callbacks"] += 1
                if item["callback"] is None:
                    row["sent_without_contact"] += 1
        return sorted(rows.values(), key=lambda row: (row["name"].casefold(), row["user_id"]))

    @staticmethod
    def _order(item, day_end: datetime):
        """contact_due: просроченные (по сроку) → без даты (по since) → сегодня → будущие; прочие — по since."""
        if item["bucket"] != "contact_due":
            return (0, item["since"], item["key"])
        due_at = item["due_at"]
        if due_at is None:
            return (1, item["since"], item["key"])
        rank = 0 if item["overdue"] else 2 if _instant(due_at) <= day_end else 3
        return (rank, _instant(due_at).isoformat(), item["key"])

    def build(self, *, bucket: str | None = None, responsible_id: int | None = None,
              only_stuck: bool = False, now: datetime | None = None) -> dict[str, Any]:
        if self.role not in {"admin", "user", "observer"}:
            raise HTTPException(403, "Очередь недоступна.")
        now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
        zone = self.context.timezone
        local_today = now.astimezone(zone).date()
        day_end = datetime.combine(local_today + timedelta(days=1), time.min, zone).astimezone(timezone.utc) \
            - timedelta(microseconds=1)
        cutoff = now - timedelta(days=QUEUE_HORIZON_DAYS)
        with self.db.connect() as conn:
            items = self._request_items(conn, cutoff) + self._offer_items(conn, now, day_end, cutoff)
        responsibles = sorted(
            {item["responsible"]["user_id"]: item["responsible"]["name"]
             for item in items if item["responsible"]["user_id"] is not None}.items(),
            key=lambda pair: (pair[1].casefold(), pair[0]),
        )
        can_filter = self._company_wide()
        by_responsible = self._by_responsible(items) if can_view_admin_data(self.actor) else None
        if can_filter and responsible_id is not None:
            items = [item for item in items if item["responsible"]["user_id"] == responsible_id]
        stuck_count = sum(1 for item in items if self._stuck(item))
        if only_stuck:
            items = [item for item in items if self._stuck(item)]
        items.sort(key=lambda item: (ACTION_BUCKETS.index(item["bucket"]), self._order(item, day_end)))
        counts: dict[str, int] = {name: 0 for name in ACTION_BUCKETS}
        for item in items:
            counts[item["bucket"]] += 1
        counts["contact_due_urgent"] = sum(1 for item in items if item["bucket"] == "contact_due" and item["urgent"])
        shown: dict[str, int] = {}
        visible = []
        for item in items:
            if bucket is not None and item["bucket"] != bucket:
                continue
            shown[item["bucket"]] = shown.get(item["bucket"], 0) + 1
            if shown[item["bucket"]] <= BUCKET_LIMIT:
                visible.append(item)
        result = {
            "items": visible,
            "counts": counts,
            "stuck_count": stuck_count,
            "responsibles": [{"user_id": user_id, "name": name} for user_id, name in responsibles],
            "can_filter_responsible": can_filter,
            "generated_at": utc_now(),
        }
        if by_responsible is not None:
            result["by_responsible"] = by_responsible
        return result
