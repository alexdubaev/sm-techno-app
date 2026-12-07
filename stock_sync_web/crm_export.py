"""Readable XLSX reports from the authorized CRM workspace snapshot."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from datetime import datetime, timezone
from io import BytesIO
from typing import Any
from zoneinfo import ZoneInfo

from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.hyperlink import Hyperlink


_CLIENT_COLUMNS = (
    ("Клиент", 32), ("Город", 20), ("Телефон", 24), ("Почта", 29),
    ("Контактное лицо", 25), ("ИНН", 16), ("КПП", 15), ("Регион", 21),
    ("Сайт", 28), ("Telegram", 22), ("MAX", 22), ("Личная вкладка", 24),
    ("Личная заметка", 42), ("Общие сведения о клиенте", 42), ("Ближайшее напоминание", 24),
    ("Личная цветовая пометка", 24), ("Общие пометки о телефонах", 36),
)
_CONTACT_COLUMNS = (
    ("Клиент", 32), ("Контактное лицо", 26), ("Телефон", 24), ("Почта", 29),
    ("Должность", 25), ("Основной контакт", 18), ("ИНН", 16),
)
_CALL_COLUMNS = (
    ("Клиент", 32), ("Дата звонка", 22), ("Личный итог звонка", 48),
    ("Общий итог звонка", 48), ("ИНН", 16),
)
_COLOR_LABELS = {
    "blue": "Синий", "cyan": "Бирюзовый", "teal": "Тёмно-бирюзовый",
    "green": "Зелёный", "lime": "Лаймовый", "yellow": "Жёлтый", "amber": "Янтарный",
    "orange": "Оранжевый", "red": "Красный", "pink": "Розовый", "purple": "Фиолетовый", "gray": "Серый",
}
_MOSCOW = ZoneInfo("Europe/Moscow")
_HEADER_FILL = PatternFill("solid", fgColor="1F4E78")
_HEADER_FONT = Font(bold=True, color="FFFFFF")
_LINK_FONT = Font(color="1F4E78", underline="single")
_WRAP = Alignment(vertical="top", wrap_text=True)


def build_crm_export_xlsx(
    *,
    client_rows: Iterable[Mapping[str, Any]],
    contact_rows: Iterable[Mapping[str, Any]],
    call_rows: Iterable[Mapping[str, Any]] = (),
) -> bytes:
    """Write one row per client, with linked contact and call detail sheets."""
    workbook = Workbook()
    clients = workbook.active
    report_rows = list(client_rows)
    show_original_contact = any(row.get("original_contact_name") for row in report_rows)
    columns = _CLIENT_COLUMNS + ((("Контакт в карточке", 27),) if show_original_contact else ())
    _prepare_sheet(clients, "Клиенты", columns)
    contacts = workbook.create_sheet()
    _prepare_sheet(contacts, "Контакты", _CONTACT_COLUMNS)
    client_details = {}
    for row_number, row in enumerate(report_rows, start=2):
        name = row.get("document_name") or row.get("full_name") or row.get("name")
        inn = row.get("inn")
        values = (
            name, row.get("city"), row.get("phone"), row.get("email"), row.get("contact_name"),
            inn, row.get("kpp"), row.get("region"), row.get("website"), row.get("telegram"),
            row.get("max_link"), row.get("tab_name"), row.get("personal_note"),
            row.get("shared_note"), _date(row.get("reminder_at")),
            _COLOR_LABELS.get(row.get("color_key")), row.get("phone_marks"),
        )
        if show_original_contact:
            values += (row.get("original_contact_name"),)
        _write_row(clients, row_number, values)
        client_details[row.get("id")] = (name, inn, row_number)

    contact_number = 2
    for row in contact_rows:
        client = client_details.get(row.get("client_id"))
        if client is None:
            continue
        name, inn, client_row = client
        _write_row(contacts, contact_number, (
            name, row.get("name"), row.get("phone"), row.get("email"), row.get("position"),
            "Да" if row.get("is_primary") else "Нет", inn,
        ))
        _link_to_client(contacts, contact_number, client_row)
        contact_number += 1

    calls = None
    call_number = 2
    for row in call_rows:
        client = client_details.get(row.get("client_id"))
        if client is None:
            continue
        if calls is None:
            calls = workbook.create_sheet()
            _prepare_sheet(calls, "Звонки", _CALL_COLUMNS)
        name, inn, client_row = client
        body = row.get("body")
        _write_row(calls, call_number, (
            name, _date(row.get("created_at")), body if row["personal"] else None,
            None if row["personal"] else body, inn,
        ))
        _link_to_client(calls, call_number, client_row)
        call_number += 1

    for sheet in workbook:
        sheet.auto_filter.ref = sheet.dimensions
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def _date(value: str | None) -> datetime | str | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return value
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(_MOSCOW).replace(tzinfo=None)


def _write_row(sheet, row: int, values) -> None:
    for column, value in enumerate(values, start=1):
        cell = sheet.cell(row, column)
        if value is None:
            continue
        if isinstance(value, datetime):
            cell.value = value
            cell.number_format = "DD.MM.YYYY HH:MM"
        else:
            cell.value = ILLEGAL_CHARACTERS_RE.sub("", str(value))
            # Explicit inline strings preserve leading zeroes and Excel never evaluates them.
            cell.data_type = "s"
            cell.number_format = "@"
            cell.alignment = _WRAP


def _link_to_client(sheet, row: int, client_row: int) -> None:
    cell = sheet.cell(row, 1)
    cell.hyperlink = Hyperlink(ref=cell.coordinate, location=f"'Клиенты'!A{client_row}")
    cell.font = _LINK_FONT


def _prepare_sheet(sheet, title: str, columns: tuple[tuple[str, int], ...]) -> None:
    sheet.title = title
    sheet.freeze_panes = "A2"
    sheet.append([header for header, _ in columns])
    for column, (cell, (_, width)) in enumerate(zip(sheet[1], columns), start=1):
        cell.fill = _HEADER_FILL
        cell.font = _HEADER_FONT
        cell.alignment = _WRAP
        sheet.column_dimensions[get_column_letter(column)].width = width
