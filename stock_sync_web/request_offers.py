"""КП из заявки: связь `request_offers`, идемпотентность `commercial_offer_operations`, история заявки.

КП остаётся обычной записью журнала `commercial_offers` с прежней нумерацией. Модуль только
связывает его с заявкой, проверяет права и клиента заявки и пишет события. Сохранение КП ничего
не отправляет клиенту.
"""

from __future__ import annotations

import hashlib
import json
import re

from fastapi import APIRouter, Depends, HTTPException

from stock_sync_desktop.database import utc_now
from stock_sync_web.company_context import CompanyContext
from stock_sync_web.observer_access import can_view_admin_data
from stock_sync_web.request_board import RequestBoard
from stock_sync_web.request_lines import OPERATION_KEY
from stock_sync_web.stock_valuation import PrivateRoute

OTHER_BODY = "Эта отправка уже сохранила другое КП."
PRICE_MISSING = "Укажите клиентскую цену в каждой строке"


# --- идемпотентность ----------------------------------------------------------------------------

def require_operation_key(value):
    if not isinstance(value, str) or not re.fullmatch(OPERATION_KEY, value):
        raise HTTPException(422, "Некорректный ключ операции.")
    return value


def offer_payload_hash(payload):
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode()).hexdigest()


def find_operation_offer(conn, actor_id, operation_key, payload_hash):
    """id КП прежней отправки с тем же ключом; другое тело с тем же ключом → 409."""
    row = conn.execute(
        "SELECT offer_id, payload_hash FROM commercial_offer_operations WHERE actor_user_id = ? AND operation_key = ?",
        (actor_id, operation_key),
    ).fetchone()
    if row is None:
        return None
    if row["payload_hash"] != payload_hash:
        raise HTTPException(409, OTHER_BODY)
    return row["offer_id"]


def insert_operation(conn, actor_id, operation_key, offer_id, payload_hash):
    conn.execute(
        """INSERT INTO commercial_offer_operations(actor_user_id, operation_key, offer_id, payload_hash, created_at)
           VALUES (?, ?, ?, ?, ?)""",
        (actor_id, operation_key, offer_id, payload_hash, utc_now()),
    )


def require_client_prices(raw_lines):
    """Для КП из заявки у каждой строки должна быть клиентская цена (пустую не превращаем в 0)."""
    for raw in raw_lines or []:
        if not isinstance(raw, dict):
            continue
        if not str(raw.get("name") or "").strip() and not str(raw.get("article") or raw.get("sku") or "").strip():
            continue
        price = raw.get("priceVat", raw.get("price_vat", raw.get("price")))
        if price is None or (isinstance(price, str) and not price.strip()):
            raise HTTPException(422, PRICE_MISSING)


# --- связь с заявкой ----------------------------------------------------------------------------

class RequestOfferLink:
    """Заявка, к которой привязывается сохраняемое КП, и проверки «можно ли»."""

    def __init__(self, board: RequestBoard, request_id: int, client_source: str, client_id: int | None):
        self.board = board
        self.request_id = request_id
        self.client_source = str(client_source or "").strip().lower()
        self.client_id = client_id

    def check(self, conn):
        self.board.require_creator_role()
        row = self.board.require_request(conn, self.request_id, write=True)
        if row["archived_at"] is not None:
            raise HTTPException(409, "Заявка в архиве.")
        if row["client_id"] is None:
            raise HTTPException(409, "Привяжите клиента к заявке.")
        if self.client_source != "local" or self.client_id != row["client_id"]:
            raise HTTPException(409, "Клиент КП должен совпадать с клиентом заявки.")
        return row

    def link_in_tx(self, conn, offer_id, number):
        """В транзакции создания КП: связь, событие, отметка заявки и привязка к сделке без КП."""
        row = self.check(conn)
        now = utc_now()
        conn.execute(
            "INSERT INTO request_offers(offer_id, request_id, created_by_user_id, created_at) VALUES (?, ?, ?, ?)",
            (offer_id, self.request_id, self.board.actor_id, now),
        )
        conn.execute("UPDATE customer_requests SET updated_at = ? WHERE id = ?", (now, self.request_id))
        self.board.add_event(conn, self.request_id, "offer_created", f"Создано КП {number}")
        deal = conn.execute(
            """SELECT d.id, d.stage, d.amount FROM request_deals r JOIN crm_deals d ON d.id = r.deal_id
               WHERE r.request_id = ? AND d.offer_id IS NULL AND d.client_id = ?""",
            (self.request_id, row["client_id"]),
        ).fetchone()
        if deal is not None:
            conn.execute("UPDATE crm_deals SET offer_id = ?, version = version + 1 WHERE id = ?", (offer_id, deal["id"]))
            conn.execute(
                """INSERT INTO crm_deal_activity(deal_id, manager_id, stage, amount, reason, comment, at)
                   VALUES (?, ?, ?, ?, '', ?, ?)""",
                (deal["id"], self.board.actor_id, deal["stage"], deal["amount"], f"Привязано КП {number}", now),
            )


