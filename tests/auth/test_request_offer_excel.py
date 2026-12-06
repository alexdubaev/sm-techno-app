from io import BytesIO

import pytest
from openpyxl import Workbook, load_workbook

from stock_sync_web.assistant_extraction import ExtractionError, ExtractionResult
from stock_sync_web.request_offer_excel import prepare_workbook
from tests.auth.test_request_lines import COMPANIES, _add, _answer, _create_request, _hand_off, _setup


PURCHASE = 953741
BODY = "Внутренняя закупка по заявке: 953741 ₽"
FINAL = "Цена клиенту за единицу, руб. с НДС"


def workbook(*, price_header=FINAL, article_header="Артикул", row_numbers=True, article="00121"):
    book = Workbook()
    book.active.title = "Внутренняя обложка"
    book.active.append(["Private customer details 472838"])
    sheet = book.create_sheet("Конфиденциальное имя")
    sheet.append(["закупочные условия"])
    sheet.append(["Срок, дни", "Закупочная цена", price_header, article_header, "Наименование",
                  "Запрошенное количество", "Доступное количество", "№" if row_numbers else None])
    sheet.append([7, PURCHASE, 115.4, article, "Товар для клиента", 10, 4, 2 if row_numbers else None])
    sheet.append([8, PURCHASE, 116, int(article), "Товар для клиента", 10, 10, 1 if row_numbers else None])
    sheet["D4"].number_format = "00000"
    book.save(output := BytesIO())
    return output.getvalue()


def _line(article, position):
    return {
        "id": position, "position": position, "article": article, "name": f"CRM name {position}",
        "brand": "", "qty": 10, "item_id": None, "warehouse_id": None, "warehouse_name": "",
    }


def original_workbook():
    book = Workbook()
    sheet = book.active
    sheet.append(["№", "Наименование", "Количество", "Артикул"])
    sheet.append([1, "Запрос менеджера 1", 10, "00121"])
    sheet.append([2, "Запрос менеджера 2", 10, "00121"])
    book.save(output := BytesIO())
    return output.getvalue()


@pytest.mark.parametrize("price_header", [
    "Цена", "Цена клиенту, руб. с НДС", "Цена клиенту за единицу, USD с НДС",
    "Цена клиенту за единицу, руб. без НДС", "Сумма клиенту, руб. с НДС",
])
def test_uncertain_price_never_populates_draft(price_header):
    result = prepare_workbook(workbook(price_header=price_header), [_line("00121", 1), _line("00121", 2)])
    assert result["status"] == "clarify"
    assert "lines" not in result
    assert str(PURCHASE) not in str(result)


def test_currency_and_vat_do_not_transfer_from_purchasing_columns():
    book = load_workbook(BytesIO(workbook(price_header="Цена клиенту за единицу")))
    sheet = book.worksheets[1]
    sheet["I2"], sheet["J2"] = "Валюта", "НДС"
    for row in (3, 4):
        sheet[f"I{row}"], sheet[f"J{row}"] = "RUB", "с НДС"
    book.save(unscoped := BytesIO())
    lines = [_line("00121", 1), _line("00121", 2)]
    assert prepare_workbook(unscoped.getvalue(), lines)["status"] == "clarify"
    sheet["I2"], sheet["J2"] = "Валюта цены клиенту", "НДС цены клиенту"
    book.save(scoped := BytesIO())
    assert prepare_workbook(scoped.getvalue(), lines)["status"] == "ready"


def test_repeated_rows_need_clear_identity():
    result = prepare_workbook(workbook(row_numbers=False), [_line("00121", 1), _line("00121", 2)])
    assert result["status"] == "clarify"
    assert "Строка 3" in str(result) and "Строка 4" in str(result)


def test_offer_keeps_stock_row_that_was_not_sent_to_supply():
    extra = {**_line("00245", 3), "needs_supply": False, "sale_price_vat": 241}
    preview = prepare_workbook(workbook(), [_line("00121", 1), _line("00121", 2), extra])
    assert preview["status"] == "ready", preview
    assert [(line["article"], line["priceVat"]) for line in preview["lines"]] == [
        ("00121", "115.4"), ("00121", "116"), ("00245", "241"),
    ]


