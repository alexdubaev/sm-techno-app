from __future__ import annotations

import asyncio
import json
import logging
import math
import mimetypes
import os
import re
import sqlite3
import tempfile
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, AsyncIterator
from urllib.parse import quote, urlsplit

from fastapi import BackgroundTasks, Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.concurrency import run_in_threadpool

from stock_sync_desktop.onec_api import (
    OneCClientError,
    OneCNetworkError,
    OneCTimeoutError,
    OneCTransportError,
    OneCTransientError,
    OneCUnknownWriteOutcomeError,
)
from stock_sync_web.service import CRM_LOCAL_ONLY_POLICY_MESSAGE, ONEC_DISABLED_MESSAGE, WebStockSyncService, create_default_service
from stock_sync_web.company_context import (
    COMPANY_ACCESS_DENIED,
    LEGACY_COMPANY_ID,
    CompanyAccessDenied,
    CompanyContext,
    CompanyRegistry,
)
from stock_sync_web.observer_access import (
    OBSERVER_READ_ROUTES,
    can_view_admin_data,
    is_observer_read,
    observer_read_scope,
)
from stock_sync_web.settings import DEFAULT_SETTINGS
from stock_sync_web.crm_export import build_crm_export_xlsx
from stock_sync_web.company_api import create_company_router
from stock_sync_web.incoming_mail_api import create_incoming_mail_router, run_incoming_mail_poller
from stock_sync_web.incoming_mail_triage import enrich_for_company
from stock_sync_web.incoming_mail_store import IncomingMailStore
from stock_sync_web.incoming_mail_worker import IncomingMailWorker
from stock_sync_web.mail_api import MailRoute, create_mail_router
from stock_sync_web.mail_bridge import MailBridge
from stock_sync_web.request_board import RequestBoard, create_request_board_router
from stock_sync_web.request_lines import create_request_lines_router
from stock_sync_web.request_supply import create_request_supply_router
from stock_sync_web.request_notifications import (
    create_request_telegram_router,
    load_config as load_request_telegram_config,
    queue_notification as queue_request_telegram_notification,
    run_request_telegram_worker,
)
from stock_sync_web.crm_import import ImportValidationError
from stock_sync_web.crm_allocation import AllocationConflict, CrmAllocationRepository
from stock_sync_web.crm_phone_statuses import list_phone_statuses, set_phone_status
from stock_sync_web.crm_pipeline import ActivityKind
from stock_sync_web.request_deals import create_request_deals_router
from stock_sync_web.request_offers import RequestOfferLink, create_request_offers_router
from stock_sync_web.offer_actions import OfferActions, default_offer_state
from stock_sync_web.action_queue import ACTION_BUCKETS, ActionQueue
from stock_sync_web.offer_acceptance import OfferAcceptance
from stock_sync_web.crm_home_summary import CrmHomeSummary
from stock_sync_web.offer_funnel import OfferFunnel
from stock_sync_web.database import CommercialOfferDeleteBlocked
from stock_sync_web.crm_repository import CrmRepository
from stock_sync_web.manager_api import create_manager_router
from stock_sync_web.bank_api import BankUploadLimitMiddleware, create_bank_router
from stock_sync_web.admin_dashboard import create_admin_dashboard_router
from stock_sync_web.stock_valuation import create_stock_valuation_router
from stock_sync_web.shortcut_routes import create_shortcut_router
from stock_sync_web.document_workflows import create_document_workflows_router


APP_TITLE = "SM Techno Stock Sync API"
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
CRM_SYNC_WORKER_POLL_SECONDS = 1.0
CRM_COUNTERPARTY_POLL_SECONDS = 5 * 60
LOGGER = logging.getLogger(__name__)


@dataclass
class DraftLine:
    item_id: int
    quantity: float
    price: float
    amount: float
    warehouse_id: int | None = None


SERVICE = create_default_service()
SERVICE.bootstrap()
_selected_context: ContextVar[CompanyContext | None] = ContextVar("selected_company_context", default=None)


@asynccontextmanager
async def _app_lifespan(_: FastAPI):
    """Run optional background services without affecting readiness."""
    stop_event = asyncio.Event()
    task: asyncio.Task[None] | None = None
    raw_user_id = os.environ.get("SM_TECHNO_CRM_SYNC_USER_ID", "").strip()
    if raw_user_id:
        try:
            user_id = int(raw_user_id)
        except ValueError:
            LOGGER.error("SM_TECHNO_CRM_SYNC_USER_ID must be an integer")
        else:
            service = SERVICE

            def sync_for_legacy_member() -> None:
                try:
                    context = service.company_registry.resolve({"id": user_id}, LEGACY_COMPANY_ID)
                except CompanyAccessDenied:
                    return
                if context.actor["role"] != "observer":
                    service.sync_recent_counterparties_for_user(user_id)

            async def poll_counterparties() -> None:
                while not stop_event.is_set():
                    try:
                        await asyncio.to_thread(sync_for_legacy_member)
                    except Exception:
                        LOGGER.exception("Background counterparty sync failed")
                    try:
                        await asyncio.wait_for(stop_event.wait(), timeout=CRM_COUNTERPARTY_POLL_SECONDS)
                    except TimeoutError:
                        pass
            task = asyncio.create_task(poll_counterparties())
    telegram_config = load_request_telegram_config()
    telegram_task = asyncio.create_task(
        run_request_telegram_worker(lambda: SERVICE.company_registry, stop_event, telegram_config)
    ) if telegram_config else None
    incoming_mail_task = asyncio.create_task(
        run_incoming_mail_poller(INCOMING_MAIL_WORKER, stop_event)
    )
    try:
        with MAIL_BRIDGE.listener():
            yield
    finally:
        stop_event.set()
        if task is not None:
            await task
        if telegram_task is not None:
            await telegram_task
        await incoming_mail_task

ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.environ.get("SM_TECHNO_ALLOWED_ORIGINS", "http://127.0.0.1:3000,http://localhost:3000,http://127.0.0.1:3001,http://localhost:3001,https://sm-techno-stock.alexdubaev.chatgpt.site").split(",")
    if origin.strip()
]

app = FastAPI(title=APP_TITLE, version="0.1.0", lifespan=_app_lifespan)


def _error_code(status_code: int) -> str:
    return {
        400: "bad_request", 401: "unauthorized", 403: "forbidden", 404: "not_found",
        409: "conflict", 413: "payload_too_large", 422: "validation_error",
        502: "upstream_error", 503: "service_unavailable", 504: "upstream_timeout",
    }.get(status_code, "internal_error")


@app.exception_handler(HTTPException)
async def http_error_contract(_: Any, error: HTTPException) -> JSONResponse:
    return JSONResponse(status_code=error.status_code, headers=error.headers,
                        content={"detail": error.detail, "code": _error_code(error.status_code)})


@app.exception_handler(RequestValidationError)
async def validation_error_contract(_: Any, error: RequestValidationError) -> JSONResponse:
    return JSONResponse(status_code=422, content={"detail": error.errors(), "code": "validation_error"})

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _build_client_price_filename() -> str:
    return f'cmteh_stock_{datetime.now().strftime("%d.%m.%Y")}.xlsx'


def _build_catalog_row_key(item_id: int, row_warehouse_id: int | None) -> str:
    return f"{item_id}:{row_warehouse_id if row_warehouse_id is not None else 'no-warehouse'}"


def _serialize_item(row: dict[str, Any]) -> dict[str, Any]:
    quantity = float(row.get("quantity") or 0)
    price = float(row.get("price") or 0)
    warehouses_raw = row.get("warehouses") or []
    raw_row_warehouse_id = row.get("row_warehouse_id")
    row_warehouse_id = int(raw_row_warehouse_id) if raw_row_warehouse_id is not None else None
    return {
        "id": int(row["id"]),
        "sku": row.get("sku") or "",
        "name": row.get("name") or "",
        "printName": row.get("print_name") or "",
        "categoryName": row.get("category_name") or "",
        "groupName": row.get("group_name") or "",
        "createdAt": row.get("created_at") or "",
        "quantity": quantity,
        "price": price,
        "onecKey": row.get("onec_key") or "",
        "unitKey": row.get("unit_key") or "",
        "unitName": row.get("unit_name") or "",
        "hasStock": quantity > 0,
        "isLinkedToOneC": bool((row.get("onec_key") or "").strip()),
        "warehouseCount": int(row.get("warehouse_count") or 0),
        "topWarehouseName": row.get("top_warehouse_name") or "",
        "warehouseSummary": row.get("warehouse_summary") or "",
        "catalogRowKey": _build_catalog_row_key(int(row["id"]), row_warehouse_id),
        "rowWarehouseId": row_warehouse_id,
        "rowWarehouseName": row.get("row_warehouse_name") or "",
        "rowQuantity": float(row.get("row_quantity") or 0),
        "rowRack": row.get("row_rack") or "",
        "rowCell": row.get("row_cell") or "",
        "rowLocationLabel": row.get("row_location_label") or "",
        "warehouses": [_serialize_warehouse_balance(item) for item in warehouses_raw if isinstance(item, dict)],
    }


