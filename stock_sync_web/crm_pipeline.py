"""Local CRM calls, deals, and daily activity within the selected company."""

import json
from datetime import date, datetime, time, timedelta, timezone
from typing import Literal
from zoneinfo import ZoneInfo

from stock_sync_desktop.database import utc_now
from stock_sync_web.crm_allocation import CrmAllocationRepository
from stock_sync_web.crm_repository import canonical_utc_instant


OUTCOMES = {
    "reached": "Дозвонился", "no_answer": "Не ответили", "busy": "Занято",
    "wrong_number": "Неверный номер", "refused": "Отказ",
}
STAGES = ("contacted", "requested", "offer_sent", "invoiced", "won", "lost")
ActivityKind = Literal["all", "call", "task", "deal", "offer", "contacts", "callbacks",
                       "refusals", "overdue", "completed", "deals", "won", "promised"]
SCHEMA = (
    """CREATE TABLE IF NOT EXISTS crm_call_results (
        event_id INTEGER PRIMARY KEY REFERENCES crm_events(id) ON DELETE CASCADE,
        outcome TEXT NOT NULL, reason TEXT NOT NULL, comment TEXT NOT NULL,
        callback_at TEXT, promised_offer INTEGER NOT NULL DEFAULT 0
    )""",
    """CREATE TABLE IF NOT EXISTS crm_deals (
        id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL REFERENCES crm_clients(id),
        title TEXT NOT NULL, amount INTEGER NOT NULL, stage TEXT NOT NULL,
        offer_id INTEGER UNIQUE REFERENCES commercial_offers(id) ON DELETE SET NULL,
        invoice_asset_id INTEGER UNIQUE REFERENCES client_document_assets(id) ON DELETE SET NULL,
        invoice_number TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1
    )""",
    "CREATE INDEX IF NOT EXISTS crm_deals_client ON crm_deals(client_id)",
    """CREATE TABLE IF NOT EXISTS crm_deal_activity (
        id INTEGER PRIMARY KEY, deal_id INTEGER NOT NULL REFERENCES crm_deals(id) ON DELETE CASCADE,
        manager_id INTEGER NOT NULL REFERENCES users(id), stage TEXT NOT NULL, amount INTEGER NOT NULL,
        reason TEXT NOT NULL, comment TEXT NOT NULL, at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS crm_deal_activity_at ON crm_deal_activity(at)",
)
DEAL_HISTORY = """deal_history AS (
    SELECT *,stage IS NOT lag(stage) OVER (PARTITION BY deal_id ORDER BY id) AS is_transition
    FROM crm_deal_activity WHERE stage <> 'offer_notice'
)"""
CURRENT_DEALS = f"""WITH {DEAL_HISTORY}, current_deals AS (
    SELECT d.*,o.created_by_user_id AS offer_author,
        CASE WHEN o.sent_at IS NOT NULL AND d.stage IN ('contacted','requested')
            THEN 'offer_sent' ELSE d.stage END AS current_stage
    FROM crm_deals d LEFT JOIN commercial_offers o ON o.id=d.offer_id
), latest_stage AS (
    SELECT deal_id,stage,max(id) AS activity_id
    FROM deal_history WHERE is_transition GROUP BY deal_id,stage
)
SELECT d.*,coalesce(h.manager_id,CASE WHEN d.current_stage='offer_sent' THEN d.offer_author END) AS managerId
FROM current_deals d
LEFT JOIN latest_stage s ON s.deal_id=d.id AND s.stage=d.current_stage
LEFT JOIN deal_history h ON h.id=s.activity_id"""


def migrate(conn):
    for statement in SCHEMA:
        conn.execute(statement)


def record_offer_sent(conn, offer_id, actor_id, at, notes):
    offer = conn.execute("SELECT crm_client_id FROM commercial_offers WHERE id=?", (offer_id,)).fetchone()
    if offer and offer["crm_client_id"] is not None:
        CrmAllocationRepository.require_client(conn, actor_id, offer["crm_client_id"])
    record_confirmed_offer_delivery_in_tx(conn, offer_id, actor_id, at, notes)


def record_confirmed_offer_delivery_in_tx(conn, offer_id, actor_id, at, notes=""):
    """Record activity after the caller has authorized the actor's delivery."""
    conn.execute("""INSERT INTO crm_deal_activity(deal_id,manager_id,stage,amount,reason,comment,at)
        SELECT id,?,CASE WHEN stage IN ('contacted','requested') THEN 'offer_sent' ELSE 'offer_notice' END,
            amount,'',?,? FROM crm_deals WHERE offer_id=?
        AND NOT EXISTS (SELECT 1 FROM crm_deal_activity
            WHERE deal_id=crm_deals.id AND stage IN ('offer_sent','offer_notice') AND at=?)""",
        (actor_id, notes.strip(), at, offer_id, at))


def _text(payload, key, limit, required=False):
    value = payload.get(key, "")
    if not isinstance(value, str) or len(value) > limit or required and not value.strip():
        raise ValueError(f"Заполните поле «{ {'title': 'Название', 'reason': 'Причина', 'invoiceNumber': 'Номер счёта'}.get(key, 'Комментарий') }» (до {limit} символов).")
    return value.strip()


def _end_of_moscow_day() -> str:
    """Last second of the current Moscow day in the CRM UTC instant form."""
    moscow = datetime.now(ZoneInfo("Europe/Moscow"))
    end = datetime.combine(moscow.date(), time(23, 59, 59), tzinfo=moscow.tzinfo)
    return end.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


class CrmPipelineRepository:
    def __init__(self, db):
        self.db = db

    def save_call(self, actor_id, client_id, payload):
        outcome = payload.get("outcome")
        if not isinstance(outcome, str) or outcome not in OUTCOMES:
            raise ValueError("Выберите исход звонка.")
        comment = _text(payload, "comment", 4000, outcome == "reached")
        reason = _text(payload, "reason", 500, outcome == "refused")
        follow_up = payload.get("followUpAt")
        if follow_up is not None and not isinstance(follow_up, str):
            raise ValueError("Укажите дату и время перезвона.")
        follow_up = canonical_utc_instant(follow_up) if follow_up else None
        promised = payload.get("promisedOffer", False)
        if type(promised) is not bool:
            raise ValueError("Проверьте отметку об обещанном КП.")
        now = utc_now()
        body = " · ".join(filter(None, (OUTCOMES[outcome], reason, comment)))
        with self.db.transaction(immediate=True) as conn:
            CrmAllocationRepository.require_client(conn, actor_id, client_id)
            manager_id = CrmAllocationRepository.current_manager(conn, client_id) or actor_id
            event = conn.execute("""INSERT INTO crm_events
                (owner_user_id,crm_client_id,author_user_id,kind,body,created_at,updated_at)
                VALUES(?,?,?,'call',?,?,?)""", (manager_id, client_id, actor_id, body, now, now))
            conn.execute("INSERT INTO crm_call_results VALUES(?,?,?,?,?,?)",
                         (event.lastrowid, outcome, reason, comment, follow_up, promised))
            # A saved result answers this manager's plain reminders for the client: those due by
            # the end of today are done; a new callback replaces the later ones. Offer callbacks
            # have their own completion and are never touched here.
            plain = "owner_user_id=? AND crm_client_id=? AND offer_id IS NULL AND status='active'"
            conn.execute(f"UPDATE crm_reminders SET status='completed',completed_at=?,updated_at=? WHERE {plain} AND due_at<=?",
                         (now, now, manager_id, client_id, _end_of_moscow_day()))
            if follow_up:
                conn.execute(f"UPDATE crm_reminders SET status='cancelled',cancelled_at=?,updated_at=? WHERE {plain}",
                             (now, now, manager_id, client_id))
                conn.execute("""INSERT INTO crm_reminders(owner_user_id,crm_client_id,due_at,created_at,updated_at)
                    VALUES(?,?,?,?,?)""", (manager_id, client_id, follow_up, now, now))
        return {"id": event.lastrowid}

    @staticmethod
    def _deal(row):
        return {"id": row["id"], "title": row["title"], "amount": row["amount"], "stage": row["current_stage"],
                "managerId": row["managerId"], "offerId": row["offer_id"], "invoiceAssetId": row["invoice_asset_id"],
                "invoiceNumber": row["invoice_number"], "version": row["version"]}

    def list_deals(self, actor_id, client_id):
        with self.db.transaction() as conn:
            CrmAllocationRepository.require_client(conn, actor_id, client_id)
            rows = conn.execute(CURRENT_DEALS + " WHERE d.client_id=? ORDER BY d.id DESC", (client_id,))
            items = [self._deal(row) for row in rows]
            options = {"offers": [dict(row) for row in conn.execute(
                "SELECT id,number FROM commercial_offers WHERE crm_client_id=? ORDER BY id DESC", (client_id,))],
                "invoices": [dict(row) for row in conn.execute("""SELECT id,original_filename AS name FROM client_document_assets
                    WHERE crm_client_id=? AND role='source_invoice' ORDER BY id DESC""", (client_id,))]}
            payments = self._payments(conn, client_id, items)
            return {"items": items, "payments": payments, **options}

    @staticmethod
    def _payments(conn, client_id, deals):
        rows = conn.execute("""SELECT op.id,op.date,op.amount,op.invoice_references_json
            FROM bank_operations op WHERE op.id IN (
                SELECT operation_id FROM bank_sale_links WHERE client_id=?
                UNION SELECT operation_id FROM bank_company_sales WHERE client_id=? AND cancelled_at IS NULL
            ) ORDER BY op.date DESC, op.id DESC""", (client_id, client_id))
        result = []
        for row in rows:
            refs = {
                ref["number"].strip().casefold()
                for ref in json.loads(row["invoice_references_json"])
                if isinstance(ref, dict) and isinstance(ref.get("number"), str) and ref["number"].strip()
            }
            candidates = [deal["id"] for deal in deals if deal["invoiceNumber"].casefold() in refs]
            result.append({"id": row["id"], "date": row["date"], "amount": row["amount"],
                           "dealId": candidates[0] if len(candidates) == 1 else None})
        return result

    def save_deal(self, actor_id, client_id, payload, deal_id=None):
        with self.db.transaction(immediate=True) as conn:
            CrmAllocationRepository.require_client(conn, actor_id, client_id)
            previous = conn.execute("SELECT * FROM crm_deals WHERE id=? AND client_id=?", (deal_id, client_id)).fetchone()
            if deal_id is not None and not previous:
                raise ValueError("Сделка не найдена.")
            if previous and (type(payload.get("expectedVersion")) is not int or payload["expectedVersion"] != previous["version"]):
                raise ValueError("Конфликт версий. Обновите список сделок.")
            defaults = dict(previous) if previous else {"stage": "contacted", "amount": 0}
            values = {"title": defaults.get("title", ""), "invoiceNumber": defaults.get("invoice_number", ""), **payload}
            title = _text(values, "title", 250, True)
            invoice_number = _text(values, "invoiceNumber", 100)
            stage = payload.get("stage", defaults["stage"])
            amount = payload.get("amount", defaults["amount"])
            reason = _text(payload, "reason", 500, stage == "lost" and defaults["stage"] != "lost")
            comment = _text(payload, "comment", 4000)
            if stage not in STAGES or type(amount) is not int or not 0 <= amount <= 10**13:
                raise ValueError("Проверьте этап и сумму сделки.")
            offer_id = payload.get("offerId", defaults.get("offer_id"))
            invoice_id = payload.get("invoiceAssetId", defaults.get("invoice_asset_id"))
            offer = self._validate_link(conn, client_id, deal_id, offer_id, "commercial_offers", "offer_id", "1=1")
            invoice = self._validate_link(conn, client_id, deal_id, invoice_id, "client_document_assets", "invoice_asset_id", "role='source_invoice'")
            if stage == "offer_sent" and (not offer or not offer["sent_at"]):
                raise ValueError("Отметьте связанное КП отправленным в журнале КП.")
            if stage == "invoiced" and not invoice and not invoice_number:
                raise ValueError("Укажите номер выставленного счёта или приложите счёт из карточки клиента.")
            fields = (title, amount, stage, offer_id, invoice_id, invoice_number)
            if previous:
                conn.execute("""UPDATE crm_deals SET title=?,amount=?,stage=?,offer_id=?,invoice_asset_id=?,
                    invoice_number=?,version=version+1 WHERE id=?""", (*fields, deal_id))
            else:
                deal_id = conn.execute("""INSERT INTO crm_deals(client_id,title,amount,stage,offer_id,invoice_asset_id,invoice_number)
                    VALUES(?,?,?,?,?,?,?)""", (client_id, *fields)).lastrowid
            if not previous or stage != previous["stage"] or comment or reason:
                conn.execute("INSERT INTO crm_deal_activity(deal_id,manager_id,stage,amount,reason,comment,at) VALUES(?,?,?,?,?,?,?)",
                             (deal_id, actor_id, stage, amount, reason, comment, utc_now()))
            row = conn.execute(CURRENT_DEALS + " WHERE d.id=?", (deal_id,)).fetchone()
            return {"deal": self._deal(row)}

    @staticmethod
    def _validate_link(conn, client_id, deal_id, record_id, table, column, predicate):
        if record_id is None:
            return None
        if type(record_id) is not int:
            raise ValueError("Выберите документ клиента.")
        item = conn.execute(f"SELECT * FROM {table} WHERE id=? AND crm_client_id=? AND ({predicate})",
                            (record_id, client_id)).fetchone()
        if not item or conn.execute(f"SELECT 1 FROM crm_deals WHERE {column}=? AND id IS NOT ?", (record_id, deal_id)).fetchone():
            raise ValueError("Документ недоступен для этой сделки.")
        return item

    def report(self, actor_id, zone: ZoneInfo, start: date | None, end: date | None, *,
               manager_id: int | None, kind: ActivityKind, page: int, page_size: int, include_items: bool):
        now = datetime.now(timezone.utc)
        today = now.astimezone(zone).date()
        start = start or today
        end = end or start
        if end < start or (end - start).days > 92 or end.year == 9999 or start.year < 2:
            raise ValueError("Выберите период до 93 дней.")
        lower = datetime.combine(start, time.min, zone).astimezone(timezone.utc).isoformat()[:19]
        upper = datetime.combine(end + timedelta(days=1), time.min, zone).astimezone(timezone.utc).isoformat()[:19]
        with self.db.transaction() as conn:
            if not CrmAllocationRepository.can_view_company_records(conn, actor_id):
                raise PermissionError("Отчёт доступен только администратору.")
            activity = list(self._activity(conn, lower, upper, now.isoformat()[:19]))
            assigned = dict(conn.execute("""SELECT a.manager_user_id,count(*) FROM crm_client_allocations a
                JOIN crm_clients c ON c.id=a.client_id WHERE a.ended_at IS NULL AND a.manager_user_id IS NOT NULL
                AND c.is_inactive=0 AND c.crm_archived_at IS NULL GROUP BY a.manager_user_id""").fetchall())
            deals = [dict(row) for row in conn.execute(CURRENT_DEALS)]
            names = [dict(row) for row in conn.execute("""SELECT id,COALESCE(NULLIF(full_name,''),username) AS name,
                is_active AND role='user' AS activeManager FROM users ORDER BY name,id""")]
        by_manager = {}
        for row in activity:
            by_manager.setdefault(row["managerId"], []).append(row)
        deals_by_manager = {}
        for deal in deals:
            deals_by_manager.setdefault(deal["managerId"], []).append(deal)
        managers = [
            {"id": user["id"], "name": user["name"], "metrics": self._metrics(
                by_manager.get(user["id"], []), assigned.get(user["id"], 0), deals_by_manager.get(user["id"], []))}
            for user in names if user["activeManager"] or user["id"] in by_manager or user["id"] in deals_by_manager
        ]
        items = []
        if include_items:
            scope = activity if manager_id is None else by_manager.get(manager_id, [])
            matches = sorted((row for row in scope if self._matches(row, kind)),
                             key=lambda row: (row["at"], row["id"], row["kind"]), reverse=True)
            offset = (page - 1) * page_size
            items = matches[offset:offset + page_size + 1]
        return {"start": start, "end": end, "today": today, "timezone": zone.key, "managers": managers,
                "totals": self._metrics(activity, sum(assigned.values()), deals), "items": items[:page_size],
                "page": {"number": page, "size": page_size, "hasNext": len(items) > page_size}}

    @staticmethod
    def _matches(row, kind):
        if kind == "all":
            return True
        if kind == "contacts":
            return row["kind"] == "call" and row["outcome"] in ("reached", "refused")
        if kind == "callbacks":
            return row["kind"] == "call" and bool(row["dueAt"])
        if kind == "refusals":
            return row["outcome"] in ("refused", "lost") and row["isTransition"]
        if kind == "deals":
            return row["dealId"] is not None
        if kind == "promised":
            return bool(row["promisedOffer"])
        if kind == "won":
            return row["outcome"] == "won" and row["isTransition"]
        if kind in ("overdue", "completed"):
            return row["outcome"] == kind
        return row["kind"] == kind

    @staticmethod
    def _activity(conn, lower, upper, now):
        entries = conn.execute(f"""WITH {DEAL_HISTORY}, activity AS (
            SELECT 'call' AS kind,e.id,e.crm_client_id AS clientId,e.author_user_id AS managerId,
                e.created_at AS at,r.outcome,r.reason,r.comment,r.callback_at AS dueAt,r.promised_offer AS promisedOffer,
                NULL AS dealId,NULL AS title,0 AS amount,1 AS isTransition
            FROM crm_call_results r JOIN crm_events e ON e.id=r.event_id WHERE e.created_at>=? AND e.created_at<?
            UNION ALL
            SELECT 'deal',h.id,d.client_id,h.manager_id,h.at,
                CASE WHEN h.stage='offer_notice' THEN 'offer_sent' ELSE h.stage END,
                h.reason,h.comment,NULL,0,d.id,d.title,h.amount,coalesce(transitions.is_transition,0)
            FROM crm_deal_activity h JOIN crm_deals d ON d.id=h.deal_id
            LEFT JOIN deal_history transitions ON transitions.id=h.id WHERE h.at>=? AND h.at<?
            UNION ALL
            SELECT 'offer',o.id,d.client_id,COALESCE(o.created_by_user_id,h.manager_id),o.sent_at,
                'offer_sent','',COALESCE(o.notes,''),NULL,0,d.id,d.title,d.amount,0
            FROM crm_deals d JOIN commercial_offers o ON o.id=d.offer_id
            JOIN crm_deal_activity h ON h.id=(SELECT min(id) FROM crm_deal_activity WHERE deal_id=d.id)
            WHERE o.sent_at>=? AND o.sent_at<? AND NOT EXISTS (
                SELECT 1 FROM crm_deal_activity sent WHERE sent.deal_id=d.id
                    AND sent.stage IN ('offer_sent','offer_notice') AND sent.at=o.sent_at
            )
            UNION ALL
            SELECT 'task',r.id,r.crm_client_id,r.owner_user_id,
                CASE WHEN r.status='completed' THEN r.completed_at ELSE r.due_at END,
                CASE WHEN r.status='active' AND r.due_at<? THEN 'overdue' ELSE r.status END,
                '','',r.due_at,0,NULL,NULL,0,1
            FROM crm_reminders r WHERE
                (r.status='active' AND ((r.due_at>=? AND r.due_at<?) OR r.due_at<? OR (r.created_at>=? AND r.created_at<?))) OR
                (r.status='completed' AND r.completed_at>=? AND r.completed_at<?)
        ) SELECT a.*,COALESCE(NULLIF(c.document_name,''),NULLIF(c.full_name,''),c.name) AS clientName
          FROM activity a JOIN crm_clients c ON c.id=a.clientId""",
            (lower, upper, lower, upper, lower, upper, now, lower, upper, min(now, upper), lower, upper, lower, upper))
        for row in entries:
            yield dict(row)

    @staticmethod
    def _metrics(items, assigned, deals):
        calls = [row for row in items if row["kind"] == "call"]
        conversations = [row for row in calls if row["outcome"] in ("reached", "refused")]
        contacts = {row["clientId"] for row in conversations}
        tasks = [row for row in items if row["kind"] == "task"]
        won = {row["dealId"]: row for row in items if CrmPipelineRepository._matches(row, "won")}
        new_deals = {row["dealId"] for row in items if row["dealId"] is not None}
        converted = contacts & {deal["clientId"] for deal in won.values()}
        return {
            "assigned": assigned, "attempts": len(calls), "conversations": len(conversations), "contacts": len(contacts),
            "callbacks": sum(bool(row["dueAt"]) for row in calls),
            "promisedOffers": sum(bool(row["promisedOffer"]) for row in calls),
            "refusals": sum(CrmPipelineRepository._matches(row, "refusals") for row in items),
            "tasks": len(tasks), "completed": sum(row["outcome"] == "completed" for row in tasks),
            "overdue": sum(row["outcome"] == "overdue" for row in tasks),
            "deals": len(new_deals), "won": len(won), "wonAmount": sum(row["amount"] for row in won.values()),
            "conversion": round(100 * len(converted) / len(contacts), 1) if contacts else None,
            "stages": {stage: sum(deal["current_stage"] == stage for deal in deals) for stage in STAGES},
        }
