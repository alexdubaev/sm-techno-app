"""The observer role receives only explicitly reviewed, read-only operations."""

from contextlib import contextmanager
from contextvars import ContextVar


OBSERVER_READ_ROUTES = frozenset({
    "/api/auth/me",
    "/api/meta",
    "/api/requests",
    "/api/requests/stages",
    "/api/requests/{request_id}",
    "/api/requests/{request_id}/messages",
    "/api/requests/{request_id}/files/{file_id}",
    "/api/requests/{request_id}/deal",
    "/api/requests/{request_id}/lines",
    "/api/requests/{request_id}/offers",
    "/api/companies",
    "/api/companies/{company_id}/seller",
    "/api/companies/{company_id}/members",
    "/api/settings/system",
    "/api/users",
    "/api/crm/sync-status",
    "/api/references/counterparties",
    "/api/references/contracts",
    "/api/references/organizations",
    "/api/clients",
    "/api/crm/tabs",
    "/api/crm/queue",
    "/api/crm/primary-archive",
    "/api/crm/clients",
    "/api/crm/clients/{client_id}",
    "/api/crm/clients/{client_id}/allocation",
    "/api/crm/clients/{client_id}/link-candidates",
    "/api/crm/clients/{client_id}/sync-conflicts",
    "/api/crm/clients/{client_id}/contacts",
    "/api/crm/clients/{client_id}/note",
    "/api/crm/clients/{client_id}/phone-statuses",
    "/api/crm/clients/{client_id}/deals",
    "/api/crm/clients/{client_id}/events",
    "/api/crm/clients/{client_id}/audit",
    "/api/crm/clients/{client_id}/documents",
    "/api/crm/manager-activity",
    "/api/crm/action-queue",
    "/api/crm/offer-funnel",
    "/api/crm/home-summary",
    "/api/crm/reminders",
    "/api/crm/reminders/due",
    "/api/crm/export",
    "/api/commercial-offers",
    "/api/commercial-offers/{offer_id}",
    "/api/commercial-offers/{offer_id}/download/{kind}",
    "/api/commercial-offers/{offer_id}/acceptance",
    "/api/document-assistant/jobs",
    "/api/document-assistant/jobs/{job_id}",
    "/api/document-assets/{asset_id}/download",
    "/api/documents",
    "/api/documents/{document_id}",
    "/api/documents/{document_id}/download",
    "/api/warehouses",
    "/api/stock/catalog",
    "/api/stock/items/{item_id}",
    "/api/price/template",
    "/api/price/snapshot",
    "/api/price/client-export",
    "/api/orders",
    "/api/orders/{order_id}",
    "/api/manager/managers",
    "/api/manager/dashboard",
    "/api/manager/history",
    "/api/manager/snapshots",
    "/api/manager/snapshots/{snapshot_id}",
    "/api/manager/avatar/{manager_id}",
    "/api/admin/dashboard/sales",
    "/api/admin/dashboard/sales/entries",
    "/api/admin/dashboard/deepseek",
    "/api/admin/dashboard/deepseek/balance",
    "/api/bank-statements/accounts",
    "/api/bank-statements/uploads",
    "/api/bank-statements/uploads/{upload_id}",
    "/api/bank-statements/uploads/{upload_id}/file",
    "/api/bank-statements/sales/{kind}/{sale_id}",
    "/api/bank-statements/clients/search",
    "/api/bank-statements/clients/{client_id}",
})

_observer_id: ContextVar[int | None] = ContextVar("observer_read_user_id", default=None)


def is_observer_read() -> bool:
    return _observer_id.get() is not None


def is_observer_reader(actor_id: int) -> bool:
    return actor_id is not None and _observer_id.get() == actor_id


def can_view_admin_data(actor) -> bool:
    return actor.get("role") == "admin" or (
        actor.get("role") == "observer" and is_observer_reader(actor.get("id"))
    )


@contextmanager
def observer_read_scope(actor_id: int):
    token = _observer_id.set(actor_id)
    try:
        yield
    finally:
        _observer_id.reset(token)
