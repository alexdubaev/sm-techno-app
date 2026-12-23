from __future__ import annotations

from contextlib import closing
from io import BytesIO
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from urllib.parse import quote
from unittest.mock import patch

from fastapi.testclient import TestClient

import stock_sync_api
from stock_sync_web.database import WebDatabase
from stock_sync_web.documents import (
    DocumentLineInput,
    build_document_context,
    generate_document_docx,
)
from stock_sync_web.service import WebStockSyncService
from docx import Document
from docx.oxml.ns import qn
from docx.table import Table
from docx.text.paragraph import Paragraph


VALID_CLIENT_CARD = {
    "legal_type": "legal_entity",
    "document_name": "OOO Romashka",
    "full_name": "Obschestvo s ogranichennoy otvetstvennostyu Romashka",
    "inn": "7707083893",
    "kpp": "770701001",
    "is_buyer": True,
    "is_supplier": False,
    "is_inactive": False,
    "bank_name_or_bik": "044525225 PAO Sberbank",
    "bank_name": "PAO Sberbank",
    "bank_bik": "044525225",
    "bank_account": "40702810900000000001",
    "correspondent_account": "30101810400000000225",
    "contact_person": "Anna Petrova",
    "email": "client@example.ru",
    "phone": "+7 999 000-00-00",
    "legal_address": "Moscow, Legal st. 1",
    "actual_address": "Moscow, Actual st. 2",
    "ogrn": "1027700132195",
    "signer_position": "Director",
    "signer_name": "Ivan Ivanov",
    "signer_basis": "Charter",
    "notes": "",
}