def test_unstructured_request_preserves_excel_rows_and_leading_zeroes():
    book = load_workbook(BytesIO(workbook()))
    book.worksheets[1]["E3"] = f"Втулка {PURCHASE}"
    book.save(answer := BytesIO())
    invalid = prepare_workbook(answer.getvalue(), [])
    assert invalid["status"] == "clarify" and "lines" not in invalid and str(PURCHASE) not in str(invalid)
    result = prepare_workbook(answer.getvalue(), [], source_content=original_workbook())
    assert result["status"] == "ready", result
    assert [line["article"] for line in result["lines"]] == ["00121", "00121"]
    assert [line["name"] for line in result["lines"]] == ["Запрос менеджера 2", "Запрос менеджера 1"]
    assert [line["qty"] for line in result["lines"]] == ["4", "10"]
    assert str(PURCHASE) not in str(result)


def test_inference_only_gets_safe_coordinates_and_is_replayed_locally():
    content = workbook(article_header="Secret internal field 372619")
    request_lines = [_line("00121", 1), _line("00121", 2)]
    assert prepare_workbook(content, request_lines)["status"] == "clarify"
    calls = []

    def provider(request, col=4):
        calls.extend(request.texts)
        assert not request.image_paths and not request.source_asset_ids
        return ExtractionResult("articles", {"sheets": [{
            "sheetIndex": 2, "articleColumn": col, "quantityColumn": 6, "firstRow": 3, "lastRow": 4, "confident": True,
        }]})

    valid = prepare_workbook(content, request_lines, infer=provider)
    assert valid["status"] == "ready", valid
    assert len(calls) == 1
    for secret in ("472838", "372619", "953741", "00121", "115.4", "Конфиденциальное имя", "Товар для клиента"):
        assert secret not in calls[0]
    assert prepare_workbook(content, request_lines, infer=lambda request: provider(request, col=2))["status"] == "clarify"

    def unavailable(_):
        raise ExtractionError("provider_connection")

    assert prepare_workbook(content, request_lines, infer=unavailable)["status"] == "clarify"
    calls.clear()
    assert prepare_workbook(content, [_line(str(PURCHASE), 1), _line(str(PURCHASE), 2)], infer=provider)["status"] == "clarify"
    assert not calls


