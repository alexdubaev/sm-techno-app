"""КП из заявки: связь `request_offers`, идемпотентность `commercial_offer_operations`, история заявки.

КП остаётся обычной записью журнала `commercial_offers` с прежней нумерацией. Модуль только
связывает его с заявкой, проверяет права и клиента заявки и пишет события. Сохранение КП ничего
не отправляет клиенту.
"""

from __future__ import annotations

import hashlib
import json
import re

from fastapi import APIRouter, Depends, HTTPException, Request

from stock_sync_desktop.database import utc_now
from stock_sync_web.company_context import CompanyContext
from stock_sync_web.observer_access import can_view_admin_data
from stock_sync_web.offer_actions import offer_stage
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

    def __init__(self, board: RequestBoard, request_id: int, client_source: str, client_id: int | None,
                 supply_answer_id: int | None = None, supply_snapshot_key: str | None = None):
        self.board = board
        self.request_id = request_id
        self.client_source = str(client_source or "").strip().lower()
        self.client_id = client_id
        self.supply_answer_id = supply_answer_id
        self.supply_snapshot_key = supply_snapshot_key

    def check(self, conn):
        self.board.require_creator_role()
        row = self.board.require_request(conn, self.request_id, write=True)
        if row["archived_at"] is not None:
            raise HTTPException(409, "Заявка в архиве.")
        if row["client_id"] is None:
            raise HTTPException(409, "Привяжите клиента к заявке.")
        if self.client_source != "local" or self.client_id != row["client_id"]:
            raise HTTPException(409, "Клиент КП должен совпадать с клиентом заявки.")
        if self.supply_answer_id is not None:
            from stock_sync_web.request_supply import offer_excel_sources, offer_excel_snapshot_key

            answered = conn.execute(
                "SELECT 1 FROM request_supply WHERE request_id = ? AND answered_at IS NOT NULL", (self.request_id,),
            ).fetchone()
            sources = offer_excel_sources(conn, self.request_id) if answered is not None else None
            if (sources is None or sources[0] != self.supply_answer_id or len(sources[1]) != 1
                    or offer_excel_snapshot_key(self.board.context.company_id, self.request_id, sources) != self.supply_snapshot_key):
                raise HTTPException(409, "Заявка или ответ снабжения изменились. Откройте черновик из Excel заново.")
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
        self.board.add_event(conn, self.request_id, "offer_created", number)
        deal = conn.execute(
            """SELECT d.id FROM request_deals r JOIN crm_deals d ON d.id = r.deal_id
               WHERE r.request_id = ? AND d.offer_id IS NULL AND d.client_id = ?""",
            (self.request_id, row["client_id"]),
        ).fetchone()
        if deal is not None:
            # Как ручная правка сделки: смена одного КП без этапа и комментария не пишет активность менеджера.
            # Связь видна в истории заявки (`offer_created`) и в карточке сделки.
            conn.execute("UPDATE crm_deals SET offer_id = ?, version = version + 1 WHERE id = ?", (offer_id, deal["id"]))


