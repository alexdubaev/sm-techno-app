"""Read and write the editable, draft-scoped XLSX template."""

from collections import Counter
from decimal import Decimal
from io import BytesIO
import re
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile

from openpyxl import Workbook, load_workbook
from openpyxl.utils.cell import coordinate_to_tuple
from openpyxl.utils.exceptions import InvalidFileException
from openpyxl.worksheet.table import Table, TableStyleInfo


CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MAX_BYTES = 1024 * 1024
MAX_EXPANDED_BYTES = 8 * MAX_BYTES
COMMENT_LIMIT = 400
SHEET = "Позиции"
METADATA = "_draft"
FORMAT = "incoming-mail-draft-v1"
FIELDS = ("article", "name", "quantity", "unitPrice", "comment")
HEADERS = ("Артикул", "Наименование", "Количество", "Цена за единицу", "Комментарий", "_item_id")
_DECIMAL = re.compile(r"[0-9]+(?:[.,][0-9]+)?")
_XML_DECLARATION = re.compile(rb"<!\s*(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)
INVALID_TEXT = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


class InvalidWorkbook(ValueError):
    pass


def decimal_value(value, *, limit, places=None):
    if value is None:
        return None
    if isinstance(value, str):
        value = value.strip()
        if not value:
            return None
        if len(value) > 30 or not _DECIMAL.fullmatch(value):
            raise ValueError
        value = Decimal(value.replace(",", "."))
    elif type(value) in (int, float):
        value = Decimal(str(value))
    else:
        raise ValueError
    if not value.is_finite() or not 0 <= value <= limit:
        raise ValueError
    text = format(value, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    if len(text) > 30 or (places is not None and len(text.partition(".")[2]) > places):
        raise ValueError
    return text if value else "0"


def unit_price(value):
    return decimal_value(value, limit=10**12, places=2)


def _quantity(value):
    quantity = decimal_value(value, limit=1_000_000)
    if quantity == "0":
        raise ValueError
    return quantity


def write(draft_id, version, items):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = SHEET
    sheet.append(HEADERS)
    for entry in items:
        price = entry["unitPrice"]
        sheet.append([
            entry["article"], entry["name"], entry["quantity"],
            Decimal(price) if price is not None else None, entry["comment"], entry["id"],
        ])
        for cell in sheet[sheet.max_row]:
            # Always serialize user and parser text literally, even if it starts with "=".
            if isinstance(cell.value, str):
                cell.data_type = "s"
        sheet.cell(sheet.max_row, 1).number_format = "@"
        sheet.cell(sheet.max_row, 4).number_format = "0.00"

    sheet.column_dimensions["F"].hidden = True
    sheet.freeze_panes = "B2"
    for column, width in zip("ABCDE", (20, 42, 16, 20, 44)):
        sheet.column_dimensions[column].width = width
    table = Table(displayName="DraftItems", ref=f"A1:F{sheet.max_row}")
    table.tableStyleInfo = TableStyleInfo(name="TableStyleMedium2", showRowStripes=True)
    sheet.add_table(table)
    meta = workbook.create_sheet(METADATA)
    meta.append([FORMAT, draft_id, str(version)])
    meta.sheet_state = "veryHidden"
    buffer = BytesIO()
    workbook.save(buffer)
    workbook.close()
    return buffer.getvalue()


def _inspect_package(content, max_items):
    with ZipFile(BytesIO(content)) as archive:
        infos = archive.infolist()
        names = {info.filename for info in infos}
        if len(infos) > 200 or len(names) != len(infos) or sum(info.file_size for info in infos) > MAX_EXPANDED_BYTES:
            raise InvalidWorkbook("Размер содержимого Excel превышает допустимый.")
        for info in infos:
            name = info.filename.lower()
            if "externallinks" in name or name.endswith(".bin"):
                raise InvalidWorkbook("Используйте Excel без макросов и внешних ссылок.")
            if not name.endswith((".xml", ".rels")):
                continue
            data = archive.read(info)
            if b"\x00" in data or _XML_DECLARATION.search(data):
                raise InvalidWorkbook("Файл Excel содержит неподдерживаемые данные.")
            if name == "[content_types].xml" and b"macroenabled" in data.lower():
                raise InvalidWorkbook("Используйте Excel без макросов и внешних ссылок.")
            if name.endswith(".rels"):
                if any(link.get("TargetMode", "").lower() == "external" for link in ElementTree.fromstring(data)):
                    raise InvalidWorkbook("Используйте Excel без макросов и внешних ссылок.")
            if name.startswith("xl/worksheets/") and name.endswith(".xml"):
                for cell in ElementTree.fromstring(data).findall(".//{*}sheetData/{*}row/{*}c"):
                    row, col = coordinate_to_tuple(cell.attrib["r"])
                    if row > max_items + 1 or col > len(HEADERS):
                        raise InvalidWorkbook("В файле Excel лишние строки или колонки.")


def _item_cell(cell, field, previous):
    if cell.data_type in {"f", "b", "e", "d"}:
        raise ValueError
    value = cell.value
    if value is None:
        return None
    if field in {"quantity", "unitPrice"}:
        # Preserve existing unresolved recognition while validating any new quantity.
        if field == "quantity" and isinstance(value, str) and value == previous:
            return previous
        return _quantity(value) if field == "quantity" else unit_price(value)
    limit = {"article": 64, "name": 160, "comment": COMMENT_LIMIT}[field]
    if not isinstance(value, str) or len(value) > limit or INVALID_TEXT.search(value):
        raise ValueError
    return value.strip() or None


def read(content, draft_id, version, items, *, max_items):
    if not content or len(content) > MAX_BYTES:
        raise InvalidWorkbook("Выберите файл .xlsx размером до 1 МБ.")
    try:
        _inspect_package(content, max_items)
        workbook = load_workbook(BytesIO(content), read_only=True, data_only=False, keep_links=False)
        try:
            if set(workbook.sheetnames) != {SHEET, METADATA}:
                raise InvalidWorkbook("Загрузите Excel, выгруженный из черновика.")
            meta = workbook[METADATA]
            meta.reset_dimensions()
            marker, workbook_draft, workbook_version = next(meta.iter_rows(max_row=1, max_col=3, values_only=True))
            if marker != FORMAT or workbook_draft != draft_id:
                raise InvalidWorkbook("Файл Excel выгружен из другого черновика.")
            if workbook_version != str(version):
                return {"stale": True, "changes": [], "errors": [], "omitted": []}
            sheet = workbook[SHEET]
            sheet.reset_dimensions()
            rows = sheet.iter_rows(max_row=max_items + 1, max_col=len(HEADERS))
            if tuple(cell.value for cell in next(rows)) != HEADERS:
                raise InvalidWorkbook("Восстановите исходные заголовки колонок Excel.")
            return _compare_rows(rows, items)
        finally:
            workbook.close()
    except InvalidWorkbook:
        raise
    except (BadZipFile, InvalidFileException, SyntaxError, KeyError, TypeError, ValueError,
            IndexError, AttributeError, LookupError, OverflowError, RuntimeError, OSError):
        raise InvalidWorkbook("Не удалось прочитать файл. Скачайте новый Excel из черновика.") from None


def _compare_rows(rows, items):
    table = [(number, cells) for number, cells in enumerate(rows, start=2) if any(cell.value is not None for cell in cells)]
    ids = Counter(cells[-1].value for _, cells in table if type(cells[-1].value) is str)
    known = {item["id"]: item for item in items}
    changes = []
    errors = []
    for number, cells in table:
        identifier = cells[-1].value
        if not isinstance(identifier, str) or cells[-1].data_type != "s" or identifier not in known:
            errors.append({"row": number, "message": "Служебный код позиции отсутствует или не принадлежит черновику."})
            continue
        if ids[identifier] > 1:
            errors.append({"row": number, "message": "Позиция повторяется в файле."})
            continue
        before = known[identifier]
        after = dict(before)
        for key, label, cell in zip(FIELDS, HEADERS, cells):
            try:
                after[key] = _item_cell(cell, key, before[key])
            except ValueError:
                errors.append({"row": number, "message": f"Проверьте значение в колонке «{label}»."})
        if before != after:
            changes.append({"row": number, "before": before, "after": after})

    omitted = [item for item in items if item["id"] not in ids]
    return {"stale": False, "changes": changes, "errors": errors, "omitted": omitted}
