from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

import uvicorn


ADMIN_PASSWORD = "admin-e2e-password"
OPERATOR_PASSWORD = "operator-e2e-password"
SUPPLIER_PASSWORD = "supplier-e2e-password"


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
            )
            supplier = stock_sync_api.SERVICE.create_user(
                username="supplier", password=SUPPLIER_PASSWORD, role="supplier", full_name="E2E Supplier",
            )
            stock_sync_api.SERVICE.company_registry.set_membership(
                admin, stock_sync_api.LEGACY_COMPANY_ID, supplier, "supplier",
            )
        finally:
            os.environ.pop("SM_TECHNO_OWNER_USER_ID")
        tenant = stock_sync_api.SERVICE.company_registry.resolve(admin, company["id"]).service
        tenant.db.create_crm_client_card({
            "document_name": "Клиент SIRNICE для просмотра",
            "is_buyer": True,
        })

        uvicorn.run(stock_sync_api.app, host=host, port=port, log_level="warning")


if __name__ == "__main__":
    main()