class DocumentGenerationTest(unittest.TestCase):
    def setUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory()
        self.temp_path = Path(self._temp_dir.name)

    def tearDown(self) -> None:
        self._temp_dir.cleanup()

    def test_contract_template_uses_client_and_document_fields(self) -> None:
        template_path = self.temp_path / "contract_template.docx"
        output_path = self.temp_path / "contract_output.docx"
        create_contract_template(template_path)

        context = build_document_context(
            client=VALID_CLIENT_CARD,
            document_number="D-17",
            document_date="2026-07-14",
        )
        generate_document_docx(
            template_path=template_path,
            output_path=output_path,
            context=context,
        )

        text = read_docx_text(output_path)

        self.assertIn("Contract D-17 from 14.07.2026", text)
        self.assertIn("Client: OOO Romashka", text)
        self.assertIn("INN/KPP: 7707083893 / 770701001", text)
        self.assertIn("Signer: Director Ivan Ivanov, basis: Charter", text)

    def test_contract_template_asset_uses_sm_techno_contract_wording(self) -> None:
        template_path = Path("assets/templates/contract_template.docx")
        output_path = self.temp_path / "contract_asset_output.docx"

        context = build_document_context(
            client=VALID_CLIENT_CARD,
            document_number="D-17",
            document_date="2026-07-14",
        )
        generate_document_docx(
            template_path=template_path,
            output_path=output_path,
            context=context,
        )

        text = read_docx_text(output_path)

        self.assertIn("ДОГОВОР ПОСТАВКИ № D-17", text)
        self.assertIn('ООО "СМ ТЕХНО"', text)
        self.assertIn("OOO Romashka", text)
        self.assertIn("6.6.", text)
        self.assertIn("7. Ответственность сторон", text)
        self.assertNotIn("6.7.", text)
        self.assertNotIn("Госарбитража", text)
        self.assertIn("Director Ivan Ivanov", text)
        self.assertNotIn("Director Obschestvo", text)

    def test_client_context_builds_genitive_signer_and_short_name(self) -> None:
        context = build_document_context(
            client={
                **VALID_CLIENT_CARD,
                "document_name": "АГРОЗУМ ООО",
                "signer_position": "Генеральный директор",
                "signer_name": "Столяров Сергей Михайлович",
                "signer_basis": "Устава",
            },
            document_number="D-18",
            document_date="2026-07-14",
        )

        client = context["client"]

        self.assertEqual(client["signer_position_genitive"], "генерального директора")
        self.assertEqual(client["signer_name_genitive"], "Столярова Сергея Михайловича")
        self.assertEqual(client["signer_short_name"], "Столяров С.М.")

    def test_client_context_uses_full_name_instead_of_program_name(self) -> None:
        context = build_document_context(
            client={
                **VALID_CLIENT_CARD,
                "name": "АГРОЗУМ ООО",
                "document_name": "",
                "full_name": 'ООО "АГРОЗУМ"',
            },
            document_number="D-18",
            document_date="2026-07-14",
        )

        client = context["client"]

        self.assertEqual(client["document_name"], 'ООО "АГРОЗУМ"')
        self.assertEqual(client["full_name"], 'ООО "АГРОЗУМ"')
        self.assertNotEqual(client["document_name"], "АГРОЗУМ ООО")

    def test_contract_template_asset_uses_genitive_intro_and_short_signature(self) -> None:
        template_path = Path("assets/templates/contract_template.docx")
        output_path = self.temp_path / "contract_asset_agrozum.docx"

        context = build_document_context(
            client={
                **VALID_CLIENT_CARD,
                "document_name": "АГРОЗУМ ООО",
                "signer_position": "Генеральный директор",
                "signer_name": "Столяров Сергей Михайлович",
                "signer_basis": "Устава",
            },
            document_number="D-18",
            document_date="2026-07-14",
        )
        generate_document_docx(
            template_path=template_path,
            output_path=output_path,
            context=context,
        )

        text = read_docx_text(output_path)
        buyer_requisites = Document(output_path).tables[0].rows[1].cells[1].text

        self.assertIn("в лице генерального директора Столярова Сергея Михайловича", text)
        self.assertIn("___________________/ Столяров С.М.", text)
        self.assertNotIn("Генеральный директор Столяров Сергей Михайлович", text)
        self.assertLessEqual(max_consecutive_blank_lines(buyer_requisites), 2)

    def test_contract_template_asset_uses_full_name_in_requisites_and_signature(self) -> None:
        template_path = Path("assets/templates/contract_template.docx")
        output_path = self.temp_path / "contract_asset_document_name.docx"

        context = build_document_context(
            client={
                **VALID_CLIENT_CARD,
                "name": "АГРОЗУМ ООО",
                "document_name": "",
                "full_name": 'ООО "АГРОЗУМ"',
                "signer_position": "Генеральный директор",
                "signer_name": "Столяров Сергей Михайлович",
                "signer_basis": "Устава",
            },
            document_number="D-18",
            document_date="2026-07-14",
        )
        generate_document_docx(
            template_path=template_path,
            output_path=output_path,
            context=context,
        )

        document = Document(output_path)
        text = read_docx_text(output_path)
        buyer_requisites = document.tables[0].rows[1].cells[1].text

        self.assertIn('и ООО "АГРОЗУМ", в лице генерального директора', text)
        self.assertIn('ООО "АГРОЗУМ"', buyer_requisites)
        self.assertIn('Генеральный директор \n ООО "АГРОЗУМ"', buyer_requisites)
        self.assertNotIn("АГРОЗУМ ООО", text)

    def test_contract_template_keeps_requisites_section_together_without_empty_gaps(self) -> None:
        document = Document("assets/templates/contract_template.docx")
        blocks = list(iter_document_blocks(document))
        section_index = next(
            index
            for index, block in enumerate(blocks)
            if isinstance(block, Paragraph) and block.text.strip().startswith("13.")
        )
        section_heading = blocks[section_index]
        requisites_table = blocks[section_index + 1]

        self.assertIsInstance(section_heading, Paragraph)
        self.assertIsInstance(requisites_table, Table)
        self.assertTrue(section_heading.paragraph_format.keep_with_next)
        self.assertFalse(
            isinstance(blocks[section_index - 1], Paragraph)
            and not blocks[section_index - 1].text.strip()
        )
        self.assertFalse(
            section_index + 2 < len(blocks)
            and isinstance(blocks[section_index + 2], Paragraph)
            and not blocks[section_index + 2].text.strip()
        )
        assert isinstance(requisites_table, Table)
        self.assertTrue(all(row_has_cant_split(row) for row in requisites_table.rows))

    def test_generated_contract_polishes_requisites_section_layout(self) -> None:
        template_path = self.temp_path / "unpolished_contract_template.docx"
        output_path = self.temp_path / "polished_contract_output.docx"
        create_unpolished_requisites_template(template_path)

        context = build_document_context(
            client={
                **VALID_CLIENT_CARD,
                "document_name": "АГРОЗУМ ООО",
                "signer_position": "Генеральный директор",
                "signer_name": "Столяров Сергей Михайлович",
                "signer_basis": "Устава",
            },
            document_number="D-19",
            document_date="2026-07-14",
        )
        generate_document_docx(
            template_path=template_path,
            output_path=output_path,
            context=context,
        )

        document = Document(output_path)
        blocks = list(iter_document_blocks(document))
        section_index = next(
            index
            for index, block in enumerate(blocks)
            if isinstance(block, Paragraph) and block.text.strip().startswith("13.")
        )
        section_heading = blocks[section_index]
        requisites_table = blocks[section_index + 1]

        self.assertIsInstance(section_heading, Paragraph)
        self.assertIsInstance(requisites_table, Table)
        self.assertTrue(section_heading.paragraph_format.keep_with_next)
        self.assertFalse(
            isinstance(blocks[section_index - 1], Paragraph)
            and not blocks[section_index - 1].text.strip()
        )
        self.assertFalse(
            section_index + 2 < len(blocks)
            and isinstance(blocks[section_index + 2], Paragraph)
            and not blocks[section_index + 2].text.strip()
        )
        assert isinstance(requisites_table, Table)
        self.assertEqual(len(requisites_table.rows), 2)
        self.assertTrue(all(row_has_cant_split(row) for row in requisites_table.rows))
        self.assertLessEqual(max_consecutive_blank_lines(requisites_table.rows[1].cells[1].text), 2)

    def test_specification_template_repeats_commercial_offer_lines(self) -> None:
        template_path = self.temp_path / "specification_template.docx"
        output_path = self.temp_path / "specification_output.docx"
        create_specification_template(template_path)

        context = build_document_context(
            client=VALID_CLIENT_CARD,
            document_number="SP-4",
            document_date="2026-07-14",
            lines=[
                DocumentLineInput(row_no=1, article="CAT-001", name="Filter", qty=2, price=1250),
                DocumentLineInput(row_no=2, article="JCB-002", name="Pump", qty=1, price=5000),
            ],
        )
        generate_document_docx(
            template_path=template_path,
            output_path=output_path,
            context=context,
        )

        text = read_docx_text(output_path)

        self.assertIn("Specification SP-4", text)
        self.assertIn("OOO Romashka", text)
        self.assertIn("CAT-001", text)
        self.assertIn("Filter", text)
        self.assertIn("JCB-002", text)
        self.assertIn("Pump", text)
        self.assertIn("7 500.00", text)


