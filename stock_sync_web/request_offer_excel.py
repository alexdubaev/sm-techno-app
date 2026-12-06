"""Prepare client-facing offer rows from a purchasing answer."""
from collections import Counter
from datetime import date
from decimal import Decimal
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore

from stock_sync_web.assistant_extraction import ExtractionError, ExtractionRequest
from stock_sync_web.assistant_storage import UploadLimits
from stock_sync_web.request_supply_terms import customer_lead_time
from stock_sync_web.stock_table_reader import (
    ARTICLE_HEADERS, QUANTITY_HEADERS, StockTableError, _header, _identifier, _load_table,
)


MAX_LINES = 300
SLOTS = BoundedSemaphore(2)
EMPTY = (None, "", "")
HEADERS = {
    "article": ARTICLE_HEADERS | {"артикулпроизводителя", "manufacturerpartnumber"},
    "name": {"наименование", "наименованиетовара", "наименованиепозиции", "название", "описание", "товар", "item", "product", "description", "productname"},
    "requested": QUANTITY_HEADERS | {
        "колвошт", "запрошенноеколво", "запрошенноеколичество", "колвопозаявке", "количествопозаявке",
        "требуется", "требуемоеколичество", "заказано", "requestedqty", "requestedquantity",
    },
    "available": {
        "наличие", "вналичии", "остаток", "доступно", "доступноколво", "доступноеколичество", "доступноеколво",
        "колвовналичии", "количествовналичии", "колвокпоставке", "количествокпоставке",
        "предложенноеколичество", "предложенноеколво", "availableqty", "availablequantity", "offeredqty",
    },
    "delivery": {
        "срок", "срокдни", "срокдней", "срокпоставки", "срокдоставки", "срокпоставкидни", "срокпоставкидней",
        "срокдоставкидни", "срокдоставкидней", "поставкавтечение", "leadtime", "deliverytime", "delivery",
    },
    "position": {"no", "n", "номерстроки", "номервзаявке", "строказаявки", "позиция", "позициязаявки", "поз", "позномер", "номерпозиции"},
    "id": {"idстрокизаявки", "идстрокизаявки", "requestlineid"},
    "currency": {"валютаценыклиенту", "валютадляклиента", "clientcurrency", "customercurrency"},
    "vat": {"ндсценыклиенту", "ндсдляклиента", "clientvat", "customervat"},
}
UNSCOPED_TERMS = {
    "currency": {"валюта", "currency"},
    "vat": {"ндс", "режимндс", "ват", "vat", "vatmode"},
}
PRICE_LABELS = {
    "ценаклиенту", "ценадляклиента", "финальнаяценаклиенту", "итоговаяценаклиенту",
    "подтвержденнаяценаклиенту", "подтвержденнаяценадляклиента", "ценапродажиклиенту", "ценадляпокупателя",
    "clientprice", "customerprice", "finalcustomerprice", "clientunitprice", "customerunitprice",
}
RUB = {"руб", "рублей", "рубль", "рубли", "rub", "rur", "₽", "российскийрубль"}
INCL_VAT = {"сндс", "вклндс", "включаяндс", "ндсвключен", "ндсвключенвцену", "withvat", "inclvat", "includingvat", "vatincluded"}
PRICE_CURRENCY = re.compile(r"₽|(?<!\w)(?:руб(?:\.|лей|ль|ли)?|rub|rur)(?!\w)", re.IGNORECASE)
PRICE_VAT = re.compile(r"(?:\b(?:с|вкл\.?|включая)\s+ндс\b|\b(?:with|incl\.?|including)\s+vat\b|\bvat\s+included\b)(?:\s+\d{1,2}\s*%)?", re.IGNORECASE)
FOREIGN = re.compile(r"[$€¥£]|(?<!\w)(?:usd|eur|cny|gbp|kzt|byn|aed|jpy|try|доллар\w*|евро|юан\w*|тенге)(?!\w)", re.IGNORECASE)
EXCL_VAT = re.compile(r"\b(?:без\s+ндс|ндс\s+не\s+включ[её]н|excl\.?\s+vat|without\s+vat)\b", re.IGNORECASE)
ARTICLE = re.compile(r"[\w][\w .+/#()\-]{0,119}")
UNSAFE_NAME = re.compile(r"[$€¥£₽]|\b(?:закуп\w*|себестоимост\w*|цен[аыуе]|марж\w*|руб(?:\.|лей|ль|ли)?|usd|eur|rub|cny)\b", re.IGNORECASE)
TOTAL = re.compile(r"^(?:итого|всего|total|subtotal)(?:\s|:|$)", re.IGNORECASE)
DECIMAL = re.compile(r"(?:[0-9]+|[0-9]{1,3}(?: [0-9]{3})+)(?:[.,][0-9]+)?")
FORMAT_CURRENCY = re.compile(r"\[\$([^\]-]*)(?:-[^\]]+)?\]")