def _parse_local_item_payload(payload: dict[str, Any], *, allow_price_warehouse: bool = False) -> dict[str, Any]:
    name = str(payload.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Укажите наименование товара.")

    try:
        price = float(payload.get("price", 0) or 0)
        quantity = float(payload.get("quantity", 0) or 0) if "quantity" in payload else None
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Цена и остаток должны быть числами.")

    if not math.isfinite(price) or price < 0:
        raise HTTPException(status_code=400, detail="Цена не может быть отрицательной.")
    if quantity is not None and (not math.isfinite(quantity) or quantity < 0):
        raise HTTPException(status_code=400, detail="Остаток не может быть отрицательным.")

    price_warehouse_id = payload.get("priceWarehouseId")
    if price_warehouse_id is not None:
        if not allow_price_warehouse or type(price_warehouse_id) is not int or price_warehouse_id <= 0:
            raise HTTPException(status_code=400, detail="Укажите корректный склад для сохранения цены.")
        if "warehouses" in payload or "quantity" in payload:
            raise HTTPException(status_code=400, detail="Изменение цены склада не должно заменять остатки товара.")

    warehouses_raw = payload.get("warehouses")
    warehouses: list[dict[str, Any]] | None = None
    if isinstance(warehouses_raw, list):
        warehouses = []
        for raw_item in warehouses_raw:
            if not isinstance(raw_item, dict):
                continue
            warehouse_name = str(
                raw_item.get("warehouseName") or raw_item.get("warehouse_name") or ""
            ).strip()
            raw_warehouse_id = raw_item.get("warehouseId", raw_item.get("warehouse_id"))
            warehouse_id: int | None = None
            if raw_warehouse_id not in (None, "", 0, "0"):
                try:
                    warehouse_id = int(raw_warehouse_id)
                except (TypeError, ValueError):
                    raise HTTPException(status_code=400, detail="Некорректный склад в остатках товара.")
            try:
                warehouse_quantity = float(raw_item.get("quantity", 0) or 0)
            except (TypeError, ValueError):
                raise HTTPException(status_code=400, detail="Остаток по складу должен быть числом.")
            if not math.isfinite(warehouse_quantity) or warehouse_quantity < 0:
                raise HTTPException(status_code=400, detail="Остаток по складу не может быть отрицательным.")
            warehouse_row = {
                    "warehouse_id": warehouse_id,
                    "warehouse_name": warehouse_name,
                    "quantity": warehouse_quantity,
                    "rack": str(raw_item.get("rack") or raw_item.get("rowRack") or "").strip(),
                    "cell": str(raw_item.get("cell") or raw_item.get("rowCell") or "").strip(),
                }
            if "price" in raw_item:
                try:
                    warehouse_price = float(raw_item["price"])
                except (TypeError, ValueError):
                    raise HTTPException(status_code=400, detail="Цена по складу должна быть числом.") from None
                if not math.isfinite(warehouse_price) or warehouse_price < 0:
                    raise HTTPException(status_code=400, detail="Цена по складу должна быть конечной и неотрицательной.")
                warehouse_row["price"] = warehouse_price
            warehouses.append(warehouse_row)

    values = {
        "sku": str(payload.get("sku") or "").strip(),
        "name": name,
        "print_name": str(payload.get("printName") or payload.get("print_name") or "").strip() or name,
        "category_name": str(payload.get("categoryName") or payload.get("category_name") or "").strip(),
        "group_name": str(payload.get("groupName") or payload.get("group_name") or "").strip(),
        "price": price,
        "quantity": quantity,
        "warehouses": warehouses,
    }
    if allow_price_warehouse:
        values["price_warehouse_id"] = price_warehouse_id
    return values


def _serialize_warehouse(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "name": row.get("name") or "",
        "externalCode": row.get("external_code") or "",
        "isActive": bool(row.get("is_active", 1)),
        "includeInClientPrice": bool(row.get("include_in_client_price", True)),
        "createdAt": row.get("created_at") or "",
        "updatedAt": row.get("updated_at") or "",
    }


def _parse_warehouse_payload(payload: dict[str, Any]) -> dict[str, Any]:
    name = str(payload.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Укажите название склада.")

    return {
        "name": name,
        "external_code": str(payload.get("externalCode") or payload.get("external_code") or "").strip(),
    }


def _parse_positive_int(value: Any, *, field_label: str) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"Поле '{field_label}' должно быть целым числом.") from exc
    if parsed <= 0:
        raise HTTPException(status_code=400, detail=f"Поле '{field_label}' должно быть больше нуля.")
    return parsed


def _parse_add_stock_payload(payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "warehouse_id": _parse_positive_int(payload.get("warehouseId"), field_label="Склад"),
        "quantity": _parse_positive_int(payload.get("quantity"), field_label="Количество"),
        "comment": str(payload.get("comment") or "").strip(),
    }


def _parse_move_stock_payload(payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "from_warehouse_id": _parse_positive_int(payload.get("fromWarehouseId"), field_label="Откуда"),
        "to_warehouse_id": _parse_positive_int(payload.get("toWarehouseId"), field_label="Куда"),
        "quantity": _parse_positive_int(payload.get("quantity"), field_label="Количество"),
        "comment": str(payload.get("comment") or "").strip(),
    }


def _parse_writeoff_stock_payload(payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "warehouse_id": _parse_positive_int(payload.get("warehouseId"), field_label="Склад"),
        "quantity": _parse_positive_int(payload.get("quantity"), field_label="Количество"),
        "comment": str(payload.get("comment") or "").strip(),
    }


def _serialize_warehouse_balance(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "warehouseId": int(row["warehouse_id"]),
        "warehouseName": row.get("warehouse_name") or "",
        "quantity": float(row.get("quantity") or 0),
        "price": float(row.get("price") or 0),
        "rack": row.get("rack") or "",
        "cell": row.get("cell") or "",
        "locationLabel": row.get("location_label") or "",
        "updatedAt": row.get("updated_at") or "",
    }


def _serialize_counterparty(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "onecKey": row.get("onec_key") or "",
        "name": row.get("name") or "",
        "fullName": row.get("full_name") or "",
        "inn": row.get("inn") or "",
        "kpp": row.get("kpp") or "",
    }


def _serialize_contract(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "onecKey": row.get("onec_key") or "",
        "counterpartyKey": row.get("counterparty_key") or "",
        "organizationKey": row.get("organization_key") or "",
        "name": row.get("name") or "",
        "contractNumber": row.get("contract_number") or "",
    }


def _serialize_organization(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "onecKey": row.get("onec_key") or "",
        "name": row.get("name") or "",
        "inn": row.get("inn") or "",
        "kpp": row.get("kpp") or "",
    }


def _serialize_client(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "source": row.get("source") or "local",
        "id": int(row["id"]),
        "counterpartyId": int(row["counterparty_id"]) if row.get("counterparty_id") else None,
        "crmClientId": int(row["crm_client_id"]) if row.get("crm_client_id") else None,
        "legalType": row.get("legal_type") or "legal_entity",
        "name": row.get("name") or "",
        "documentName": row.get("document_name") or row.get("name") or "",
        "fullName": row.get("full_name") or "",
        "inn": row.get("inn") or "",
        "kpp": row.get("kpp") or "",
        "isBuyer": bool(row.get("is_buyer")),
        "isSupplier": bool(row.get("is_supplier")),
        "isInactive": bool(row.get("is_inactive")),
        "bankNameOrBik": row.get("bank_name_or_bik") or "",
        "bankName": row.get("bank_name") or "",
        "bankBik": row.get("bank_bik") or "",
        "bankAccount": row.get("bank_account") or "",
        "correspondentAccount": row.get("correspondent_account") or "",
        "contactPerson": row.get("contact_person") or "",
        "email": row.get("email") or "",
        "emailNote": row.get("email_note") or "",
        "phone": row.get("phone") or "",
        "phoneNote": row.get("phone_note") or "",
        "legalAddress": row.get("legal_address") or "",
        "actualAddress": row.get("actual_address") or "",
        "ogrn": row.get("ogrn") or "",
        "signerPosition": row.get("signer_position") or "",
        "signerName": row.get("signer_name") or "",
        "signerBasis": row.get("signer_basis") or "",
        "notes": row.get("notes") or "",
        "syncStatus": row.get("sync_status") or ("synced" if row.get("is_linked_to_onec") else "local"),
        "syncError": row.get("sync_error") or "",
        "onecSyncedAt": row.get("onec_synced_at") or "",
        "isLinkedToOneC": bool(row.get("is_linked_to_onec")),
    }


def _navigation_crm_client_id(
    row: dict[str, Any], cache: dict[int, int | None] | None = None,
) -> int | None:
    from stock_sync_web.assistant_repository import AssistantRepository, DocumentConflict

    if row.get("crm_client_id") is not None:
        return int(row["crm_client_id"])
    counterparty_id = row.get("counterparty_id")
    if row.get("client_source") != "onec" or counterparty_id is None:
        return None
    counterparty_id = int(counterparty_id)
    if cache is not None and counterparty_id in cache:
        return cache[counterparty_id]
    try:
        client_id = AssistantRepository(_company_service().db).resolve_document_client_id(row)
    except DocumentConflict:
        # An ambiguous legacy link must not make its order or quote unreadable.
        client_id = None
    if cache is not None:
        cache[counterparty_id] = client_id
    return client_id


def _serialize_commercial_offer(row: dict[str, Any], state: dict[str, Any] | None = None) -> dict[str, Any]:
    """КП журнала (camelCase). `state` — поля стадии из `OfferActions.annotate`."""
    return {
        "id": int(row["id"]),
        "number": row.get("number") or "",
        "clientSource": row.get("client_source") or "local",
        "counterpartyId": int(row["counterparty_id"]) if row.get("counterparty_id") else None,
        "crmClientId": _navigation_crm_client_id(row),
        "clientName": row.get("client_name_snapshot") or "",
        "offerDate": row.get("offer_date") or "",
        "status": row.get("status") or "",
        "sentAt": row.get("sent_at") or "",
        "sentTo": row.get("sent_to") or "",
        "sourceFilename": row.get("source_filename") or "",
        "notes": row.get("notes") or "",
        "lineCount": int(row.get("line_count") or 0),
        "totalAmount": float(row.get("total_amount") or 0),
        "createdByName": row.get("created_by_name") or "",
        "createdByUsername": row.get("created_by_username") or "",
        "createdAt": row.get("created_at") or "",
        "updatedAt": row.get("updated_at") or "",
        "hasSourceFile": bool(row.get("source_path")),
        "requestId": int(row["request_id"]) if row.get("request_id") else None,
        "requestNumber": row.get("request_number") or None,
        **(state if state is not None else default_offer_state(row)),
    }


def _serialize_commercial_offer_line(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "offerId": int(row["offer_id"]),
        "rowNo": int(row["row_no"]),
        "itemId": int(row["item_id"]) if row.get("item_id") else None,
        "article": row.get("article") or "",
        "name": row.get("name") or "",
        "brand": row.get("brand") or "",
        "qty": float(row.get("qty") or 0),
        "priceVat": float(row.get("price_vat") or 0),
        "amountVat": float(row.get("amount_vat") or 0),
        "deliveryTime": row.get("delivery_time") or "",
        "note": row.get("note") or "",
        "warehouseId": int(row["warehouse_id"]) if row.get("warehouse_id") else None,
        "warehouseName": row.get("warehouse_name_snapshot") or "",
    }


def _offer_states(rows: list[dict[str, Any]], current_user: dict[str, Any] | None) -> dict[int, dict[str, Any]]:
    if current_user is None:
        return {}
    return OfferActions(_company_service()).annotate(current_user, rows)


def _serialize_commercial_offer_details(
    bundle: dict[str, Any], current_user: dict[str, Any] | None = None,
) -> dict[str, Any]:
    offer = bundle["offer"]
    return {
        "offer": _serialize_commercial_offer(offer, _offer_states([offer], current_user).get(int(offer["id"]))),
        "lines": [_serialize_commercial_offer_line(row) for row in bundle["lines"]],
    }


def _parse_missing_fields(value: Any) -> list[str]:
    if not value:
        return []
    if isinstance(value, list):
        return [str(item) for item in value]
    try:
        parsed = json.loads(str(value))
    except json.JSONDecodeError:
        return []
    if not isinstance(parsed, list):
        return []
    return [str(item) for item in parsed]


def _serialize_document(row: dict[str, Any]) -> dict[str, Any]:
    from stock_sync_web.assistant_repository import AssistantRepository, DocumentConflict
    try:
        crm_client_id = AssistantRepository(_company_service().db).resolve_document_client_id(row)
    except DocumentConflict as exc:
        _document_error(exc)
    return {
        "id": int(row["id"]),
        "documentType": row.get("document_type") or "",
        "number": row.get("number") or "",
        "clientSource": row.get("client_source") or "local",
        "counterpartyId": int(row["counterparty_id"]) if row.get("counterparty_id") else None,
        "crmClientId": int(crm_client_id) if crm_client_id else None,
        "commercialOfferId": int(row["commercial_offer_id"]) if row.get("commercial_offer_id") else None,
        "clientName": row.get("client_name_snapshot") or "",
        "documentDate": row.get("document_date") or "",
        "status": row.get("status") or "",
        "notes": row.get("notes") or "",
        "missingFields": _parse_missing_fields(row.get("missing_fields")),
        "createdByName": row.get("created_by_name") or "",
        "createdByUsername": row.get("created_by_username") or "",
        "createdAt": row.get("created_at") or "",
        "updatedAt": row.get("updated_at") or "",
    }


def _serialize_order(row: dict[str, Any], client_ids: dict[int, int | None] | None = None) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "localNumber": row.get("local_number") or "",
        "orderDate": row.get("order_date") or "",
        "status": row.get("status") or "",
        "onecNumber": row.get("onec_number") or "",
        "onecDate": row.get("onec_date") or "",
        "totalAmount": float(row.get("total_amount") or 0),
        "errorMessage": row.get("error_message") or "",
        "counterpartyName": row.get("counterparty_name") or "",
        "crmClientId": _navigation_crm_client_id(
            {"client_source": "onec", "counterparty_id": row.get("counterparty_id")}, client_ids,
        ),
        "createdByName": row.get("created_by_name") or "",
        "createdByUsername": row.get("created_by_username") or "",
        "warehouseSummary": row.get("warehouse_summary") or "",
    }


def _serialize_order_line(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "itemId": int(row["item_id"]),
        "quantity": float(row.get("quantity") or 0),
        "price": float(row.get("price") or 0),
        "amount": float(row.get("amount") or 0),
        "onecKey": row.get("onec_key") or "",
        "sku": row.get("sku") or "",
        "name": row.get("name") or "",
        "printName": row.get("print_name") or "",
        "categoryName": row.get("category_name") or "",
        "groupName": row.get("group_name") or "",
        "unitKey": row.get("unit_key") or "",
        "unitName": row.get("unit_name") or "",
        "warehouseId": int(row["warehouse_id"]) if row.get("warehouse_id") is not None else None,
        "warehouseName": row.get("warehouse_name") or "",
        "rack": row.get("rack") or "",
        "cell": row.get("cell") or "",
        "locationLabel": row.get("location_label") or "",
        "availableQuantity": float(row.get("available_quantity") or 0),
    }


def _serialize_order_details(bundle: dict[str, Any]) -> dict[str, Any]:
    order = dict(bundle["order"])
    return {
        "order": {
            **_serialize_order(order),
            "counterpartyId": int(order["counterparty_id"]),
            "contractId": int(order["contract_id"]) if order.get("contract_id") else None,
            "organizationKey": order.get("organization_key") or "",
            "organizationName": order.get("organization_name") or "",
            "counterpartyOnecKey": order.get("counterparty_onec_key") or "",
            "counterpartyFullName": order.get("counterparty_full_name") or "",
            "contractOnecKey": order.get("contract_onec_key") or "",
            "contractName": order.get("contract_name") or "",
            "comment": order.get("comment") or "",
            "onecRefKey": order.get("onec_ref_key") or "",
            "createdAt": order.get("created_at") or "",
            "updatedAt": order.get("updated_at") or "",
        },
        "lines": [_serialize_order_line(line) for line in bundle["lines"]],
    }


def _serialize_user(
    row: dict[str, Any],
    *,
    include_credential_status: bool = True,
) -> dict[str, Any]:
    data = {
        "id": int(row["id"]),
        "username": row.get("username") or "",
        "role": row.get("role") or "user",
        "fullName": row.get("full_name") or "",
        "onecUsername": (row.get("onec_username") or "") if include_credential_status else "",
        "hasOnecPassword": include_credential_status and bool(row.get("has_onec_password") or row.get("onec_password")),
        "hasRecoverableAppPassword": include_credential_status and bool(row.get("has_recoverable_app_password")),
        "isActive": bool(row.get("is_active", 1)),
        "createdAt": row.get("created_at") or "",
        "updatedAt": row.get("updated_at") or "",
    }
    return data


def _extract_bearer_token(authorization: str | None) -> str:
    raw = str(authorization or "").strip()
    if not raw:
        return ""
    scheme, _, token = raw.partition(" ")
    if scheme.lower() != "bearer":
        return ""
    return token.strip()


def _observer_read_allowed(request: Request) -> bool:
    route_path = getattr(request.scope.get("route"), "path", None)
    if request.method == "POST" and route_path in {"/api/auth/logout", "/api/mail/revoke"}:
        return False
    if request.method == "GET" and route_path in OBSERVER_READ_ROUTES:
        return True
    if request.method == "POST" and route_path == "/api/crm/export":
        return True
    raise HTTPException(403, "Наблюдателю доступен только просмотр.")


async def _get_session_user(request: Request, authorization: str | None = Header(None)) -> AsyncIterator[dict[str, Any]]:
    token = _extract_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Требуется вход в приложение.")
    user = await run_in_threadpool(SERVICE.get_user_by_session_token, token)
    if not user:
        raise HTTPException(status_code=401, detail="Сессия недействительна. Войдите заново.")
    if user.get("role") == "observer" and _observer_read_allowed(request):
        # Initialize the platform registry before entering the request's SQLite read-only scope.
        await run_in_threadpool(get_company_registry)
        with observer_read_scope(user["id"]):
            yield user
    else:
        yield user


_SUPPLIER_PLATFORM_ROUTES = {
    ("GET", "/api/auth/me"),
    ("POST", "/api/auth/logout"),
    ("GET", "/api/companies"),
}


async def _get_platform_user(
    request: Request,
    user: dict[str, Any] = Depends(_get_session_user),
) -> AsyncIterator[dict[str, Any]]:
    route_path = getattr(request.scope.get("route"), "path", None)
    if user.get("role") == "supplier" and (request.method, route_path) not in _SUPPLIER_PLATFORM_ROUTES:
        raise HTTPException(403, COMPANY_ACCESS_DENIED)
    yield user


def get_company_registry() -> CompanyRegistry:
    return SERVICE.company_registry


def _requested_company(request: Request) -> str | None:
    headers = request.headers.getlist("X-Company-Id")
    links = request.query_params.getlist("companyId")
    if len(headers) > 1 or len(links) > 1 or (headers and links and headers != links):
        raise HTTPException(403, COMPANY_ACCESS_DENIED)
    if headers:
        return headers[0]
    return links[0] if links else None


@asynccontextmanager
async def _resolve_company_context(
    request: Request,
    actor: dict[str, Any],
    *,
    allow_supplier: bool = False,
) -> AsyncIterator[CompanyContext]:
    company_id = _requested_company(request)
    try:
        context = await run_in_threadpool(lambda: get_company_registry().resolve(actor, company_id, allow_supplier=allow_supplier))
    except CompanyAccessDenied as exc:
        raise HTTPException(403, COMPANY_ACCESS_DENIED) from exc
    except (OSError, sqlite3.Error, RuntimeError) as exc:
        LOGGER.exception("Company data could not be opened")
        raise HTTPException(503, "Данные компании недоступны.") from exc
    MAIL_BRIDGE.observe_company(_extract_bearer_token(request.headers.get("authorization")), context.company_id)
    token = _selected_context.set(context)
    try:
        # Membership is read again during resolution, including across role changes.
        if context.actor.get("role") == "observer" and _observer_read_allowed(request):
            with observer_read_scope(context.actor["id"]):
                yield context
        else:
            yield context
    finally:
        _selected_context.reset(token)


async def _get_company_context(
    request: Request,
    actor: dict[str, Any] = Depends(_get_platform_user),
) -> AsyncIterator[CompanyContext]:
    async with _resolve_company_context(request, actor) as context:
        yield context


async def get_requests_context(
    request: Request,
    actor: dict[str, Any] = Depends(_get_session_user),
) -> AsyncIterator[CompanyContext]:
    async with _resolve_company_context(request, actor, allow_supplier=True) as context:
        yield context


def _get_current_user(context: CompanyContext = Depends(_get_company_context)) -> dict[str, Any]:
    return context.actor


def _company_service() -> WebStockSyncService:
    context = _selected_context.get()
    if context is not None:
        return context.service
    # Repository tests replace these dependencies with fixed legacy actors.
    if _get_current_user in app.dependency_overrides or _get_admin_user in app.dependency_overrides:
        return SERVICE
    raise RuntimeError("Company-scoped service used without a resolved context")


def _legacy_shortcut_service(request: Request | None = None) -> WebStockSyncService:
    if request is not None:
        selected = _requested_company(request)
        if selected is not None and selected != LEGACY_COMPANY_ID:
            raise HTTPException(403, COMPANY_ACCESS_DENIED)
    else:
        context = _selected_context.get()
        if context is not None and context.company_id != LEGACY_COMPANY_ID:
            raise HTTPException(403, "Устройства доступны в компании СМ ТЕХНО.")
    get_company_registry()
    return SERVICE


def _require_onec() -> None:
    context = _selected_context.get()
    if context is not None and not context.capabilities.onec:
        raise HTTPException(403, ONEC_DISABLED_MESSAGE)