class DocumentDatabaseMigrationTest(unittest.TestCase):
    def setUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory()
        self._connections = []
        original_connect = WebDatabase.connect

        def connect(database):
            connection = original_connect(database)
            self._connections.append(connection)
            return connection

        self._connect_patch = patch.object(WebDatabase, "connect", connect)
        self._connect_patch.start()

    def tearDown(self) -> None:
        # SQLite's transaction context does not close its OS file handle.
        for connection in self._connections:
            connection.close()
        self._connect_patch.stop()
        self._temp_dir.cleanup()

    def test_migration_adds_document_fields_and_documents_table(self) -> None:
        old_db_path = Path(self._temp_dir.name) / "old_stock_sync.db"
        with closing(sqlite3.connect(old_db_path)) as conn, conn:
            conn.execute(
                """
                CREATE TABLE crm_clients (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    contact_person TEXT,
                    email TEXT,
                    phone TEXT,
                    notes TEXT,
                    linked_counterparty_id INTEGER,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                INSERT INTO crm_clients(name, contact_person, email, phone, notes, created_at, updated_at)
                VALUES('Old client', 'Anna', 'old@example.ru', '+7', 'legacy', '2026-07-10T10:00:00', '2026-07-10T10:00:00')
                """
            )

        migrated = WebDatabase(db_path=old_db_path)
        row = migrated.get_crm_client(1)

        self.assertIsNotNone(row)
        assert row is not None
        self.assertEqual(row["ogrn"], "")
        self.assertEqual(row["bank_name"], "")
        self.assertEqual(row["bank_bik"], "")
        self.assertEqual(row["correspondent_account"], "")
        self.assertEqual(row["signer_position"], "")
        self.assertEqual(row["signer_name"], "")
        self.assertEqual(row["signer_basis"], "")

        with closing(migrated.connect()) as conn:
            document_columns = {
                item["name"] for item in conn.execute("PRAGMA table_info(documents)").fetchall()
            }

        self.assertIn("document_type", document_columns)
        self.assertIn("commercial_offer_id", document_columns)
        self.assertIn("missing_fields", document_columns)


class DocumentApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self._temp_dir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.temp_path = Path(self._temp_dir.name)
        self.db_path = self.temp_path / "stock_sync.db"
        self.contract_template_path = self.temp_path / "contract_template.docx"
        self.specification_template_path = self.temp_path / "specification_template.docx"
        create_contract_template(self.contract_template_path)
        create_specification_template(self.specification_template_path)

        self.db = WebDatabase(db_path=self.db_path)
        self.service = WebStockSyncService(
            db=self.db,
            document_template_paths={
                "contract": self.contract_template_path,
                "specification": self.specification_template_path,
            },
            document_storage_dir=self.temp_path / "storage" / "documents",
            commercial_offer_storage_dir=self.temp_path / "storage" / "commercial_offers",
        )
        self.original_service = stock_sync_api.SERVICE
        stock_sync_api.SERVICE = self.service
        stock_sync_api.app.dependency_overrides[stock_sync_api._get_current_user] = lambda: {
            "id": 1,
            "role": "admin",
        }
        self.client = TestClient(stock_sync_api.app)

    def tearDown(self) -> None:
        self.client.close()
        stock_sync_api.app.dependency_overrides.clear()
        stock_sync_api.SERVICE = self.original_service
        self._temp_dir.cleanup()

    def test_create_list_download_specification_from_commercial_offer(self) -> None:
        crm_client = self.db.create_crm_client_card(VALID_CLIENT_CARD)
        offer_id = self.db.create_commercial_offer(
            number="KP-99",
            client_source="local",
            counterparty_id=None,
            crm_client_id=int(crm_client["id"]),
            client_name=crm_client["document_name"],
            offer_date="2026-07-14",
            source_filename=None,
            source_path=None,
            output_path="storage/commercial_offers/test.xlsx",
            notes="",
            lines=[
                {
                    "row_no": 1,
                    "article": "CAT-001",
                    "name": "Filter",
                    "brand": "CAT",
                    "qty": 2,
                    "price_vat": 1250,
                    "amount_vat": 2500,
                    "delivery_time": "2 days",
                    "note": "",
                    "warehouse_id": None,
                    "warehouse_name": "",
                }
            ],
            created_by_user_id=1,
        )

        response = self.client.post(
            "/api/documents",
            json={
                "documentType": "specification",
                "number": "SP-99",
                "documentDate": "2026-07-14",
                "clientSource": "local",
                "clientId": int(crm_client["id"]),
                "commercialOfferId": offer_id,
                "notes": "Created from KP",
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        document_payload = response.json()["document"]
        self.assertEqual(document_payload["documentType"], "specification")
        self.assertEqual(document_payload["clientName"], "OOO Romashka")
        self.assertEqual(document_payload["commercialOfferId"], offer_id)
        self.assertEqual(document_payload["missingFields"], [])

        list_response = self.client.get("/api/documents")
        self.assertEqual(list_response.status_code, 200)
        self.assertEqual(list_response.json()["items"][0]["id"], document_payload["id"])

        download_response = self.client.get(f"/api/documents/{document_payload['id']}/download")
        self.assertEqual(download_response.status_code, 200)
        self.assertEqual(
            download_response.headers["content-type"],
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        )
        text = read_docx_text(BytesIO(download_response.content))
        self.assertIn("Specification SP-99", text)
        self.assertIn("CAT-001", text)

    def test_download_contract_uses_sm_techno_filename(self) -> None:
        crm_client = self.db.create_crm_client_card(VALID_CLIENT_CARD)

        response = self.client.post(
            "/api/documents",
            json={
                "documentType": "contract",
                "number": "D-42",
                "documentDate": "2026-07-14",
                "clientSource": "local",
                "clientId": int(crm_client["id"]),
                "commercialOfferId": None,
                "notes": "",
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        document_payload = response.json()["document"]
        download_response = self.client.get(f"/api/documents/{document_payload['id']}/download")

        self.assertEqual(download_response.status_code, 200)
        expected_filename = "Договор_ООО_СМ_ТЕХНО_OOO Romashka_D-42.docx"
        self.assertIn(
            f"filename*=UTF-8''{quote(expected_filename)}",
            download_response.headers["content-disposition"],
        )

    def test_document_rejects_an_invalid_date_before_creating_any_artifact(self) -> None:
        crm_client = self.db.create_crm_client_card(VALID_CLIENT_CARD)

        response = self.client.post(
            "/api/documents",
            json={
                "documentType": "contract",
                "number": "D-invalid-date",
                "documentDate": "not-a-date",
                "clientSource": "local",
                "clientId": int(crm_client["id"]),
            },
        )

        self.assertEqual(response.status_code, 400, response.text)
        self.assertEqual(self.db.list_documents(include_all=True), [])
        self.assertEqual(list(self.service.document_exports_dir.glob("*.docx")), [])

    def test_contract_discards_an_irrelevant_commercial_offer_id(self) -> None:
        crm_client = self.db.create_crm_client_card(VALID_CLIENT_CARD)
        offer_id = self.db.create_commercial_offer(
            number="KP-contract",
            client_source="local",
            counterparty_id=None,
            crm_client_id=int(crm_client["id"]),
            client_name=crm_client["document_name"],
            offer_date="2026-07-14",
            source_filename=None,
            source_path=None,
            output_path="storage/commercial_offers/contract.xlsx",
            notes="",
            lines=[{"row_no": 1, "article": "A", "name": "Позиция", "brand": "", "qty": 1, "price_vat": 1, "amount_vat": 1, "delivery_time": "", "note": "", "warehouse_id": None, "warehouse_name": ""}],
            created_by_user_id=1,
        )

        response = self.client.post(
            "/api/documents",
            json={"documentType": "contract", "number": "D-no-offer", "documentDate": "2026-07-14", "clientSource": "local", "clientId": int(crm_client["id"]), "commercialOfferId": offer_id},
        )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertIsNone(response.json()["document"]["commercialOfferId"])

    def test_specification_rejects_a_client_different_from_its_commercial_offer(self) -> None:
        offer_client = self.db.create_crm_client_card(VALID_CLIENT_CARD)
        different_client = self.db.create_crm_client_card(
            {**VALID_CLIENT_CARD, "document_name": "OOO Different", "inn": "7707083894"}
        )
        offer_id = self.db.create_commercial_offer(
            number="KP-client-match",
            client_source="local",
            counterparty_id=None,
            crm_client_id=int(offer_client["id"]),
            client_name=offer_client["document_name"],
            offer_date="2026-07-14",
            source_filename=None,
            source_path=None,
            output_path="storage/commercial_offers/client-match.xlsx",
            notes="",
            lines=[
                {
                    "row_no": 1,
                    "article": "CLIENT-MATCH",
                    "name": "Position",
                    "brand": "",
                    "qty": 1,
                    "price_vat": 100,
                    "amount_vat": 100,
                    "delivery_time": "",
                    "note": "",
                    "warehouse_id": None,
                    "warehouse_name": "",
                }
            ],
            created_by_user_id=1,
        )

        response = self.client.post(
            "/api/documents",
            json={
                "documentType": "specification",
                "number": "SP-client-match",
                "documentDate": "2026-07-14",
                "clientSource": "local",
                "clientId": int(different_client["id"]),
                "commercialOfferId": offer_id,
            },
        )

        self.assertEqual(response.status_code, 400, response.text)
        self.assertEqual(self.db.list_documents(include_all=True), [])
        self.assertEqual(list(self.service.document_exports_dir.iterdir()), [])

    def test_failed_docx_generation_leaves_no_document_row_or_file(self) -> None:
        crm_client = self.db.create_crm_client_card(VALID_CLIENT_CARD)

        def write_then_fail(*, output_path: Path, **_: object) -> None:
            output_path.write_bytes(b"partial document")
            raise RuntimeError("generation failed")

        with patch("stock_sync_web.documents.generate_document_docx", side_effect=write_then_fail):
            with self.assertRaisesRegex(RuntimeError, "generation failed"):
                self.service.create_document(
                    document_type="contract",
                    number="D-generation-failure",
                    document_date="2026-07-14",
                    client_source="local",
                    client_id=int(crm_client["id"]),
                    commercial_offer_id=None,
                    correspondent_account="",
                    notes="",
                    signer_position="",
                    created_by_user_id=1,
                    is_admin=True,
                )

        self.assertEqual(self.db.list_documents(include_all=True), [])
        self.assertEqual(list(self.service.document_exports_dir.iterdir()), [])

    def test_failed_document_persistence_leaves_no_document_row_or_file(self) -> None:
        crm_client = self.db.create_crm_client_card(VALID_CLIENT_CARD)

        with patch.object(self.db, "create_document", side_effect=RuntimeError("persistence failed")):
            with self.assertRaisesRegex(RuntimeError, "persistence failed"):
                self.service.create_document(
                    document_type="contract",
                    number="D-persistence-failure",
                    document_date="2026-07-14",
                    client_source="local",
                    client_id=int(crm_client["id"]),
                    commercial_offer_id=None,
                    correspondent_account="",
                    notes="",
                    signer_position="",
                    created_by_user_id=1,
                    is_admin=True,
                )

        self.assertEqual(self.db.list_documents(include_all=True), [])
        self.assertEqual(list(self.service.document_exports_dir.iterdir()), [])

    def test_failed_document_promotion_preserves_primary_error_and_reports_rollback_failure(self) -> None:
        crm_client = self.db.create_crm_client_card(VALID_CLIENT_CARD)

        with patch.object(Path, "replace", side_effect=OSError("promotion failed")):
            with patch.object(self.db, "delete_document", side_effect=OSError("row rollback failed")):
                with self.assertRaisesRegex(OSError, "promotion failed") as raised:
                    self.service.create_document(
                        document_type="contract",
                        number="D-promotion-failure",
                        document_date="2026-07-14",
                        client_source="local",
                        client_id=int(crm_client["id"]),
                        commercial_offer_id=None,
                        correspondent_account="",
                        notes="",
                        signer_position="",
                        created_by_user_id=1,
                        is_admin=True,
                    )

        self.assertIsNotNone(raised.exception.__cause__)
        self.assertIn("row rollback failed", str(raised.exception.__cause__))
        self.assertEqual(len(self.db.list_documents(include_all=True)), 1)
        self.assertEqual(list(self.service.document_exports_dir.iterdir()), [])

    def test_failed_document_final_read_rolls_back_persisted_row_and_file(self) -> None:
        crm_client = self.db.create_crm_client_card(VALID_CLIENT_CARD)

        with patch.object(self.db, "get_document", side_effect=RuntimeError("final read failed")):
            with self.assertRaisesRegex(RuntimeError, "final read failed"):
                self.service.create_document(
                    document_type="contract",
                    number="D-final-read-failure",
                    document_date="2026-07-14",
                    client_source="local",
                    client_id=int(crm_client["id"]),
                    commercial_offer_id=None,
                    correspondent_account="",
                    notes="",
                    signer_position="",
                    created_by_user_id=1,
                    is_admin=True,
                )

        self.assertEqual(self.db.list_documents(include_all=True), [])
        self.assertEqual(list(self.service.document_exports_dir.iterdir()), [])

    def test_document_cleanup_failure_is_attached_to_the_primary_failure(self) -> None:
        crm_client = self.db.create_crm_client_card(VALID_CLIENT_CARD)

        def write_then_fail(*, output_path: Path, **_: object) -> None:
            output_path.write_bytes(b"partial document")
            raise RuntimeError("generation failed")

        with patch("stock_sync_web.documents.generate_document_docx", side_effect=write_then_fail):
            with patch.object(Path, "unlink", side_effect=OSError("file cleanup failed")):
                with self.assertRaisesRegex(RuntimeError, "generation failed") as raised:
                    self.service.create_document(
                        document_type="contract",
                        number="D-cleanup-failure",
                        document_date="2026-07-14",
                        client_source="local",
                        client_id=int(crm_client["id"]),
                        commercial_offer_id=None,
                        correspondent_account="",
                        notes="",
                        signer_position="",
                        created_by_user_id=1,
                        is_admin=True,
                    )

        self.assertIsNotNone(raised.exception.__cause__)
        self.assertIn("file cleanup failed", str(raised.exception.__cause__))

    def test_document_paths_outside_storage_cannot_be_resolved_or_deleted(self) -> None:
        outside_path = self.temp_path / "outside.docx"
        outside_path.write_bytes(b"outside document")
        document_id = self.db.create_document(
            document_type="contract",
            number="D-traversal",
            client_source="local",
            counterparty_id=None,
            crm_client_id=None,
            commercial_offer_id=None,
            client_name="Outside",
            document_date="2026-07-14",
            output_path=str(outside_path),
            notes="",
            missing_fields="[]",
            created_by_user_id=1,
        )

        with self.assertRaisesRegex(ValueError, "вне хранилища"):
            self.service.resolve_document_file_for_user(document_id=document_id, user_id=1, is_admin=True)
        with self.assertRaisesRegex(ValueError, "вне хранилища"):
            self.service.delete_document_for_user(document_id=document_id, user_id=1, is_admin=True)

        self.assertEqual(outside_path.read_bytes(), b"outside document")
        self.assertEqual(self.db.get_document(document_id)["id"], document_id)

    def test_document_with_missing_requisites_persists_missing_fields(self) -> None:
        crm_client = self.db.create_crm_client_card(
            {"document_name": "OOO Incomplete", "full_name": "OOO Incomplete", "is_buyer": True}
        )

        response = self.client.post(
            "/api/documents",
            json={
                "documentType": "contract",
                "number": "D-incomplete",
                "documentDate": "2026-07-14",
                "clientSource": "local",
                "clientId": int(crm_client["id"]),
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        document_id = int(response.json()["document"]["id"])
        stored_document = self.db.get_document(document_id)
        self.assertEqual(
            sorted(json.loads(stored_document["missing_fields"])),
            ["bank_account", "correspondent_account", "inn", "kpp", "legal_address", "ogrn", "signer_basis", "signer_name", "signer_position"],
        )

    def test_delete_document_removes_it_from_journal_and_downloads(self) -> None:
        crm_client = self.db.create_crm_client_card(VALID_CLIENT_CARD)

        response = self.client.post(
            "/api/documents",
            json={
                "documentType": "contract",
                "number": "D-44",
                "documentDate": "2026-07-14",
                "clientSource": "local",
                "clientId": int(crm_client["id"]),
                "commercialOfferId": None,
                "notes": "",
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        document_payload = response.json()["document"]
        document_id = int(document_payload["id"])
        stored_document = self.db.get_document(document_id)
        stored_path = self.service._resolve_stored_path(str(stored_document["output_path"]))
        self.assertTrue(stored_path.exists())

        delete_response = self.client.delete(f"/api/documents/{document_id}")

        self.assertEqual(delete_response.status_code, 200, delete_response.text)
        self.assertEqual(delete_response.json(), {"ok": True})
        self.assertFalse(stored_path.exists())

        list_response = self.client.get("/api/documents")
        self.assertEqual(list_response.status_code, 200)
        self.assertEqual(list_response.json()["items"], [])

        download_response = self.client.get(f"/api/documents/{document_id}/download")
        self.assertEqual(download_response.status_code, 404)

    def test_contract_uses_signer_position_selected_in_generator(self) -> None:
        crm_client = self.db.create_crm_client_card(
            {
                **VALID_CLIENT_CARD,
                "signer_position": "",
                "signer_name": "Ivan Ivanov",
                "signer_basis": "Charter",
            }
        )

        response = self.client.post(
            "/api/documents",
            json={
                "documentType": "contract",
                "number": "D-43",
                "documentDate": "2026-07-14",
                "clientSource": "local",
                "clientId": int(crm_client["id"]),
                "commercialOfferId": None,
                "signerPosition": "Генеральный директор",
                "notes": "",
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        document_payload = response.json()["document"]
        self.assertNotIn("signer_position", document_payload["missingFields"])

        download_response = self.client.get(f"/api/documents/{document_payload['id']}/download")
        self.assertEqual(download_response.status_code, 200)
        text = read_docx_text(BytesIO(download_response.content))
        self.assertIn("Генеральный директор Ivan Ivanov", text)

    def test_contract_uses_correspondent_account_entered_in_generator(self) -> None:
        crm_client = self.db.create_crm_client_card(
            {
                **VALID_CLIENT_CARD,
                "correspondent_account": "",
            }
        )

        response = self.client.post(
            "/api/documents",
            json={
                "documentType": "contract",
                "number": "D-45",
                "documentDate": "2026-07-14",
                "clientSource": "local",
                "clientId": int(crm_client["id"]),
                "commercialOfferId": None,
                "correspondentAccount": "30101810500000000207",
                "notes": "",
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        document_payload = response.json()["document"]
        self.assertNotIn("correspondent_account", document_payload["missingFields"])

        download_response = self.client.get(f"/api/documents/{document_payload['id']}/download")
        self.assertEqual(download_response.status_code, 200)
        text = read_docx_text(BytesIO(download_response.content))
        self.assertIn("30101810500000000207", text)

    def test_contract_from_onec_counterparty_uses_full_name_for_buyer_everywhere(self) -> None:
        self.service.document_template_paths["contract"] = Path("assets/templates/contract_template.docx")
        self.db.upsert_counterparties(
            [
                {
                    "onec_key": "onec-agrozum",
                    "name": "АГРОЗУМ ООО",
                    "full_name": 'ООО "АГРОЗУМ"',
                    "inn": "9713019723",
                    "kpp": "771301001",
                }
            ]
        )
        counterparty = self.db.get_counterparty_by_onec_key("onec-agrozum")
        assert counterparty is not None

        response = self.client.post(
            "/api/documents",
            json={
                "documentType": "contract",
                "number": "D-44",
                "documentDate": "2026-07-14",
                "clientSource": "onec",
                "clientId": int(counterparty["id"]),
                "commercialOfferId": None,
                "signerPosition": "Генеральный директор",
                "notes": "",
            },
        )

        self.assertEqual(response.status_code, 200, response.text)
        document_payload = response.json()["document"]
        self.assertEqual(document_payload["clientName"], 'ООО "АГРОЗУМ"')

        download_response = self.client.get(f"/api/documents/{document_payload['id']}/download")
        self.assertEqual(download_response.status_code, 200)
        document = Document(BytesIO(download_response.content))
        text = read_docx_text(BytesIO(download_response.content))
        buyer_requisites = document.tables[0].rows[1].cells[1].text

        self.assertIn('и ООО "АГРОЗУМ", в лице генерального директора', text)
        self.assertIn('ООО "АГРОЗУМ"', buyer_requisites)
        self.assertIn('Генеральный директор \n ООО "АГРОЗУМ"', buyer_requisites)
        self.assertNotIn("АГРОЗУМ ООО", text)


def create_contract_template(path: Path) -> None:
    document = Document()
    document.add_paragraph("Contract {{ document.number }} from {{ document.date }}")
    document.add_paragraph("Client: {{ client.document_name }}")
    document.add_paragraph("INN/KPP: {{ client.inn }} / {{ client.kpp }}")
    document.add_paragraph("OGRN: {{ client.ogrn }}")
    document.add_paragraph("Correspondent: {{ client.correspondent_account }}")
    document.add_paragraph("Signer: {{ client.signer_position }} {{ client.signer_name }}, basis: {{ client.signer_basis }}")
    document.save(path)


def create_specification_template(path: Path) -> None:
    document = Document()
    document.add_paragraph("Specification {{ document.number }}")
    document.add_paragraph("Client: {{ client.document_name }}")
    table = document.add_table(rows=4, cols=6)
    for index, title in enumerate(["No", "Article", "Name", "Qty", "Price", "Amount"]):
        table.rows[0].cells[index].text = title
    table.rows[1].cells[0].text = "{%tr for line in spec.lines %}"
    table.rows[2].cells[0].text = "{{ line.row_no }}"
    table.rows[2].cells[1].text = "{{ line.article }}"
    table.rows[2].cells[2].text = "{{ line.name }}"
    table.rows[2].cells[3].text = "{{ line.qty }}"
    table.rows[2].cells[4].text = "{{ line.price }}"
    table.rows[2].cells[5].text = "{{ line.amount }}"
    table.rows[3].cells[0].text = "{%tr endfor %}"
    document.add_paragraph("Total: {{ spec.total_amount }}")
    document.save(path)


def create_unpolished_requisites_template(path: Path) -> None:
    document = Document()
    document.add_paragraph("12.9. Previous section.")
    document.add_paragraph("")
    document.add_paragraph("13. Юридические адреса и реквизиты сторон")
    document.add_paragraph("")
    table = document.add_table(rows=3, cols=2)
    table.rows[0].cells[0].text = "Поставщик:"
    table.rows[0].cells[1].text = "Покупатель:"
    table.rows[1].cells[0].text = "ООО « СМ ТЕХНО »\n___________________/ Дыбаев А.А."
    table.rows[1].cells[1].text = "{{ client.document_name }}\n___________________/ {{ client.signer_short_name }}"
    table.rows[2].cells[0].text = ""
    table.rows[2].cells[1].text = ""
    document.add_paragraph("")
    document.save(path)


def read_docx_text(source: Path | BytesIO) -> str:
    document = Document(source)
    chunks: list[str] = []
    for paragraph in document.paragraphs:
        chunks.append(paragraph.text)
    for table in document.tables:
        for row in table.rows:
            chunks.extend(cell.text for cell in row.cells)
    return "\n".join(chunks)


def iter_document_blocks(document: Document):
    for child in document.element.body.iterchildren():
        if child.tag == qn("w:p"):
            yield Paragraph(child, document)
        elif child.tag == qn("w:tbl"):
            yield Table(child, document)


def row_has_cant_split(row) -> bool:
    tr_pr = row._tr.trPr
    return tr_pr is not None and tr_pr.find(qn("w:cantSplit")) is not None


def max_consecutive_blank_lines(value: str) -> int:
    longest = 0
    current = 0
    for line in value.splitlines():
        if line.strip():
            current = 0
            continue
        current += 1
        longest = max(longest, current)
    return longest


if __name__ == "__main__":
    unittest.main()