def _text(cell):
    if cell[2] in {"f", "e", "d", "b"}:
        return ""
    return str(cell[0]).strip() if cell[0] is not None else ""


def _price_info(text):
    if FOREIGN.search(text) or EXCL_VAT.search(text):
        return None
    currency = bool(PRICE_CURRENCY.search(text))
    inclusive = bool(PRICE_VAT.search(text))
    label = PRICE_VAT.sub("", PRICE_CURRENCY.sub("", text))
    label = re.sub(r"\b(?:за\s*(?:ед(?:иницу)?\.?|шт\.?)|per\s+unit)\b", "", label, flags=re.I)
    if _header(label) in PRICE_LABELS:
        return currency, inclusive
    return None


def _field(cell):
    value = _text(cell)
    if _price_info(value) is not None:
        return "price"
    if value == "№":
        return "position"
    label = _header(value)
    return next((field for field, labels in HEADERS.items() if label in labels), None)


def _stock_cell(row, col):
    return row[col] if col is not None and col < len(row) else EMPTY


def _header_candidates(table):
    for number, row in table["rows"][:40]:
        columns = {}
        for col, cell in enumerate(row):
            field = _field(cell)
            if field:
                columns.setdefault(field, []).append(col)
        if {"price", "delivery"} <= columns.keys() and {"article", "requested", "available"} & columns.keys():
            yield number, row, columns
        elif "article" in columns and len(columns) >= 2 and {"requested", "available", "delivery", "name"} & columns.keys():
            yield number, row, columns


def _price_context(header, columns):
    price_column = columns["price"][0]
    generic = not any(
        col != price_column and any(term in _header(_text(cell)) for term in
                                    ("цен", "закуп", "себестоим", "price", "cost"))
        for col, cell in enumerate(header) if _field(cell) not in {"currency", "vat"}
    )
    if generic:
        for key, labels in UNSCOPED_TERMS.items():
            if key not in columns:
                matches = [col for col, cell in enumerate(header) if _header(_text(cell)) in labels]
                if matches:
                    columns[key] = matches


def _product_rows(table, header_no, columns):
    for row_no, row in table["rows"]:
        if row_no <= header_no:
            continue
        first = next((_text(cell) for cell in row if cell[0] is not None), "")
        identity = [
            _text(_stock_cell(row, columns.get(key))) for key in ("article", "requested", "available", "id", "position")
        ]
        if TOTAL.match(first) and all(not value or value == first for value in identity):
            continue
        yield row_no, row


def _article(cell, row_no):
    value = _identifier(cell, row_no)
    if not ARTICLE.fullmatch(value):
        raise StockTableError(f"Строка {row_no}: проверьте артикул.")
    return value


def _article_columns(rows, width, expected):
    if not expected or not rows:
        return []
    columns = []
    for col in range(width):
        try:
            articles = [_article(_stock_cell(row, col), row_no) for row_no, row in rows]
        except StockTableError:
            continue
        if all(article.casefold() in expected for article in articles):
            columns.append(col)
    return columns