def _require_provider_balance() -> None:
    context = _selected_context.get()
    if context is not None and context.company_id != LEGACY_COMPANY_ID:
        raise HTTPException(403, "Общий баланс поставщика недоступен в выбранной компании.")


def _require_platform_account_admin(actor: dict[str, Any], target_user_id: int | None = None) -> None:
    context = _selected_context.get()
    if context is None:
        return
    if context.company_id != LEGACY_COMPANY_ID:
        raise HTTPException(403, "Управляйте участниками в разделе «Компании».")
    platform_actor = SERVICE.get_user(int(actor["id"]))
    if platform_actor is None or platform_actor["role"] != "admin":
        raise HTTPException(403, "Недостаточно прав для управления учётными записями.")
    if target_user_id and target_user_id == CompanyRegistry.owner_user_id() and actor["id"] != target_user_id:
        raise HTTPException(403, "Доступ к учётной записи владельца ограничен.")


def _get_admin_user(current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    if str(current_user.get("role") or "") != "admin":
        raise HTTPException(status_code=403, detail="Доступно только администратору.")
    return current_user


def _get_admin_reader(current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    if not can_view_admin_data(current_user):
        raise HTTPException(status_code=403, detail="Доступно только администратору.")
    return current_user


app.include_router(create_company_router(_get_platform_user, get_company_registry))
MAIL_BRIDGE = MailBridge(lambda: SERVICE, MailRoute)
app.include_router(create_mail_router(_get_company_context, _get_session_user, _extract_bearer_token, MAIL_BRIDGE, lambda: SERVICE.db))
app.include_router(create_request_board_router(get_requests_context))
app.include_router(create_request_lines_router(get_requests_context))
def _queue_request_telegram(conn, company_id, event_id, kind, creator_user_id):
    queue_request_telegram_notification(
        conn, company_id, event_id, kind, creator_user_id, registry=get_company_registry(),
    )


app.include_router(create_request_supply_router(get_requests_context, _queue_request_telegram))
app.include_router(create_request_telegram_router(get_requests_context, get_company_registry))


INCOMING_MAIL_STORE = IncomingMailStore(get_company_registry())
INCOMING_MAIL_WORKER = IncomingMailWorker(INCOMING_MAIL_STORE, enrich=enrich_for_company)
app.include_router(create_incoming_mail_router(
    _get_company_context, INCOMING_MAIL_STORE, INCOMING_MAIL_WORKER, _queue_request_telegram,
))

app.include_router(create_manager_router(_get_current_user, lambda: _company_service().db))
app.add_middleware(BankUploadLimitMiddleware)
app.include_router(create_bank_router(
    _get_current_user, lambda: _company_service().db, lambda: _company_service()._storage_operation_root(),
))
app.include_router(create_stock_valuation_router(_get_current_user, _company_service))
app.include_router(create_admin_dashboard_router(_get_admin_reader, lambda: _company_service().db, _require_provider_balance))
app.include_router(create_shortcut_router(_get_current_user, _legacy_shortcut_service))
app.include_router(create_document_workflows_router(_get_current_user, _company_service))


def _crm_error(exc: Exception) -> None:
    """Translate the repository's deliberate domain errors at the HTTP edge."""
    from stock_sync_web.assistant_repository import DocumentConflict
    if isinstance(exc, AllocationConflict):
        raise HTTPException(status_code=409, detail=exc.detail) from exc
    if isinstance(exc, DocumentConflict):
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if isinstance(exc, HTTPException):
        raise exc
    if isinstance(exc, PermissionError):
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    message = str(exc)
    if message == CRM_LOCAL_ONLY_POLICY_MESSAGE:
        raise HTTPException(status_code=409, detail=message) from exc
    if "уже находится в архиве" in message.lower() or "не находится в архиве" in message.lower():
        raise HTTPException(status_code=409, detail=message) from exc
    if "не найден" in message.lower():
        raise HTTPException(status_code=404, detail=message) from exc
    if "конфликт" in message.lower():
        raise HTTPException(status_code=409, detail=message) from exc
    raise HTTPException(status_code=400, detail=message) from exc


def _onec_http_exception(exc: OneCClientError) -> HTTPException:
    if isinstance(exc, OneCUnknownWriteOutcomeError):
        status_code = 504 if exc.timed_out else 503
    elif isinstance(exc, OneCTimeoutError):
        status_code = 504
    elif isinstance(exc, OneCNetworkError):
        status_code = 503
    elif isinstance(exc, OneCTransientError):
        status_code = 503
    else:
        status_code = 502
    detail = str(exc) if isinstance(exc, OneCTransportError) else "Ошибка обмена с 1С."
    return HTTPException(status_code=status_code, detail=detail)


def _crm_owner(repo: CrmRepository, current_user: dict[str, Any], requested_owner_id: int | None) -> int:
    actor_id = int(current_user["id"])
    is_admin = can_view_admin_data(current_user)
    # An administrator's target workspace is never implicit: this prevents a
    # browser URL from silently drifting between the administrator and employee.
    if current_user.get("role") == "admin" and requested_owner_id is None and not repo.db.crm_allocation_enabled:
        raise HTTPException(status_code=400, detail="Для администратора укажите CRM сотрудника.")
    try:
        return repo.resolve_owner(
            actor_id=actor_id, actor_is_admin=is_admin, requested_owner_id=requested_owner_id
        )
    except (PermissionError, ValueError) as exc:
        _crm_error(exc)
    raise AssertionError("unreachable")


def _serialize_crm_client(
    row: dict[str, Any],
    assignment: dict[str, Any] | None = None,
    tab: dict[str, Any] | None = None,
    *,
    version: int | None = None,
    row_preference: dict[str, Any] | None = None,
    primary_row_preference: dict[str, Any] | None = None,
    work_owners: list[dict[str, Any]] | None = None,
    contacts: list[dict[str, Any]] | None = None,
    last_contact: dict[str, Any] | None = None,
) -> dict[str, Any]:
    region = (row.get("region") or "").strip()
    return {
        **({"region": region} if region else {}),
        "id": int(row["id"]),
        "name": row.get("name") or "",
        "documentName": row.get("document_name") or row.get("full_name") or row.get("name") or "",
        "fullName": row.get("full_name") or "",
        "inn": row.get("inn") or "",
        "kpp": row.get("kpp") or "",
        "city": row.get("city") or "",
        "website": row.get("website") or "",
        "contactPerson": row.get("contact_person") or "",
        "email": row.get("email") or "",
        "phone": row.get("phone") or "",
        "telegram": row.get("telegram") or "",
        "maxLink": row.get("max_link") or "",
        "notes": row.get("notes") or "",
        "linkedCounterpartyId": row.get("linked_counterparty_id"),
        "syncStatus": row.get("sync_status") or "local",
        "syncError": row.get("sync_error") or "",
        "version": int(version if version is not None else row.get("version") or 1),
        "createdAt": row.get("created_at") or "",
        "updatedAt": row.get("updated_at") or "",
        "assignment": _serialize_crm_assignment(assignment, tab) if assignment else None,
        "rowPreference": _serialize_crm_row_preference(row_preference) if row_preference else None,
        "primaryRowPreference": _serialize_crm_primary_row_preference(primary_row_preference) if primary_row_preference else None,
        "workOwners": work_owners or [],
        "contacts": [_serialize_crm_contact(contact) for contact in contacts or []],
        "lastContactAt": (last_contact or {}).get("at") or None,
        "lastContactOutcome": (last_contact or {}).get("outcome") or None,
    }


def _serialize_primary_crm_archive_client(row: dict[str, Any]) -> dict[str, Any]:
    return {
        **_serialize_crm_client(row),
        "archivedAt": row.get("crm_archived_at") or "",
        "archivedByUserId": row.get("crm_archived_by_user_id"),
        "archivedByFullName": row.get("archived_by_full_name") or "",
        "archiveReason": row.get("crm_archive_reason") or "",
    }


def _serialize_crm_tab(row: dict[str, Any]) -> dict[str, Any]:
    return {"id": int(row["id"]), "name": row.get("name") or "", "systemKind": row.get("system_kind") or "custom", "sortOrder": int(row.get("sort_order") or 0)}


def _serialize_crm_assignment(row: dict[str, Any], tab: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"id": int(row["id"]), "tabId": int(row["tab_id"]), "tabName": (tab or {}).get("name") or "", "archivedAt": row.get("archived_at")}


def _serialize_crm_link_candidate(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "onecKey": row.get("onec_key") or "",
        "name": row.get("name") or "",
        "inn": row.get("inn") or "",
        "kpp": row.get("kpp") or "",
    }


def _serialize_crm_sync_conflict(row: dict[str, Any]) -> dict[str, Any]:
    field_names = {"document_name": "documentName"}
    return {
        "id": int(row["id"]),
        "fieldName": field_names.get(str(row.get("field_name") or ""), str(row.get("field_name") or "")),
        "baseValue": json.loads(str(row.get("base_value_json") or "null")),
        "localValue": json.loads(str(row.get("local_value_json") or "null")),
        "remoteValue": json.loads(str(row.get("remote_value_json") or "null")),
        "sourceVersion": int(row.get("source_version") or 0),
        "updatedAt": row.get("updated_at") or "",
    }


def _parse_order_payload(payload: dict[str, Any]) -> dict[str, Any]:
    try:
        counterparty_id = int(payload.get("counterpartyId"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Выберите контрагента.")

    contract_id_raw = payload.get("contractId")
    contract_id: int | None = None
    if contract_id_raw not in (None, "", 0, "0"):
        try:
            contract_id = int(contract_id_raw)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Некорректный договор.")

    organization_key = str(payload.get("organizationKey") or "").strip() or None
    order_date = str(payload.get("orderDate") or "").strip()
    if not order_date:
        raise HTTPException(status_code=400, detail="Укажите дату заказа.")
    try:
        datetime.fromisoformat(order_date.replace("Z", "+00:00"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Дата заказа должна быть ISO date или datetime.") from exc

    raw_lines = payload.get("draftLines")
    if not isinstance(raw_lines, list) or not raw_lines:
        raise HTTPException(status_code=400, detail="Добавьте хотя бы одну строку в счет.")

    draft_lines: list[DraftLine] = []
    for raw_line in raw_lines:
        if not isinstance(raw_line, dict):
            continue
        try:
            item_id = int(raw_line.get("itemId"))
            quantity = int(raw_line.get("quantity"))
            price = float(raw_line.get("price"))
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="В одной из строк счета указаны некорректные данные.")

        warehouse_id: int | None = None
        raw_warehouse_id = raw_line.get("warehouseId")
        if raw_warehouse_id not in (None, "", 0, "0"):
            try:
                warehouse_id = int(raw_warehouse_id)
            except (TypeError, ValueError):
                raise HTTPException(status_code=400, detail="В строке счета указан некорректный склад.")

        if not math.isfinite(quantity) or quantity <= 0:
            raise HTTPException(status_code=400, detail="Количество в строках счета должно быть больше нуля.")
        if not math.isfinite(price) or price < 0:
            raise HTTPException(status_code=400, detail="Цена в строках счета не может быть отрицательной.")

        draft_lines.append(
            DraftLine(
                item_id=item_id,
                quantity=quantity,
                price=price,
                amount=round(quantity * price, 2),
                warehouse_id=warehouse_id,
            )
        )

    if not draft_lines:
        raise HTTPException(status_code=400, detail="Добавьте хотя бы одну корректную строку в счет.")

    return {
        "counterparty_id": counterparty_id,
        "contract_id": contract_id,
        "organization_key": organization_key,
        "order_date": order_date,
        "comment": str(payload.get("comment") or "").strip(),
        "onec_username": "",
        "onec_password": "",
        "draft_lines": draft_lines,
    }


def _parse_optional_client_id(raw_value: Any) -> int | None:
    if raw_value in (None, "", 0, "0"):
        return None
    try:
        return int(raw_value)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Некорректный клиент.")


def _download_headers(filename: str) -> dict[str, str]:
    return {
        "Content-Disposition": f"attachment; filename=\"download.xlsx\"; filename*=UTF-8''{quote(filename)}"
    }


async def _read_upload_with_limit(file: UploadFile) -> bytes:
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Размер файла не должен превышать 25 МБ.")
    return content


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/readiness")
def readiness():
    try:
        return SERVICE.runtime_readiness()
    except RuntimeError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


@app.post("/api/auth/login")
def login(payload: dict[str, Any]) -> dict[str, Any]:
    username = str(payload.get("username") or "").strip()
    password = str(payload.get("password") or "")
    if not username or not password:
        raise HTTPException(status_code=400, detail="Введите логин и пароль.")
    try:
        result = SERVICE.login_app_user(username, password)
    except Exception as exc:
        raise HTTPException(status_code=401, detail=str(exc)) from exc
    return {
        "token": result["token"],
        "user": _serialize_user(result["user"], include_credential_status=result["user"]["role"] not in {"observer", "supplier"}),
    }


@app.get("/api/auth/me")
def auth_me(current_user: dict[str, Any] = Depends(_get_platform_user)) -> dict[str, Any]:
    return {"user": _serialize_user(current_user, include_credential_status=current_user["role"] not in {"observer", "supplier"})}


@app.post("/api/auth/logout")
def logout(
    current_user: dict[str, Any] = Depends(_get_platform_user),
    authorization: str | None = Header(None),
) -> dict[str, bool]:
    token = _extract_bearer_token(authorization)
    if token:
        SERVICE.revoke_session(token)
    return {"ok": True}


@app.get("/api/meta")
def meta(current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    context = _selected_context.get()
    service = context.service if context is not None else SERVICE
    catalog = service.get_catalog_metadata()
    catalog_count = catalog["catalog_count"]
    return {
        "appTitle": (
            "Локальный прайс и заказы"
            if context is not None and context.company_id != LEGACY_COMPANY_ID
            else "СМ ТЕХНО — локальный прайс и заказы"
        ),
        "priceLoaded": catalog_count > 0,
        "catalogCount": catalog_count,
    }


@app.get("/api/settings/system")
def get_system_settings(current_user: dict[str, Any] = Depends(_get_admin_reader)) -> dict[str, Any]:
    settings = _company_service().get_system_settings()
    if current_user["role"] == "observer":
        public_settings = {key: settings[key] for key in DEFAULT_SETTINGS}
        # Only the origin is a display value; an upstream URL can contain credentials.
        try:
            url = urlsplit(settings["base_url"])
            host = url.hostname
            port = url.port
        except ValueError:
            host, port = None, None
        public_settings["base_url"] = ""
        if host and url.scheme in {"http", "https"}:
            authority = f"[{host}]" if ":" in host else host
            public_settings["base_url"] = f"{url.scheme}://{authority}" + (f":{port}" if port else "")
        return public_settings
    return settings


@app.put("/api/settings/system")
def save_system_settings(
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, bool]:
    _require_onec()
    allowed_keys = {
        "base_url",
        "default_organization_key",
        "sale_operation",
        "currency_key",
        "order_type_key",
        "order_type_type",
        "price_type_key",
        "order_state_key",
        "order_state_type",
        "sale_unit_key",
        "reserve_unit_key",
        "business_operation_key",
        "vat_rate_key",
        "vat_percent",
        "vat_included",
        "sum_includes_vat",
        "unit_type",
    }
    values = {
        key: str(payload.get(key) or "")
        for key in allowed_keys
        if key in payload
    }
    _company_service().save_system_settings(values)
    return {"ok": True}


def _users_with_company_access(actor: dict, rows: list[dict]) -> list[dict]:
    context = _selected_context.get()
    company_access = {}
    if context and context.company_id == LEGACY_COMPANY_ID and actor["role"] == "admin":
        try:
            company_access = get_company_registry().manager_company_access(actor, rows)
        except PermissionError:
            # A committed update can remove the administrator's management access.
            # Omit the optional metadata when the current authorization check fails.
            pass
    return [
        {**_serialize_user(row, include_credential_status=actor["role"] != "observer"),
         **({"managerCompanyAccess": company_access[row["id"]]} if row["id"] in company_access else {})}
        for row in rows
    ]


def _manager_company_change(payload: dict, actor: dict, role: str | None, *, creating: bool):
    if "managerCompanyAccess" not in payload:
        return None
    changes = payload["managerCompanyAccess"]
    if (
        not isinstance(changes, dict) or not changes
        or any(not company_id or type(enabled) is not bool for company_id, enabled in changes.items())
        or (creating and not any(changes.values()))
    ):
        raise HTTPException(400, "Укажите доступ менеджера к компаниям.")
    if role is not None and role.casefold() not in {"user", "manager"}:
        raise HTTPException(400, "Выбрать компании можно только для менеджера.")
    if creating:
        # Legacy access is implicit. Record an explicit revocation before the
        # account is visible to another connection or can obtain a session.
        changes = {LEGACY_COMPANY_ID: False, **changes}
    username = payload.get("username" if creating else "managerCompanyUsername")
    exact_login = username.strip().lower() if isinstance(username, str) else ""
    registry = get_company_registry()
    return lambda conn, user_id: registry.change_manager_company_access(
        conn, actor, user_id, changes, username=exact_login,
    )


@app.get("/api/users")
def list_users(current_user: dict[str, Any] = Depends(_get_admin_reader)) -> dict[str, Any]:
    rows = _company_service().list_users()
    read_only = current_user["role"] == "observer"
    if read_only:
        # The platform account list is scoped to the viewer's selected company.
        context = _selected_context.get()
        visible = {member["userId"] for member in get_company_registry().list_members(current_user, context.company_id)}
        rows = [row for row in rows if row["id"] in visible]
    return {"items": _users_with_company_access(current_user, rows)}


@app.post("/api/users")
def create_user(
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    _require_platform_account_admin(current_user)
    username = str(payload.get("username") or "").strip()
    password = str(payload.get("password") or "")
    role = str(payload.get("role") or "user").strip() or "user"
    full_name = str(payload.get("fullName") or payload.get("full_name") or "").strip()
    app_password = str(payload.get("appPassword") or payload.get("app_password") or password)
    onec_username = str(payload.get("onecUsername") or payload.get("onec_username") or "").strip()
    onec_password = str(payload.get("onecPassword") or payload.get("onec_password") or "")
    set_company_access = _manager_company_change(payload, current_user, role, creating=True)

    try:
        user_id = _company_service().create_user(
            username=username,
            password=app_password,
            role=role,
            full_name=full_name,
            onec_username=onec_username,
            onec_password=onec_password,
            set_company_access=set_company_access,
        )
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    created_user = _company_service().get_user(user_id)
    if not created_user:
        raise HTTPException(status_code=500, detail="РџРѕР»СЊР·РѕРІР°С‚РµР»СЊ СЃРѕР·РґР°РЅ, РЅРѕ РЅРµ РЅР°Р№РґРµРЅ РїРѕСЃР»Рµ СЃРѕС…СЂР°РЅРµРЅРёСЏ.")
    return {"user": _users_with_company_access(current_user, [created_user])[0]}


@app.patch("/api/users/{user_id}")
def update_user_account(
    user_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    _require_platform_account_admin(current_user, user_id)
    role = str(payload.get("role") or "").strip() or None
    if role and role.casefold() in {"observer", "supplier"} and user_id == CompanyRegistry.owner_user_id():
        raise HTTPException(403, "Владелец не может быть наблюдателем." if role.casefold() == "observer"
                            else "Владелец не может быть снабженцем.")
    changes_companies = "managerCompanyAccess" in payload
    is_active = (
        None if changes_companies and "isActive" not in payload and "is_active" not in payload
        else bool(payload.get("isActive", payload.get("is_active", True)))
    )
    app_password = str(payload.get("appPassword") or payload.get("app_password") or payload.get("newPassword") or payload.get("new_password") or "")
    full_name = str(payload.get("fullName") or payload.get("full_name") or "").strip()
    if changes_companies and "fullName" not in payload and "full_name" not in payload:
        full_name = None
    onec_username = str(payload.get("onecUsername") or payload.get("onec_username") or "").strip()
    if changes_companies and "onecUsername" not in payload and "onec_username" not in payload:
        onec_username = None
    onec_password = (
        str(payload.get("onecPassword") or payload.get("onec_password") or "")
        if "onecPassword" in payload or "onec_password" in payload
        else None
    )
    set_company_access = _manager_company_change(payload, current_user, role, creating=False)

    try:
        _company_service().update_user_account(
            user_id=user_id,
            role=role,
            is_active=is_active,
            full_name=full_name,
            onec_username=onec_username,
            onec_password=onec_password,
            new_password=app_password or None,
            set_company_access=set_company_access,
        )
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    updated_user = _company_service().get_user(user_id)
    if not updated_user:
        raise HTTPException(status_code=404, detail="РџРѕР»СЊР·РѕРІР°С‚РµР»СЊ РЅРµ РЅР°Р№РґРµРЅ РїРѕСЃР»Рµ РѕР±РЅРѕРІР»РµРЅРёСЏ.")
    return {"user": _users_with_company_access(current_user, [updated_user])[0]}


def _reveal_user_password_response(user_id: int, actor_user_id: int, *, onec: bool) -> JSONResponse:
    try:
        reveal = _company_service().reveal_user_onec_password if onec else _company_service().reveal_user_app_password
        result = reveal(actor_user_id=actor_user_id, user_id=user_id)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail="Доступ разрешен только администратору.") from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="Пользователь не найден.") from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail="Не удалось раскрыть пароль.") from exc
    return JSONResponse(content=result, headers={"Cache-Control": "no-store"})


@app.post("/api/users/{user_id}/reveal-app-password")
def reveal_user_app_password(
    user_id: int,
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> JSONResponse:
    _require_platform_account_admin(current_user, user_id)
    return _reveal_user_password_response(user_id, int(current_user["id"]), onec=False)


@app.post("/api/users/{user_id}/reveal-onec-password")
def reveal_user_onec_password(
    user_id: int,
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> JSONResponse:
    _require_platform_account_admin(current_user, user_id)
    return _reveal_user_password_response(user_id, int(current_user["id"]), onec=True)


@app.delete("/api/users/{user_id}")
def delete_user(
    user_id: int,
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, bool]:
    _require_platform_account_admin(current_user, user_id)
    try:
        _company_service().delete_user(user_id=user_id, current_user_id=int(current_user["id"]))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return {"ok": True}


@app.post("/api/onec/test")
def test_onec_access(
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, int]:
    _require_onec()
    onec_username = str(payload.get("onecUsername") or "").strip()
    onec_password = str(payload.get("onecPassword") or "")
    try:
        return _company_service().test_user_onec_access(
            user_id=int(current_user["id"]),
            onec_username=onec_username,
            onec_password=onec_password,
        )
    except OneCClientError as exc:
        raise _onec_http_exception(exc) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/references/sync")
def sync_references(
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, int]:
    _require_onec()
    onec_username = str(payload.get("onecUsername") or "").strip()
    onec_password = str(payload.get("onecPassword") or "")
    try:
        counterparties = _company_service().sync_counterparties(
            user_id=int(current_user["id"]),
            onec_username=onec_username,
            onec_password=onec_password,
        )
        contracts = _company_service().sync_contracts(
            user_id=int(current_user["id"]),
            onec_username=onec_username,
            onec_password=onec_password,
        )
        organizations = _company_service().sync_organizations(
            user_id=int(current_user["id"]),
            onec_username=onec_username,
            onec_password=onec_password,
        )
    except OneCClientError as exc:
        raise _onec_http_exception(exc) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return {
        "counterparties": counterparties,
        "contracts": contracts,
        "organizations": organizations,
    }


@app.post("/api/crm/sync")
def sync_crm_counterparties(
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, int | str]:
    """Refresh CRM companies with the authenticated user's 1C credentials."""
    _require_onec()
    try:
        return _company_service().sync_recent_counterparties_for_user(int(current_user["id"]))
    except OneCClientError as exc:
        raise _onec_http_exception(exc) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/crm/sync-status")
def crm_sync_status(
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, str]:
    return _company_service().get_crm_sync_status()


@app.get("/api/references/counterparties")
def list_counterparties(current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    return {
        "items": [_serialize_counterparty(row) for row in (_company_service().list_counterparties() if _company_service().onec_enabled else [])]
    }


@app.get("/api/references/contracts")
def list_contracts(
    counterparty_id: int | None = Query(None),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    if not _company_service().onec_enabled:
        return {"items": []}
    counterparty_key: str | None = None
    if counterparty_id is not None:
        counterparties = _company_service().list_counterparties()
        target = next((row for row in counterparties if int(row["id"]) == counterparty_id), None)
        if target is None:
            raise HTTPException(status_code=404, detail="РљРѕРЅС‚СЂР°РіРµРЅС‚ РЅРµ РЅР°Р№РґРµРЅ.")
        counterparty_key = target.get("onec_key") or None

    return {
        "items": [_serialize_contract(row) for row in _company_service().list_contracts(counterparty_key)]
    }


@app.get("/api/references/organizations")
def list_organizations(current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    return {
        "items": [_serialize_organization(row) for row in _company_service().list_organizations()]
    }


@app.get("/api/clients")
def list_clients(current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    return {
        "items": [
            _serialize_client(row)
            for row in _company_service().list_clients(actor_user_id=int(current_user["id"]))
        ]
    }


@app.post("/api/clients")
def create_client(
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        client, sync = _company_service().create_client(
            actor_user_id=int(current_user["id"]) if current_user.get("id") is not None else None,
            payload=payload,
        )
    except (ValueError, PermissionError) as exc:
        _crm_error(exc)
    return {"client": _serialize_client(client), "sync": sync}


@app.post("/api/clients/{client_id}/send-to-onec")
def send_client_to_onec(
    client_id: int,
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    _require_onec()
    try:
        client, sync = _company_service().send_client_to_onec(
            client_id,
            actor_user_id=int(current_user["id"]) if current_user.get("id") is not None else None,
        )
    except Exception as exc:
        _crm_error(exc)
    return {"client": _serialize_client(client), "sync": sync}


def _crm_context(
    current_user: dict[str, Any], requested_owner_id: int | None
) -> tuple[CrmRepository, int, int]:
    repo = CrmRepository(_company_service().db)
    owner_id = _crm_owner(repo, current_user, requested_owner_id)
    return repo, int(current_user["id"]), owner_id


def _serialize_crm_contact(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "name": row.get("name") or "",
        "position": row.get("position") or "",
        "email": row.get("email") or "",
        "phone": row.get("phone") or "",
        "isPrimary": bool(row.get("is_primary")),
        "createdAt": row.get("created_at") or "",
        "updatedAt": row.get("updated_at") or "",
    }


def _serialize_crm_event(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "kind": row.get("kind") or "comment",
        "body": row.get("body") or "",
        "authorUserId": row.get("author_user_id"),
        "authorName": row.get("author_name") or None,
        "createdAt": row.get("created_at") or "",
        "updatedAt": row.get("updated_at") or "",
    }


def _serialize_crm_client_note(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "body": row.get("body") or "",
        "updatedByUserId": row.get("updated_by_user_id"),
        "createdAt": row.get("created_at") or "",
        "updatedAt": row.get("updated_at") or "",
    }


def _serialize_crm_reminder(row: dict[str, Any]) -> dict[str, Any]:
    reminder = {
        "id": int(row["id"]),
        "clientId": int(row["crm_client_id"]),
        "dueAt": row.get("due_at") or "",
        "status": row.get("status") or "active",
        "createdAt": row.get("created_at") or "",
        "completedAt": row.get("completed_at") or "",
        "cancelledAt": row.get("cancelled_at") or "",
        "updatedAt": row.get("updated_at") or "",
    }
    if "history" in row:
        reminder["history"] = [
            {"oldDueAt": entry.get("old_due_at") or "", "newDueAt": entry.get("new_due_at") or "", "createdAt": entry.get("created_at") or ""}
            for entry in row["history"]
        ]
    if "client_label" in row:
        reminder["clientLabel"] = row.get("client_label") or ""
    return reminder


def _serialize_crm_audit(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "actorUserId": int(row["actor_user_id"]),
        "ownerUserId": int(row["owner_user_id"]),
        "clientId": int(row["crm_client_id"]),
        "action": row.get("action") or "",
        "reason": row.get("reason") or "",
        "createdAt": row.get("created_at") or "",
    }


def _serialize_crm_row_preference(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "tabId": int(row["tab_id"]),
        "clientId": int(row["crm_client_id"]),
        "colorKey": row.get("color_key"),
        "position": int(row.get("position") or 0),
        "orderVersion": int(row.get("order_version") or 0),
    }


def _serialize_crm_primary_row_preference(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "clientId": int(row["crm_client_id"]),
        "colorKey": row.get("color_key"),
        "position": int(row.get("position") or 0),
        "orderVersion": int(row.get("order_version") or 0),
    }


def _crm_client_values(payload: dict[str, Any]) -> dict[str, Any]:
    fields = {
        "documentName": "document_name", "fullName": "full_name", "inn": "inn", "kpp": "kpp",
        "city": "city", "website": "website", "email": "email", "phone": "phone",
        "notes": "notes", "contactPerson": "contact_person", "legalType": "legal_type",
        "telegram": "telegram", "maxLink": "max_link",
    }
    return {target: payload[source] for source, target in fields.items() if source in payload}


@app.get("/api/crm/tabs")
def list_crm_tabs(
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        return {"ownerId": resolved_owner_id, "items": [_serialize_crm_tab(row) for row in repo.list_tabs_for_actor(actor_id=actor_id, owner_id=resolved_owner_id)]}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/tabs", status_code=201)
def create_crm_tab(
    payload: dict[str, Any],
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        tab = repo.create_tab_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, name=str(payload.get("name") or ""))
        return {"tab": _serialize_crm_tab(tab)}
    except Exception as exc:
        _crm_error(exc)


@app.patch("/api/crm/tabs/{tab_id}")
def rename_crm_tab(
    tab_id: int,
    payload: dict[str, Any],
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        repo.rename_tab_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, tab_id=tab_id, name=str(payload.get("name") or ""))
        tab = repo.get_tab_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, tab_id=tab_id)
        return {"tab": _serialize_crm_tab(tab or {})}
    except Exception as exc:
        _crm_error(exc)


@app.delete("/api/crm/tabs/{tab_id}")
def delete_crm_tab(
    tab_id: int,
    replacement_tab_id: int = Query(..., alias="replacementTabId"),
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, bool]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        repo.delete_tab_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, tab_id=tab_id, replacement_tab_id=replacement_tab_id)
        return {"ok": True}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/tabs/{tab_id}/reorder")
def reorder_crm_tab(
    tab_id: int,
    payload: dict[str, Any],
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        result = repo.reorder_client_for_actor(
            actor_id=actor_id,
            owner_id=resolved_owner_id,
            tab_id=tab_id,
            client_id=int(payload.get("clientId")),
            before_client_id=int(payload["beforeClientId"]) if payload.get("beforeClientId") is not None else None,
            after_client_id=int(payload["afterClientId"]) if payload.get("afterClientId") is not None else None,
            expected_order_version=int(payload.get("expectedOrderVersion")),
        )
        return {"clientIds": result["client_ids"], "orderVersion": result["order_version"]}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/primary/reorder")
def reorder_primary_crm_clients(
    payload: dict[str, Any],
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        try:
            client_id = int(payload.get("clientId"))
            expected_order_version = int(payload.get("expectedOrderVersion"))
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail="Укажите клиента и ожидаемую версию порядка.") from exc
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        result = repo.reorder_primary_client_for_actor(
            actor_id=actor_id,
            owner_id=resolved_owner_id,
            client_id=client_id,
            before_client_id=int(payload["beforeClientId"]) if payload.get("beforeClientId") is not None else None,
            after_client_id=int(payload["afterClientId"]) if payload.get("afterClientId") is not None else None,
            expected_order_version=expected_order_version,
        )
        return {"clientIds": result["client_ids"], "orderVersion": result["order_version"]}
    except Exception as exc:
        _crm_error(exc)


def _crm_allocation(current_user, method, *args):
    service = _company_service()
    if service.onec_enabled:
        raise HTTPException(status_code=404, detail="Очередь клиентов недоступна для этой компании.")
    try:
        from stock_sync_web.bank_repository import BankRepository
        bank = BankRepository(service.db, service._storage_operation_root())
        repo = CrmAllocationRepository(service.db, refresh_pending=bank._refresh_pending)
        return getattr(repo, method)(int(current_user["id"]), *args)
    except (PermissionError, ValueError) as exc:
        _crm_error(exc)


@app.get("/api/crm/queue")
def crm_allocation_queue(current_user: dict[str, Any] = Depends(_get_current_user)):
    return _crm_allocation(current_user, "queue")


@app.post("/api/crm/distribution/preview")
def crm_allocation_preview(payload: dict[str, Any], current_user: dict[str, Any] = Depends(_get_current_user)):
    return _crm_allocation(current_user, "preview", payload)


@app.post("/api/crm/distribution")
def crm_allocation_commit(payload: dict[str, Any], current_user: dict[str, Any] = Depends(_get_current_user)):
    return _crm_allocation(current_user, "commit", payload, payload.get("idempotencyKey"))


@app.put("/api/crm/clients/{client_id}/allocation")
def crm_client_allocate(client_id: int, payload: dict[str, Any], current_user: dict[str, Any] = Depends(_get_current_user)):
    if set(payload) != {"managerId", "expectedManagerId"} or any(
        value is not None and (type(value) is not int or value < 1) for value in payload.values()
    ):
        raise HTTPException(status_code=400, detail="Укажите нового и текущего ответственного.")
    return _crm_allocation(current_user, "change", client_id, payload["managerId"], payload["expectedManagerId"])


@app.get("/api/crm/clients/{client_id}/allocation")
def crm_client_allocation_history(client_id: int, current_user: dict[str, Any] = Depends(_get_current_user)):
    return {"items": _crm_allocation(current_user, "history", client_id)}


@app.get("/api/crm/clients")
def list_crm_clients(
    owner_id: int | None = Query(None, alias="ownerId"),
    tab_id: int | None = Query(None, alias="tabId"),
    primary_only: bool = Query(False, alias="primaryOnly"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        cards = [
            card
            for card in repo.list_cards_for_actor(
                actor_id=actor_id, owner_id=resolved_owner_id, tab_id=tab_id, primary_only=primary_only
            )
            if bool(card.get("is_buyer"))
        ]
        client_ids = [int(card["id"]) for card in cards]
        work_owners_by_client_id = (
            repo.list_active_work_owners_for_client_ids(client_ids) if primary_only and not repo.db.crm_allocation_enabled else {}
        )
        contacts_by_client_id = repo.list_contacts_for_client_ids_for_actor(
            actor_id=actor_id,
            owner_id=resolved_owner_id,
            client_ids=client_ids,
        )
        company_metadata = None
        legacy_metadata = None
        if repo.db.crm_allocation_enabled:
            company_metadata = repo.list_company_workspace_metadata(
                actor_id=actor_id, owner_id=resolved_owner_id, client_ids=client_ids,
            )
        else:
            legacy_metadata = repo.list_legacy_workspace_metadata_for_actor(
                actor_id=actor_id, owner_id=resolved_owner_id, client_ids=client_ids, primary_only=primary_only,
            )
        last_contacts = repo.list_last_contacts_for_client_ids(
            client_ids, owner_id=None if repo.db.crm_allocation_enabled else resolved_owner_id,
        )
        items = []
        primary_order_version = 0
        for card in cards:
            client_id = int(card["id"])
            if company_metadata is not None:
                metadata = company_metadata.get(client_id)
                if metadata is None:
                    continue
                assignment = {"id": metadata["assignment_id"], "tab_id": metadata["tab_id"]} if metadata["assignment_id"] is not None else None
                tab = {"name": metadata["tab_name"]} if assignment else None
                version = metadata["version"]
                preference = metadata if metadata["crm_client_id"] is not None else None
                primary_preference = None
            else:
                metadata = legacy_metadata[client_id]
                assignment = metadata["assignment"]
                tab = metadata["tab"]
                version = metadata["version"]
                preference = metadata["row_preference"]
                primary_preference = metadata["primary_row_preference"]
            if primary_preference:
                primary_order_version = max(primary_order_version, int(primary_preference.get("order_version") or 0))
            items.append(_serialize_crm_client(
                card,
                assignment,
                tab,
                version=version,
                row_preference=preference,
                primary_row_preference=primary_preference,
                work_owners=work_owners_by_client_id.get(int(card["id"])),
                contacts=contacts_by_client_id.get(int(card["id"]), []),
                last_contact=last_contacts.get(client_id),
            ))
        result: dict[str, Any] = {"ownerId": resolved_owner_id, "items": items}
        if primary_only:
            result["orderVersion"] = primary_order_version
        return result
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients", status_code=201)
def create_crm_client(
    payload: dict[str, Any],
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        values = _crm_client_values(payload)
        initial_contact = {
            "name": str(values.pop("contact_person", "") or ""),
            "email": str(values.pop("email", "") or ""),
            "phone": str(values.pop("phone", "") or ""),
        }
        initial_comment = str(values.pop("notes", "") or "")
        card, assignment, work_tab = repo.create_local_lead_for_actor(
            actor_id=actor_id, owner_id=resolved_owner_id, values=values,
            initial_contact=initial_contact, initial_comment=initial_comment,
        )
        version = repo.get_card_version_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=int(card["id"]))
        return {"ownerId": resolved_owner_id, "client": _serialize_crm_client(card, assignment, work_tab, version=version), "assignment": _serialize_crm_assignment(assignment, work_tab)}
    except Exception as exc:
        _crm_error(exc)


@app.get("/api/crm/clients/{client_id}")
def get_crm_client(
    client_id: int,
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        card = repo.get_card_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id)
        if not card:
            raise ValueError("Клиент не найден.")
        assignment = repo.get_assignment_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id)
        tab = repo.get_tab_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, tab_id=int(assignment["tab_id"])) if assignment else None
        version = repo.get_card_version_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id)
        preference = repo.get_row_preference_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, tab_id=int(assignment["tab_id"]), client_id=client_id) if assignment else None
        return {"ownerId": resolved_owner_id, "client": _serialize_crm_client(card, assignment, tab, version=version, row_preference=preference)}
    except Exception as exc:
        _crm_error(exc)


@app.patch("/api/crm/clients/{client_id}")
def update_crm_client(
    client_id: int,
    payload: dict[str, Any],
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        expected_version = int(payload.get("expectedVersion"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Укажите ожидаемую версию карточки.")
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        card, version = repo.update_card_for_actor(
            actor_id=actor_id,
            owner_id=resolved_owner_id,
            client_id=client_id,
            values=_crm_client_values(payload),
            expected_version=expected_version,
        )
        assignment = repo.get_assignment_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id)
        tab = repo.get_tab_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, tab_id=int(assignment["tab_id"])) if assignment else None
        return {"ownerId": resolved_owner_id, "client": _serialize_crm_client(card, assignment, tab, version=version)}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/link-existing")
def confirm_existing_onec_link(
    client_id: int,
    payload: dict[str, Any],
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        counterparty_id = int(payload.get("counterpartyId"))
        expected_version = int(payload.get("expectedVersion"))
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=400, detail="Укажите контрагента и ожидаемую версию карточки.") from exc
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        card, version = repo.confirm_link_for_actor(
            actor_id=actor_id,
            owner_id=resolved_owner_id,
            client_id=client_id,
            counterparty_id=counterparty_id,
            expected_version=expected_version,
        )
        assignment = repo.get_assignment_for_actor(
            actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id
        )
        tab = (
            repo.get_tab_for_actor(
                actor_id=actor_id, owner_id=resolved_owner_id, tab_id=int(assignment["tab_id"])
            )
            if assignment
            else None
        )
        return {
            "ownerId": resolved_owner_id,
            "client": _serialize_crm_client(card, assignment, tab, version=version),
        }
    except Exception as exc:
        _crm_error(exc)


@app.get("/api/crm/clients/{client_id}/link-candidates")
def list_existing_onec_link_candidates(
    client_id: int,
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        candidates = repo.list_link_candidates_for_actor(
            actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id
        )
        return {"items": [_serialize_crm_link_candidate(candidate) for candidate in candidates]}
    except Exception as exc:
        _crm_error(exc)


@app.get("/api/crm/clients/{client_id}/sync-conflicts")
def list_crm_sync_conflicts(
    client_id: int,
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        conflicts = repo.list_sync_conflicts_for_actor(
            actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id
        )
        return {"ownerId": resolved_owner_id, "items": [_serialize_crm_sync_conflict(conflict) for conflict in conflicts]}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/sync-conflicts/{conflict_id}/resolve")
def resolve_crm_sync_conflict(
    client_id: int,
    conflict_id: int,
    payload: dict[str, Any],
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    choice = str(payload.get("choice") or "")
    if choice not in {"local", "remote"}:
        raise HTTPException(status_code=400, detail="Выберите локальное значение или значение из 1С.")
    expected_updated_at = str(payload.get("expectedUpdatedAt") or "").strip()
    if not expected_updated_at:
        raise HTTPException(status_code=400, detail="Укажите актуальную версию конфликта.")
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        card = repo.resolve_sync_conflict_for_actor(
            actor_id=actor_id,
            owner_id=resolved_owner_id,
            client_id=client_id,
            conflict_id=conflict_id,
            choice=choice,
            expected_updated_at=expected_updated_at,
        )
        assignment = repo.get_assignment_for_actor(
            actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id
        )
        tab = (
            repo.get_tab_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, tab_id=int(assignment["tab_id"]))
            if assignment
            else None
        )
        version = repo.get_card_version_for_actor(
            actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id
        )
        return {"ownerId": resolved_owner_id, "client": _serialize_crm_client(card, assignment, tab, version=version)}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/send-to-onec")
def send_crm_client_to_onec(
    client_id: int,
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        repo._require_workspace_write(actor_id, resolved_owner_id)
        with repo.db.connect() as conn:
            repo._require_personal_access(conn, actor_id, resolved_owner_id, client_id)
        raise ValueError(CRM_LOCAL_ONLY_POLICY_MESSAGE)
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/retry-onec")
def retry_crm_client_onec_create(
    client_id: int,
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        repo._require_workspace_write(actor_id, resolved_owner_id)
        with repo.db.connect() as conn:
            repo._require_personal_access(conn, actor_id, resolved_owner_id, client_id)
        raise ValueError(CRM_LOCAL_ONLY_POLICY_MESSAGE)
    except Exception as exc:
        _crm_error(exc)


async def _import_crm_excel_upload(*, preview: bool, file: UploadFile, target_tab_id: int | None,
                                   new_tab_name: str | None, include_existing_clients: bool,
                                   owner_id: int | None, current_user: dict[str, Any]) -> dict[str, Any]:
    repo, actor_id, resolved_owner = _crm_context(current_user, owner_id)
    try:
        repo._require_workspace_write(actor_id, resolved_owner)
        content = await _read_upload_with_limit(file)
        method = repo.preview_excel_import_for_actor if preview else repo.import_excel_for_actor
        return method(actor_id=actor_id, owner_id=resolved_owner, content=content,
                      target_tab_id=target_tab_id, new_tab_name=new_tab_name,
                      include_existing_clients=include_existing_clients)
    except ImportValidationError as exc:
        raise HTTPException(status_code=400, detail=exc.preview) from exc
    except (PermissionError, ValueError) as exc:
        _crm_error(exc)
    raise AssertionError("unreachable")


@app.post("/api/crm/import/preview")
async def preview_crm_excel_import(
    file: UploadFile = File(...), target_tab_id: int | None = Form(None, alias="targetTabId"),
    new_tab_name: str | None = Form(None, alias="newTabName"),
    include_existing_clients: bool = Form(True, alias="includeExistingClients"),
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    return await _import_crm_excel_upload(preview=True, file=file, target_tab_id=target_tab_id,
                                        new_tab_name=new_tab_name, include_existing_clients=include_existing_clients,
                                        owner_id=owner_id, current_user=current_user)


@app.post("/api/crm/import")
async def import_crm_excel(
    file: UploadFile = File(...), target_tab_id: int | None = Form(None, alias="targetTabId"),
    new_tab_name: str | None = Form(None, alias="newTabName"),
    include_existing_clients: bool = Form(True, alias="includeExistingClients"),
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    return await _import_crm_excel_upload(preview=False, file=file, target_tab_id=target_tab_id,
                                        new_tab_name=new_tab_name, include_existing_clients=include_existing_clients,
                                        owner_id=owner_id, current_user=current_user)


def _crm_export_response(
    current_user: dict[str, Any], owner_id: int | None, scope: str,
    tab_id: int | None, ordered_ids: list[int] | None = None,
) -> StreamingResponse:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        clients, contacts, calls = repo.collect_export_for_actor(
            actor_id=actor_id, owner_id=resolved_owner_id, tab_id=tab_id,
            primary_only=scope == "view" and tab_id is None, ordered_ids=ordered_ids,
        )
        content = build_crm_export_xlsx(client_rows=clients, contact_rows=contacts, call_rows=calls)
        name = {"all": "Все доступные клиенты", "tab": "Личная вкладка", "view": "Текущий срез"}[scope]
        filename = f"{name} {datetime.now():%Y-%m-%d}.xlsx"
        return StreamingResponse(
            iter([content]),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={**_download_headers(filename), "Cache-Control": "no-store"},
        )
    except Exception as exc:
        _crm_error(exc)
    raise AssertionError("unreachable")


@app.get("/api/crm/export")
def export_crm_clients(
    scope: str = Query("all"),
    tab_id: int | None = Query(None, alias="tabId"),
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> StreamingResponse:
    normalized_scope = scope.strip().lower()
    if normalized_scope not in {"all", "tab"}:
        raise HTTPException(400, "Область выгрузки должна быть all или tab.")
    if normalized_scope == "tab" and tab_id is None:
        raise HTTPException(400, "Для выгрузки вкладки укажите tabId.")
    return _crm_export_response(current_user, owner_id, normalized_scope, tab_id if normalized_scope == "tab" else None)


@app.post("/api/crm/export")
async def export_crm_current_view(
    request: Request,
    tab_id: int | None = Query(None, alias="tabId"),
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> StreamingResponse:
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "Список клиентов превышает допустимый размер.")
        body.extend(chunk)
    try:
        payload = json.loads(body)
    except ValueError:
        raise HTTPException(400, "Передайте список клиентов текущего среза.") from None
    ordered_ids = payload.get("clientIds") if isinstance(payload, dict) else None
    if (
        not isinstance(ordered_ids, list)
        or payload.keys() != {"clientIds"}
        or len(ordered_ids) >= 1_048_576
        or any(type(client_id) is not int or not 0 < client_id <= 2**63 - 1 for client_id in ordered_ids)
        or len(ordered_ids) != len(set(ordered_ids))
    ):
        raise HTTPException(400, "Передайте список клиентов текущего среза без повторов.")
    return await run_in_threadpool(_crm_export_response, current_user, owner_id, "view", tab_id, ordered_ids)


@app.post("/api/crm/clients/{client_id}/contacts", status_code=201)
def add_crm_contact(client_id: int, payload: dict[str, Any], owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        contact = repo.add_contact_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id, name=str(payload.get("name") or ""), position=str(payload.get("position") or ""), email=str(payload.get("email") or ""), phone=str(payload.get("phone") or ""), is_primary=bool(payload.get("isPrimary", False)))
        return {"contact": _serialize_crm_contact(contact)}
    except Exception as exc:
        _crm_error(exc)


@app.get("/api/crm/clients/{client_id}/contacts")
def list_crm_contacts(client_id: int, owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        return {"items": [_serialize_crm_contact(row) for row in repo.list_contacts_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id)]}
    except Exception as exc:
        _crm_error(exc)


@app.patch("/api/crm/clients/{client_id}/contacts/{contact_id}")
def update_crm_contact(client_id: int, contact_id: int, payload: dict[str, Any], owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        contact = repo.update_contact_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id, contact_id=contact_id, name=str(payload.get("name") or ""), position=str(payload.get("position") or "") if "position" in payload else None, email=str(payload.get("email") or ""), phone=str(payload.get("phone") or ""), is_primary=bool(payload.get("isPrimary", False)))
        return {"contact": _serialize_crm_contact(contact)}
    except Exception as exc:
        _crm_error(exc)


@app.delete("/api/crm/clients/{client_id}/contacts/{contact_id}")
def delete_crm_contact(client_id: int, contact_id: int, owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, bool]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        repo.delete_contact_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id, contact_id=contact_id)
        return {"ok": True}
    except Exception as exc:
        _crm_error(exc)


@app.get("/api/crm/clients/{client_id}/note")
def get_crm_client_note(client_id: int, owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        note = repo.get_client_note_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id)
        return {"note": _serialize_crm_client_note(note) if note else None}
    except Exception as exc:
        _crm_error(exc)


@app.put("/api/crm/clients/{client_id}/note")
def save_crm_client_note(client_id: int, payload: dict[str, Any], owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        note = repo.save_client_note_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id, body=str(payload.get("body") or ""))
        return {"note": _serialize_crm_client_note(note)}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/events", status_code=201)
def add_crm_event(client_id: int, payload: dict[str, Any], owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        event = repo.add_event_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id, kind=str(payload.get("kind") or "call"), body=str(payload.get("body") or ""))
        return {"event": _serialize_crm_event(event)}
    except Exception as exc:
        _crm_error(exc)


app.include_router(create_request_deals_router(get_requests_context))
app.include_router(create_request_offers_router(get_requests_context, MAIL_BRIDGE, _extract_bearer_token))


def _crm_pipeline(method, current_user, *args, **kwargs):
    from stock_sync_web.crm_pipeline import CrmPipelineRepository

    service = _company_service()
    if service.onec_enabled:
        raise HTTPException(404, "Воронка CRM недоступна для этой компании.")
    try:
        return getattr(CrmPipelineRepository(service.db), method)(int(current_user["id"]), *args, **kwargs)
    except (PermissionError, ValueError) as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/calls", status_code=201)
def save_crm_call(client_id: int, payload: dict[str, Any], current_user: dict[str, Any] = Depends(_get_current_user)):
    return _crm_pipeline("save_call", current_user, client_id, payload)


def _phone_status_db(context: CompanyContext):
    if not context.service.db.crm_allocation_enabled:
        raise HTTPException(404, "Отметки телефонов недоступны для этой компании.")
    return context.service.db


@app.get("/api/crm/clients/{client_id}/phone-statuses")
def get_crm_phone_statuses(client_id: int, context: CompanyContext = Depends(_get_company_context)):
    try:
        statuses = list_phone_statuses(_phone_status_db(context), int(context.actor["id"]), client_id)
    except PermissionError as exc:
        _crm_error(exc)
    return {"statuses": statuses}


@app.put("/api/crm/clients/{client_id}/phone-statuses")
def update_crm_phone_status(
    client_id: int, payload: dict[str, Any], context: CompanyContext = Depends(_get_company_context),
):
    try:
        statuses = set_phone_status(
            _phone_status_db(context), int(context.actor["id"]), client_id, payload.get("phone"), payload.get("status"),
        )
    except (PermissionError, ValueError) as exc:
        _crm_error(exc)
    return {"statuses": statuses}


@app.get("/api/crm/clients/{client_id}/deals")
def list_crm_deals(client_id: int, current_user: dict[str, Any] = Depends(_get_current_user)):
    return _crm_pipeline("list_deals", current_user, client_id)


@app.post("/api/crm/clients/{client_id}/deals", status_code=201)
def create_crm_deal(client_id: int, payload: dict[str, Any], current_user: dict[str, Any] = Depends(_get_current_user)):
    return _crm_pipeline("save_deal", current_user, client_id, payload)


@app.put("/api/crm/clients/{client_id}/deals/{deal_id}")
def update_crm_deal(client_id: int, deal_id: int, payload: dict[str, Any], current_user: dict[str, Any] = Depends(_get_current_user)):
    return _crm_pipeline("save_deal", current_user, client_id, payload, deal_id)


@app.get("/api/crm/manager-activity")
def get_crm_manager_activity(
    start: date | None = None,
    end: date | None = None,
    manager_id: int | None = Query(None, alias="managerId", ge=1),
    kind: ActivityKind = "all",
    page: int = Query(1, ge=1),
    page_size: int = Query(25, alias="pageSize", ge=1, le=100),
    include_items: bool = Query(True, alias="includeItems"),
    context: CompanyContext = Depends(_get_company_context),
):
    return _crm_pipeline("report", context.actor, context.timezone, start, end,
                         manager_id=manager_id, kind=kind, page=page, page_size=page_size, include_items=include_items)


@app.get("/api/crm/clients/{client_id}/events")
def list_crm_events(client_id: int, owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        return {"items": [_serialize_crm_event(row) for row in repo.list_events_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id)]}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/reminders", status_code=201)
def add_crm_reminder(client_id: int, payload: dict[str, Any], owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        reminder = repo.add_reminder_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id, due_at=str(payload.get("dueAt") or ""))
        return {"reminder": _serialize_crm_reminder(reminder)}
    except Exception as exc:
        _crm_error(exc)


@app.get("/api/crm/reminders")
def list_crm_reminders(owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        return {"ownerId": resolved_owner_id, "items": [_serialize_crm_reminder(row) for row in repo.list_reminders_for_actor(actor_id=actor_id, owner_id=resolved_owner_id)]}
    except Exception as exc:
        _crm_error(exc)


@app.get("/api/crm/reminders/due")
def list_current_user_due_crm_reminders(
    now: str | None = Query(None), current_user: dict[str, Any] = Depends(_get_current_user)
) -> dict[str, Any]:
    try:
        actor_id = int(current_user["id"])
        repo = CrmRepository(_company_service().db)
        at = now or datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
        return {"items": [_serialize_crm_reminder(row) for row in repo.list_due_reminders_for_current_actor(actor_id=actor_id, now_utc=at)]}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/reminders/{reminder_id}/reschedule")
def reschedule_crm_reminder(
    reminder_id: int,
    payload: dict[str, Any],
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    expected_updated_at = str(payload.get("expectedUpdatedAt") or "").strip()
    if not expected_updated_at:
        raise HTTPException(status_code=400, detail="Укажите актуальную версию напоминания.")
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        reminder = repo.reschedule_reminder_for_actor(
            actor_id=actor_id,
            owner_id=resolved_owner_id,
            reminder_id=reminder_id,
            due_at=str(payload.get("dueAt") or ""),
            expected_updated_at=expected_updated_at,
        )
        return {"ownerId": resolved_owner_id, "reminder": _serialize_crm_reminder(reminder)}
    except Exception as exc:
        _crm_error(exc)
    raise AssertionError("unreachable")


def _transition_crm_reminder(
    reminder_id: int,
    payload: dict[str, Any],
    owner_id: int | None,
    current_user: dict[str, Any],
    *,
    action: str,
) -> dict[str, Any]:
    expected_updated_at = str(payload.get("expectedUpdatedAt") or "").strip()
    if not expected_updated_at:
        raise HTTPException(status_code=400, detail="Укажите актуальную версию напоминания.")
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        if action == "complete":
            reminder = repo.complete_reminder_for_actor(
                actor_id=actor_id,
                owner_id=resolved_owner_id,
                reminder_id=reminder_id,
                expected_updated_at=expected_updated_at,
            )
        else:
            reminder = repo.cancel_reminder_for_actor(
                actor_id=actor_id,
                owner_id=resolved_owner_id,
                reminder_id=reminder_id,
                expected_updated_at=expected_updated_at,
            )
        return {"ownerId": resolved_owner_id, "reminder": _serialize_crm_reminder(reminder)}
    except Exception as exc:
        _crm_error(exc)
    raise AssertionError("unreachable")


@app.post("/api/crm/reminders/{reminder_id}/complete")
def complete_crm_reminder(
    reminder_id: int,
    payload: dict[str, Any],
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    return _transition_crm_reminder(reminder_id, payload, owner_id, current_user, action="complete")


@app.post("/api/crm/reminders/{reminder_id}/cancel")
def cancel_crm_reminder(
    reminder_id: int,
    payload: dict[str, Any],
    owner_id: int | None = Query(None, alias="ownerId"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    return _transition_crm_reminder(reminder_id, payload, owner_id, current_user, action="cancel")


@app.post("/api/crm/clients/{client_id}/move")
def move_crm_client(client_id: int, payload: dict[str, Any], owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        tab_id = int(payload.get("tabId"))
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        assignment = repo.move_client(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id, tab_id=tab_id)
        tab = repo.get_tab_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, tab_id=tab_id)
        return {"assignment": _serialize_crm_assignment(assignment, tab)}
    except Exception as exc:
        _crm_error(exc)


@app.put("/api/crm/clients/{client_id}/row-preference")
def save_crm_row_preference(client_id: int, payload: dict[str, Any], owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        repo._require_workspace_write(actor_id, resolved_owner_id)
        tab_id = int(payload.get("tabId"))
        expected_order_version = int(payload.get("expectedOrderVersion"))
        color_key = payload.get("colorKey")
        if color_key is not None:
            color_key = str(color_key)
        preference = repo.set_row_preference_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, tab_id=tab_id, client_id=client_id, color_key=color_key, expected_order_version=expected_order_version)
        return {"preference": _serialize_crm_row_preference(preference or {})}
    except Exception as exc:
        _crm_error(exc)


@app.put("/api/crm/clients/{client_id}/primary-row-preference")
def save_crm_primary_row_preference(client_id: int, payload: dict[str, Any], owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        color_key = payload.get("colorKey")
        if color_key is not None:
            color_key = str(color_key)
        try:
            expected_order_version = int(payload.get("expectedOrderVersion"))
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail="Укажите ожидаемую версию порядка.") from exc
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        preference = repo.set_primary_row_color_for_actor(
            actor_id=actor_id,
            owner_id=resolved_owner_id,
            client_id=client_id,
            color_key=color_key,
            expected_order_version=expected_order_version,
        )
        return {"preference": _serialize_crm_primary_row_preference(preference or {})}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/archive")
def archive_crm_client(client_id: int, payload: dict[str, Any], owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, bool]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        repo.archive_assignment(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id, reason=str(payload.get("reason") or ""))
        return {"ok": True}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/primary-archive")
def archive_primary_crm_client(
    client_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, bool]:
    try:
        if str(current_user.get("role") or "") != "admin":
            raise PermissionError("Доступно только администратору.")
        repo = CrmRepository(_company_service().db)
        repo.archive_primary_client(
            actor_id=int(current_user["id"]),
            client_id=client_id,
            reason=str(payload.get("reason") or ""),
        )
        return {"ok": True}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/primary-restore")
def restore_primary_crm_client(
    client_id: int,
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, bool]:
    try:
        if str(current_user.get("role") or "") != "admin":
            raise PermissionError("Доступно только администратору.")
        repo = CrmRepository(_company_service().db)
        repo.restore_primary_client(actor_id=int(current_user["id"]), client_id=client_id)
        return {"ok": True}
    except Exception as exc:
        _crm_error(exc)


@app.get("/api/crm/primary-archive")
def list_primary_crm_archive(
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        if not can_view_admin_data(current_user):
            raise PermissionError("Доступно только администратору.")
        repo = CrmRepository(_company_service().db)
        archive = repo.list_archived_primary_clients_for_actor(actor_id=int(current_user["id"]))
        return {
            "items": [_serialize_primary_crm_archive_client(row) for row in archive["clients"]],
            "activeCount": archive["active_count"],
            "archivedCount": archive["archived_count"],
        }
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/local-archive")
def archive_local_crm_client(client_id: int, payload: dict[str, Any], owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, bool | int]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        if str(current_user.get("role") or "") != "admin":
            raise PermissionError("Доступно только администратору.")
        try:
            expected_version = int(payload.get("expectedVersion"))
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail="Укажите ожидаемую версию карточки.") from exc
        version = repo.archive_local_client(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id, reason=str(payload.get("reason") or ""), expected_version=expected_version)
        return {"ok": True, "version": version}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/local-restore")
def restore_local_crm_client(client_id: int, payload: dict[str, Any], owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, bool | int]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        if str(current_user.get("role") or "") != "admin":
            raise PermissionError("Доступно только администратору.")
        try:
            expected_version = int(payload.get("expectedVersion"))
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail="Укажите ожидаемую версию карточки.") from exc
        version = repo.restore_local_client(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id, expected_version=expected_version)
        return {"ok": True, "version": version}
    except Exception as exc:
        _crm_error(exc)


@app.delete("/api/crm/clients/{client_id}/assignment")
def remove_crm_assignment(client_id: int, owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, bool]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        repo.remove_assignment_for_admin(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id)
        return {"ok": True}
    except Exception as exc:
        _crm_error(exc)


@app.post("/api/crm/clients/{client_id}/restore")
def restore_crm_client(client_id: int, owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, bool]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        repo.restore_assignment(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id)
        return {"ok": True}
    except Exception as exc:
        _crm_error(exc)


@app.get("/api/crm/clients/{client_id}/audit")
def list_crm_audit(client_id: int, owner_id: int | None = Query(None, alias="ownerId"), current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    try:
        repo, actor_id, resolved_owner_id = _crm_context(current_user, owner_id)
        return {"items": [_serialize_crm_audit(row) for row in repo.list_audit_actions_for_actor(actor_id=actor_id, owner_id=resolved_owner_id, client_id=client_id)]}
    except Exception as exc:
        _crm_error(exc)


@app.get("/api/commercial-offers")
def list_commercial_offers(current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    rows = _company_service().list_commercial_offers_for_user(
        user_id=int(current_user["id"]),
        is_admin=can_view_admin_data(current_user),
    )
    states = _offer_states(rows, current_user)
    return {"items": [_serialize_commercial_offer(row, states.get(int(row["id"]))) for row in rows]}


@app.post("/api/commercial-offers/from-excel")
async def create_commercial_offer_from_excel(
    client_source: str = Form("manual", alias="clientSource"),
    client_id: str | None = Form(None, alias="clientId"),
    client_name: str = Form("", alias="clientName"),
    notes: str = Form(""),
    file: UploadFile = File(...),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    suffix = Path(file.filename or "commercial_offer.xlsx").suffix or ".xlsx"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        temp_path = Path(tmp.name)
        tmp.write(await _read_upload_with_limit(file))
    try:
        try:
            bundle = _company_service().create_commercial_offer_from_excel(
                source_path=temp_path,
                original_filename=file.filename or "commercial_offer.xlsx",
                client_source=client_source,
                client_id=_parse_optional_client_id(client_id),
                client_name=client_name,
                notes=notes,
                created_by_user_id=int(current_user["id"]),
            )
        except Exception as exc:
            _crm_error(exc)
    finally:
        temp_path.unlink(missing_ok=True)
    return _serialize_commercial_offer_details(bundle, current_user)


@app.post("/api/commercial-offers/from-draft")
def create_commercial_offer_from_draft(
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    client_source = str(payload.get("clientSource") or "manual")
    client_id = _parse_optional_client_id(payload.get("clientId"))
    operation_key = payload.get("operationKey")
    request_link = None
    request_id = payload.get("requestId")
    supply_answer_id = payload.get("supplyAnswerId")
    supply_snapshot_key = payload.get("supplySnapshotKey")
    if supply_answer_id is not None or supply_snapshot_key is not None:
        if (request_id is None or type(supply_answer_id) is not int or supply_answer_id <= 0
                or not isinstance(supply_snapshot_key, str) or re.fullmatch(r"[0-9a-f]{64}", supply_snapshot_key) is None):
            raise HTTPException(status_code=422, detail="Некорректные данные предпросмотра Excel.")
    if request_id is not None:
        if type(request_id) is not int or request_id <= 0:
            raise HTTPException(status_code=422, detail="Некорректная заявка.")
        if operation_key is None:
            raise HTTPException(status_code=422, detail="Не передан ключ операции.")
        context = _selected_context.get()
        if context is None:
            raise HTTPException(status_code=404, detail="Заявка не найдена.")
        request_link = RequestOfferLink(
            RequestBoard(context), request_id, client_source, client_id, supply_answer_id, supply_snapshot_key,
        )
    try:
        bundle = _company_service().create_commercial_offer_from_draft(
            client_source=client_source,
            client_id=client_id,
            client_name=str(payload.get("clientName") or "").strip(),
            notes=str(payload.get("notes") or "").strip(),
            lines=payload.get("lines") if isinstance(payload.get("lines"), list) else [],
            created_by_user_id=int(current_user["id"]),
            operation_key=operation_key,
            request_link=request_link,
        )
    except Exception as exc:
        _crm_error(exc)
    return _serialize_commercial_offer_details(bundle, current_user)


@app.get("/api/commercial-offers/{offer_id}")
def get_commercial_offer(
    offer_id: int,
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        bundle = _company_service().get_commercial_offer_for_user(
            offer_id=offer_id,
            user_id=int(current_user["id"]),
            is_admin=can_view_admin_data(current_user),
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    details = _serialize_commercial_offer_details(bundle, current_user)
    if bundle["offer"].get("request_id"):
        from stock_sync_web.incoming_mail_reply import confirmed_delivery_history
        history = confirmed_delivery_history(_company_service().db, offer_id)
        if history:
            details["emailDeliveries"] = history
    return details


@app.post("/api/commercial-offers/{offer_id}/mark-sent")
def mark_commercial_offer_sent(
    offer_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        bundle = _company_service().mark_commercial_offer_sent_for_user(
            offer_id=offer_id,
            user_id=int(current_user["id"]),
            is_admin=str(current_user.get("role") or "") == "admin",
            sent_to=str(payload.get("sentTo") or payload.get("sent_to") or "").strip(),
            notes=str(payload.get("notes") or "").strip(),
            actor_name=str(current_user.get("full_name") or current_user.get("username") or current_user["id"]),
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return _serialize_commercial_offer_details(bundle, current_user)


def _offer_actions() -> OfferActions:
    return OfferActions(_company_service())


def _offer_response(bundle: dict[str, Any], current_user: dict[str, Any]) -> dict[str, Any]:
    return {"offer": _serialize_commercial_offer_details(bundle, current_user)["offer"]}


@app.get("/api/commercial-offers/{offer_id}/callback-assignees")
def list_commercial_offer_callback_assignees(
    offer_id: int,
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    """Только admin: сотрудники компании (admin/менеджер), которые видят КП и могут вести его перезвон."""
    return _offer_actions().callback_assignees(current_user, offer_id)


@app.post("/api/commercial-offers/{offer_id}/callback")
def schedule_commercial_offer_callback(
    offer_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    assignee_id = payload.get("assigneeId")
    if assignee_id is not None and (type(assignee_id) is not int or assignee_id <= 0):
        raise HTTPException(status_code=422, detail="Выберите активного сотрудника компании.")
    return _offer_actions().schedule_callback(
        current_user, offer_id, payload.get("dueAt"), assignee_id, payload.get("operationKey"),
    )


@app.post("/api/commercial-offers/{offer_id}/callback/complete")
def complete_commercial_offer_callback(
    offer_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    return _offer_actions().complete_callback(
        current_user, offer_id, payload.get("result"), payload.get("expectedUpdatedAt"),
    )


@app.post("/api/commercial-offers/{offer_id}/close")
def close_commercial_offer(
    offer_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    bundle = _offer_actions().close(current_user, offer_id, payload.get("reason"), payload.get("note") or "")
    return _offer_response(bundle, current_user)


@app.post("/api/commercial-offers/{offer_id}/reopen")
def reopen_commercial_offer(
    offer_id: int,
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    return _offer_response(_offer_actions().reopen(current_user, offer_id), current_user)


@app.get("/api/commercial-offers/{offer_id}/acceptance")
def get_commercial_offer_acceptance(
    offer_id: int,
    context: CompanyContext = Depends(_get_company_context),
) -> dict[str, Any]:
    return OfferAcceptance(context).get(context.actor, offer_id)


@app.post("/api/commercial-offers/{offer_id}/acceptance")
def accept_commercial_offer(
    offer_id: int,
    payload: dict[str, Any],
    context: CompanyContext = Depends(_get_company_context),
) -> dict[str, Any]:
    return OfferAcceptance(context).accept(
        context.actor, offer_id, payload.get("lines"), payload.get("note") or "", payload.get("operationKey"),
    )


@app.post("/api/commercial-offers/{offer_id}/acceptance/revoke")
def revoke_commercial_offer_acceptance(
    offer_id: int,
    payload: dict[str, Any],
    context: CompanyContext = Depends(_get_company_context),
) -> dict[str, Any]:
    return OfferAcceptance(context).revoke(context.actor, offer_id, payload.get("acceptanceId"))


@app.get("/api/crm/offer-funnel")
def get_crm_offer_funnel(
    start: str | None = Query(None),
    end: str | None = Query(None),
    responsible_id: int | None = Query(None, ge=1),
    metric: str | None = Query(None),
    items: bool = Query(False),
    reason: str | None = Query(None),
    context: CompanyContext = Depends(_get_company_context),
) -> dict[str, Any]:
    return OfferFunnel(context).build(
        start=start, end=end, responsible_id=responsible_id, metric=metric, items=items, reason=reason,
    )


@app.get("/api/crm/action-queue")
def get_crm_action_queue(
    bucket: str | None = Query(None),
    responsible_id: int | None = Query(None, ge=1),
    only_stuck: bool = Query(False),
    context: CompanyContext = Depends(_get_company_context),
) -> dict[str, Any]:
    if bucket is not None and bucket not in ACTION_BUCKETS:
        raise HTTPException(status_code=422, detail="Неизвестная группа очереди.")
    return ActionQueue(context).build(bucket=bucket, responsible_id=responsible_id, only_stuck=only_stuck)


@app.get("/api/crm/home-summary")
def get_crm_home_summary(context: CompanyContext = Depends(_get_company_context)) -> dict[str, Any]:
    return CrmHomeSummary(context).build()


@app.delete("/api/commercial-offers/{offer_id}")
def delete_commercial_offer(
    offer_id: int,
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, bool]:
    if str(current_user.get("role") or "") != "admin":
        raise HTTPException(status_code=403, detail="Доступно только администратору.")
    try:
        _company_service().delete_commercial_offer_for_admin(offer_id=offer_id)
    except CommercialOfferDeleteBlocked as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"ok": True}


@app.get("/api/commercial-offers/{offer_id}/download/{kind}")
def download_commercial_offer_file(
    offer_id: int,
    kind: str,
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> StreamingResponse:
    try:
        path, filename = _company_service().resolve_commercial_offer_file_for_user(
            offer_id=offer_id,
            user_id=int(current_user["id"]),
            is_admin=can_view_admin_data(current_user),
            kind=kind,
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return StreamingResponse(
        iter([path.read_bytes()]),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=_download_headers(filename),
    )


def _document_assistant():
    from stock_sync_web.assistant_service import DocumentAssistantService
    return DocumentAssistantService(_company_service())


def _schedule_document_extraction(background_tasks: BackgroundTasks, assistant, job_id: str) -> None:
    context = _selected_context.get()
    if context is None:
        background_tasks.add_task(assistant.run_extraction, job_id)
        return
    registry = get_company_registry()
    company_id = context.company_id

    def resolve_job_actor(user_id: int) -> dict[str, Any]:
        return registry.resolve({"id": user_id}, company_id).actor

    background_tasks.add_task(assistant.run_extraction, job_id, resolve_job_actor)

def _document_error(exc: Exception):
    from stock_sync_web.assistant_repository import DocumentConflict, DocumentNotFound, DocumentPermissionError
    from stock_sync_web.assistant_storage import UploadLimitError
    if isinstance(exc, HTTPException):
        raise exc
    if isinstance(exc, DocumentPermissionError):
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    if isinstance(exc, DocumentNotFound):
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if isinstance(exc, DocumentConflict):
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if isinstance(exc, UploadLimitError):
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    if isinstance(exc, ValueError):
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    # Converter, filesystem and database diagnostics must never become public paths/secrets.
    raise HTTPException(status_code=503, detail="Не удалось завершить работу с документом. Повторите после проверки хранилища администратором.") from exc


@app.post('/api/document-assistant/intake')
def document_assistant_intake(file: UploadFile=File(...),kind: str=Form(...),current_user: dict[str,Any]=Depends(_get_current_user)):
    try: return _document_assistant().intake(current_user,kind,file)
    except Exception as exc: _document_error(exc)


@app.post('/api/document-assistant/jobs')
def create_document_assistant_job(payload: dict[str,Any],background_tasks: BackgroundTasks,current_user: dict[str,Any]=Depends(_get_current_user)):
    try:
        assistant=_document_assistant()
        job=assistant.start_extraction(current_user,payload.get('kind'),payload.get('clientId'),payload.get('assetIds'))
        _schedule_document_extraction(background_tasks, assistant, job['id'])
        return job
    except Exception as exc: _document_error(exc)


@app.get('/api/document-assistant/jobs')
def list_document_assistant_jobs(client_id: int|None=Query(None,alias='clientId'),current_user: dict[str,Any]=Depends(_get_current_user)):
    try: return {'items':_document_assistant().list_extractions(current_user,client_id)}
    except Exception as exc: _document_error(exc)


@app.get('/api/document-assistant/jobs/{job_id}')
def get_document_assistant_job(job_id: str,background_tasks: BackgroundTasks,current_user: dict[str,Any]=Depends(_get_current_user)):
    try:
        assistant=_document_assistant(); job=assistant.get_extraction(current_user,job_id)
        if job['status']=='queued' and not is_observer_read(): _schedule_document_extraction(background_tasks, assistant, job_id)
        return job
    except Exception as exc: _document_error(exc)


@app.post('/api/document-assistant/jobs/{job_id}/confirm')
def confirm_document_assistant_job(job_id: str,payload: dict[str,Any],current_user: dict[str,Any]=Depends(_get_current_user)):
    try: return _document_assistant().confirm_extraction(current_user,job_id,payload.get('version'),payload.get('fields'),payload.get('operationKey'),payload.get('action'))
    except Exception as exc: _document_error(exc)


@app.post('/api/crm/clients/{client_id}/specifications')
def generate_client_specification(client_id: int,payload: dict[str,Any],current_user: dict[str,Any]=Depends(_get_current_user)):
    try:
        if set(payload)-{'invoiceJobId','operationKey','documentDate'}:raise ValueError('Неизвестные поля запроса спецификации.')
        return _document_assistant().generate_specification(current_user,client_id,payload.get('invoiceJobId'),payload.get('operationKey'),payload.get('documentDate'))
    except Exception as exc:_document_error(exc)


@app.post('/api/crm/clients/{client_id}/article-offers')
def generate_client_article_offer(client_id: int,payload: dict[str,Any],current_user: dict[str,Any]=Depends(_get_current_user)):
    try:
        _document_assistant()._require_assigned_client(current_user, client_id)
        if set(payload)-{'articlesJobId','operationKey','preview'}:raise ValueError('Неизвестные поля запроса коммерческого предложения.')
        preview = payload.get('preview', False)
        if type(preview) is not bool:
            raise ValueError('Выберите режим предпросмотра.')
        result=_document_assistant().generate_article_offer(current_user,client_id,payload.get('articlesJobId'),payload.get('operationKey'),preview=preview)
        return {'offer':_serialize_commercial_offer(result['offer']) if result['offer'] else None,
            'lines':[_serialize_commercial_offer_line(line) for line in result['lines']],
            'articleResolution':result['articleResolution'],'replayed':result['replayed'],
            **({'draftLines': result['draftLines']} if 'draftLines' in result else {})}
    except Exception as exc:_document_error(exc)


@app.get("/api/crm/clients/{client_id}/documents")
def list_client_documents(client_id: int, current_user: dict[str, Any] = Depends(_get_current_user)):
    try:
        return _document_assistant().list_documents(current_user, client_id)
    except Exception as exc:
        _document_error(exc)


@app.post("/api/crm/clients/{client_id}/document-assets")
def upload_client_document_asset(client_id: int, file: UploadFile = File(...), role: str = Form(...),
    document_id: int | None = Form(None, alias="documentId"), expected_version: int | None = Form(None, alias="expectedVersion"),
    current_user: dict[str, Any] = Depends(_get_current_user)):
    try:
        return _document_assistant().upload_asset(current_user, client_id, role, file, document_id, expected_version)
    except Exception as exc:
        _document_error(exc)


@app.get("/api/document-assets/{asset_id}/download")
def download_client_document_asset(asset_id: int, current_user: dict[str, Any] = Depends(_get_current_user)):
    try:
        content, asset = _document_assistant().read_asset(current_user, asset_id)
    except Exception as exc:
        _document_error(exc)
    return StreamingResponse(iter([content]), media_type=asset['mediaType'], headers={
        **_download_headers(asset['originalFilename']), 'X-Content-Type-Options':'nosniff', 'Cache-Control':'private, no-store'})


@app.delete("/api/document-assets/{asset_id}")
def delete_client_document_asset(asset_id: int, current_user: dict[str, Any] = Depends(_get_current_user)):
    try:
        _document_assistant().delete_asset(current_user, asset_id)
        return {"ok":True}
    except Exception as exc:
        _document_error(exc)


@app.post("/api/crm/clients/{client_id}/documents/import")
def import_client_document(client_id: int, payload: dict[str, Any], current_user: dict[str, Any] = Depends(_get_current_user)):
    try:
        asset_id=payload.get('assetId'); contract_id=payload.get('contractId'); version=payload.get('expectedVersion')
        if type(asset_id) is not int or asset_id<1 or (contract_id is not None and (type(contract_id) is not int or contract_id<1)) or (version is not None and (type(version) is not int or version<1)):
            raise ValueError('Некорректный файл, договор или версия.')
        return _document_assistant().import_document(current_user, client_id, payload.get('type'), asset_id,
            payload.get('number'), payload.get('date'), contract_id, version)
    except Exception as exc:
        _document_error(exc)


@app.post("/api/crm/clients/{client_id}/documents/{document_id}/versions")
def upload_client_document_version(client_id: int, document_id: int, file: UploadFile = File(...), role: str = Form(...),
    expected_version: int = Form(..., alias="expectedVersion"), current_user: dict[str, Any] = Depends(_get_current_user)):
    try:
        return _document_assistant().upload_version(current_user, client_id, document_id, role, file, expected_version)
    except Exception as exc:
        _document_error(exc)


@app.get("/api/documents")
def list_documents(current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    return {
        "items": [
            _serialize_document(row)
            for row in _company_service().list_documents_for_user(
                user_id=int(current_user["id"]),
                is_admin=can_view_admin_data(current_user),
            )
        ]
    }


@app.post("/api/documents")
def create_document(
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        document = _company_service().create_document(
            document_type=str(payload.get("documentType") or payload.get("document_type") or "").strip(),
            number=str(payload.get("number") or "").strip(),
            document_date=str(payload.get("documentDate") or payload.get("document_date") or "").strip(),
            client_source=str(payload.get("clientSource") or payload.get("client_source") or "").strip(),
            client_id=_parse_optional_client_id(payload.get("clientId") or payload.get("client_id")),
            commercial_offer_id=_parse_optional_client_id(
                payload.get("commercialOfferId") or payload.get("commercial_offer_id")
            ),
            correspondent_account=str(
                payload.get("correspondentAccount") or payload.get("correspondent_account") or ""
            ).strip(),
            notes=str(payload.get("notes") or "").strip(),
            signer_position=str(payload.get("signerPosition") or payload.get("signer_position") or "").strip(),
            created_by_user_id=int(current_user["id"]),
            is_admin=str(current_user.get("role") or "") == "admin",
        )
    except (OSError, sqlite3.Error) as exc:
        _document_error(exc)
    except Exception as exc:
        _crm_error(exc)
    return {"document": _serialize_document(document)}


@app.get("/api/documents/{document_id}")
def get_document(
    document_id: int,
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        document = _company_service().get_document_for_user(
            document_id=document_id,
            user_id=int(current_user["id"]),
            is_admin=can_view_admin_data(current_user),
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"document": _serialize_document(document)}


@app.get("/api/documents/{document_id}/download")
def download_document_file(
    document_id: int,
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> StreamingResponse:
    from stock_sync_web.vps_integrity import storage_operation_lock
    try:
        with storage_operation_lock(_company_service()._storage_operation_root()):
            path, filename = _company_service().resolve_document_file_for_user(
                document_id=document_id,
                user_id=int(current_user["id"]),
                is_admin=can_view_admin_data(current_user),
            )
            content = path.read_bytes()
    except OSError as exc:
        _document_error(exc)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ValueError as exc:
        from stock_sync_web.assistant_repository import DocumentConflict
        if isinstance(exc, DocumentConflict):
            _document_error(exc)
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return StreamingResponse(
        iter([content]),
        media_type=mimetypes.guess_type(filename)[0] or "application/octet-stream",
        headers={**_download_headers(filename), "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"},
    )


@app.delete("/api/documents/{document_id}")
def delete_document(
    document_id: int,
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        _company_service().delete_document_for_user(
            document_id=document_id,
            user_id=int(current_user["id"]),
            is_admin=str(current_user.get("role") or "") == "admin",
        )
    except Exception as exc:
        _document_error(exc)
    return {"ok": True}


@app.get("/api/warehouses")
def list_warehouses(current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    return {
        "items": [_serialize_warehouse(row) for row in _company_service().list_warehouses()]
    }


@app.post("/api/warehouses")
def create_warehouse(
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    parsed = _parse_warehouse_payload(payload)
    try:
        warehouse = _company_service().create_warehouse(
            name=parsed["name"],
            external_code=parsed["external_code"],
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"warehouse": _serialize_warehouse(warehouse)}


@app.patch("/api/warehouses/{warehouse_id}")
def rename_warehouse(
    warehouse_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    parsed = _parse_warehouse_payload(payload)
    try:
        warehouse = _company_service().rename_warehouse(warehouse_id, name=parsed["name"])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"warehouse": _serialize_warehouse(warehouse)}


@app.delete("/api/warehouses/{warehouse_id}")
def delete_warehouse(
    warehouse_id: int,
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    try:
        _company_service().delete_warehouse(warehouse_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True}


@app.patch("/api/warehouses/{warehouse_id}/client-price")
def set_warehouse_client_price(
    warehouse_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    if set(payload) != {"includeInClientPrice"} or type(payload.get("includeInClientPrice")) is not bool:
        raise HTTPException(status_code=422, detail="Укажите включение в клиентский прайс: true или false.")
    try:
        warehouse = _company_service().set_warehouse_client_price(warehouse_id, include=payload["includeInClientPrice"])
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"warehouse": _serialize_warehouse(warehouse)}


@app.get("/api/stock/catalog")
def stock_catalog(
    search: str = Query("", description="РџРѕРёСЃРє РїРѕ Р°СЂС‚РёРєСѓР»Сѓ Рё РЅР°Р·РІР°РЅРёСЋ"),
    category: str = Query("", description="РљР°С‚РµРіРѕСЂРёСЏ"),
    warehouse_id: int | None = Query(None, ge=1, description="Р›РѕРєР°Р»СЊРЅС‹Р№ СЃРєР»Р°Рґ"),
    only_in_stock: bool = Query(False, description="РўРѕР»СЊРєРѕ РІ РЅР°Р»РёС‡РёРё"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    sort_order: str = Query("newest", pattern="^(newest|oldest)$"),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    catalog = _company_service().get_stock_catalog(
        search=search,
        category=category,
        warehouse_id=warehouse_id,
        only_in_stock=only_in_stock,
        page=page,
        page_size=page_size,
        sort_order=sort_order,
    )
    return {
        "items": [_serialize_item(row) for row in catalog["items"]],
        "total": catalog["total"],
        "page": catalog["page"],
        "pageSize": catalog["page_size"],
        "categories": catalog["categories"],
        "groups": catalog["groups"],
        "summary": catalog["summary"],
    }


@app.get("/api/stock/items/{item_id}")
def stock_item(item_id: int, current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    item = _company_service().get_item(item_id)
    if item is None:
        return {"item": None}
    return {"item": _serialize_item(item)}


@app.post("/api/stock/items/{item_id}/add-stock")
def add_stock_to_item(
    item_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    item = _company_service().get_item(item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Товар не найден.")

    values = _parse_add_stock_payload(payload)
    try:
        updated_item = _company_service().add_item_stock(item_id=item_id, **values)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"item": _serialize_item(updated_item)}


@app.post("/api/stock/items/{item_id}/move-stock")
def move_stock_for_item(
    item_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    item = _company_service().get_item(item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Товар не найден.")

    values = _parse_move_stock_payload(payload)
    try:
        updated_item = _company_service().move_item_stock(item_id=item_id, **values)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"item": _serialize_item(updated_item)}


@app.post("/api/stock/items/{item_id}/writeoff-stock")
def writeoff_stock_for_item(
    item_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    item = _company_service().get_item(item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Товар не найден.")

    values = _parse_writeoff_stock_payload(payload)
    try:
        updated_item = _company_service().writeoff_item_stock(item_id=item_id, **values)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"item": _serialize_item(updated_item)}


@app.get("/api/price/template")
def price_template(current_user: dict[str, Any] = Depends(_get_current_user)) -> StreamingResponse:
    content = _company_service().create_template_bytes()
    return StreamingResponse(
        iter([content]),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="stock_template.xlsx"'},
    )


@app.get("/api/price/snapshot")
def price_snapshot(current_user: dict[str, Any] = Depends(_get_current_user)) -> StreamingResponse:
    content = _company_service().export_stock_snapshot_bytes()
    return StreamingResponse(
        iter([content]),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="stock_snapshot.xlsx"'},
    )


@app.get("/api/price/client-export")
def price_client_export(
    search: str = Query(default=""),
    category: str = Query(default=""),
    warehouse_id: int | None = Query(default=None),
    only_in_stock: bool = Query(default=False),
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> StreamingResponse:
    filename = _build_client_price_filename()
    content = _company_service().export_client_price_bytes(
        search=search,
        category=category,
        warehouse_id=warehouse_id,
        only_in_stock=only_in_stock,
    )
    return StreamingResponse(
        iter([content]),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


async def _save_price_import_upload(file: UploadFile) -> Path:
    suffix = Path(file.filename or "stock_import.xlsx").suffix or ".xlsx"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        temp_path = Path(tmp.name)
        tmp.write(await _read_upload_with_limit(file))
    return temp_path


@app.post("/api/price/import/preview")
async def preview_price_import(
    file: UploadFile = File(...),
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    temp_path = await _save_price_import_upload(file)
    try:
        return _company_service().preview_stock_excel(temp_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        temp_path.unlink(missing_ok=True)


@app.post("/api/price/import")
async def price_import(
    file: UploadFile = File(...),
    plan_hash: str = Form(alias="planHash"),
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, int]:
    temp_path = await _save_price_import_upload(file)
    try:
        try:
            result = _company_service().commit_stock_excel(temp_path, plan_hash)
        except ValueError as exc:
            status_code = 409 if "изменился" in str(exc) else 400
            raise HTTPException(status_code=status_code, detail=str(exc)) from exc
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=400, detail="Артикул уже связан с другим товаром. Проверьте файл и повторите импорт.") from exc
    finally:
        temp_path.unlink(missing_ok=True)
    return result


@app.post("/api/stock/items/{item_id}/quantity")
def update_stock_quantity(
    item_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    item = _company_service().get_item(item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Товар не найден.")
    try:
        quantity = float(payload.get("quantity"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Некорректное количество.")
    if not math.isfinite(quantity) or quantity < 0:
        raise HTTPException(status_code=400, detail="Количество должно быть конечным неотрицательным числом.")
    try:
        _company_service().set_stock_quantity(
            item_id,
            quantity,
            comment=str(payload.get("comment") or "").strip(),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    updated_item = _company_service().get_item(item_id)
    return {"item": _serialize_item(updated_item or item)}


@app.post("/api/stock/items")
def create_stock_item(
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    values = _parse_local_item_payload(payload)
    try:
        item = _company_service().create_local_item(**values)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"item": _serialize_item(item)}


@app.patch("/api/stock/items/{item_id}")
def update_stock_item(
    item_id: int,
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    existing_item = _company_service().get_item(item_id)
    if existing_item is None:
        raise HTTPException(status_code=404, detail="РўРѕРІР°СЂ РЅРµ РЅР°Р№РґРµРЅ.")

    values = _parse_local_item_payload(payload, allow_price_warehouse=True)
    try:
        updated_item = _company_service().update_local_item(item_id, **values)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if updated_item is None:
        raise HTTPException(status_code=404, detail="РўРѕРІР°СЂ РЅРµ РЅР°Р№РґРµРЅ РїРѕСЃР»Рµ РѕР±РЅРѕРІР»РµРЅРёСЏ.")
    return {"item": _serialize_item(updated_item)}


@app.delete("/api/stock/items/{item_id}")
def delete_stock_item(
    item_id: int,
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, int]:
    item = _company_service().get_item(item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="РўРѕРІР°СЂ РЅРµ РЅР°Р№РґРµРЅ.")
    return _company_service().delete_local_items([item_id])


@app.delete("/api/price/catalog")
def clear_price_catalog(current_user: dict[str, Any] = Depends(_get_admin_user)) -> dict[str, int]:
    return _company_service().delete_all_local_items()


@app.get("/api/orders")
def list_orders(current_user: dict[str, Any] = Depends(_get_current_user)) -> dict[str, Any]:
    client_ids: dict[int, int | None] = {}
    return {
        "items": [
            _serialize_order(row, client_ids)
            for row in _company_service().list_orders_for_user(
                user_id=int(current_user["id"]),
                is_admin=can_view_admin_data(current_user),
            )
        ]
    }


@app.get("/api/orders/{order_id}")
def get_order_details(
    order_id: int,
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        bundle = _company_service().get_order_details_for_user(
            order_id=order_id,
            user_id=int(current_user["id"]),
            is_admin=can_view_admin_data(current_user),
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return _serialize_order_details(bundle)


@app.post("/api/orders/{order_id}/writeoff")
def writeoff_order(
    order_id: int,
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    try:
        bundle = _company_service().writeoff_order_for_user(
            order_id=order_id,
            user_id=int(current_user["id"]),
            is_admin=str(current_user.get("role") or "") == "admin",
        )
    except ValueError as exc:
        message = str(exc)
        normalized_message = message.lower()
        status_code = 404 if "не найден" in normalized_message or "not found" in normalized_message else 400
        raise HTTPException(status_code=status_code, detail=message) from exc
    return _serialize_order_details(bundle)


@app.post("/api/orders/{order_id}/recover-onec")
def recover_order_onec(
    order_id: int,
    current_user: dict[str, Any] = Depends(_get_admin_user),
) -> dict[str, Any]:
    _require_onec()
    try:
        bundle = _company_service().recover_order_sync_for_admin(
            order_id=order_id,
            actor_user_id=int(current_user["id"]),
        )
    except OneCClientError as exc:
        raise _onec_http_exception(exc) from exc
    except ValueError as exc:
        message = str(exc)
        status_code = 404 if "not found" in message.lower() or "не найден" in message.lower() else 400
        raise HTTPException(status_code=status_code, detail=message) from exc
    return _serialize_order_details(bundle)


@app.post("/api/orders/send")
def create_and_send_order(
    payload: dict[str, Any],
    current_user: dict[str, Any] = Depends(_get_current_user),
) -> dict[str, Any]:
    _require_onec()
    values = _parse_order_payload(payload)
    try:
        order_id, onec_document = _company_service().create_and_sync_order(
            actor_user_id=int(current_user["id"]),
            onec_username=values["onec_username"],
            onec_password=values["onec_password"],
            counterparty_id=values["counterparty_id"],
            contract_id=values["contract_id"],
            organization_key=values["organization_key"],
            order_date=values["order_date"],
            comment=values["comment"],
            draft_lines=values["draft_lines"],
        )
    except OneCClientError as exc:
        raise _onec_http_exception(exc) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    orders = _company_service().list_orders_for_user(
        user_id=int(current_user["id"]),
        is_admin=str(current_user.get("role") or "") == "admin",
    )
    order_row = next((row for row in orders if int(row["id"]) == order_id), None)
    return {
        "orderId": order_id,
        "order": _serialize_order(order_row) if order_row else None,
        "onecDocument": {
            "refKey": onec_document.get("Ref_Key") or "",
            "number": onec_document.get("Number") or "",
            "date": onec_document.get("Date") or "",
        },
    }