def record_offer_sent_in_tx(conn, offer_id, actor_id, actor_name, *, confirmed_at=None):
    """«Отправлено» у связанного КП → событие заявки. Ничего не отправляет.

    Ручная отметка записывает первый переход. Подтверждённая SMTP-отправка записывает событие операции.
    """
    row = conn.execute(
        """SELECT r.request_id, o.number, o.sent_at FROM request_offers r JOIN commercial_offers o ON o.id = r.offer_id
           WHERE r.offer_id = ?""",
        (offer_id,),
    ).fetchone()
    if row is None or (row["sent_at"] and not confirmed_at):
        return
    now = confirmed_at or utc_now()
    conn.execute(
        """INSERT INTO request_events(request_id, kind, body, actor_user_id, actor_name, created_at)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (row["request_id"], "offer_emailed" if confirmed_at else "offer_sent",
         row["number"], actor_id, actor_name or str(actor_id), now),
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
                    SELECT r.request_id, o.id, o.number, o.status, o.sent_at, o.first_sent_at,
                           (SELECT c.reason FROM commercial_offer_closures c WHERE c.offer_id = o.id) AS closure_reason,
                           EXISTS (SELECT 1 FROM commercial_offer_acceptances a
                                   WHERE a.offer_id = o.id AND a.status = 'active') AS accepted,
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
                    "stage": offer_stage({
                        "closure_reason": row["closure_reason"], "accepted_at": row["accepted"] or None,
                        "first_sent_at": row["first_sent_at"], "sent_at": row["sent_at"],
                    }),
                },
            }
    return result


def _client_blocker(board: RequestBoard, conn, client_id):
    """Те же проверки клиента, что у сохранения КП (`_require_legacy_client_access`, `_require_legacy_client_active`)."""
    client = conn.execute(
        "SELECT linked_counterparty_id, crm_owner_user_id, crm_archived_at FROM crm_clients WHERE id = ?", (client_id,),
    ).fetchone()
    if client is None:
        return "no_client_access"
    if not board.context.service.onec_enabled:
        from stock_sync_web.crm_allocation import CrmAllocationRepository

        try:
            CrmAllocationRepository.require_client(conn, board.actor_id, client_id)
        except (PermissionError, ValueError):
            return "no_client_access"
    elif (
        client["linked_counterparty_id"] is None and client["crm_owner_user_id"] is not None
        and int(client["crm_owner_user_id"]) != int(board.actor_id)
    ):
        return "no_client_access"
    if client["crm_archived_at"] is not None:
        return "client_archived"
    return None


def create_blocker(board: RequestBoard, conn, row):
    """Почему нельзя создать КП из заявки (None — можно). Кнопка видна только когда сохранение пройдёт."""
    if board.role not in {"admin", "user"} or not board._can_write(row):
        return "read_only"
    if row["archived_at"] is not None:
        return "archived"
    if row["client_id"] is None:
        return "no_client"
    return _client_blocker(board, conn, row["client_id"])


def create_request_offers_router(get_requests_context, bridge, bearer_token):
    router = APIRouter(prefix="/api/requests", tags=["requests"], route_class=PrivateRoute)

    @router.get("/{request_id}/offers")
    def list_offers(request_id: int, context: CompanyContext = Depends(get_requests_context)):
        from stock_sync_web.incoming_mail_reply import reply_status
        from stock_sync_web.request_supply import answer_workbooks, latest_answer_id

        board = RequestBoard(context)
        if board.role == "supplier":
            raise HTTPException(403, "КП заявки недоступны.")
        with board.db.transaction() as conn:
            conn.execute("BEGIN")
            row = board.require_request(conn, request_id)
            offers = [dict(offer) for offer in conn.execute(
                """SELECT o.id, o.number, o.status, o.sent_at, o.total_amount, o.line_count, o.created_at,
                          c.reason AS closure_reason, o.first_sent_at,
                          EXISTS (SELECT 1 FROM commercial_offer_acceptances a
                                  WHERE a.offer_id = o.id AND a.status = 'active') AS accepted,
                          COALESCE(NULLIF(u.full_name, ''), u.username, '') AS created_by_name
                   FROM request_offers r JOIN commercial_offers o ON o.id = r.offer_id
                   LEFT JOIN commercial_offer_closures c ON c.offer_id=o.id
                   LEFT JOIN users u ON u.id = o.created_by_user_id
                   WHERE r.request_id = ? ORDER BY o.id DESC""",
                (request_id,),
            )]
            blocker = create_blocker(board, conn, row)
            answered = conn.execute(
                "SELECT 1 FROM request_supply WHERE request_id = ? AND answered_at IS NOT NULL", (request_id,),
            ).fetchone()
            reply = reply_status(conn, board, request_id, answered) if blocker is None else None
            supply_excel = blocker is None and answered is not None and bool(
                answer_workbooks(conn, latest_answer_id(conn, request_id))
            )
        service, actor = context.service, context.actor
        is_admin = can_view_admin_data(actor)
        for offer in offers:
            # Правило видимости КП не меняется: ссылка открывается, если журнал отдал бы карточку.
            closed = offer["closure_reason"] is not None
            offer["stage"] = offer_stage({
                "closure_reason": offer["closure_reason"], "accepted_at": offer.pop("accepted") or None,
                "first_sent_at": offer.pop("first_sent_at"), "sent_at": offer["sent_at"],
            })
            try:
                bundle = service.get_commercial_offer_for_user(offer_id=offer["id"], user_id=int(actor["id"]), is_admin=is_admin)
                offer["can_open"] = True
                if reply and not closed and bundle["offer"].get("output_path"):
                    offer["mail_reply"] = reply
            except (PermissionError, ValueError, HTTPException):
                offer["can_open"] = False
            if not offer["can_open"]:
                # Причина закрытия чужого КП не раскрывается: стадия остаётся видимой всем.
                offer["closure_reason"] = None
            offer["sent_at"] = offer["sent_at"] or None
            offer["total_amount"] = float(offer["total_amount"] or 0)
            offer["line_count"] = int(offer["line_count"] or 0)
        return {"offers": offers, "can_create": blocker is None, "create_blocker": blocker,
                **({"supply_excel": True} if supply_excel else {})}

    @router.post("/{request_id}/offers/{offer_id}/reply")
    def launch_reply(request_id: int, offer_id: int, request: Request,
                     context: CompanyContext = Depends(get_requests_context)):
        return bridge.launch_reply(bearer_token(request.headers.get("authorization")), context, request_id, offer_id)

    return router
