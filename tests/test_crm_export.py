from datetime import datetime
from io import BytesIO

from openpyxl import load_workbook

from stock_sync_web.crm_export import build_crm_export_xlsx


def test_export_keeps_text_and_links_contacts_and_calls_to_the_exact_client():
    content = build_crm_export_xlsx(
        client_rows=[
            {"id": 1, "document_name": "=Совпадающее название", "inn": "001",
             "phone": "+7 900 100-10-10; 001020", "personal_note": "=1+2",
             "shared_note": "Общая информация", "color_key": "blue",
             "reminder_at": "2026-12-07T09:00:00Z"},
            {"id": 2, "document_name": "=Совпадающее название", "inn": "002", "city": "Казань"},
        ],
        contact_rows=[
            {"client_id": 2, "name": "@Мария", "position": "Закупки", "phone": "001020",
             "email": "maria@example.test"},
            {"client_id": 2, "name": "Иван", "phone": "+7 900 222-22-22"},
            {"client_id": 3, "name": "Посторонний контакт"},
        ],
        call_rows=[
            {"client_id": 2, "personal": True, "body": "+перезвонить", "created_at": "2026-12-07T10:00:00"},
            {"client_id": 2, "personal": False, "body": "-не дозвонились", "created_at": "2026-12-07T11:00:00"},
        ],
    )
    with BytesIO(content) as stream:
        workbook = load_workbook(stream)
        assert workbook.sheetnames == ["Клиенты", "Контакты", "Звонки"]
        clients, contacts, calls = workbook.worksheets
        assert [cell.value for cell in clients[1][:4]] == ["Клиент", "Город", "Телефон", "Почта"]
        assert [clients[cell].value for cell in ("A2", "C2", "F2", "M2", "N2", "P2")] == [
            "=Совпадающее название", "+7 900 100-10-10; 001020", "001", "=1+2", "Общая информация", "Синий",
        ]
        assert clients["B2"].value is None and clients["D2"].value is None
        assert clients["O2"].value == datetime(2026, 12, 7, 12, 0)
        assert [cell.value for cell in contacts[2]] == [
            "=Совпадающее название", "@Мария", "001020", "maria@example.test", "Закупки", "Нет", "002",
        ]
        assert contacts.max_row == 3
        assert contacts["A2"].hyperlink.location == "'Клиенты'!A3"
        assert calls["A3"].hyperlink.location == "'Клиенты'!A3"
        assert calls["C2"].value == "+перезвонить" and calls["D2"].value is None
        assert calls["D3"].value == "-не дозвонились" and calls["C3"].value is None
        assert calls["B2"].value == datetime(2026, 12, 7, 13, 0)
        for cell in (clients["A2"], clients["C2"], clients["F2"], clients["M2"], contacts["B2"], contacts["C2"], calls["C2"]):
            assert cell.data_type == "s" and cell.number_format == "@"
        headers = {cell.value for sheet in workbook for cell in sheet[1]}
        assert headers.isdisjoint({"ID", "__crm_client_id", "Связь с 1С", "Статус", "Код", "Системная пометка"})
        workbook.close()


def test_empty_export_keeps_headings_without_placeholder_data():
    workbook = load_workbook(BytesIO(build_crm_export_xlsx(client_rows=[], contact_rows=[])))
    assert workbook.sheetnames == ["Клиенты", "Контакты"]
    for sheet in workbook:
        assert sheet.freeze_panes == "A2" and sheet.max_row == 1
        assert sheet.auto_filter.ref == sheet.dimensions
    assert [cell.value for cell in workbook["Клиенты"][1][:4]] == ["Клиент", "Город", "Телефон", "Почта"]
    workbook.close()


def test_export_preserves_large_ordered_selection():
    content = build_crm_export_xlsx(
        client_rows=({"id": n, "document_name": f"Клиент {n}"} for n in range(2500, 0, -1)),
        contact_rows=({"client_id": n, "name": f"Контакт {n}"} for n in range(2500, 0, -1)),
    )
    workbook = load_workbook(BytesIO(content), read_only=True)
    try:
        clients = [row[0] for row in workbook["Клиенты"].values][1:]
        contacts = [row[1] for row in workbook["Контакты"].values][1:]
        assert clients == [f"Клиент {n}" for n in range(2500, 0, -1)]
        assert contacts == [f"Контакт {n}" for n in range(2500, 0, -1)]
    finally:
        workbook.close()