def _infer_article(table, header_no, header, columns, expected, infer):
    if infer is None or not expected:
        return None
    # Only fixed vocabulary, row bounds and one-based column coordinates leave the server.
    # Verify the unique article column against the original cells and this company's request.
    rows = list(_product_rows(table, header_no, {key: cols[0] for key, cols in columns.items() if len(cols) == 1}))
    eligible = _article_columns(rows, table["width"], expected)
    if len(eligible) != 1:
        return None
    safe_header = [_field(cell) or "" for cell in header]
    safe_header.extend([""] * (table["width"] - len(safe_header)))
    hints = ["article code" if col in eligible else "" for col in range(table["width"])]
    preview = [{
        "sheetIndex": table["index"], "columnCount": table["width"], "lastSourceRow": rows[-1][0],
        "sampleRows": [{"sourceRow": header_no, "cells": safe_header}, {"sourceRow": rows[0][0], "cells": hints}],
    }]
    try:
        result = infer(ExtractionRequest("articles", [json.dumps(preview)], [], [], table_layout=True))
        choices = result.payload["sheets"]
        if len(choices) != 1:
            return None
        choice = choices[0]
        expected_qty = columns.get("requested", [])
        if (
            choice["confident"] is True and type(choice["sheetIndex"]) is int and choice["sheetIndex"] == table["index"]
            and type(choice["articleColumn"]) is int and choice["articleColumn"] == eligible[0] + 1
            and choice["firstRow"] == rows[0][0] and choice["lastRow"] == rows[-1][0]
            and (choice["quantityColumn"] is None or
                 (len(expected_qty) == 1 and choice["quantityColumn"] == expected_qty[0] + 1))
        ):
            return eligible[0]
    except (ExtractionError, ValueError, KeyError, TypeError):
        pass
    return None


def _number(cell, row_no):
    value = cell[0]
    if value is None or isinstance(value, str) and not value.strip():
        return None
    if type(value) in (int, float) and cell[2] not in {"f", "e", "d", "b"}:
        number = Decimal(str(value))
    else:
        text = " ".join(_text(cell).split())
        if len(text) > 32 or not DECIMAL.fullmatch(text):
            raise StockTableError(f"Строка {row_no}: проверьте числовое значение.")
        number = Decimal(text.replace(" ", "").replace(",", "."))
    if not number.is_finite() or not 0 <= number <= 10**12:
        raise StockTableError(f"Строка {row_no}: проверьте числовое значение.")
    return number


def _price(cell, row_no, currency_cell, vat_cell, price_terms):
    text = _text(cell)
    currency, inclusive = price_terms
    currency_label = _text(currency_cell).casefold().rstrip(".")
    vat_label = _header(_text(vat_cell))
    number_format = FORMAT_CURRENCY.sub(r"\1", cell[1])
    if (
        any(c[2] in {"f", "e", "d", "b"} for c in (cell, currency_cell, vat_cell))
        or FOREIGN.search(text + " " + number_format)
        or EXCL_VAT.search(text)
        or (currency_label and _header(currency_label) not in RUB and currency_label != "₽")
        or (vat_label and vat_label not in INCL_VAT)
    ):
        return None
    currency = currency or bool(currency_label) or bool(PRICE_CURRENCY.search(text + " " + number_format))
    inclusive = inclusive or bool(vat_label) or bool(PRICE_VAT.search(text))
    if not (currency and inclusive):
        return None
    value = text if type(cell[0]) in (int, float) else PRICE_VAT.sub("", PRICE_CURRENCY.sub("", text)).strip()
    value = value.removesuffix("()").strip()
    try:
        number = _number((cell[0] if type(cell[0]) in (int, float) else value, "", ""), row_no)
        return number if number is not None and number == number.quantize(Decimal("0.01")) else None
    except StockTableError:
        return None


