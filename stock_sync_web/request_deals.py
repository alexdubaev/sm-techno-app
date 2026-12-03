"""Canonical local deals attached to a company request."""

from fastapi import APIRouter, Depends, HTTPException

from stock_sync_desktop.database import utc_now
from stock_sync_web.company_context import CompanyContext
from stock_sync_web.request_board import RequestBoard
from stock_sync_web.stock_valuation import PrivateRoute


def migrate(conn):
    conn.execute(
        """CREATE TABLE IF NOT EXISTS request_deals (
            request_id INTEGER PRIMARY KEY REFERENCES customer_requests(id) ON DELETE CASCADE,
            deal_id INTEGER NOT NULL UNIQUE REFERENCES crm_deals(id)
        )"""
    )


def _linked_deal(conn, request_id):
    return conn.execute(
        """SELECT d.id, d.client_id, d.title,
                  CASE WHEN o.sent_at IS NOT NULL AND d.stage IN ('contacted','requested')
                      THEN 'offer_sent' ELSE d.stage END AS stage
           FROM request_deals r
           JOIN crm_deals d ON d.id = r.deal_id
           LEFT JOIN commercial_offers o ON o.id = d.offer_id
           WHERE r.request_id = ?""",
        (request_id,),
    ).fetchone()


def _result(deal=None, *, supplier=False, can_create=False):
    summary = None
    if deal is not None:
        summary = {"id": deal["id"]}
        if not supplier:
            summary.update(title=deal["title"], stage=deal["stage"])
    return {"deal": summary, "canCreate": can_create}


def create_request_deals_router(get_requests_context):
    router = APIRouter(prefix="/api/requests", tags=["requests"], route_class=PrivateRoute)

    def board(context: CompanyContext = Depends(get_requests_context)):
        return RequestBoard(context)

    @router.get("/{request_id}/deal")
    def get_deal(request_id: int, repo: RequestBoard = Depends(board)):
        supplier = repo.role == "supplier"
        supply_acl = None
        if supplier:
            from stock_sync_web.request_supply import request_was_sent
            supply_acl = request_was_sent
        with repo.db.transaction() as conn:
            conn.execute("BEGIN")
            row = repo.require_request(conn, request_id, supply=supply_acl)
            if supplier:
                deal = conn.execute(
                    "SELECT deal_id AS id FROM request_deals WHERE request_id = ?", (request_id,),
                ).fetchone()
                return _result(deal, supplier=True)
            deal = _linked_deal(conn, request_id)
            if deal is not None or not repo.request_record(row)["can_write"] or row["client_id"] is None:
                return _result(deal)
            try:
                repo.require_client(conn, row["client_id"])
            except HTTPException as exc:
                if exc.status_code != 404:
                    raise
                return _result()
            return _result(can_create=True)

    @router.post("/{request_id}/deal")
    def convert(request_id: int, repo: RequestBoard = Depends(board)):
        repo.require_creator_role()
        with repo.db.transaction(immediate=True) as conn:
            row = repo.require_request(conn, request_id, write=True)
            deal = _linked_deal(conn, request_id)
            client_id = deal["client_id"] if deal is not None else row["client_id"]
            if client_id is None:
                raise HTTPException(409, "Привяжите клиента к заявке.")
            if deal is None and row["archived_at"] is not None:
                raise HTTPException(409, "Заявка в архиве.")
            repo.require_client(conn, client_id)
            if deal is not None:
                return _result(deal)

            title = row["title"] or row["contact_name"]
            cursor = conn.execute(
                "INSERT INTO crm_deals(client_id, title, amount, stage) VALUES (?, ?, 0, 'requested')",
                (client_id, title),
            )
            deal_id = cursor.lastrowid
            now = utc_now()
            conn.execute(
                """INSERT INTO crm_deal_activity(deal_id, manager_id, stage, amount, reason, comment, at)
                   VALUES (?, ?, 'requested', 0, '', '', ?)""",
                (deal_id, repo.actor_id, now),
            )
            conn.execute("INSERT INTO request_deals(request_id, deal_id) VALUES (?, ?)", (request_id, deal_id))
            conn.execute("UPDATE customer_requests SET updated_at = ? WHERE id = ?", (now, request_id))
            repo.add_event(conn, request_id, "deal_created", f"Сделка №{deal_id}")
            return _result({"id": deal_id, "title": title, "stage": "requested"})

    return router