@COMPANIES
def test_offer_source_and_attachment_protection(auth_api, monkeypatch, legacy):
    monkeypatch.delenv("DOCUMENT_ASSISTANT_PROVIDER", raising=False)
    ctx = _setup(auth_api, monkeypatch, legacy)
    request_id = _create_request(ctx, client_id=ctx.client_id)["id"]
    crm = f"/api/requests/{request_id}"
    supply = f"/api/supply/{request_id}"
    data = [{"source": "manual", "article": "00121", "name": name, "qty": 10} for name in ("Первая", "Вторая")]
    added = _add(ctx, request_id, data)
    crm_lines = added.json()["lines"]
    _hand_off(ctx, request_id)

    own_files = [("files", ("my-notes.txt", b"manager attachment", "text/plain"))]
    own = ctx.api.post(f"{crm}/messages", headers=ctx.creator, data={"operation_key": "own-file"}, files=own_files)
    assert own.status_code == 200, own.text
    supplier_message = ctx.api.post(f"{supply}/messages", headers=ctx.supplier,
                                    data={"operation_key": "supply-file", "body": BODY}, files=own_files)
    assert supplier_message.status_code == 200, supplier_message.text
    sheet = workbook()
    answer = _answer(ctx, request_id, "offer-excel", body=BODY,
                     files=[("files", ("953741-private.xlsx", sheet, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))],
                     quotes=[{"line_id": crm_lines[0]["id"], "purchase_price_vat": PURCHASE, "note": BODY, "delivery_time": BODY}])
    assert answer.status_code == 200, answer.text

    public = ctx.api.get(f"{crm}/messages", headers=ctx.creator)
    assert str(PURCHASE) not in public.text
    assert public.json()["messages"][-2]["files"] == public.json()["messages"][-1]["files"] == []
    own_id = public.json()["messages"][-3]["files"][0]["id"]
    assert ctx.api.get(f"{crm}/files/{own_id}", headers=ctx.creator).content == b"manager attachment"
    # An older manager message can be attributed by its event. Unattributed legacy material stays private.
    with ctx.db.transaction() as conn:
        conn.execute("UPDATE request_messages SET operation_key = 'own-file' WHERE id = ?", (own.json()["message_id"],))
    assert ctx.api.get(f"{crm}/files/{own_id}", headers=ctx.creator).status_code == 200
    with ctx.db.transaction() as conn:
        conn.execute("DELETE FROM request_notification_events WHERE message_id = ?", (own.json()["message_id"],))
    assert ctx.api.get(f"{crm}/files/{own_id}", headers=ctx.creator).status_code == 404

    full = ctx.api.get(f"{supply}/messages", headers=ctx.supplier).json()
    private_id = full["messages"][-1]["files"][0]["id"]
    assert ctx.api.get(f"{supply}/files/{private_id}", headers=ctx.supplier).content == sheet
    for role in (ctx.creator, ctx.observer, ctx.admin):
        assert ctx.api.get(f"{crm}/files/{private_id}", headers=role).status_code == 404
        assert str(PURCHASE) not in ctx.api.get(f"{crm}/lines", headers=role).text
    assert ctx.api.get(f"{supply}/files/{private_id}", headers=ctx.creator).status_code == 403
    assert ctx.api.get(f"{crm}/offer-excel", headers=ctx.supplier).status_code == 403
    assert ctx.api.get(f"{crm}/offer-excel", headers=ctx.observer).status_code == 403
    assert ctx.api.get(f"{crm}/offer-excel", headers=ctx.colleague).status_code in {403, 404}
    wrong_company = {**ctx.creator, "X-Company-Id": "b" * 32}
    assert ctx.api.get(f"{crm}/offer-excel", headers=wrong_company).status_code == 403

    response = ctx.api.get(f"{crm}/offer-excel", headers=ctx.creator)
    assert str(PURCHASE) not in response.text
    preview = response.json()
    assert preview["status"] == "ready", preview
    assert [line["requestLineId"] for line in preview["lines"]] == [line["id"] for line in crm_lines[::-1]]
    assert [line["priceVat"] for line in preview["lines"]] == ["115.4", "116"]
    assert [line["qty"] for line in preview["lines"]] == ["4", "10"]
    assert ctx.api.get(f"{supply}/offer-excel", headers=ctx.supplier).json() == {
        "status": "ready", "answerId": preview["answerId"],
    }
    assert ctx.api.get(f"{crm}/offers", headers=ctx.creator).json()["supply_excel"] is True

    save = {
        "clientSource": "local", "clientId": ctx.client_id, "requestId": request_id,
        "supplyAnswerId": preview["answerId"], "supplySnapshotKey": preview["snapshotKey"],
        "operationKey": "save-stale-excel", "lines": preview["lines"],
    }
    edit = ctx.api.patch(f"{crm}/lines/{crm_lines[0]['id']}", headers=ctx.creator, json={"qty": 11})
    assert edit.status_code == 200, edit.text
    assert ctx.api.post("/api/commercial-offers/from-draft", headers=ctx.creator, json=save).status_code == 409

    reopened = ctx.api.post(f"{crm}/supply/reopen", headers=ctx.creator, json={
        "operation_key": "reopen-excel-offer", "expected_answer_id": preview["answerId"], "body": "Please update Excel",
    })
    assert reopened.status_code == 200, reopened.text
    stale = ctx.api.post("/api/commercial-offers/from-draft", headers=ctx.creator, json=save)
    assert stale.status_code == 409, stale.text
    assert ctx.api.get(f"{crm}/offer-excel", headers=ctx.creator).json() == {"status": "absent"}


@COMPANIES
@pytest.mark.parametrize("attachment_at", ["handoff", "messages"])
def test_offer_uses_original_if_request_has_only_purchase_placeholder(auth_api, monkeypatch, legacy, attachment_at):
    monkeypatch.delenv("DOCUMENT_ASSISTANT_PROVIDER", raising=False)
    ctx = _setup(auth_api, monkeypatch, legacy)
    request_id = _create_request(ctx, client_id=ctx.client_id)["id"]
    crm = f"/api/requests/{request_id}"
    mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    if attachment_at == "messages":
        _hand_off(ctx, request_id)
    sent = ctx.api.post(f"{crm}/{attachment_at}", headers=ctx.creator, data={"operation_key": "original-xlsx"},
                        files=[("files", ("customer.xlsx", original_workbook(), mime))])
    assert sent.status_code == 200, sent.text
    if attachment_at == "handoff":
        assert ctx.api.post(f"/api/supply/{request_id}/claim", headers=ctx.supplier).status_code == 200
    answer = _answer(ctx, request_id, "offer-excel", body=BODY, files=[("files", ("answer.xlsx", workbook(), mime))],
                     quotes=[{"line_id": None, "purchase_price_vat": PURCHASE, "note": BODY}])
    assert answer.status_code == 200, answer.text
    result = ctx.api.get(f"{crm}/offer-excel", headers=ctx.creator).json()
    assert result["status"] == "ready", result
    assert [line["name"] for line in result["lines"]] == ["Запрос менеджера 2", "Запрос менеджера 1"]
    assert all(line["requestLineId"] is None for line in result["lines"])
    assert str(PURCHASE) not in str(result)