def record_offer_sent_in_tx(conn, offer_id, actor_id, actor_name):
    """«Отправлено» у связанного КП → событие заявки. Ничего не отправляет."""
    row = conn.execute(
        """SELECT r.request_id, o.number FROM request_offers r JOIN commercial_offers o ON o.id = r.offer_id
           WHERE r.offer_id = ?""",
        (offer_id,),
    ).fetchone()
    if row is None:
        return
    now = utc_now()
    conn.execute(
        """INSERT INTO request_events(request_id, kind, body, actor_user_id, actor_name, created_at)
           VALUES (?, 'offer_sent', ?, ?, ?, ?)""",
        (row["request_id"], f"КП {row['number']} отмечено отправленным", actor_id, actor_name or str(actor_id), now),
    )
    conn.execute("UPDATE customer_requests SET updated_at = ? WHERE id = ?", (now, row["request_id"]))


# --- чтение -------------------------------------------------------------------------------------

def offer_summary(conn, request_ids):
    """{request_id: {offer_count, latest_offer}} для каждого запрошенного id."""
    result = {request_id: {"offer_count": 0, "latest_offer": None} for request_id in request_ids}
    ids = list(result)
    for offset in range(0, len(ids), 500):
        batch = ids[offset:offset + 500]
        rows = conn.execute(
            f"""SELECT * FROM (
                    SELECT r.request_id, o.id, o.number, o.status, o.sent_at,
                           COUNT(*) OVER (PARTITION BY r.request_id) AS offer_count,
                           ROW_NUMBER() OVER (PARTITION BY r.request_id ORDER BY o.id DESC) AS position
                    FROM request_offers r JOIN commercial_offers o ON o.id = r.offer_id
                    WHERE r.request_id IN ({", ".join("?" for _ in batch)})
                ) WHERE position = 1""",
            batch,
        )
        for row in rows:
            result[row["request_id"]] = {
                "offer_count": row["offer_count"],
                "latest_offer": {
                    "id": row["id"], "number": row["number"], "status": row["status"], "sent_at": row["sent_at"] or None,
                },
            }
    return result


def _create_blocker(board: RequestBoard, row):
    if board.role not in {"admin", "user"} or not board._can_write(row):
        return "read_only"
    if row["archived_at"] is not None:
        return "archived"
    if row["client_id"] is None:
        return "no_client"
    return None


def create_request_offers_router(get_requests_context):
    router = APIRouter(prefix="/api/requests", tags=["requests"], route_class=PrivateRoute)

    @router.get("/{request_id}/offers")
    def list_offers(request_id: int, context: CompanyContext = Depends(get_requests_context)):
        board = RequestBoard(context)
        if board.role == "supplier":
            raise HTTPException(403, "КП заявки недоступны.")
        with board.db.transaction() as conn:
            conn.execute("BEGIN")
            row = board.require_request(conn, request_id)
            offers = [dict(offer) for offer in conn.execute(
                """SELECT o.id, o.number, o.status, o.sent_at, o.total_amount, o.line_count, o.created_at,
                          COALESCE(NULLIF(u.full_name, ''), u.username, '') AS created_by_name
                   FROM request_offers r JOIN commercial_offers o ON o.id = r.offer_id
                   LEFT JOIN users u ON u.id = o.created_by_user_id
                   WHERE r.request_id = ? ORDER BY o.id DESC""",
                (request_id,),
            )]
            blocker = _create_blocker(board, row)
        service, actor = context.service, context.actor
        is_admin = can_view_admin_data(actor)
        for offer in offers:
            # Правило видимости КП не меняется: ссылка открывается, если журнал отдал бы карточку.
            try:
                service.get_commercial_offer_for_user(offer_id=offer["id"], user_id=int(actor["id"]), is_admin=is_admin)
                offer["can_open"] = True
            except (PermissionError, ValueError, HTTPException):
                offer["can_open"] = False
            offer["sent_at"] = offer["sent_at"] or None
            offer["total_amount"] = float(offer["total_amount"] or 0)
            offer["line_count"] = int(offer["line_count"] or 0)
        return {"offers": offers, "can_create": blocker is None, "create_blocker": blocker}

    return router