def _line_identity(row, columns, by_article, article, requested, row_no):
    candidates = by_article.get(article.casefold(), [])
    for field, key in (("id", "id"), ("position", "position")):
        if field not in columns:
            continue
        value = _text(_stock_cell(row, columns[field]))
        if not value or not re.fullmatch(r"[0-9]{1,18}", value):
            raise StockTableError(f"Строка {row_no}: проверьте номер позиции заявки.")
        candidates = [line for line in candidates if line[key] == int(value)]
    if len(candidates) > 1 and requested is not None:
        candidates = [line for line in candidates if Decimal(str(line["qty"])) == requested]
    if len(candidates) != 1:
        raise StockTableError(f"Строка {row_no}: укажите однозначный номер позиции заявки и проверьте артикул.")
    return candidates[0]


def _offer_line(table_index, row_no, row, columns, price_terms, delivery_in_days, by_article):
    def cell(field):
        return _stock_cell(row, columns.get(field))

    article = _article(cell("article"), row_no)
    requested = _number(cell("requested"), row_no)
    available = _number(cell("available"), row_no)
    if by_article:
        match = _line_identity(row, columns, by_article, article, requested, row_no)
        request_qty = Decimal(str(match["qty"]))
        if requested is not None and requested != request_qty:
            raise StockTableError(f"Строка {row_no}: запрошенное количество отличается от заявки. Укажите доступное количество отдельно.")
        requested = request_qty
    else:
        match = None
    if requested is None or requested <= 0 or available == 0 or ("available" in columns and available is None):
        raise StockTableError(f"Строка {row_no}: уточните запрошенное и доступное количество.")
    quantity = min(requested, available) if available is not None else requested
    price = _price(cell("price"), row_no, cell("currency"), cell("vat"), price_terms)
    if price is None:
        raise StockTableError(f"Строка {row_no}: укажите финальную цену за единицу для клиента в рублях с НДС.")
    delivery_cell = cell("delivery")
    delivery_value = _text(delivery_cell)
    if delivery_in_days and re.fullmatch(r"[0-9]{1,3}(?:\s*[-–—]\s*[0-9]{1,3})?", delivery_value):
        delivery_value += " дн."
    elif isinstance(delivery_cell[0], date):
        delivery_value = delivery_cell[0].strftime("%d.%m.%Y")
    delivery = customer_lead_time(delivery_value)
    if not delivery:
        raise StockTableError(f"Строка {row_no}: укажите срок поставки, например «5 рабочих дней» или «в наличии».")
    name = match["name"] if match else _text(cell("name"))
    if not match and (not name or len(name) > 400 or name.startswith(("=", "+", "-", "@")) or UNSAFE_NAME.search(name)):
        raise StockTableError(f"Строка {row_no}: укажите наименование для клиента.")
    return {
        "lineId": f"supply-{table_index}-{row_no}", "requestLineId": match["id"] if match else None,
        "article": article, "name": name, "qty": format(quantity.normalize(), "f"),
        "requestedQty": format(requested.normalize(), "f"), "priceVat": format(price.normalize(), "f"),
        "deliveryTime": delivery, "itemId": match["item_id"] if match else None,
        "brand": match["brand"] if match else "", "warehouseId": match["warehouse_id"] if match else None,
        "warehouseName": match["warehouse_name"] if match else "",
    }


def deepseek_layout(db):
    if os.getenv("DOCUMENT_ASSISTANT_PROVIDER", "").strip().lower() != "deepseek" or not os.getenv("DEEPSEEK_API_KEY"):
        return None
    from stock_sync_web.assistant_deepseek import DeepSeekDocumentExtractor
    from stock_sync_web.deepseek_usage import sink_for

    return DeepSeekDocumentExtractor(timeout=8, usage_sink=sink_for(db)).extract


