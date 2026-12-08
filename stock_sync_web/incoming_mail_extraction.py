"""Bounded, local parsing of synthetic or authorized inbound mail payloads."""

from __future__ import annotations

import re
import zipfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from email import policy
from email.header import decode_header, make_header
from email.parser import BytesParser
from html.parser import HTMLParser
from io import BytesIO


MAX_MESSAGE_BYTES = 15 * 1024 * 1024
MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
MAX_ATTACHMENT_COUNT = 10
MAX_XLSX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024
MAX_SHEETS = 10
MAX_ROWS = 5000
MAX_COLUMNS = 100
MAX_BODY_CHARS = 100_000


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


def _strip_quoted_history(body: str) -> str:
    kept = []
    for line in body.splitlines():
        stripped = line.lstrip()
        if stripped.startswith(">") or re.match(r"(?i)^on .{1,160} wrote:\s*$", stripped):
            break
        kept.append(line)
    return "\n".join(kept).strip()


_FIELD = r"(?:article|артикул|код|номер|наименование|название|товар|деталь|позиция|количество|кол-во|кол\.|qty|quantity|инн|кпп)"


def _requisites(text: str) -> MailRequisites:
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


def _extract_items(text: str, source: str) -> tuple[MailItem, ...]:
    items: list[MailItem] = []
    pending: dict[str, str | None] = {"article": None, "name": None, "quantity": None}

    def flush_pending():
        if any(pending.values()):
            items.append(MailItem(pending["article"], pending["name"], pending["quantity"], source))
            pending.update(article=None, name=None, quantity=None)

    lines = [line.strip() for line in text.splitlines() if line.strip()]
    for line in lines:
        if "\t" in line:
            cells = [cell.strip() for cell in line.split("\t")]
            if len(cells) >= 3 and not re.search(_FIELD, " ".join(cells), re.IGNORECASE):
                article, name, qty = cells[:3]
                quantity = _quantity(qty)
                if article and name and quantity:
                    flush_pending()
                    items.append(MailItem(article, name, quantity, source))
            continue

        label_pattern = r"(артикул|article|код|наименование|название|товар|деталь|позиция|количество|кол-во|кол\.|qty|quantity)\s*[:：№#]\s*"
        matches = list(re.finditer(rf"{label_pattern}([^,;|]+?)(?=\s*(?:[,;|]\s*)?{label_pattern}|$)", line, re.IGNORECASE))
        if not matches:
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
            if sheet.max_row > MAX_ROWS or sheet.max_column > MAX_COLUMNS:
                raise IncomingMailLimitError("xlsx_sheet_dimensions")
            rows.append(f"Лист: {sheet.title}")
            for row in sheet.iter_rows():
                if len(rows) >= MAX_ROWS + 1:
                    raise IncomingMailLimitError("xlsx_row_limit")
                values = []
                for cell in row:
                    if cell.data_type == "f":
                        formulas_seen = True
                        values.append("")
                    else:
                        values.append("" if cell.value is None else str(cell.value))
                rows.append("\t".join(values))
    finally:
        book.close()
    return "\n".join(rows), formulas_seen


def _classification(subject: str, body: str, items: tuple[MailItem, ...], checks: list[str]) -> str:
    subject_lower = subject.casefold()
    body_lower = body.casefold()
    if re.search(r"(?i)unsubscribe|list-unsubscribe|рассылка|новости компании", body) or re.search(r"(?i)сч[её]т\s*(?:на\s+оплату)?|invoice", subject_lower):
        return "ignore"
    if not body and not items:
        return "review"
    action_cues = r"просим|прошу|нужн(?:а|ы|о)|закаж(?:ите|и)|постав(?:ить|ьте)|пришл(?:ите|и)|оформите|предоставьте"
    body_request_cues = bool(re.search(rf"(?i){action_cues}", body_lower))
    subject_request_cue = bool(re.search(r"(?i)^(?:запрос|заказ)\b", subject_lower))
    request_cues = body_request_cues or subject_request_cue
    parts_pattern = r"(?i)запчаст|запасн(?:ая|ые|ой|ых)\s+част|подшипник|фильтр|рем(?:е|ё)н[ьи]|прокладк|каталожн(?:ый|ого)\s+номер"
    explicit_part_in_body = bool(re.search(parts_pattern, body_lower))
    parts_cues = explicit_part_in_body or bool(re.search(parts_pattern + r"|артикул", subject_lower))
    complete_item = any(sum(bool(value) for value in (item.article, item.name, item.quantity)) >= 2 for item in items)
    if request_cues and parts_cues and (explicit_part_in_body or complete_item):
        return "request"
    is_reply = bool(re.search(r"(?i)^(?:re|fwd|fw|ответ|пересланное):", subject_lower))
    if is_reply and not body_request_cues and not items:
        return "ignore"
    if (request_cues or items) and (parts_cues or items):
        checks.append("Нужно проверить, относится ли письмо к запросу на запчасти.")
        return "review"
    return "ignore"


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


