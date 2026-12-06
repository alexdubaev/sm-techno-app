"""Согласие клиента по отправленному КП, проверка перед счётом и статус оплаты.

Согласие — отдельная запись со снимком выбранных строк КП (`commercial_offer_acceptances`,
`commercial_offer_acceptance_lines`); сам КП и его строки не меняются. Проверка перед счётом только
читает остатки, резервы и ответ снабжения: ничего не пишет в остатки, резервы, заказы и 1С.
Оплата — через адаптер `offer_payments`; без источника — «не сверено».
"""

from __future__ import annotations

import math
import sqlite3
from typing import Any

from fastapi import HTTPException

from stock_sync_desktop.database import utc_now
from stock_sync_web.company_context import CompanyContext
from stock_sync_web.offer_actions import NOT_FOUND, OFFER_CLOSED, OfferActions
from stock_sync_web.offer_payments import payment_status
from stock_sync_web.request_offers import offer_payload_hash, require_operation_key
from stock_sync_web.request_supply_terms import customer_lead_time

NOT_SENT = "Сначала отметьте отправку"
OTHER_BODY = "Эта отправка уже записала другое согласие."
ALREADY_ACCEPTED = "Согласие уже записано — отмените его, чтобы записать новое"
NO_LINES = "Отметьте хотя бы одну строку"
FOREIGN_LINE = "Строка не из этого КП"
TOO_MANY = "Количество больше, чем в КП"
NOTE_LIMIT = 500
STOCK_SOURCE = "Импорт остатков"
# Резерв приложения: счета, ещё не проведённые в 1С (то же правило, что при движении остатка).
RESERVING_ORDER_STATES = ("reserved", "sending_to_1c", "remote_created_pending_finalize", "remote_state_unknown")
PRICE_TOLERANCE = 0.005


def _actor_name(actor):
    return str(actor.get("full_name") or actor.get("username") or actor.get("id"))


def _float(value):
    return None if value is None else float(value)


def _qty(raw):
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not math.isfinite(float(raw)):
        raise HTTPException(422, "Укажите количество числом.")
    return float(raw)


