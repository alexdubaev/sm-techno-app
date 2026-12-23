import json
from zipfile import ZipFile

from docx import Document
from openpyxl import Workbook, load_workbook

from stock_sync_web.database import WebDatabase
from stock_sync_web.service import WebStockSyncService


SELLER = {"document_name": "ООО «Тестовый поставщик»", "inn": "7712345678", "bank_name": "Банк проверки"}


def test_company_catalog_offer_uses_reviewed_seller_and_no_stock(tmp_path):
    service = WebStockSyncService(
        db=WebDatabase(tmp_path / "catalog.db"),
        commercial_offer_storage_dir=tmp_path / "offers",
        document_storage_dir=tmp_path / "documents",
        onec_enabled=False,
    )
    service.db.save_settings({"local_seller_requisites": json.dumps(SELLER)})
    actor_id = service.db.create_user(username="admin", password="isolated-password", role="admin")
    result = service.create_commercial_offer_from_draft(
        client_source="manual", client_id=None, client_name="Тестовый покупатель", notes="",
        lines=[{"article": "00001", "name": "Позиция", "qty": 2, "priceVat": 138.5}],
        created_by_user_id=actor_id,
    )
    path, _ = service.resolve_commercial_offer_file_for_user(
        offer_id=result["offer"]["id"], user_id=actor_id, is_admin=True, kind="output",
    )
    workbook = load_workbook(path)
    try:
        assert workbook["КП"]["E1"].value == SELLER["document_name"]
        assert workbook["КП"]["F13"].value == 138.5
    finally:
        workbook.close()
    with ZipFile(path) as archive:
        assert not any(name.startswith("xl/media/") for name in archive.namelist())
        assert all(b"7804702073" not in archive.read(name) for name in archive.namelist())


def test_company_catalog_import_previews_repeated_sku_without_warehouse(tmp_path):
    service = WebStockSyncService(
        db=WebDatabase(tmp_path / "catalog.db"),
        commercial_offer_storage_dir=tmp_path / "offers",
        document_storage_dir=tmp_path / "documents",
        onec_enabled=False,
    )
    price_file = tmp_path / "price.xlsx"
    workbook = Workbook()
    workbook.active.append(["Артикул", "Наименование", "Цена"])
    workbook.active.append(["00001", "Позиция", 100])
    workbook.save(price_file)

    preview = service.preview_stock_excel(price_file)
    assert (preview["created"], preview["updated"], preview["warnings"]) == (1, 0, [])
    service.commit_stock_excel(price_file, preview["planHash"])
    item, = service.db.lookup_stock_articles(["00001"])["00001"]
    assert item["catalog_price"] == 100
    assert item["warehouse_id"] is None
    repeated = service.preview_stock_excel(price_file)
    assert (repeated["created"], repeated["updated"]) == (0, 1)
    assert repeated["warnings"]



def test_company_contract_uses_seller_in_document_and_download_filename(tmp_path):
    service = WebStockSyncService(
        db=WebDatabase(tmp_path / "catalog.db"),
        commercial_offer_storage_dir=tmp_path / "offers",
        document_storage_dir=tmp_path / "documents",
        onec_enabled=False,
    )
    service.db.save_settings({"local_seller_requisites": json.dumps(SELLER)})
    actor_id = service.db.create_user(username="admin", password="isolated-password", role="admin")
    client = service.db.create_crm_client_card({
        "document_name": "ООО Тестовый покупатель",
        "full_name": "Покупатель",
        "inn": "7707083893",
    })
    document = service.create_document(
        document_type="contract", number="Д-7", document_date="2026-12-02",
        client_source="local", client_id=client["id"], commercial_offer_id=None,
        correspondent_account="", notes="", signer_position="", created_by_user_id=actor_id, is_admin=True,
    )
    path, filename = service.resolve_document_file_for_user(
        document_id=document["id"], user_id=actor_id, is_admin=True,
    )
    assert "Тестовый_поставщик" in filename
    opened = Document(path)
    text = "\n".join([
        *(paragraph.text for paragraph in opened.paragraphs),
        *(cell.text for table in opened.tables for row in table.rows for cell in row.cells),
    ])
    assert text.count(SELLER["document_name"]) == 2
    assert "6.6." in text
    assert "7. Ответственность сторон" in text
    assert "6.7." not in text
    assert "Госарбитража" not in text
    assert SELLER["inn"] in text
    assert SELLER["bank_name"] in text
    with ZipFile(path) as archive:
        assert all(b"7804702073" not in archive.read(name) for name in archive.namelist())