def extract_incoming_mail(raw: bytes) -> MailExtraction:
    """Parse one RFC 5322 message without network, CRM access, or side effects."""
    if len(raw) > MAX_MESSAGE_BYTES:
        raise IncomingMailLimitError("message_size_limit")

    checks: list[str] = []
    try:
        message = BytesParser(policy=policy.default).parsebytes(raw)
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
    requisite_texts: list[str] = []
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
            if is_attachment:
                if is_nested_message:
                    nested = part.get_payload()
                    payload = b"\n".join(item.as_bytes(policy=policy.default) for item in nested if hasattr(item, "as_bytes")) if isinstance(nested, list) else (part.get_payload(decode=True) or b"")
                    filename = filename or "attached-message.eml"
                else:
                    payload = part.get_payload(decode=True) or b""
                if len(attachments) >= MAX_ATTACHMENT_COUNT:
                    raise IncomingMailLimitError("attachment_count_limit")
                if len(payload) > MAX_ATTACHMENT_BYTES:
                    raise IncomingMailLimitError("attachment_size_limit")
                status = "unsupported"
                if filename.casefold().endswith(".xlsx") and media_type in {
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    "application/octet-stream",
                }:
                    workbook_text, formulas_seen = _xlsx_text(payload)
                    if workbook_text:
                        items.extend(_extract_items(workbook_text, f"attachment:{filename}"))
                        requisites = _requisites(workbook_text)
                        status = "parsed"
                    else:
                        status = "unsupported"
                        checks.append(f"Не удалось безопасно разобрать вложение {filename}.")
                    if formulas_seen:
                        checks.append("Формулы Excel не исполнялись и не использовались для разбора.")
                elif not is_nested_message and (filename.casefold().endswith((".txt", ".csv", ".tsv")) or media_type == "text/plain"):
                    attachment_text = _decode_part(part)[:MAX_BODY_CHARS]
                    items.extend(_extract_items(attachment_text, f"attachment:{filename or 'text'}"))
                    requisite_texts.append(attachment_text)
                    status = "parsed"
                else:
                    checks.append(f"Вложение {filename or 'без имени'} не разбиралось автоматически.")
                attachments.append(MailAttachment(filename or "attachment", payload, media_type, status))
    raw_body = "\n".join(body_parts)
    body = raw_body[:MAX_BODY_CHARS]
    classification_body = _strip_quoted_history(body)
    requisite_texts = [classification_body, *requisite_texts]
    requisites = _merge_requisites(requisite_texts)
    if len(raw_body) > MAX_BODY_CHARS:
        checks.append("Текст письма ограничен безопасным размером.")
    if message is not None and message.defects:
        classification = "review"
    else:
        items.extend(_extract_items(classification_body, "body"))
        requisite_texts.append(classification_body)
        requisites = _merge_requisites(requisite_texts)
        current_items = tuple(items)
        quote_was_removed = len(classification_body) < len(body.strip())
        has_current_request = bool(re.search(r"(?i)просим|прошу|нужн(?:а|ы|о)|закаж(?:ите|и)|постав(?:ить|ьте)|пришл(?:ите|и)|оформите|предоставьте", classification_body))
        if quote_was_removed and not has_current_request and not current_items:
            classification = "ignore"
        else:
            classification = _classification(subject, classification_body, current_items, checks)
        source_requisites = [_requisites(text) for text in requisite_texts]
        source_inn = [value for part in source_requisites for value in (part.inn if isinstance(part.inn, tuple) else (part.inn,) if part.inn else ())]
        source_kpp = [value for part in source_requisites for value in (part.kpp if isinstance(part.kpp, tuple) else (part.kpp,) if part.kpp else ())]
        if len({re.sub(r"\s+", "", value).casefold() for value in source_inn}) > 1 or len({re.sub(r"\s+", "", value).casefold() for value in source_kpp}) > 1:
            checks.append("Реквизиты конфликтуют между письмом и вложениями.")
        if any(not re.fullmatch(r"\d{10}(?:\d{2})?", re.sub(r"\s+", "", value)) for value in source_inn) or any(not re.fullmatch(r"\d{9}", re.sub(r"\s+", "", value)) for value in source_kpp):
            checks.append("ИНН или КПП не распознан в допустимом формате.")
        source_names = [part.legal_name for part in source_requisites if part.legal_name]
        if len({re.sub(r"\s+", " ", value.casefold().replace("ё", "е")).strip() for value in source_names}) > 1:
            checks.append("Наименования организации расходятся.")
        if not sender:
            classification = "review"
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
    )
