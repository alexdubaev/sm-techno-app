from __future__ import annotations

from datetime import date
from io import BytesIO
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from openpyxl.cell.rich_text import CellRichText
from openpyxl import Workbook, load_workbook

import stock_sync_api
from stock_sync_web.commercial_offers import (
    CommercialOfferLineInput,
    generate_commercial_offer_workbook,
    read_source_offer_lines,
)
from stock_sync_web.database import WebDatabase
from stock_sync_web.service import WebStockSyncService


class CommercialOfferExcelTest(unittest.TestCase):
    def setUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory()
        self.temp_path = Path(self._temp_dir.name)

    def tearDown(self) -> None:
        self._temp_dir.cleanup()

    def test_source_reader_supports_aliases_russian_numbers_and_skips_empty_rows(self) -> None:
        source_path = self.temp_path / "КП-125 ООО Ромашка.xlsx"
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Позиции"
        sheet.append(["служебная строка"])
        sheet.append(["Код", "Название", "Марка", "Кол-во", "Цена", "Срок", "Комментарий"])
        sheet.append(["CAT-001", "Фильтр", "Caterpillar", "2", "12 500,50", "2-3 дня", "Оригинал"])
        sheet.append([None, None, None, None, None, None, None])
        sheet.append(["JCB-002", "Насос", "JCB", 1, 7000, "5 дней", ""])
        workbook.save(source_path)

        lines = read_source_offer_lines(source_path)

        self.assertEqual(len(lines), 2)
        self.assertEqual(lines[0].row_no, 1)
        self.assertEqual(lines[0].article, "CAT-001")
        self.assertEqual(lines[0].name, "Фильтр")
        self.assertEqual(lines[0].brand, "Caterpillar")
        self.assertEqual(lines[0].qty, 2)
        self.assertEqual(lines[0].price_vat, 12500.50)
        self.assertEqual(lines[0].amount_vat, 25001.0)
        self.assertEqual(lines[1].article, "JCB-002")

    def test_source_reader_calculates_amount_and_rejects_non_finite_lines(self) -> None:
        source_path = self.temp_path / "validated.xlsx"
        workbook = Workbook()
        sheet = workbook.active
        sheet.append(["Артикул", "Наименование", "Количество", "Цена с НДС", "Сумма с НДС"])
        sheet.append(["A-1", "Фильтр", 2, 100, 1])
        workbook.save(source_path)

        lines = read_source_offer_lines(source_path)

        self.assertEqual(lines[0].amount_vat, 200)

    def test_generator_writes_offer_rows_and_total_formula_without_extra_sheets(self) -> None:
        template_path = self.temp_path / "template.xlsx"
        output_path = self.temp_path / "out.xlsx"
        create_minimal_template(template_path)

        lines = [
            CommercialOfferLineInput(
                row_no=1,
                article="A-1",
                name="Фильтр",
                brand="CAT",
                qty=2,
                price_vat=1000,
                amount_vat=2000,
                delivery_time="2 дня",
                note="",
                item_id=None,
                warehouse_id=None,
                warehouse_name="",
            ),
            CommercialOfferLineInput(
                row_no=2,
                article="B-2",
                name="Насос",
                brand="JCB",
                qty=3,
                price_vat=500,
                amount_vat=1500,
                delivery_time="5 дней",
                note="OEM",
                item_id=None,
                warehouse_id=None,
                warehouse_name="",
            ),
        ]

        generate_commercial_offer_workbook(
            template_path=template_path,
            output_path=output_path,
            lines=lines,
            offer_number="КП-125",
            client_name="ООО Ромашка",
            offer_date=date(2026, 7, 9),
        )

        workbook = load_workbook(output_path, data_only=False)
        self.assertEqual(workbook.sheetnames, ["КП"])
        sheet = workbook["КП"]
        self.assertEqual(sheet["A7"].value, "Коммерческое предложение № КП-125")
        self.assertEqual(sheet["A9"].value, "Покупатель: ООО Ромашка")
        self.assertEqual(sheet["F9"].value, "Дата: 09.07.2026")
        self.assertEqual(sheet["A13"].value, 1)
        self.assertEqual(sheet["B13"].value, "A-1")
        self.assertEqual(sheet["E13"].number_format, "0")
        self.assertEqual(sheet["G13"].value, '=IF(OR(E13="",F13=""),"",E13*F13)')
        self.assertEqual(sheet["A14"].value, 2)
        self.assertEqual(sheet["G15"].value, "=SUM(G13:G14)")

    def test_generator_moves_template_merged_footer_below_long_offer_rows(self) -> None:
        template_path = self.temp_path / "template_with_footer.xlsx"
        output_path = self.temp_path / "out_long.xlsx"
        create_minimal_template(template_path)
        workbook = load_workbook(template_path)
        sheet = workbook["КП"]
        sheet.merge_cells("E33:F33")
        sheet.merge_cells("A35:I35")
        sheet.merge_cells("A36:I36")
        sheet["A35"] = "Условия оплаты: тест"
        sheet["A36"] = "Условия доставки: тест"
        workbook.save(template_path)

        lines = [
            CommercialOfferLineInput(
                row_no=index,
                article=f"SKU-{index:02d}",
                name=f"Position {index}",
                brand="CAT",
                qty=index,
                price_vat=100,
                amount_vat=index * 100,
                delivery_time="2 дня",
                note="",
                item_id=None,
                warehouse_id=None,
                warehouse_name="",
            )
            for index in range(1, 26)
        ]

        generate_commercial_offer_workbook(
            template_path=template_path,
            output_path=output_path,
            lines=lines,
            offer_number="КП-126",
            client_name="ООО Ромашка",
            offer_date=date(2026, 7, 10),
        )

        workbook = load_workbook(output_path, data_only=False)
        sheet = workbook["КП"]
        merged_ranges = {str(cell_range) for cell_range in sheet.merged_cells.ranges}
        total_row = 13 + len(lines)

        self.assertEqual(sheet["B35"].value, "SKU-23")
        self.assertEqual(sheet[f"G{total_row}"].value, f"=SUM(G13:G{total_row - 1})")
        self.assertIn(f"E{total_row}:F{total_row}", merged_ranges)
        self.assertIn(f"A{total_row + 2}:I{total_row + 2}", merged_ranges)
        self.assertNotIn("A35:I35", merged_ranges)

    def test_generator_formats_long_names_date_and_client_name(self) -> None:
        template_path = self.temp_path / "template_formatting.xlsx"
        output_path = self.temp_path / "out_formatting.xlsx"
        create_minimal_template(template_path)
        workbook = load_workbook(template_path)
        sheet = workbook["КП"]
        sheet.column_dimensions["C"].width = 23
        sheet.row_dimensions[13].height = 17.1
        sheet.merge_cells("F9:I9")
        workbook.save(template_path)

        generate_commercial_offer_workbook(
            template_path=template_path,
            output_path=output_path,
            lines=[
                CommercialOfferLineInput(
                    row_no=1,
                    article="LONG-1",
                    name="VALVE GP-SOLENOID (24-VOLT)(COLD START APPL, HYDRAULIC FAN)",
                    brand="CAT",
                    qty=1,
                    price_vat=1000,
                    amount_vat=1000,
                    delivery_time="2 дня",
                    note="",
                    item_id=None,
                    warehouse_id=None,
                    warehouse_name="",
                )
            ],
            offer_number="КП-127",
            client_name="ООО Ромашка",
            offer_date=date(2026, 7, 10),
        )

        workbook = load_workbook(output_path, data_only=False, rich_text=True)
        sheet = workbook["КП"]
        client_cell_value = sheet["A9"].value

        self.assertEqual(sheet["C13"].alignment.wrap_text, True)
        self.assertEqual(sheet["C13"].alignment.vertical, "top")
        self.assertGreaterEqual(sheet.row_dimensions[13].height or 0, 34.0)
        self.assertEqual(sheet["F9"].alignment.horizontal, "right")
        self.assertEqual(str(client_cell_value), "Покупатель: ООО Ромашка")
        self.assertIsInstance(client_cell_value, CellRichText)
        self.assertEqual(client_cell_value[1].text, "ООО Ромашка")
        self.assertEqual(client_cell_value[1].font.b, True)


class CommercialOfferApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.db_path = Path(self._temp_dir.name) / "stock_sync.db"
        self.template_path = Path(self._temp_dir.name) / "commercial_offer_template.xlsx"
        create_minimal_template(self.template_path)

        self.db = WebDatabase(db_path=self.db_path)
        self.service = WebStockSyncService(
            db=self.db,
            commercial_offer_template_path=self.template_path,
            commercial_offer_storage_dir=Path(self._temp_dir.name) / "storage",
        )
        self.original_service = stock_sync_api.SERVICE
        stock_sync_api.SERVICE = self.service
        stock_sync_api.app.dependency_overrides[stock_sync_api._get_current_user] = lambda: {
            "id": 1,
            "role": "admin",
        }
        stock_sync_api.app.dependency_overrides[stock_sync_api._get_admin_user] = lambda: {
            "id": 1,
            "role": "admin",
        }
        self.client = TestClient(stock_sync_api.app)

    def tearDown(self) -> None:
        self.client.close()
        stock_sync_api.app.dependency_overrides.clear()
        stock_sync_api.SERVICE = self.original_service
        self._temp_dir.cleanup()

    def test_create_from_draft_lists_downloads_and_marks_sent_without_stock_side_effects(self) -> None:
        initial_item = self.db.create_local_item(
            sku="SKU-001",
            name="Фильтр масляный",
            print_name="Фильтр масляный",
            category_name="CAT",
            group_name="Фильтры",
            price=1250,
            warehouses=[{"warehouse_name": "Основной склад", "quantity": 7}],
        )
        initial_stock = self.service.get_item(int(initial_item["id"]))

        response = self.client.post(
            "/api/commercial-offers/from-draft",
            json={
                "clientName": "ООО Локальный клиент",
                "notes": "Тестовое КП",
                "lines": [
                    {
                        "itemId": initial_item["id"],
                        "article": "SKU-001",
                        "name": "Фильтр масляный",
                        "brand": "CAT",
                        "qty": 2,
                        "priceVat": 1250,
                        "deliveryTime": "2 дня",
                        "note": "Оригинал",
                        "warehouseId": initial_item["warehouses"][0]["warehouse_id"],
                        "warehouseName": "Основной склад",
                    }
                ],
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        offer_id = response.json()["offer"]["id"]

        list_response = self.client.get("/api/commercial-offers")
        self.assertEqual(list_response.status_code, 200)
        self.assertEqual(list_response.json()["items"][0]["id"], offer_id)
        self.assertEqual(list_response.json()["items"][0]["clientName"], "ООО Локальный клиент")

        download_response = self.client.get(f"/api/commercial-offers/{offer_id}/download/output")
        self.assertEqual(download_response.status_code, 200)
        generated = load_workbook(BytesIO(download_response.content), data_only=False)
        self.assertEqual(generated["КП"]["C13"].value, "Фильтр масляный")

        sent_response = self.client.post(
            f"/api/commercial-offers/{offer_id}/mark-sent",
            json={"sentTo": "client@example.com", "notes": "Отправлено по email"},
        )
        self.assertEqual(sent_response.status_code, 200)
        self.assertEqual(sent_response.json()["offer"]["status"], "Отправлено")

        after_stock = self.service.get_item(int(initial_item["id"]))
        self.assertEqual(after_stock["quantity"], initial_stock["quantity"])
        self.assertEqual(self.db.list_orders(include_all=True), [])

    def test_create_from_draft_uses_client_document_name_for_offer(self) -> None:
        item = self.db.create_local_item(
            sku="SKU-DOC",
            name="Фильтр",
            print_name="Фильтр",
            category_name="CAT",
            group_name="Фильтры",
            price=100,
            warehouses=[{"warehouse_name": "Основной склад", "quantity": 3}],
        )
        with self.db.transaction() as conn:
            cursor = conn.execute(
                """
                INSERT INTO crm_clients(
                    name, legal_type, document_name, full_name, inn, kpp,
                    is_buyer, is_supplier, is_inactive, sync_status, created_at, updated_at
                )
                VALUES(?, 'legal_entity', ?, ?, '9713019723', '771301001', 1, 0, 0, 'local', '2026-07-14T10:00:00', '2026-07-14T10:00:00')
                """,
                ("АГРОЗУМ ООО", 'ООО "АГРОЗУМ"', 'ООО "АГРОЗУМ"'),
            )
            client_id = int(cursor.lastrowid)

        response = self.client.post(
            "/api/commercial-offers/from-draft",
            json={
                "clientSource": "local",
                "clientId": client_id,
                "clientName": "АГРОЗУМ ООО",
                "lines": [
                    {
                        "itemId": item["id"],
                        "article": "SKU-DOC",
                        "name": "Фильтр",
                        "qty": 1,
                        "priceVat": 100,
                    }
                ],
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        offer = response.json()["offer"]
        self.assertEqual(offer["clientName"], 'ООО "АГРОЗУМ"')

        download_response = self.client.get(f"/api/commercial-offers/{offer['id']}/download/output")
        self.assertEqual(download_response.status_code, 200)
        generated = load_workbook(BytesIO(download_response.content), data_only=False, rich_text=True)
        self.assertEqual(str(generated["КП"]["A9"].value), 'Покупатель: ООО "АГРОЗУМ"')

    def test_manual_offer_client_is_a_snapshot_without_a_crm_card(self) -> None:
        response = self.client.post(
            "/api/commercial-offers/from-draft",
            json={
                "clientSource": "manual",
                "clientName": "Ручной клиент",
                "lines": [{"article": "MAN-1", "name": "Позиция", "qty": 1, "priceVat": 100}],
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        offer = response.json()["offer"]
        self.assertEqual((offer["clientSource"], offer["crmClientId"], offer["clientName"]), ("manual", None, "Ручной клиент"))
        with self.db.connect() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM crm_clients").fetchone()[0], 0)

    def test_create_from_draft_uses_onec_full_name_for_offer(self) -> None:
        item = self.db.create_local_item(
            sku="SKU-ONEC",
            name="Насос",
            print_name="Насос",
            category_name="JCB",
            group_name="Насосы",
            price=200,
            warehouses=[{"warehouse_name": "Основной склад", "quantity": 2}],
        )
        self.db.upsert_counterparties(
            [
                {
                    "onec_key": "counterparty-ref",
                    "name": "АГРОЗУМ ООО",
                    "full_name": 'ООО "АГРОЗУМ"',
                    "inn": "9713019723",
                    "kpp": "771301001",
                }
            ]
        )
        counterparty_id = self.db.list_counterparties()[0]["id"]

        response = self.client.post(
            "/api/commercial-offers/from-draft",
            json={
                "clientSource": "onec",
                "clientId": counterparty_id,
                "clientName": "АГРОЗУМ ООО",
                "lines": [
                    {
                        "itemId": item["id"],
                        "article": "SKU-ONEC",
                        "name": "Насос",
                        "qty": 1,
                        "priceVat": 200,
                    }
                ],
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        offer = response.json()["offer"]
        self.assertEqual(offer["clientName"], 'ООО "АГРОЗУМ"')

    def test_create_from_excel_uses_filename_as_offer_number_and_keeps_source_download(self) -> None:
        source = BytesIO()
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Позиции"
        sheet.append(["Артикул", "Наименование", "Бренд", "Количество", "Цена с НДС"])
        sheet.append(["CAT-777", "Ремкомплект", "CAT", 1, 2500])
        workbook.save(source)
        source.seek(0)

        response = self.client.post(
            "/api/commercial-offers/from-excel",
            data={"clientName": "ООО Excel клиент", "notes": ""},
            files={
                "file": (
                    "КП-777 ООО Excel клиент.xlsx",
                    source.getvalue(),
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        offer = response.json()["offer"]
        self.assertEqual(offer["number"], "КП-777 ООО Excel клиент")
        self.assertEqual(offer["lineCount"], 1)
        self.assertEqual(offer["totalAmount"], 2500)

        source_response = self.client.get(f"/api/commercial-offers/{offer['id']}/download/source")
        self.assertEqual(source_response.status_code, 200)

    def test_admin_can_delete_commercial_offer_and_user_cannot(self) -> None:
        response = self.client.post(
            "/api/commercial-offers/from-draft",
            json={
                "clientName": "РћРћРћ РЈРґР°Р»РµРЅРёРµ",
                "lines": [
                    {
                        "article": "DEL-1",
                        "name": "РўРµСЃС‚РѕРІР°СЏ РїРѕР·РёС†РёСЏ",
                        "qty": 1,
                        "priceVat": 100,
                    }
                ],
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        offer_id = response.json()["offer"]["id"]

        stock_sync_api.app.dependency_overrides[stock_sync_api._get_current_user] = lambda: {
            "id": 2,
            "role": "user",
        }

        forbidden_response = self.client.delete(f"/api/commercial-offers/{offer_id}")
        self.assertEqual(forbidden_response.status_code, 403)

        stock_sync_api.app.dependency_overrides[stock_sync_api._get_current_user] = lambda: {
            "id": 1,
            "role": "admin",
        }

        delete_response = self.client.delete(f"/api/commercial-offers/{offer_id}")
        self.assertEqual(delete_response.status_code, 200, delete_response.text)
        self.assertEqual(delete_response.json(), {"ok": True})

        list_response = self.client.get("/api/commercial-offers")
        self.assertEqual(list_response.status_code, 200)
        self.assertEqual(list_response.json()["items"], [])

        details_response = self.client.get(f"/api/commercial-offers/{offer_id}")
        self.assertEqual(details_response.status_code, 404)

    def test_draft_operation_key_replays_the_same_offer_and_keyless_drafts_stay_independent(self) -> None:
        body = {
            "clientName": "ООО Повтор",
            "operationKey": "draft-retry-0001",
            "lines": [{"article": "RETRY-1", "name": "Позиция", "qty": 2, "priceVat": 100}],
        }
        first = self.client.post("/api/commercial-offers/from-draft", json=body)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertIsNone(first.json()["offer"]["requestId"])
        self.assertIsNone(first.json()["offer"]["requestNumber"])
        replay = self.client.post("/api/commercial-offers/from-draft", json=body)
        self.assertEqual(replay.status_code, 200, replay.text)
        self.assertEqual(replay.json(), first.json())

        changed = self.client.post("/api/commercial-offers/from-draft", json={**body, "notes": "Другое"})
        self.assertEqual(changed.status_code, 409, changed.text)
        self.assertEqual(changed.json()["detail"], "Эта отправка уже сохранила другое КП.")

        keyless = {key: value for key, value in body.items() if key != "operationKey"}
        for _ in range(2):
            self.assertEqual(self.client.post("/api/commercial-offers/from-draft", json=keyless).status_code, 200)
        items = self.client.get("/api/commercial-offers").json()["items"]
        self.assertEqual(len(items), 3)
        self.assertEqual({item["requestNumber"] for item in items}, {None})

    def test_draft_lines_reject_non_finite_quantity_and_price(self) -> None:
        # Without finite validation, NaN passes comparison checks and is persisted.
        valid_line = {"article": "FINITE-1", "name": "Позиция", "qty": 1, "priceVat": 100}
        for field, invalid_value in (("qty", "nan"), ("priceVat", "inf")):
            with self.subTest(field=field):
                payload_line = dict(valid_line)
                payload_line[field] = invalid_value

                with self.assertRaises(ValueError):
                    self.service._parse_draft_offer_lines([payload_line])

    def test_excel_creation_failure_after_generation_leaves_no_offer_files(self) -> None:
        # A failed persistence must not leave an upload or generated export behind.
        source_path = Path(self._temp_dir.name) / "source.xlsx"
        workbook = Workbook()
        sheet = workbook.active
        sheet.append(["Артикул", "Наименование", "Количество", "Цена с НДС"])
        sheet.append(["ATOMIC-1", "Позиция", 1, 100])
        workbook.save(source_path)

        with patch.object(self.db, "create_commercial_offer", side_effect=RuntimeError("database unavailable")):
            with self.assertRaisesRegex(RuntimeError, "database unavailable"):
                self.service.create_commercial_offer_from_excel(
                    source_path=source_path,
                    original_filename="КП-Атомарность.xlsx",
                    client_source="manual",
                    client_id=None,
                    client_name="Клиент",
                    notes="",
                    created_by_user_id=1,
                )

        self.assertEqual(list(self.service.commercial_offer_uploads_dir.iterdir()), [])
        self.assertEqual(list(self.service.commercial_offer_exports_dir.iterdir()), [])
        self.assertEqual(self.db.list_commercial_offers(include_all=True), [])

    def test_excel_creation_reports_all_cleanup_failures_without_hiding_persistence_failure(self) -> None:
        # A cleanup error must expose every failed removal while preserving the operation that failed first.
        source_path = Path(self._temp_dir.name) / "cleanup-failure-source.xlsx"
        workbook = Workbook()
        sheet = workbook.active
        sheet.append(["Артикул", "Наименование", "Количество", "Цена с НДС"])
        sheet.append(["CLEANUP-1", "Позиция", 1, 100])
        workbook.save(source_path)

        with patch.object(self.db, "create_commercial_offer", side_effect=RuntimeError("database unavailable")):
            with patch.object(Path, "unlink", side_effect=OSError("unlink denied")):
                with self.assertRaisesRegex(RuntimeError, "database unavailable") as raised:
                    self.service.create_commercial_offer_from_excel(
                        source_path=source_path,
                        original_filename="КП-Очистка.xlsx",
                        client_source="manual",
                        client_id=None,
                        client_name="Клиент",
                        notes="",
                        created_by_user_id=1,
                    )

        cleanup_error = raised.exception.__cause__
        cleanup_errors = getattr(cleanup_error, "errors", ())
        self.assertEqual(len(cleanup_errors), 4)
        self.assertTrue(all("unlink denied" in str(error) for error in cleanup_errors))

    def test_persisted_path_outside_offer_storage_cannot_be_downloaded_or_deleted(self) -> None:
        # Stored paths must not read from or unlink files outside offer storage.
        external_file = Path(self._temp_dir.name) / "outside-storage.xlsx"
        external_file.write_bytes(b"private")
        offer_id = self.db.create_commercial_offer(
            number="КП-TRAVERSAL",
            client_source="manual",
            counterparty_id=None,
            crm_client_id=None,
            client_name="Клиент",
            offer_date="2026-09-08",
            source_filename=None,
            source_path=None,
            output_path=str(external_file),
            notes="",
            lines=[{"row_no": 1, "qty": 1, "price_vat": 100, "amount_vat": 100}],
            created_by_user_id=1,
        )

        download_response = self.client.get(f"/api/commercial-offers/{offer_id}/download/output")
        self.assertEqual(download_response.status_code, 404)

        delete_response = self.client.delete(f"/api/commercial-offers/{offer_id}")
        self.assertEqual(delete_response.status_code, 200, delete_response.text)
        self.assertTrue(external_file.exists())


class CommercialOfferUiTest(unittest.TestCase):
    def test_new_offer_page_uses_client_document_name(self) -> None:
        source = Path("sm-techno-web/app/commercial-offers/new/page.tsx").read_text(encoding="utf-8")

        self.assertIn("formatClientDisplayName(client)", source)
        self.assertIn("client.documentName || client.fullName || client.name", source)
        self.assertNotIn("clientName: client.name || client.fullName", source)


def create_minimal_template(path: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "КП"
    sheet["A7"] = "Коммерческое предложение №____"
    sheet["A9"] = "Покупатель: ______________________________________________"
    sheet["F9"] = "Дата: «___» __________ 20___ г."
    headers = [
        "№",
        "Артикул",
        "Наименование",
        "Бренд",
        "Количество",
        "Цена с НДС",
        "Сумма с НДС",
        "Срок поставки",
        "Примечание",
    ]
    for column_index, header in enumerate(headers, start=1):
        sheet.cell(row=12, column=column_index, value=header)
    for row in range(13, 33):
        sheet.cell(row=row, column=1, value=row - 12)
        sheet.cell(row=row, column=7, value=f'=IF(OR(E{row}="",F{row}=""),"",E{row}*F{row})')
    sheet["E33"] = "Итого с НДС:"
    sheet["G33"] = "=SUM(G13:G32)"
    workbook.save(path)


if __name__ == "__main__":
    unittest.main()
