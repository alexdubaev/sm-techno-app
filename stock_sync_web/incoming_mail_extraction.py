"""Bounded, local parsing of synthetic or authorized inbound mail payloads."""

from __future__ import annotations

import re
import time
import mimetypes
import zipfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from email import policy
from email.feedparser import BytesFeedParser
from email.header import decode_header, make_header
from email.message import EmailMessage
from email.parser import BytesParser
from html.parser import HTMLParser
from io import BytesIO
from pathlib import PurePath


# Budget for the entire MIME representation including transfer encoding. A 32 MiB
# binary document fits even with base64 line wrapping and normal mail headers.
MAX_MESSAGE_BYTES = 48 * 1024 * 1024
_MIME_OBJECT_BUDGET = 8192
MAX_XLSX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024
MAX_SHEETS = 10
MAX_ROWS = 5000
MAX_COLUMNS = 100
MAX_BODY_CHARS = 100_000
_DOCUMENT_BUDGET_SECONDS = 14.0
_CLASSIFICATION_REVIEW = "Нужно проверить, относится ли письмо к запросу на запчасти."
_PART_NAME = (
    r"запчаст\w*|запасн\w*\s+част\w*|подшипник\w*|фильтр\w*|рем(?:е|ё)н[ьи]\w*|прокладк\w*|"
    r"муфт\w*|сальник\w*|шестер[её]н\w*|втулк\w*|форсунк\w*|редуктор\w*|клапан\w*|"
    r"комплектующ\w*|детал\w*|ролик\w*|артикул\w*|каталожн\w*\s+номер\w*|"
    r"bearing[s]?|filter[s]?|gasket[s]?|spare\s+parts?"
)
_PART = re.compile(rf"\b(?:{_PART_NAME})\b", re.IGNORECASE)
_CURRENT_REQUEST = re.compile(
    r"\b(?:просим|прошу|нужн(?:а|ы|о)|закаж(?:ите|и)|постав(?:ить|ьте)|пришл(?:ите|и)|"
    r"оформите|предоставьте|сколько\s+стоит|поч[её]м|есть\s+ли|что\s+по\s+наличию|"
    r"сориентируйте|интересу(?:ет|ют)|подскажите\s*,?\s*(?:цену|наличие|можете|есть)|"
    r"можете\s+(?:подобрать|привезти|поставить|отгрузить)|уточните\s+наличие|хочу\s+купить|"
    r"сколько\s+будет|есть\s+в\s+наличии|по\s+срокам|срок\s+поставки|можно\s+заказать)\b",
    re.IGNORECASE,
)
_SUBJECT_REQUEST = re.compile(r"^(?:запрос|заказ|потребность|наличие|подбор)\b", re.IGNORECASE)
_INVOICE = re.compile(r"^(?:(?:re|fw|fwd):\s*)?(?:сч[её]т\b|invoice\b)", re.IGNORECASE)
_NEWSLETTER = re.compile(r"\b(?:list-unsubscribe|unsubscribe|новости компании)\b|отписаться\s+от\s+рассылки", re.IGNORECASE)
_PART_CODE = re.compile(r"(?<!\w)(?=[A-Za-z0-9/-]{4,24}\b)(?=[A-Za-z0-9/-]*[A-Za-z])(?=[A-Za-z0-9/-]*\d)[A-Za-z0-9]+(?:[/-][A-Za-z0-9]+)*(?!\w)")
_WORD_QUANTITY = {
    word: str(count)
    for count, forms in enumerate((
        "один одна одно одну одной одним one",
        "два две двух двум двумя two",
        "три трёх трех трём трем тремя three",
        "четыре четырёх четырех четырём четырем четырьмя four",
        "пять пяти пятью five", "шесть шести шестью six", "семь семи семью seven",
        "восемь восьми восемью восьмью eight", "девять девяти девятью nine", "десять десяти десятью ten",
    ), start=1)
    for word in forms.split()
}
_COUNT_WORD = re.compile(r"\b(?:" + "|".join(_WORD_QUANTITY) + r")\b", re.IGNORECASE)
_QUANTITY_WITH_NUMERIC_ARTICLE = re.compile(
    _COUNT_WORD.pattern + r"[ \t]+(?P<article>[0-9]{3,7})(?![\w/-]|\.\w|,[0-9])", re.IGNORECASE,
)
_PROCUREMENT_HINT = re.compile(
    r"\b(?:предложени\w*|достать|ищ[еу](?:м)?|хотелось\s+бы|нам\s+бы|возможно\s+ли|подойд[её]т\s+ли|"
    r"покупк\w*|закупк\w*|прайс\w*|цен[ауеы]|в\s+наличии|по\s+наличию|покупа\w*|требу\w*|"
    r"поставщик\w*|поставк\w*|прода[её]те|продаж\w*|quote|purchase|in\s+stock|available|looking\s+for)\b",
    re.IGNORECASE,
)
_ACKNOWLEDGEMENT = re.compile(
    r"(?:(?:добрый день|здравствуйте|спасибо|благодарю|принято|(?:вс[её]\s+)?получили|"
    r"подтверждаю предыдущий запрос)[.!?,\s]*)+", re.IGNORECASE,
)
_ROUTINE_REPLY = re.compile(
    r"^\s*(?:(?:здравствуйте|добрый день)\s*[,!.]?\s*)?"
    r"(?:спасибо за|благодарю за|вс[её] получили|верн[её]мся с ответом|ответим позже|thank you for)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True, slots=True)
class MailItem:
    article: str | None
    name: str | None
    quantity: str | None
    source: str


@dataclass(frozen=True, slots=True)
class MailRequisites:
    inn: str | tuple[str, ...] | None = None
    kpp: str | tuple[str, ...] | None = None
    legal_name: str | None = None


@dataclass(frozen=True, slots=True)
class MailAttachment:
    filename: str
    content: bytes
    media_type: str
    parse_status: str


@dataclass(frozen=True, slots=True)
class MailExtraction:
    classification: str
    sender: str | None
    subject: str
    message_id: str | None
    in_reply_to: str | None
    references: tuple[str, ...]
    body: str
    items: tuple[MailItem, ...]
    requisites: MailRequisites
    attachments: tuple[MailAttachment, ...]
    checks: tuple[str, ...]
    evidence: tuple[tuple[str, str], ...] = ()
    model_eligible: bool = False
    reply_address: str | None = None
    allow_client_creation: bool = True
    bulk: bool = False
    sender_name: str = ""
    auto_intake: bool = False
    confirmed_request: bool = False


class IncomingMailLimitError(ValueError):
    """The message exceeded a fixed parser safety limit."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


class _VisibleText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.hidden_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag.casefold() in {"script", "style", "head", "title", "noscript", "svg", "iframe", "object"}:
            self.hidden_depth += 1
        elif tag.casefold() == "blockquote" and not self.hidden_depth:
            self.parts.append("\n> ")
        elif tag.casefold() in {"br", "p", "div", "li", "tr", "td", "th", "h1", "h2", "h3"} and not self.hidden_depth:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag.casefold() in {"script", "style", "head", "title", "noscript", "svg", "iframe", "object"}:
            self.hidden_depth = max(0, self.hidden_depth - 1)
        elif tag.casefold() in {"p", "div", "li", "tr"} and not self.hidden_depth:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden_depth:
            self.parts.append(data)


def _decode_header(value: str | None) -> str:
    if not value:
        return ""
    try:
        return str(make_header(decode_header(value)))
    except (LookupError, UnicodeError, ValueError):
        return value.encode("utf-8", "replace").decode("utf-8")


def _html_text(value: str) -> str:
    parser = _VisibleText()
    try:
        parser.feed(value)
        parser.close()
    except (ValueError, AssertionError):
        return ""
    return "\n".join(line.strip() for line in "".join(parser.parts).splitlines() if line.strip())


def _decode_part(part) -> str:
    try:
        payload = part.get_payload(decode=True) or b""
    except (LookupError, ValueError, TypeError):
        return ""
    charset = part.get_content_charset() or "utf-8"
    try:
        return payload.decode(charset, "replace")
    except (LookupError, UnicodeError):
        return payload.decode("utf-8", "replace")


def _current_text(body: str) -> tuple[str, bool]:
    kept = []
    for line in body.splitlines():
        stripped = line.lstrip()
        if stripped.startswith(">") or re.match(r"(?i)^on .{1,160} wrote:\s*$", stripped):
            return "\n".join(kept).strip(), True
        kept.append(line)
    return "\n".join(kept).strip(), False


_FIELD = r"(?:article|артикул|код|номер|наименование|название|товар|деталь|позиция|количество|кол-во|кол\.|qty|quantity|инн|кпп)"


def _requisites(text: str) -> MailRequisites:
    paired = re.compile(r"^\s*ИНН\s*/\s*КПП\s*[:№#\-]?\s*(\d[\d \u00a0]*)\s*[/;\t]\s*(\d[\d \u00a0]*)\s*$", re.IGNORECASE)
    text = "\n".join(
        f"ИНН: {match.group(1).strip()}\nКПП: {match.group(2).strip()}" if (match := paired.fullmatch(line)) else line
        for line in text.splitlines()
    )

    def values(label_pattern: str, *, normalize):
        result = []
        for line in text.splitlines():
            match = re.match(rf"(?i)^\s*(?:{label_pattern})\s*[:№#\-]?\s*(.*?)\s*$", line)
            if not match:
                continue
            value = re.split(r"\s+(?:ИНН|КПП|Полное\s+наименование|Наименование\s+организации)\s*[:№#\-]?", match.group(1), maxsplit=1, flags=re.IGNORECASE)[0]
            value = value.strip(" .,;:")[:180]
            if value and normalize(value) not in {normalize(existing) for existing in result}:
                result.append(value)
        return result

    def tax_key(value):
        return re.sub(r"\s+", "", value).casefold()

    def name_key(value):
        return re.sub(r"\s+", " ", value.casefold().replace("ё", "е")).strip()

    def single_or_conflict(values_found):
        if not values_found:
            return None
        return values_found[0] if len(values_found) == 1 else tuple(values_found)

    inn = single_or_conflict(values(r"ИНН", normalize=tax_key))
    kpp = single_or_conflict(values(r"КПП", normalize=tax_key))
    names = values(r"полное\s+наименование|наименование\s+организации|организация|компания", normalize=name_key)
    if not names:
        names = list(dict.fromkeys(match.group(0).strip() for match in re.finditer(
            r'(?im)^\s*(?:ООО|АО|ПАО|ЗАО|ИП)\s+(?:«[^\n»]{1,140}»|"[^\n"]{1,140}"|[^\n\t;:]{1,100})\s*$', text,
        )))
    legal_name = names[0] if len(names) == 1 else None
    return MailRequisites(inn=inn, kpp=kpp, legal_name=legal_name)


def _merge_requisites(texts: list[str]) -> MailRequisites:
    parsed = [_requisites(text) for text in texts]

    def combine(name, normalize):
        values = []
        for requisites in parsed:
            value = getattr(requisites, name)
            if value is None:
                continue
            candidates = value if isinstance(value, tuple) else (value,)
            for candidate in candidates:
                if normalize(candidate) not in {normalize(existing) for existing in values}:
                    values.append(candidate)
        if not values:
            return None
        return values[0] if len(values) == 1 else tuple(values)

    inn = combine("inn", lambda value: re.sub(r"\s+", "", value).casefold())
    kpp = combine("kpp", lambda value: re.sub(r"\s+", "", value).casefold())
    legal_names = combine("legal_name", lambda value: re.sub(r"\s+", " ", value.casefold().replace("ё", "е")).strip())
    return MailRequisites(inn=inn, kpp=kpp, legal_name=legal_names if isinstance(legal_names, str) else None)


def _quantity(value: str) -> str | None:
    candidate = value.strip().replace(",", ".")
    if not re.fullmatch(r"\d+(?:\.\d+)?", candidate):
        return None
    return candidate


_DASH_ITEM = re.compile(
    r"(?:[•*–—-]\s+|\d{1,3}[.)]\s+)?(?P<item>.+?)(?:\s*[—–]\s*|\s+-\s+)"
    r"(?P<quantity>\d+(?:[.,]\d+)?)\s*(?:шт(?:ук[аи]?)?|pcs|pieces?)\b[\s;.,]*",
    re.IGNORECASE,
)
_DASH_ARTICLE = re.compile(r"[A-Za-zА-Яа-яЁё0-9]+(?:[./_-][A-Za-zА-Яа-яЁё0-9]+)*")


def _dash_list_item(line: str, source: str) -> MailItem | None:
    # Collapse long runs of spacing before matching separators in untrusted mail.
    match = _DASH_ITEM.fullmatch(" ".join(line.split()))
    if not match:
        return None
    fields = match["item"].strip().rsplit(maxsplit=1)
    if not fields:
        return None
    article = fields[-1]
    if not (2 <= len(article) <= 64 and _DASH_ARTICLE.fullmatch(article) and any(c.isdigit() for c in article)):
        return None
    # A plain number inside a description may be a size or specification.
    if len(fields) == 2 and article.isdigit():
        return None
    name = fields[0].rstrip(" ,;:")[:160] if len(fields) == 2 else None
    return MailItem(article, name or None, _quantity(match["quantity"]), source)


def _natural_item(line: str, source: str) -> MailItem | None:
    part = _PART.search(line)
    amount = re.search(r"(?<![\w/.-])(\d+(?:[.,]\d+)?)\s*(?:шт(?:ук[аи]?)?|комплект(?:а|ов)?|pcs)\b", line, re.IGNORECASE)
    if not part or not amount or amount.start() < part.end():
        return None
    description = line[part.start():amount.start()].strip(" ,.;:?!–—-")
    if not description or len(description) > 160 or re.search(r"[!?;]", description):
        return None
    # A number on its own may be a size or a model. Only lift a clear printed code.
    code = re.search(r"(?<![\w/-])([A-Za-z0-9][A-Za-z0-9/-]{2,62})(?:\s*[,.;:–—-])?\s*$", description)
    article = None
    if code and re.search(r"\d", code[1]) and re.search(r"[A-Za-z/-]", code[1]) and code.start() >= len(part[0]):
        article = code[1]
        description = description[:code.start()].rstrip(" ,.;:–—-")
    return MailItem(article, description, _quantity(amount[1]), source)


_TABLE_LABELS = (
    re.compile(r"(?:арт\.?|артикул|код(?: товара)?|каталожный номер|article|part\s*(?:no\.?|number))", re.IGNORECASE),
    re.compile(r"(?:наименование(?: товара| детали)?|название|товар|деталь|описание|name|description)", re.IGNORECASE),
    re.compile(r"(?:количество(?:,\s*шт\.?)?|кол-во|кол\.|qty|quantity)", re.IGNORECASE),
)


def _extract_items(text: str, source: str) -> tuple[MailItem, ...]:
    items: list[MailItem] = []
    pending: dict[str, str | None] = {"article": None, "name": None, "quantity": None}
    columns = None

    def flush_pending():
        if any(pending.values()):
            items.append(MailItem(pending["article"], pending["name"], pending["quantity"], source))
            pending.update(article=None, name=None, quantity=None)

    lines = [line for line in text.splitlines() if line.strip()]
    for line in lines:
        if "\t" in line:
            cells = [cell.strip() for cell in line.split("\t")]
            header = tuple(next((i for i, cell in enumerate(cells) if pattern.fullmatch(cell)), None) for pattern in _TABLE_LABELS)
            if sum(index is not None for index in header) >= 2:
                columns = header
                continue
            if columns is not None:
                article, name, qty = (cells[i] if i is not None and i < len(cells) else "" for i in columns)
                quantity = _quantity(qty)
                if article or name:
                    flush_pending()
                    items.append(MailItem(article[:64] or None, name[:160] or None, quantity, source))
                continue
            if len(cells) >= 3 and not re.search(_FIELD, " ".join(cells), re.IGNORECASE):
                article, name, qty = cells[:3]
                quantity = _quantity(qty)
                if article and name and quantity:
                    flush_pending()
                    items.append(MailItem(article, name, quantity, source))
            continue
        if line.startswith("Лист: "):
            columns = None

        label_pattern = r"(артикул|article|код|наименование|название|товар|деталь|позиция|количество|кол-во|кол\.|qty|quantity)\s*[:：№#]\s*"
        matches = list(re.finditer(rf"{label_pattern}([^,;|]+?)(?=\s*(?:[,;|]\s*)?{label_pattern}|$)", line, re.IGNORECASE))
        if not matches:
            if item := (_dash_list_item(line, source) or _natural_item(line, source)):
                flush_pending()
                items.append(item)
            continue
        has_article = any(re.match(r"(?i)артикул|article|код", match.group(1)) for match in matches)
        if has_article and pending["article"]:
            flush_pending()
        for match in matches:
            label = match.group(1).casefold()
            value = match.group(2).strip(" .")
            if label in {"артикул", "article", "код"}:
                pending["article"] = value[:64] or None
            elif label in {"наименование", "название", "товар", "деталь", "позиция"}:
                pending["name"] = value[:160] or None
            else:
                pending["quantity"] = _quantity(value)
    flush_pending()
    return tuple(items)


def _xlsx_text(content: bytes) -> tuple[str, bool]:
    try:
        with zipfile.ZipFile(BytesIO(content)) as archive:
            infos = archive.infolist()
            if len(infos) > 500 or sum(info.file_size for info in infos) > MAX_XLSX_UNCOMPRESSED_BYTES:
                raise IncomingMailLimitError("xlsx_uncompressed_limit")
            if any(info.file_size > 8 * 1024 * 1024 for info in infos):
                raise IncomingMailLimitError("xlsx_member_limit")
            if any(info.filename.casefold().endswith("vbaproject.bin") for info in infos):
                return "", False
            formulas_in_source = False
            for info in infos:
                if not info.filename.casefold().endswith((".xml", ".rels")):
                    continue
                xml_bytes = archive.read(info.filename)
                if b"\x00" in xml_bytes or re.search(rb"<!\s*(?:DOCTYPE|ENTITY)\b", xml_bytes, re.IGNORECASE):
                    return "", False
                if not info.filename.casefold().startswith("xl/worksheets/"):
                    continue
                formulas_in_source |= bool(re.search(rb"<f(?:\s|>)", xml_bytes))
                rows = 0
                for _, element in ET.iterparse(BytesIO(xml_bytes), events=("end",)):
                    if element.tag.endswith("}row") or element.tag == "row":
                        rows += 1
                        if rows > MAX_ROWS:
                            raise IncomingMailLimitError("xlsx_row_limit")
                        max_column = 0
                        for cell in element:
                            if not (cell.tag.endswith("}c") or cell.tag == "c"):
                                continue
                            column = re.match(r"([A-Z]+)", cell.attrib.get("r", ""))
                            if column:
                                number = 0
                                for letter in column.group(1):
                                    number = number * 26 + ord(letter) - ord("A") + 1
                                max_column = max(max_column, number)
                        if max_column > MAX_COLUMNS:
                            raise IncomingMailLimitError("xlsx_column_limit")
                        element.clear()
    except (zipfile.BadZipFile, ET.ParseError, UnicodeError):
        return "", False

    try:
        from openpyxl import load_workbook
        from stock_sync_web.assistant_extraction import DocumentSourceReader

        book = load_workbook(BytesIO(content), read_only=True, data_only=True, keep_links=False)
    except IncomingMailLimitError:
        raise
    except Exception:
        return "", False

    rows: list[str] = []
    formulas_seen = formulas_in_source
    try:
        if len(book.worksheets) > MAX_SHEETS:
            raise IncomingMailLimitError("xlsx_sheet_limit")
        for sheet in book.worksheets:
            # The optional dimension tag can be missing or stale in exported workbooks.
            sheet.reset_dimensions()
            rows.append(f"Лист: {sheet.title}")
            for row in sheet.iter_rows():
                if len(rows) >= MAX_ROWS + 1:
                    raise IncomingMailLimitError("xlsx_row_limit")
                if len(row) > MAX_COLUMNS:
                    raise IncomingMailLimitError("xlsx_column_limit")
                values = []
                for cell in row:
                    if cell.data_type == "f":
                        formulas_seen = True
                        values.append("")
                    else:
                        values.append(DocumentSourceReader._cell_text(cell.value, cell.number_format or ""))
                rows.append("\t".join(values))
    finally:
        book.close()
    return "\n".join(rows), formulas_seen


def _bulk_mail(message) -> bool:
    if message is None:
        return False
    return bool(
        message.get("List-ID") or message.get("List-Unsubscribe")
        or str(message.get("Precedence", "")).casefold() in {"bulk", "list", "junk"}
        or str(message.get("Auto-Submitted", "")).split(";")[0].strip().casefold() not in {"", "no"}
    )


def _model_procurement_hint(text: str) -> bool:
    return bool(
        _CURRENT_REQUEST.search(text) or _PROCUREMENT_HINT.search(text) or _PART.search(text)
        or _PART_CODE.search(text) or _QUANTITY_WITH_NUMERIC_ARTICLE.search(text)
    )


def _classification(subject, body, document_texts, items, *, quoted, is_bulk, parse_problem, document_requisites, checks):
    body_request = bool(_CURRENT_REQUEST.search(body))
    document_request = any(_CURRENT_REQUEST.search(text) for text in document_texts)
    fresh_request = body_request or document_request
    # A reply that only acknowledges a quoted request does not start a new draft.
    acknowledgement = not body or bool(_ACKNOWLEDGEMENT.fullmatch(body))
    if is_bulk or _INVOICE.search(subject.strip()) or _NEWSLETTER.search(body):
        return "ignore", False
    if _ROUTINE_REPLY.search(body) and not (fresh_request or _PROCUREMENT_HINT.search(body) or items or document_texts or parse_problem):
        return "ignore", False
    subject_request = bool(_SUBJECT_REQUEST.search(subject.strip())) and not quoted
    document_needs_review = parse_problem
    if acknowledgement and not fresh_request and not items and not document_needs_review and not subject_request and not document_texts:
        return "ignore", False
    parts = bool(_PART.search(subject) or _PART.search(body)) or any(_PART.search(text) for text in document_texts)
    if (fresh_request or subject_request) and (parts or items):
        return "request", True
    if document_requisites and not items:
        checks.append("Во вложении реквизиты. Сверьте данные клиента.")
        return "review", False
    if document_needs_review or items or parts or subject_request or (fresh_request and _PART_CODE.search(body)):
        checks.append(_CLASSIFICATION_REVIEW)
        return "review", True
    if document_texts and not _ROUTINE_REPLY.search(body):
        checks.append("Не удалось определить назначение вложения. Проверьте его в исходном письме.")
        return "review", True
    return "ignore", _model_procurement_hint(body) or any(_model_procurement_hint(text) for text in document_texts)


def _leaf_parts(part):
    if part.get_content_type().casefold() == "message/rfc822":
        yield part
    elif part.is_multipart():
        for child in part.iter_parts():
            yield from _leaf_parts(child)
    else:
        yield part


def _selected_body_parts(part):
    content_type = part.get_content_type().casefold()
    if content_type == "message/rfc822":
        return []
    if part.is_multipart():
        children = list(part.iter_parts())
        if part.get_content_subtype().casefold() == "alternative":
            alternatives = [_selected_body_parts(child) for child in children]
            for candidate in alternatives:
                if any(child.get_content_type().casefold() == "text/plain" and _decode_part(child).strip() for child in candidate):
                    return candidate
            for candidate in alternatives:
                if candidate and any(_decode_part(child).strip() for child in candidate):
                    return candidate
            return []
        return [leaf for child in children for leaf in _selected_body_parts(child)]
    if part.get_content_disposition() == "attachment" or part.get_filename():
        return []
    return [part] if content_type in {"text/plain", "text/html"} else []


def _sender_address(message) -> str | None:
    headers = message.get_all("From", [])
    if len(headers) != 1:
        return None
    try:
        if headers[0].defects or len(headers[0].addresses) != 1:
            return None
        address = headers[0].addresses[0].addr_spec
    except (AttributeError, IndexError, TypeError, ValueError):
        return None
    if not re.fullmatch(r"[^\s<>@]+@[^\s<>@]+", address):
        return None
    return address


_REPLY_ADDRESS = re.compile(
    r"[A-Za-z0-9!#$%&'*+/=?^`{|}~_-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^`{|}~_-]+)*"
    r"@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+"
)


def _reply_address(message) -> str | None:
    try:
        headers = message.get_all("Reply-To", [])
        if not headers:
            headers = message.get_all("From", [])
        if len(headers) != 1:
            return None
        header = headers[0]
        if header.defects or len(header.addresses) != 1 or any(group.display_name is not None for group in header.groups):
            return None
        address = header.addresses[0].addr_spec
    except (AttributeError, IndexError, TypeError, ValueError):
        return None
    if len(address) <= 254 and _REPLY_ADDRESS.fullmatch(address):
        return address
    return None


def _read_attachment(filename, payload, media_type, deadline, checks):
    if media_type == "message/rfc822":
        return ()
    # Mail clients can omit the extension or label a document as octet-stream.
    if payload.startswith(b"PK\x03\x04"):
        try:
            with zipfile.ZipFile(BytesIO(payload)) as archive:
                if "xl/workbook.xml" in archive.namelist():
                    filename = "attachment.xlsx"
                elif "word/document.xml" in archive.namelist():
                    filename = "attachment.docx"
        except zipfile.BadZipFile:
            pass
    elif payload.startswith(b"%PDF-"):
        filename = "attachment.pdf"
    elif payload.startswith(b"\x89PNG\r\n\x1a\n"):
        filename = "attachment.png"
    elif payload.startswith(b"\xff\xd8\xff"):
        filename = "attachment.jpg"
    elif payload.startswith((b"II*\x00", b"MM\x00*")):
        filename = "attachment.tiff"
    elif payload.startswith(b"RIFF") and payload[8:12] == b"WEBP":
        filename = "attachment.webp"
    if filename.casefold().endswith(".xlsx"):
        text, formulas_seen = _xlsx_text(payload)
        if formulas_seen:
            checks.append("Формулы Excel не исполнялись и не использовались для разбора.")
        return (text,) if text.strip() else ()
    from stock_sync_web.assistant_extraction import FORMATS
    if PurePath(filename).suffix.casefold() not in FORMATS and not payload.startswith(b"PK"):
        # A plain-text export does not require a recognised filename.
        try:
            text = payload.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = ""
        if text.strip() and all(char.isprintable() or char in "\n\r\t" for char in text):
            filename = "attachment.txt"
        elif media_type == "text/plain" and not PurePath(filename).suffix:
            filename = "attachment.txt"
    from document_runtime.errors import ExtractionError
    from stock_sync_web.incoming_mail_documents import PartialAttachmentError, read_attachment_text

    try:
        return read_attachment_text(filename, payload, deadline=deadline)
    except PartialAttachmentError as error:
        checks.append(f"Не удалось полностью разобрать вложение {filename}.")
        return error.texts
    except (ExtractionError, OSError, ValueError):
        return ()


def unreadable_mail(uid: int | None, reason: str, raw: bytes = b"") -> MailExtraction:
    subject = ""
    sender = None
    try:
        message = BytesParser(policy=policy.default).parsebytes(raw[:65536], headersonly=True)
        sender = _sender_address(message)
        subject = _decode_header(message.get("Subject"))
    except (ValueError, TypeError, IndexError, AttributeError, LookupError, RecursionError):
        pass
    return MailExtraction(
        classification="review", subject=subject or (f"Входящее письмо № {uid}" if uid is not None else "Входящее письмо"), sender=sender,
        message_id=None, in_reply_to=None, references=(), body="", items=(), attachments=(),
        requisites=MailRequisites(), checks=(reason,),
    )


def extract_incoming_mail(raw: bytes) -> MailExtraction:
    """Parse one RFC 5322 message without network, CRM access, or side effects."""
    if len(raw) > MAX_MESSAGE_BYTES:
        raise IncomingMailLimitError("message_size_limit")

    checks: list[str] = []
    part_count = 0

    def message_part(*, policy):
        nonlocal part_count
        part_count += 1
        if part_count > _MIME_OBJECT_BUDGET:
            raise IncomingMailLimitError("mime_complexity")
        return EmailMessage(policy=policy)

    try:
        parser = BytesFeedParser(policy=policy.default.clone(message_factory=message_part))
        for offset in range(0, len(raw), 65536):
            parser.feed(raw[offset:offset + 65536])
        message = parser.close()
    except IncomingMailLimitError:
        return unreadable_mail(None, "Структура письма слишком сложна для разбора. Проверьте оригинал во входящих.", raw)
    except Exception:
        message = None
        checks.append("Письмо не удалось полностью разобрать.")

    if message is None or message.defects:
        checks.append("В структуре письма обнаружена ошибка.")

    sender = _sender_address(message) if message else None
    if not sender:
        checks.append("Адрес отправителя отсутствует, некорректен или не уникален.")
    subject = _decode_header(message.get("Subject") if message else None)
    message_id = (message.get("Message-ID") or "").strip() or None if message else None
    in_reply_to = (message.get("In-Reply-To") or "").strip() or None if message else None
    references = tuple((message.get("References") or "").split()) if message else ()

    body_parts: list[str] = []
    attachments: list[MailAttachment] = []
    items: list[MailItem] = []
    evidence: list[tuple[str, str]] = []
    document_size = 0
    deadline = time.monotonic() + _DOCUMENT_BUDGET_SECONDS
    if message is not None:
        body_parts.extend(
            _html_text(_decode_part(part)) if part.get_content_type().casefold() == "text/html" else _decode_part(part)
            for part in _selected_body_parts(message)
        )
        for part in _leaf_parts(message):
            filename = _decode_header(part.get_filename())
            media_type = part.get_content_type().casefold()
            is_nested_message = media_type == "message/rfc822"
            is_attachment = bool(is_nested_message or filename or part.get_content_disposition() == "attachment")
            if not is_attachment and media_type not in {"text/plain", "text/html"}:
                # Inline scans and documents often have neither a disposition nor a name.
                filename = "attachment" + (mimetypes.guess_extension(media_type) or "")
                is_attachment = True
            if is_attachment:
                if is_nested_message:
                    nested = part.get_payload()
                    payload = b"\n".join(item.as_bytes(policy=policy.default) for item in nested if hasattr(item, "as_bytes")) if isinstance(nested, list) else (part.get_payload(decode=True) or b"")
                    filename = filename or "attached-message.eml"
                else:
                    payload = part.get_payload(decode=True) or b""
                texts = ()
                if document_size < MAX_BODY_CHARS and time.monotonic() < deadline:
                    try:
                        texts = _read_attachment(filename, payload, media_type, deadline, checks)
                    except MemoryError:
                        raise
                    except Exception:
                        # A single broken decoder must not discard the other attachments.
                        pass
                status = "parsed" if texts else "unsupported"
                if not texts:
                    checks.append(f"Не удалось безопасно разобрать вложение {filename or 'без имени'}.")
                for text in texts:
                    remaining = MAX_BODY_CHARS - document_size
                    if len(text) > remaining:
                        checks.append("Часть текста вложений требует проверки из-за ограничения размера.")
                    fragment = text[:remaining]
                    if fragment:
                        source = f"attachment:{filename or 'текст'}"
                        document_size += len(fragment)
                        items.extend(_extract_items(fragment, source))
                        evidence.append((source, fragment))
                attachments.append(MailAttachment(filename or "attachment", payload, media_type, status))
    raw_body = "\n".join(body_parts)
    body = raw_body[:MAX_BODY_CHARS]
    classification_body, quoted = _current_text(body)
    document_texts = [text for _, text in evidence]
    if classification_body:
        evidence.insert(0, ("body", classification_body))
    requisite_texts = [classification_body, *document_texts]
    requisites = _merge_requisites(requisite_texts)
    if len(raw_body) > MAX_BODY_CHARS:
        checks.append("Текст письма ограничен безопасным размером.")
    model_eligible = False
    if message is not None and message.defects:
        classification = "review"
    else:
        items.extend(_extract_items(classification_body, "body"))
        current_items = tuple(items)
        source_requisites = [_requisites(text) for text in requisite_texts]
        classification, model_eligible = _classification(
            subject, classification_body, document_texts, current_items, quoted=quoted, is_bulk=_bulk_mail(message),
            document_requisites=any(part.inn or part.kpp for part in source_requisites[1:]),
            parse_problem=any(a.parse_status != "parsed" and a.media_type != "message/rfc822" for a in attachments), checks=checks,
        )
        source_inn = [value for part in source_requisites for value in (part.inn if isinstance(part.inn, tuple) else (part.inn,) if part.inn else ())]
        source_kpp = [value for part in source_requisites for value in (part.kpp if isinstance(part.kpp, tuple) else (part.kpp,) if part.kpp else ())]
        if len({re.sub(r"\s+", "", value).casefold() for value in source_inn}) > 1 or len({re.sub(r"\s+", "", value).casefold() for value in source_kpp}) > 1:
            checks.append("Реквизиты конфликтуют между письмом и вложениями.")
        if any(not re.fullmatch(r"\d{10}(?:\d{2})?", re.sub(r"\s+", "", value)) for value in source_inn) or any(not re.fullmatch(r"\d{9}", re.sub(r"\s+", "", value)) for value in source_kpp):
            checks.append("ИНН или КПП не распознан в допустимом формате.")
        source_names = [part.legal_name for part in source_requisites if part.legal_name]
        if len({re.sub(r"\s+", " ", value.casefold().replace("ё", "е")).strip() for value in source_names}) > 1:
            checks.append("Наименования организации расходятся.")
        if not sender and (classification != "ignore" or model_eligible):
            classification = "review"
            model_eligible = False
        if classification == "request" and not current_items:
            checks.append("Позиции не распознаны полностью.")
            classification = "review"
        elif any(sum(bool(value) for value in (item.article, item.name, item.quantity)) < 3 for item in current_items):
            checks.append("В одной или нескольких позициях не распознаны все поля.")
            if classification == "request":
                classification = "review"
        if checks and classification == "request":
            classification = "review"

    return MailExtraction(
        classification=classification,
        sender=sender or None,
        subject=subject,
        message_id=message_id,
        in_reply_to=in_reply_to,
        references=references,
        body=body,
        items=tuple(items),
        requisites=requisites,
        attachments=tuple(attachments),
        checks=tuple(checks),
        evidence=tuple(evidence),
        model_eligible=model_eligible,
        bulk=_bulk_mail(message),
        sender_name=message["From"].addresses[0].display_name if sender else "",
        reply_address=_reply_address(message) if message is not None else None,
    )