class OfferAcceptance:
    """Согласие по КП компании. Читает тот, кто видит КП; пишет автор КП или admin."""

    def __init__(self, context: CompanyContext):
        self.context = context
        self.service = context.service
        self.db = context.service.db
        self.actions = OfferActions(context.service)

    # --- представление ----------------------------------------------------------------------------

    @staticmethod
    def _view(row, lines, offer_line_count) -> dict[str, Any]:
        items = [
            {
                "offerLineId": int(line["offer_line_id"]), "rowNo": int(line["row_no"]),
                "article": line["article"] or "", "name": line["name"] or "",
                "qtyOffered": float(line["qty_offered"]), "qtyAccepted": float(line["qty_accepted"]),
                "priceVat": _float(line["price_vat"]),
                "warehouseId": int(line["warehouse_id"]) if line["warehouse_id"] is not None else None,
                "warehouseName": line["warehouse_name"] or "",
            }
            for line in lines
        ]
        return {
            "id": int(row["id"]), "acceptedAt": row["accepted_at"], "actorName": row["actor_name"] or "",
            "note": row["note"] or "", "lineCount": len(items), "offerLineCount": int(offer_line_count),
            "lines": items,
            "totalAccepted": round(sum(item["qtyAccepted"] * (item["priceVat"] or 0) for item in items), 2),
        }

    def _active(self, conn, offer_id):
        row = conn.execute(
            "SELECT * FROM commercial_offer_acceptances WHERE offer_id = ? AND status = 'active'", (offer_id,),
        ).fetchone()
        return None if row is None else self._load(conn, row)

    def _load(self, conn, row):
        lines = conn.execute(
            "SELECT * FROM commercial_offer_acceptance_lines WHERE acceptance_id = ? ORDER BY row_no, offer_line_id",
            (row["id"],),
        ).fetchall()
        offer_line_count = conn.execute(
            "SELECT COUNT(*) FROM commercial_offer_lines WHERE offer_id = ?", (row["offer_id"],),
        ).fetchone()[0]
        return self._view(row, lines, offer_line_count)

    def _state(self, conn, offer) -> dict[str, Any]:
        acceptance = self._active(conn, int(offer["id"]))
        return {
            "acceptance": acceptance,
            "check": None if acceptance is None else self._check(conn, offer, acceptance),
            "payment": payment_status(
                conn, self.context.company_id, bool(self.service.onec_enabled), int(offer["id"]), acceptance,
            ),
        }

    # --- публичные операции -----------------------------------------------------------------------

    def get(self, actor, offer_id) -> dict[str, Any]:
        offer = self.actions._read(actor, offer_id)
        with self.db.connect() as conn:
            return self._state(conn, offer)

    def invoice_check(self, actor, offer_id) -> dict[str, Any] | None:
        offer = self.actions._read(actor, offer_id)
        with self.db.connect() as conn:
            acceptance = self._active(conn, int(offer_id))
            return None if acceptance is None else self._check(conn, offer, acceptance)

    def accept(self, actor, offer_id, lines, note: str, operation_key: str) -> dict[str, Any]:
        require_operation_key(operation_key)
        text = (note if isinstance(note, str) else "").strip()
        if len(text) > NOTE_LIMIT:
            raise HTTPException(422, f"Комментарий — до {NOTE_LIMIT} символов.")
        offer = self.actions._write(actor, offer_id)
        requested = self._requested_lines(lines)
        payload_hash = offer_payload_hash({"offerId": int(offer_id), "lines": requested, "note": text})
        actor_id = int(actor["id"])
        try:
            with self.db.transaction(immediate=True) as conn:
                replay = self._replay(conn, actor_id, operation_key, payload_hash, offer_id)
                if replay is not None:
                    return self._state(conn, offer)
                self._require_open_sent(conn, offer_id)
                offer_lines = {
                    int(row["id"]): row for row in conn.execute(
                        "SELECT * FROM commercial_offer_lines WHERE offer_id = ?", (offer_id,),
                    )
                }
                for item in requested:
                    line = offer_lines.get(item["lineId"])
                    if line is None:
                        raise HTTPException(422, FOREIGN_LINE)
                    if item["qty"] > float(line["qty"] or 0) + 1e-9:
                        raise HTTPException(422, TOO_MANY)
                now = utc_now()
                acceptance_id = conn.execute(
                    """INSERT INTO commercial_offer_acceptances(offer_id, status, note, actor_user_id, actor_name,
                           operation_key, payload_hash, accepted_at) VALUES (?, 'active', ?, ?, ?, ?, ?, ?)""",
                    (offer_id, text, actor_id, _actor_name(actor), operation_key, payload_hash, now),
                ).lastrowid
                for item in requested:
                    line = offer_lines[item["lineId"]]
                    conn.execute(
                        """INSERT INTO commercial_offer_acceptance_lines(acceptance_id, offer_line_id, row_no, item_id,
                               article, name, qty_offered, qty_accepted, price_vat, warehouse_id, warehouse_name)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (acceptance_id, int(line["id"]), int(line["row_no"]), line["item_id"], line["article"] or "",
                         line["name"] or line["article"] or "", float(line["qty"]), item["qty"], line["price_vat"],
                         line["warehouse_id"], line["warehouse_name_snapshot"] or ""),
                    )
                self._record_request_event(conn, offer_id, actor_id, _actor_name(actor), now)
                return self._state(conn, offer)
        except sqlite3.IntegrityError:
            # Параллельная отправка успела записать согласие: повтор того же ключа или занятое КП.
            with self.db.connect() as conn:
                if self._replay(conn, actor_id, operation_key, payload_hash, offer_id) is not None:
                    return self._state(conn, offer)
            raise HTTPException(409, ALREADY_ACCEPTED)

    def revoke(self, actor, offer_id, acceptance_id) -> dict[str, Any]:
        offer = self.actions._read(actor, offer_id)
        if type(acceptance_id) is not int or acceptance_id <= 0:
            raise HTTPException(422, "Не указано согласие.")
        actor_id = int(actor["id"])
        with self.db.transaction(immediate=True) as conn:
            row = conn.execute(
                "SELECT * FROM commercial_offer_acceptances WHERE id = ? AND offer_id = ?", (acceptance_id, offer_id),
            ).fetchone()
            if row is None:
                raise HTTPException(404, "Согласие не найдено.")
            allowed = actor.get("role") in {"admin", "user"} and (
                OfferActions.can_write(actor, offer) or int(row["actor_user_id"]) == actor_id
            )
            if not allowed:
                raise HTTPException(403, "Отменить согласие может его автор, автор КП или администратор.")
            if row["status"] != "active":
                raise HTTPException(409, "Согласие уже отменено")
            conn.execute(
                """UPDATE commercial_offer_acceptances SET status = 'revoked', revoked_at = ?, revoked_by_user_id = ?
                   WHERE id = ? AND status = 'active'""",
                (utc_now(), actor_id, acceptance_id),
            )
            return self._state(conn, offer)

    # --- согласие: проверки -----------------------------------------------------------------------

    @staticmethod
    def _requested_lines(lines) -> list[dict[str, Any]]:
        if not isinstance(lines, list) or not lines:
            raise HTTPException(422, NO_LINES)
        result: dict[int, float] = {}
        for raw in lines:
            line_id = raw.get("lineId") if isinstance(raw, dict) else None
            if type(line_id) is not int or line_id <= 0:
                raise HTTPException(422, FOREIGN_LINE)
            if line_id in result:
                raise HTTPException(422, "Строка указана дважды.")
            qty = _qty(raw.get("qty"))
            if qty <= 0:
                raise HTTPException(422, "Количество должно быть больше нуля.")
            result[line_id] = qty
        return [{"lineId": line_id, "qty": qty} for line_id, qty in sorted(result.items())]

    @staticmethod
    def _replay(conn, actor_id, operation_key, payload_hash, offer_id):
        row = conn.execute(
            "SELECT * FROM commercial_offer_acceptances WHERE actor_user_id = ? AND operation_key = ?",
            (actor_id, operation_key),
        ).fetchone()
        if row is None:
            return None
        if row["payload_hash"] != payload_hash or int(row["offer_id"]) != int(offer_id):
            raise HTTPException(409, OTHER_BODY)
        return row

    @staticmethod
    def _require_open_sent(conn, offer_id):
        if conn.execute("SELECT 1 FROM commercial_offer_closures WHERE offer_id = ?", (offer_id,)).fetchone():
            raise HTTPException(409, OFFER_CLOSED)
        if conn.execute(
            "SELECT 1 FROM commercial_offer_acceptances WHERE offer_id = ? AND status = 'active'", (offer_id,),
        ).fetchone():
            raise HTTPException(409, ALREADY_ACCEPTED)
        sent = conn.execute(
            "SELECT first_sent_at, sent_at FROM commercial_offers WHERE id = ?", (offer_id,),
        ).fetchone()
        if sent is None:
            raise HTTPException(404, NOT_FOUND)
        if not (sent["first_sent_at"] or sent["sent_at"]):
            raise HTTPException(409, NOT_SENT)

    @staticmethod
    def _record_request_event(conn, offer_id, actor_id, actor_name, now):
        """КП из заявки: событие заявки `offer_accepted` (тело — номер КП). Ничего не отправляет."""
        row = conn.execute(
            """SELECT r.request_id, o.number FROM request_offers r JOIN commercial_offers o ON o.id = r.offer_id
               WHERE r.offer_id = ?""",
            (offer_id,),
        ).fetchone()
        if row is None:
            return
        conn.execute(
            """INSERT INTO request_events(request_id, kind, body, actor_user_id, actor_name, created_at)
               VALUES (?, 'offer_accepted', ?, ?, ?, ?)""",
            (row["request_id"], row["number"], actor_id, actor_name, now),
        )
        conn.execute("UPDATE customer_requests SET updated_at = ? WHERE id = ?", (now, row["request_id"]))

    # --- проверка перед счётом (только чтение) ----------------------------------------------------

    def _supply_answers(self, conn, offer) -> dict[int, str]:
        """{item_id: срок поставки} из ответа снабжения по строкам заявки КП."""
        request_id = offer.get("request_id")
        if not request_id:
            return {}
        answers: dict[int, str] = {}
        for row in conn.execute(
            """SELECT item_id, supply_delivery_time FROM request_lines
               WHERE request_id = ? AND item_id IS NOT NULL AND TRIM(COALESCE(supply_delivery_time, '')) != ''
               ORDER BY position, id""",
            (request_id,),
        ):
            delivery = customer_lead_time(row["supply_delivery_time"])
            if delivery:
                answers.setdefault(int(row["item_id"]), delivery)
        return answers

    def _check(self, conn, offer, acceptance) -> dict[str, Any]:
        has_stock = conn.execute("SELECT 1 FROM item_warehouse_balances LIMIT 1").fetchone() is not None
        catalog_source = f"Каталог ({self.context.company_name or 'компания'}, остатков по складам нет)"
        answers = self._supply_answers(conn, offer)
        item_by_line = {
            int(row["offer_line_id"]): row["item_id"] for row in conn.execute(
                "SELECT offer_line_id, item_id FROM commercial_offer_acceptance_lines WHERE acceptance_id = ?",
                (acceptance["id"],),
            )
        }
        lines = [
            self._check_line(conn, line, item_by_line.get(line["offerLineId"]), has_stock, catalog_source, answers)
            for line in acceptance["lines"]
        ]
        return {"generatedAt": utc_now(), "lines": lines}

    @staticmethod
    def _check_line(conn, line, item_id, has_stock, catalog_source, answers) -> dict[str, Any]:
        agreed = line["priceVat"]
        warehouse_id = line["warehouseId"]
        current_price = warehouse_qty = reserved = total = updated_at = None
        flags: list[str] = []
        source = STOCK_SOURCE if has_stock else catalog_source
        item = None if item_id is None else conn.execute(
            "SELECT price, updated_at FROM items WHERE id = ?", (item_id,),
        ).fetchone()
        if item is None or not has_stock:
            flags.append("no_data")
        if item is not None and has_stock:
            total_row = conn.execute(
                """SELECT SUM(b.quantity) AS quantity, MAX(b.updated_at) AS updated_at
                   FROM item_warehouse_balances b JOIN warehouses w ON w.id = b.warehouse_id
                   WHERE b.item_id = ? AND w.is_active = 1""",
                (item_id,),
            ).fetchone()
            total = _float(total_row["quantity"])
            updated_at = total_row["updated_at"]
            balance = None if warehouse_id is None else conn.execute(
                """SELECT b.quantity, b.price, b.updated_at FROM item_warehouse_balances b
                   JOIN warehouses w ON w.id = b.warehouse_id
                   WHERE b.item_id = ? AND b.warehouse_id = ? AND w.is_active = 1""",
                (item_id, warehouse_id),
            ).fetchone()
            if balance is None:
                flags.append("warehouse_missing")
            else:
                current_price = _float(balance["price"])
                warehouse_qty = float(balance["quantity"] or 0)
                updated_at = balance["updated_at"]
                reserved = float(conn.execute(
                    f"""SELECT COALESCE(SUM(r.quantity), 0) FROM order_reservations r JOIN orders o ON o.id = r.order_id
                        WHERE r.item_id = ? AND r.warehouse_id = ?
                          AND o.status IN ({', '.join('?' for _ in RESERVING_ORDER_STATES)})""",
                    (item_id, warehouse_id, *RESERVING_ORDER_STATES),
                ).fetchone()[0])
                if warehouse_qty - reserved < line["qtyAccepted"] - 1e-9:
                    flags.append("qty_short")
        elif item is not None:
            # Компания без складских остатков: цена — из каталога, остатков нет.
            current_price = _float(item["price"])
            updated_at = item["updated_at"]
        if current_price is not None and agreed is not None and abs(current_price - agreed) > PRICE_TOLERANCE:
            flags.append("price_changed")
        delivery = answers.get(item_id, "") if item_id is not None else ""
        return {
            "offerLineId": line["offerLineId"], "name": line["name"], "qtyAccepted": line["qtyAccepted"],
            "agreedPriceVat": agreed, "warehouseId": warehouse_id, "warehouseName": line["warehouseName"],
            "currentPriceVat": current_price, "warehouseQty": warehouse_qty, "appReservedQty": reserved,
            "totalStockQty": total,
            "confirmed": "supply_answer" if delivery else "needs_check", "supplyDeliveryTime": delivery,
            "source": source, "sourceUpdatedAt": updated_at, "flags": flags,
        }