def prepare_workbook(content, request_lines, *, infer=None):
    if not SLOTS.acquire(blocking=False):
        return {"status": "retry", "issues": ["Распознавание занято. Повторите попытку позже."]}
    try:
        with TemporaryDirectory(prefix="request-offer-") as directory:
            file = Path(directory) / "answer.xlsx"
            file.write_bytes(content)
            tables = _load_table(file, UploadLimits(max_bytes=8 * 1024 * 1024, max_expanded_bytes=32 * 1024 * 1024))
        return _prepare_tables(tables, request_lines, infer)
    except Exception:
        # Malformed workbook exceptions can contain original cell text or metadata.
        return {"status": "clarify", "issues": ["Не удалось прочитать Excel. Проверьте формат и размер файла."]}
    finally:
        SLOTS.release()


def _prepare_tables(tables, request_lines, infer):
    by_article = {}
    for line in request_lines:
        by_article.setdefault(line["article"].strip().casefold(), []).append(line)
    issues = []
    lines = []
    matched = Counter()
    for table in tables:
        prefix = f"Лист {table['index']}. "
        candidates = list(_header_candidates(table))
        if not candidates:
            # Skip cover sheets, but make a densely populated unrecognized sheet
            # or rows containing request articles visible for clarification.
            possible_rows = [row for _, row in table["rows"] if sum(cell[0] is not None for cell in row) >= 3]
            if len(possible_rows) >= 2 or any(
                _text(cell).casefold() in by_article and _text(cell)
                for _, row in table["rows"] for cell in row
            ):
                issues.append(prefix + "Не удалось однозначно определить таблицу позиций.")
            continue
        if len(candidates) != 1:
            issues.append(prefix + "Найдено несколько шапок таблицы. Уточните строки позиций.")
            continue
        header_no, header, recognized = candidates[0]
        if len(recognized.get("price", [])) == 1:
            _price_context(header, recognized)
        if any(len(columns) != 1 for columns in recognized.values()):
            issues.append(prefix + "Назначение повторяющихся столбцов неоднозначно.")
            continue
        columns = {key: indices[0] for key, indices in recognized.items()}
        if "price" not in columns:
            issues.append(prefix + "Укажите столбец «Цена клиенту» в рублях с НДС.")
            continue
        if "article" not in columns:
            article_col = _infer_article(table, header_no, header, recognized, by_article, infer)
            infer = None  # One bounded provider call per attachment.
            if article_col is None:
                issues.append(prefix + "Укажите столбец «Артикул».")
                continue
            columns["article"] = article_col
        if "delivery" not in columns or not ({"requested", "available"} & columns.keys()):
            issues.append(prefix + "Укажите столбцы количества и срока поставки.")
            continue
        price_terms = _price_info(_text(header[columns["price"]]))
        delivery_in_days = _header(_text(header[columns["delivery"]])).endswith(("дни", "дней"))
        product_rows = list(_product_rows(table, header_no, columns))
        if not product_rows:
            issues.append(prefix + "После шапки таблицы нет позиций.")
        if len(product_rows) > MAX_LINES or len(lines) + len(product_rows) > MAX_LINES:
            issues.append("В таблице больше 300 позиций.")
            break
        for row_no, row in product_rows:
            try:
                line = _offer_line(table["index"], row_no, row, columns, price_terms, delivery_in_days, by_article)
            except StockTableError as exc:
                issues.append(prefix + str(exc))
            else:
                if line["requestLineId"] is not None:
                    matched[line["requestLineId"]] += 1
                    if matched[line["requestLineId"]] > 1:
                        issues.append(prefix + f"Строка {row_no}: позиция заявки сопоставлена повторно.")
                lines.append(line)
    if not lines and not issues:
        issues.append("В файле не найдена таблица с позициями.")
    if lines:
        for line in request_lines:
            if line["id"] not in matched:
                issues.append(f"Позиция заявки № {line['position']} отсутствует в подтверждённых строках Excel.")
    if issues:
        return {"status": "clarify", "issues": issues}
    return {"status": "ready", "lines": lines}
