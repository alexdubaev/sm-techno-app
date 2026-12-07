from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

import uvicorn


ADMIN_PASSWORD = "admin-e2e-password"
OPERATOR_PASSWORD = "operator-e2e-password"
SUPPLIER_PASSWORD = "supplier-e2e-password"
SIRNICE_SUPPLIER_PASSWORD = "supplier-sirnice-e2e-password"
OBSERVER_PASSWORD = "observer-e2e-password"


def seed_request_quotes(stock_sync_api, admin, operator, tenant) -> None:
    """Synthetic price, stock and clients for the request -> picks -> quote routes (both companies)."""
    from stock_sync_web.crm_allocation import CrmAllocationRepository

    def rows(prefix: str, warehouse: str, quantity: float) -> list[dict]:
        return [
            {"sku": f"{prefix}-100", "name": f"{prefix} позиция с ценой", "price": 1250.0,
             "quantity": quantity, "warehouse_name": warehouse, "category_name": "E2E"},
            {"sku": f"{prefix}-200", "name": f"{prefix} позиция без цены", "price": 0.0,
             "quantity": quantity, "warehouse_name": warehouse, "category_name": "E2E"},
        ]

    # СМ ТЕХНО: склад, остатки и цены склада; один товар без цены.
    stock_sync_api.SERVICE.db.import_stock_rows(rows("CMT", "Склад E2E", 10.0))
    stock_sync_api.SERVICE.db.create_crm_client_card(
        {"document_name": "Клиент СМ ТЕХНО E2E", "is_buyer": True}, owner_user_id=operator["id"],
    )
    # SIRNICE: каталог без складов, цена только в каталоге; один товар без цены. Клиент выдан operator.
    tenant.db.import_stock_rows(rows("SRN", "", 0.0), catalog_only=True)
    client = tenant.db.create_crm_client_card({"document_name": "Тест-клиент SIRNICE E2E", "is_buyer": True})
    CrmAllocationRepository(tenant.db).change(admin["id"], client["id"], operator["id"], None)


def install_offer_stock_fixture(stock_sync_api) -> None:
    """E2E-only: create or change one synthetic stock item so a spec can move the price or close the warehouse.

    The route exists only in this isolated launcher (never in the application). It is admin-only and works
    on the company of the request. Returns the item and warehouse ids to put into an offer line.
    """
    from fastapi import Depends, HTTPException

    @stock_sync_api.app.post("/api/e2e/offer-stock")
    def offer_stock(payload: dict, context=Depends(stock_sync_api._get_company_context)):
        if str(context.actor.get("role")) != "admin":
            raise HTTPException(status_code=403, detail="Только администратор.")
        db = context.service.db
        sku = str(payload["sku"])
        warehouse = str(payload.get("warehouse") or "")
        db.import_stock_rows(
            [{"sku": sku, "name": str(payload.get("name") or sku), "price": float(payload["price"]),
              "quantity": float(payload.get("quantity") or 0), "warehouse_name": warehouse, "category_name": "E2E"}],
            catalog_only=bool(payload.get("catalogOnly")),
        )
        with db.transaction() as conn:
            item = conn.execute("SELECT id FROM items WHERE sku = ?", (sku,)).fetchone()
            row = conn.execute("SELECT id FROM warehouses WHERE name = ?", (warehouse,)).fetchone() if warehouse else None
            if row is not None:
                conn.execute("UPDATE warehouses SET is_active = ? WHERE id = ?", (1 if payload.get("active", True) else 0, row["id"]))
        return {"itemId": item["id"] if item else None, "warehouseId": row["id"] if row else None}


def main() -> None:
    repository_dir = Path(__file__).resolve().parents[2]
    sys.path.insert(0, str(repository_dir))
    from tests.support.isolated_environment import create_test_environment

    host = "127.0.0.1"
    port = int(os.environ.get("SM_TECHNO_E2E_BACKEND_PORT", "18000"))

    with tempfile.TemporaryDirectory(prefix="sm-techno-auth-e2e-") as data_dir:
        environment = create_test_environment(os.environ, Path(data_dir))
        os.environ.clear()
        os.environ.update(environment)
        os.environ["SM_TECHNO_INITIAL_ADMIN_PASSWORD"] = ADMIN_PASSWORD

        import stock_sync_api

        if stock_sync_api.SERVICE.db.get_user_by_username("operator") is None:
            stock_sync_api.SERVICE.db.create_user(
                username="operator",
                password=OPERATOR_PASSWORD,
                role="user",
                full_name="E2E Operator",
            )

        from tests.support.client_documents_e2e import install_document_browser_fixture
        install_document_browser_fixture(stock_sync_api)
        from tests.support.bank_e2e import install_bank_browser_fixture
        install_bank_browser_fixture(stock_sync_api)

        # Seed an isolated second company without changing the administrator's
        # normal permissions for the browser scenarios.
        admin = stock_sync_api.SERVICE.db.get_user_by_username("admin")
        os.environ["SM_TECHNO_OWNER_USER_ID"] = str(admin["id"])
        try:
            company = stock_sync_api.SERVICE.company_registry.create_company(
                admin, name="SIRNICE", operation_key="observer-e2e-company",
                organization={"document_name": "ООО СИРНАЙС E2E", "inn": "7700000001"},
            )
            supplier = stock_sync_api.SERVICE.create_user(
                username="supplier", password=SUPPLIER_PASSWORD, role="supplier", full_name="E2E Supplier",
            )
            stock_sync_api.SERVICE.company_registry.set_membership(
                admin, stock_sync_api.LEGACY_COMPANY_ID, supplier, "supplier",
            )
            sirnice_supplier = stock_sync_api.SERVICE.create_user(
                username="supplier-sirnice", password=SIRNICE_SUPPLIER_PASSWORD, role="supplier",
                full_name="E2E Supplier SIRNICE",
            )
            stock_sync_api.SERVICE.company_registry.set_membership(admin, company["id"], sirnice_supplier, "supplier")
            observer = stock_sync_api.SERVICE.create_user(
                username="observer", password=OBSERVER_PASSWORD, role="observer", full_name="E2E Observer",
            )
            operator = stock_sync_api.SERVICE.db.get_user_by_username("operator")
            for company_id in (stock_sync_api.LEGACY_COMPANY_ID, company["id"]):
                stock_sync_api.SERVICE.company_registry.set_membership(admin, company_id, observer, "observer")
            stock_sync_api.SERVICE.company_registry.set_membership(admin, company["id"], operator["id"], "manager")
        finally:
            os.environ.pop("SM_TECHNO_OWNER_USER_ID")
        tenant = stock_sync_api.SERVICE.company_registry.resolve(admin, company["id"]).service
        tenant.db.create_crm_client_card({
            "document_name": "Клиент SIRNICE для просмотра",
            "is_buyer": True,
        })

        seed_request_quotes(stock_sync_api, admin, operator, tenant)
        install_offer_stock_fixture(stock_sync_api)
        from tests.support.crm_export_e2e import install_crm_export_fixture
        install_crm_export_fixture(stock_sync_api)

        uvicorn.run(stock_sync_api.app, host=host, port=port, log_level="warning")


if __name__ == "__main__":
    main()
