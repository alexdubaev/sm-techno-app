"""Позиции заявки: товар, количество, склад, продажная цена прайса и цены снабжения.

Модуль владеет таблицами `request_lines` и `request_line_batches`. Название, склад, цена и остаток
берутся сервером из БД выбранной компании; цене от клиента сервер не доверяет. Позиции ничего не
резервируют и не пишут в остатки.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from stock_sync_desktop.database import utc_now
from stock_sync_web.company_context import CompanyContext
from stock_sync_web.request_board import RequestBoard
from stock_sync_web.request_supply_terms import customer_lead_time
from stock_sync_web.stock_valuation import PrivateRoute
from stock_sync_web.warehouse_client_price import SETTING_PREFIX as WAREHOUSE_PRICE_SETTING
from stock_sync_web.warehouse_client_price import item_hidden_from_client_price

MAX_BATCH = 100
MAX_LINES = 300
MAX_QUOTES = MAX_LINES
OPERATION_KEY = r"^[A-Za-z0-9_-]{8,128}$"
TOO_MANY = "Слишком много позиций в заявке"
QUOTES_BODY = "Цены по позициям"

_SCHEMA = (
    """CREATE TABLE IF NOT EXISTS request_line_batches (
        id INTEGER PRIMARY KEY,
        request_id INTEGER NOT NULL REFERENCES customer_requests(id) ON DELETE CASCADE,
        actor_user_id INTEGER NOT NULL,
        operation_key TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (request_id, actor_user_id, operation_key)
    )""",
    """CREATE TABLE IF NOT EXISTS request_lines (
        id INTEGER PRIMARY KEY,
        request_id INTEGER NOT NULL REFERENCES customer_requests(id) ON DELETE CASCADE,
        batch_id INTEGER REFERENCES request_line_batches(id) ON DELETE SET NULL,
        position INTEGER NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('stock', 'catalog', 'price', 'valuation', 'manual')),
        item_id INTEGER,
        article TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        brand TEXT NOT NULL DEFAULT '',
        unit_name TEXT NOT NULL DEFAULT '',
        qty REAL NOT NULL CHECK (qty > 0),
        warehouse_id INTEGER,
        warehouse_name TEXT NOT NULL DEFAULT '',
        stock_qty_snapshot REAL,
        sale_price_vat REAL,
        price_source TEXT NOT NULL CHECK (price_source IN ('warehouse', 'catalog', 'none')),
        needs_supply INTEGER NOT NULL DEFAULT 0 CHECK (needs_supply IN (0, 1)),
        note TEXT NOT NULL DEFAULT '',
        supply_purchase_price_vat REAL,
        supply_delivery_time TEXT NOT NULL DEFAULT '',
        supply_note TEXT NOT NULL DEFAULT '',
        supply_answer_message_id INTEGER REFERENCES request_messages(id) ON DELETE SET NULL,
        added_by_user_id INTEGER,
        added_by_name TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS request_lines_request_idx ON request_lines(request_id, position)",
    """CREATE TABLE IF NOT EXISTS request_offers (
        offer_id INTEGER PRIMARY KEY REFERENCES commercial_offers(id) ON DELETE CASCADE,
        request_id INTEGER NOT NULL REFERENCES customer_requests(id) ON DELETE CASCADE,
        created_by_user_id INTEGER,
        created_at TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS request_offers_request_idx ON request_offers(request_id)",
    """CREATE TABLE IF NOT EXISTS commercial_offer_operations (
        actor_user_id INTEGER NOT NULL,
        operation_key TEXT NOT NULL,
        offer_id INTEGER NOT NULL REFERENCES commercial_offers(id) ON DELETE CASCADE,
        payload_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (actor_user_id, operation_key)
    )""",
)
_MIGRATION_OBJECTS = {
    "request_line_batches", "request_lines", "request_lines_request_idx",
    "request_offers", "request_offers_request_idx", "commercial_offer_operations",
}


def migrate(conn):
    """Аддитивная миграция `2026-12-05-request-offers-v1`: только новые таблицы и индексы."""
    for statement in _SCHEMA:
        conn.execute(statement)


def migration_present(conn):
    return _MIGRATION_OBJECTS <= {row["name"] for row in conn.execute("SELECT name FROM sqlite_master")}


class RequestLineInput(BaseModel):
    # Лишние поля (например, цена с клиента) игнорируются: цену определяет сервер.
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)

    source: Literal["stock", "catalog", "price", "valuation", "manual"]
    item_id: int | None = Field(default=None, gt=0)
    warehouse_id: int | None = Field(default=None, gt=0)
    qty: float = Field(gt=0, le=1_000_000, allow_inf_nan=False)
    needs_supply: bool | None = None
    note: str = Field(default="", max_length=500)
    name: str = Field(default="", max_length=300)
    article: str = Field(default="", max_length=120)
    brand: str = Field(default="", max_length=120)


class AddLines(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation_key: str = Field(pattern=OPERATION_KEY)
    lines: list[RequestLineInput] = Field(min_length=1, max_length=MAX_LINES + 1)


class PreviewLines(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lines: list[RequestLineInput] = Field(min_length=1, max_length=MAX_BATCH)


class LinePatch(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    qty: float | None = Field(default=None, gt=0, le=1_000_000, allow_inf_nan=False)
    needs_supply: bool | None = None
    note: str | None = Field(default=None, max_length=500)


class SupplyLineQuote(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    line_id: int | None = Field(gt=0)
    purchase_price_vat: float | None = Field(default=None, ge=0, le=1e12, allow_inf_nan=False)
    delivery_time: str = Field(default="", max_length=120)
    note: str = Field(default="", max_length=500)

    def has_content(self):
        return self.purchase_price_vat is not None or bool(self.delivery_time) or bool(self.note)


def parse_line_quotes(raw):
    """`line_quotes` из формы ответа снабжения: JSON-массив цитат по позициям."""
    if raw is None or raw == "":
        return []
    try:
        data = json.loads(raw)
        if not isinstance(data, list) or len(data) > MAX_QUOTES:
            raise ValueError
        return [SupplyLineQuote.model_validate(item) for item in data]
    except (ValueError, ValidationError):
        raise HTTPException(422, "Проверьте цены по позициям.") from None


def parse_line_inputs(raw_lines, operation_key, key_pattern=OPERATION_KEY):
    """Позиции из `POST /api/requests`: None/[] — заявка без позиций."""
    if not raw_lines:
        return []
    if len(raw_lines) > MAX_BATCH:
        raise HTTPException(422, TOO_MANY)
    if not re.fullmatch(key_pattern, operation_key):
        raise HTTPException(422, "Проверьте ключ операции.")
    try:
        return _line_inputs(raw_lines)
    except ValidationError:
        raise HTTPException(422, "Проверьте позиции заявки.") from None


def _line_inputs(lines):
    return [line if isinstance(line, RequestLineInput) else RequestLineInput.model_validate(line) for line in lines]


def _payload_hash(lines):
    canonical = json.dumps([line.model_dump() for line in lines], ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(canonical.encode()).hexdigest()


def line_summary(conn, request_ids):
    """{request_id: {line_count, lines_need_supply}} для каждого запрошенного id."""
    result = {request_id: {"line_count": 0, "lines_need_supply": 0} for request_id in request_ids}
    ids = list(result)
    for offset in range(0, len(ids), 500):
        batch = ids[offset:offset + 500]
        rows = conn.execute(
            f"""SELECT request_id, COUNT(*) AS line_count, COALESCE(SUM(needs_supply), 0) AS lines_need_supply
                FROM request_lines WHERE request_id IN ({", ".join("?" for _ in batch)}) GROUP BY request_id""",
            batch,
        )
        for row in rows:
            result[row["request_id"]] = {"line_count": row["line_count"], "lines_need_supply": row["lines_need_supply"]}
    return result


def _serialize(row, *, supplier=False):
    return {
        "id": row["id"], "position": row["position"], "source": row["source"], "item_id": row["item_id"],
        "article": row["article"], "name": row["name"], "brand": row["brand"], "unit_name": row["unit_name"],
        "qty": row["qty"], "warehouse_id": row["warehouse_id"], "warehouse_name": row["warehouse_name"],
        "stock_qty_snapshot": row["stock_qty_snapshot"],
        "sale_price_vat": None if supplier else row["sale_price_vat"],
        "price_source": None if supplier else row["price_source"],
        "needs_supply": bool(row["needs_supply"]), "note": row["note"],
        "supply_purchase_price_vat": row["supply_purchase_price_vat"] if supplier else None,
        "supply_delivery_time": row["supply_delivery_time"] if supplier else customer_lead_time(row["supply_delivery_time"]),
        "supply_note": row["supply_note"] if supplier else "",
        "created_at": row["created_at"], "updated_at": row["updated_at"],
    }


def _require_active(row):
    if row["archived_at"] is not None:
        raise HTTPException(409, "Заявка в архиве.")


class RequestLines:
    def __init__(self, db, board: RequestBoard):
        self.db = db
        self.board = board

    # --- чтение -------------------------------------------------------------------------------

    def _rows(self, conn, request_id, *, supplier=False):
        condition = " AND needs_supply = 1" if supplier else ""
        return [_serialize(row, supplier=supplier) for row in conn.execute(
            f"SELECT * FROM request_lines WHERE request_id = ?{condition} ORDER BY position, id", (request_id,),
        )]

    def list(self, request_id):
        supplier = self.board.role == "supplier"
        from stock_sync_web.request_supply import request_was_sent

        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            row = self.board.require_request(conn, request_id, supply=request_was_sent if supplier else None)
            can_edit = not supplier and row["archived_at"] is None and self.board._can_write(row)
            # Общий счёт позиций (и для снабженца, которому видны только отмеченные): форма ответа показывает
            # «Цену по заявке» только у заявки без позиций.
            line_count = line_summary(conn, [request_id])[request_id]["line_count"]
            return {"lines": self._rows(conn, request_id, supplier=supplier), "can_edit": can_edit, "line_count": line_count}

    def summary(self, conn, request_ids):
        return line_summary(conn, request_ids)

    # --- добавление ---------------------------------------------------------------------------

    def _writable(self, conn, request_id):
        self.board.require_creator_role()
        row = self.board.require_request(conn, request_id, write=True)
        return row

    def add(self, request_id, lines, operation_key):
        with self.db.transaction(immediate=True) as conn:
            added = self.add_in_tx(conn, request_id, lines, operation_key)
            return {"lines": self._rows(conn, request_id), "added_ids": added}

    def add_in_tx(self, conn, request_id, lines, operation_key):
        """Добавить позиции в открытой транзакции; повтор с тем же ключом и телом возвращает те же id."""
        row = self._writable(conn, request_id)
        lines = _line_inputs(lines)
        payload_hash = _payload_hash(lines)
        batch = conn.execute(
            "SELECT id, payload_hash FROM request_line_batches WHERE request_id = ? AND actor_user_id = ? AND operation_key = ?",
            (request_id, self.board.actor_id, operation_key),
        ).fetchone()
        if batch is not None:
            if batch["payload_hash"] != payload_hash:
                raise HTTPException(409, "Эта отправка уже добавила другие позиции.")
            return [line["id"] for line in conn.execute(
                "SELECT id FROM request_lines WHERE batch_id = ? ORDER BY position, id", (batch["id"],),
            )]
        _require_active(row)
        if not lines:
            raise HTTPException(422, "Добавьте позиции.")
        existing = conn.execute("SELECT COUNT(*) FROM request_lines WHERE request_id = ?", (request_id,)).fetchone()[0]
        if len(lines) > MAX_BATCH or existing + len(lines) > MAX_LINES:
            raise HTTPException(422, TOO_MANY)
        resolved = [self._resolve(conn, line) for line in lines]
        now = utc_now()
        batch_id = conn.execute(
            """INSERT INTO request_line_batches(request_id, actor_user_id, operation_key, payload_hash, created_at)
               VALUES (?, ?, ?, ?, ?) RETURNING id""",
            (request_id, self.board.actor_id, operation_key, payload_hash, now),
        ).fetchone()["id"]
        added = [self._insert(conn, request_id, values, now, batch_id=batch_id) for values in resolved]
        self._touch(conn, request_id, now)
        self.board.add_event(conn, request_id, "lines_added", str(len(added)))
        return added

    def _insert(self, conn, request_id, values, now, *, batch_id=None):
        position = conn.execute(
            "SELECT COALESCE(MAX(position), 0) + 1 FROM request_lines WHERE request_id = ?", (request_id,),
        ).fetchone()[0]
        columns = {
            **values, "request_id": request_id, "batch_id": batch_id, "position": position,
            "added_by_user_id": self.board.actor_id, "added_by_name": self.board.actor_name,
            "created_at": now, "updated_at": now,
        }
        names = ", ".join(columns)
        marks = ", ".join("?" for _ in columns)
        return conn.execute(
            f"INSERT INTO request_lines({names}) VALUES ({marks}) RETURNING id", tuple(columns.values()),
        ).fetchone()["id"]

    def _resolve(self, conn, line: RequestLineInput):
        """Название, склад, цена и остаток позиции — из БД компании по `item_id`/`warehouse_id`."""
        if line.source == "manual":
            if line.item_id is not None or line.warehouse_id is not None or not line.name:
                raise HTTPException(422, "Укажите название ручной позиции.")
            return {
                "source": "manual", "item_id": None, "article": line.article, "name": line.name, "brand": line.brand,
                "unit_name": "", "qty": line.qty, "warehouse_id": None, "warehouse_name": "",
                "stock_qty_snapshot": None, "sale_price_vat": None, "price_source": "none",
                "needs_supply": 1 if line.needs_supply is None else int(line.needs_supply), "note": line.note,
            }
        if line.item_id is None:
            raise HTTPException(422, "Укажите товар позиции.")
        item = conn.execute(
            """SELECT id, sku, name, print_name, category_name, unit_name, price
               FROM items WHERE id = ? AND is_local = 1""",
            (line.item_id,),
        ).fetchone()
        if item is None:
            raise HTTPException(422, "Товар позиции не найден")
        warehouse_name = ""
        if line.warehouse_id is not None:
            balance = conn.execute(
                """SELECT b.quantity, b.price, w.name,
                          COALESCE((SELECT value FROM app_settings WHERE key = ?), '1') = '1' AS in_client_price
                   FROM item_warehouse_balances b JOIN warehouses w ON w.id = b.warehouse_id AND w.is_active = 1
                   WHERE b.item_id = ? AND b.warehouse_id = ?""",
                (f"{WAREHOUSE_PRICE_SETTING}{line.warehouse_id}", line.item_id, line.warehouse_id),
            ).fetchone()
            if balance is None:
                raise HTTPException(422, "Склад позиции не найден")
            warehouse_name = balance["name"]
            stock = balance["quantity"]
            confirmed = balance["in_client_price"] and (balance["price"] or 0) > 0
            price, source = (float(balance["price"]), "warehouse") if confirmed else (None, "none")
        else:
            stock = None
            if self.board.context.service.onec_enabled:
                total = conn.execute("SELECT quantity FROM stock_balances WHERE item_id = ?", (line.item_id,)).fetchone()
                stock = total["quantity"] if total is not None else None
            # Правило клиентского прайса (`filter_client_price_rows`): товар, все склады которого исключены из
            # клиентского прайса, не получает и цену каталога.
            confirmed = (item["price"] or 0) > 0 and not item_hidden_from_client_price(conn, line.item_id)
            price, source = (float(item["price"]), "catalog") if confirmed else (None, "none")
        # Цены прайса и склада хранятся «с НДС» (как `price_vat` в КП и в `generate_article_offer`).
        return {
            "source": line.source, "item_id": item["id"], "article": item["sku"] or "",
            "name": item["print_name"] or item["name"] or "", "brand": item["category_name"] or "",
            "unit_name": item["unit_name"] or "", "qty": line.qty, "warehouse_id": line.warehouse_id,
            "warehouse_name": warehouse_name, "stock_qty_snapshot": stock, "sale_price_vat": price,
            "price_source": source,
            "needs_supply": int(price is None) if line.needs_supply is None else int(line.needs_supply),
            "note": line.note,
        }

    def preview(self, lines):
        """Цена, склад и остаток будущих позиций по тому же правилу, что и при добавлении; ничего не пишет.

        Показ «Выбранных позиций» и подсказка цены в редакторе КП берут цену отсюда, чтобы не расходиться
        с тем, что сохранит сервер (например, у склада, исключённого из клиентского прайса).
        """
        self.board.require_creator_role()
        result = []
        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            for line in _line_inputs(lines):
                try:
                    values = self._resolve(conn, line)
                except HTTPException as exc:
                    result.append({"item_id": line.item_id, "warehouse_id": line.warehouse_id, "error": exc.detail})
                    continue
                result.append({
                    "item_id": values["item_id"], "warehouse_id": values["warehouse_id"], "name": values["name"],
                    "warehouse_name": values["warehouse_name"], "stock_qty_snapshot": values["stock_qty_snapshot"],
                    "sale_price_vat": values["sale_price_vat"], "price_source": values["price_source"],
                    "needs_supply": bool(values["needs_supply"]),
                })
        return {"lines": result}

    # --- изменение и удаление -----------------------------------------------------------------

    def _line(self, conn, request_id, line_id):
        line = conn.execute(
            "SELECT * FROM request_lines WHERE id = ? AND request_id = ?", (line_id, request_id),
        ).fetchone()
        if line is None:
            raise HTTPException(404, "Позиция не найдена.")
        return line

    @staticmethod
    def _touch(conn, request_id, now):
        conn.execute("UPDATE customer_requests SET updated_at = ? WHERE id = ?", (now, request_id))

    def update(self, request_id, line_id, patch):
        patch = patch if isinstance(patch, LinePatch) else LinePatch.model_validate(patch)
        with self.db.transaction(immediate=True) as conn:
            row = self._writable(conn, request_id)
            _require_active(row)
            line = self._line(conn, request_id, line_id)
            changes = {}
            if patch.qty is not None and patch.qty != line["qty"]:
                changes["qty"] = patch.qty
            if patch.needs_supply is not None and int(patch.needs_supply) != line["needs_supply"]:
                changes["needs_supply"] = int(patch.needs_supply)
            if patch.note is not None and patch.note != line["note"]:
                changes["note"] = patch.note
            if changes:
                now = utc_now()
                assignments = ", ".join(f"{column} = ?" for column in changes)
                line = conn.execute(
                    f"UPDATE request_lines SET {assignments}, updated_at = ? WHERE id = ? RETURNING *",
                    (*changes.values(), now, line_id),
                ).fetchone()
                self._touch(conn, request_id, now)
                self.board.add_event(conn, request_id, "line_changed", f"«{line['name']}»")
            return {"line": _serialize(line)}

    def delete(self, request_id, line_id):
        with self.db.transaction(immediate=True) as conn:
            row = self._writable(conn, request_id)
            _require_active(row)
            line = self._line(conn, request_id, line_id)
            conn.execute("DELETE FROM request_lines WHERE id = ?", (line_id,))
            self._touch(conn, request_id, utc_now())
            self.board.add_event(conn, request_id, "line_removed", f"«{line['name']}»")
            return {"ok": True}

    # --- ответ снабжения ----------------------------------------------------------------------

    def apply_supply_quotes_in_tx(self, conn, request_id, message_id, quotes):
        """Записать закупочные цены снабжения на отмеченные позиции; продажная цена не меняется.

        `line_id: None` допустим одной записью только у заявки без позиций: создаётся одна ручная позиция.
        Возвращает число записанных позиций.
        """
        quotes = [quote if isinstance(quote, SupplyLineQuote) else SupplyLineQuote.model_validate(quote) for quote in quotes]
        quotes = [quote for quote in quotes if quote.has_content()]
        if not quotes:
            return 0
        now = utc_now()
        loose = [quote for quote in quotes if quote.line_id is None]
        if loose:
            has_lines = conn.execute("SELECT 1 FROM request_lines WHERE request_id = ? LIMIT 1", (request_id,)).fetchone()
            if has_lines is not None or len(quotes) != 1:
                raise HTTPException(422, "Укажите цену по позициям")
            row = conn.execute("SELECT title FROM customer_requests WHERE id = ?", (request_id,)).fetchone()
            quote = loose[0]
            self._insert(conn, request_id, {
                "source": "manual", "item_id": None, "article": "", "name": (row["title"] or "").strip() or "Позиция по заявке",
                "brand": "", "unit_name": "", "qty": 1, "warehouse_id": None, "warehouse_name": "",
                "stock_qty_snapshot": None, "sale_price_vat": None, "price_source": "none", "needs_supply": 1, "note": "",
                "supply_purchase_price_vat": quote.purchase_price_vat, "supply_delivery_time": quote.delivery_time,
                "supply_note": quote.note, "supply_answer_message_id": message_id,
            }, now)
            self._touch(conn, request_id, now)
            self.board.add_event(conn, request_id, "lines_added", "1")
            return 1
        line_ids = [quote.line_id for quote in quotes]
        if len(set(line_ids)) != len(line_ids):
            raise HTTPException(422, "Проверьте цены по позициям.")
        marks = ", ".join("?" for _ in line_ids)
        flagged = {row["id"] for row in conn.execute(
            f"SELECT id FROM request_lines WHERE request_id = ? AND needs_supply = 1 AND id IN ({marks})",
            (request_id, *line_ids),
        )}
        if flagged != set(line_ids):
            raise HTTPException(422, "Позиция не запрошена у снабжения")
        conn.executemany(
            """UPDATE request_lines SET supply_purchase_price_vat = ?, supply_delivery_time = ?, supply_note = ?,
                   supply_answer_message_id = ?, updated_at = ? WHERE id = ?""",
            [(quote.purchase_price_vat, quote.delivery_time, quote.note, message_id, now, quote.line_id) for quote in quotes],
        )
        return len(quotes)

    @staticmethod
    def quotes_match(conn, request_id, message_id, quotes):
        """Повтор ответа с тем же ключом: не расходятся ли цитаты с тем, что этот ответ записал.

        Сверяются только позиции, которые по-прежнему хранят цены этого ответа. Позицию, которую менеджер
        потом удалил (или которой снабжение позже ответило заново), повтор не проверяет: иначе честный
        повтор после сбоя сети получил бы 409.
        """
        quotes = [quote for quote in quotes if quote.has_content()]
        stored = {row["id"]: row for row in conn.execute(
            """SELECT id, supply_purchase_price_vat, supply_delivery_time, supply_note FROM request_lines
               WHERE request_id = ? AND supply_answer_message_id = ?""",
            (request_id, message_id),
        )}

        def same(row, quote):
            return (row["supply_purchase_price_vat"], row["supply_delivery_time"], row["supply_note"]) == (
                quote.purchase_price_vat, quote.delivery_time, quote.note)

        loose = [quote for quote in quotes if quote.line_id is None]
        if loose:
            # Одна цитата без позиции создала одну ручную позицию.
            return len(quotes) == 1 and all(same(row, loose[0]) for row in stored.values())
        sent = {quote.line_id: quote for quote in quotes}
        if any(line_id not in sent for line_id in stored):
            return False
        return all(same(stored[line_id], quote) for line_id, quote in sent.items() if line_id in stored)


def create_request_lines_router(get_requests_context):
    router = APIRouter(prefix="/api/requests", tags=["requests"], route_class=PrivateRoute)

    def lines(context: CompanyContext = Depends(get_requests_context)):
        board = RequestBoard(context)
        return RequestLines(board.db, board)

    @router.post("/line-prices")
    def preview_line_prices(payload: PreviewLines, repo: RequestLines = Depends(lines)):
        return repo.preview(payload.lines)

    @router.get("/{request_id}/lines")
    def list_lines(request_id: int, repo: RequestLines = Depends(lines)):
        return repo.list(request_id)

    @router.post("/{request_id}/lines")
    def add_lines(request_id: int, payload: AddLines, repo: RequestLines = Depends(lines)):
        return repo.add(request_id, payload.lines, payload.operation_key)

    @router.patch("/{request_id}/lines/{line_id}")
    def change_line(request_id: int, line_id: int, payload: LinePatch, repo: RequestLines = Depends(lines)):
        return repo.update(request_id, line_id, payload)

    @router.delete("/{request_id}/lines/{line_id}")
    def remove_line(request_id: int, line_id: int, repo: RequestLines = Depends(lines)):
        return repo.delete(request_id, line_id)

    return router
