"""Authenticated, company-scoped HTTP surface for incoming-mail drafts."""

from __future__ import annotations

import asyncio
import logging
import re
import sqlite3
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from stock_sync_web.company_context import CompanyContext
from stock_sync_web import incoming_mail_excel as draft_excel
from stock_sync_web.incoming_mail_store import (
    MAX_ITEMS,
    MAX_MAILBOXES,
    UNSET,
    IncomingMailAccessDenied,
    IncomingMailConflict,
    IncomingMailInvalid,
    IncomingMailNotFound,
    request_line_inputs,
)
from stock_sync_web.request_board import CreateRequest, RequestBoard
from stock_sync_web.request_supply import RequestSupply, _due_at, _future_due


LOGGER = logging.getLogger(__name__)
_BODY_LIMIT = 384 * 1024
_POLL_INTERVAL_SECONDS = 15
_RESPONSE_HEADERS = {"Cache-Control": "no-store"}
_STORE_ERRORS = {
    IncomingMailAccessDenied: 403,
    IncomingMailNotFound: 404,
    IncomingMailConflict: 409,
    IncomingMailInvalid: 422,
}


class IncomingMailRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def private_handler(request: Request):
            try:
                if request.method in {"POST", "PUT", "PATCH"}:
                    is_workbook = request.url.path.endswith(("/excel/preview", "/excel/apply"))
                    limit = draft_excel.MAX_BYTES if is_workbook or request.method == "PATCH" else _BODY_LIMIT
                    request = await _bounded_request(request, limit=limit)
                response = await handler(request)
            except RequestValidationError:
                raise HTTPException(
                    422, "Проверьте данные почтового пилота.", headers=_RESPONSE_HEADERS,
                ) from None
            except tuple(_STORE_ERRORS) as exc:
                raise HTTPException(
                    _STORE_ERRORS[type(exc)], str(exc), headers=_RESPONSE_HEADERS,
                ) from None
            except (OSError, sqlite3.Error):
                raise HTTPException(
                    503, "Данные почтового пилота временно недоступны.", headers=_RESPONSE_HEADERS,
                ) from None
            except HTTPException as exc:
                exc.headers = {**(exc.headers or {}), **_RESPONSE_HEADERS}
                raise
            response.headers.update(_RESPONSE_HEADERS)
            return response

        return private_handler


async def _bounded_request(request: Request, *, limit: int):
    lengths = request.headers.getlist("content-length")
    if len(lengths) > 1 or (lengths and (not lengths[0].isascii() or not lengths[0].isdigit())):
        raise HTTPException(400, "Некорректный размер запроса.")
    if lengths and (len(lengths[0]) > 8 or int(lengths[0]) > limit):
        raise HTTPException(413, "Слишком большой запрос.")
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > limit:
            raise HTTPException(413, "Слишком большой запрос.")
        data.extend(chunk)
    body = bytes(data)

    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    return Request(request.scope, receive)


class PilotInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


MailboxId = Annotated[str, StringConstraints(min_length=1, max_length=64)]
DraftKey = Annotated[str, Path(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")]
ClientId = Annotated[int, Field(gt=0, lt=2**63)]
AdminTargetUser = Annotated[int, Path(gt=0, lt=2**63)]
AdminTargetCompany = Annotated[str, Query(alias="targetCompanyId", pattern=r"^[a-f0-9]{32}$")]


class ConfigurePilot(PilotInput):
    enabled: bool
    mailboxIds: list[MailboxId] = Field(max_length=MAX_MAILBOXES)


class DraftVersion(PilotInput):
    version: int = Field(gt=0, lt=2**63)


class DraftItem(PilotInput):
    id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    article: str | None = Field(default=None, max_length=64)
    name: str | None = Field(default=None, max_length=160)
    quantity: str | None = Field(default=None, max_length=30)
    unitPrice: str | None = Field(default=None, max_length=30)
    comment: str | None = Field(default=None, max_length=draft_excel.COMMENT_LIMIT)


class DraftRequisites(PilotInput):
    inn: str | None = Field(default=None, max_length=32)
    kpp: str | None = Field(default=None, max_length=32)
    legalName: str | None = Field(default=None, max_length=180)


class EditDraft(DraftVersion):
    items: list[DraftItem] = Field(max_length=MAX_ITEMS)
    requisites: DraftRequisites | None = None
    clientId: ClientId | None = None


class HandOffDraft(DraftVersion):
    confirmed: bool
    clientId: ClientId | None = None
    dueAt: str | None = Field(default=None, max_length=64)


def _picked_client(payload: EditDraft | HandOffDraft):
    return payload.clientId if "clientId" in payload.model_fields_set else UNSET


def _handoff(store, context, draft_id, payload, queue_notification):
    if payload.confirmed is not True:
        raise IncomingMailInvalid("Подтвердите передачу в снабжение.")
    due_at = _due_at(payload.dueAt)
    previous = store.get_draft(context, draft_id)
    if previous["status"] == "review":
        _future_due(due_at)
    client_id = _picked_client(payload)
    draft = store.reserve_handoff(
        context, draft_id, version=payload.version, confirmed=True, client_id=client_id, due_at=due_at,
        supply=RequestSupply(context, queue_notification),
    )
    if draft["status"] == "sent":
        return draft
    client = draft["client"]
    if not client and (
        (client_id is not UNSET and client_id is not None)
        or (client_id is UNSET and draft["matchKind"] in {"existing_tax_id", "create_local"})
    ):
        raise IncomingMailConflict("Выбранный клиент недоступен в текущей компании.")
    if client:
        contact = ""
    else:
        sender = next((source["from"] for source in draft["sources"] if source["from"]), "")
        contact = sender if len(sender) <= 160 else "Отправитель письма"
    request_payload = CreateRequest(
        client_id=client["id"] if client else None,
        contact_name=contact,
        title="Запрос запчастей",
        operation_key=f"mail-{draft_id}-request",
        lines=request_line_inputs(draft["items"]),
    )
    request = RequestBoard(context).create_request(request_payload)["request"]
    store.get_draft(context, draft_id)
    RequestSupply(context, queue_notification).send(
        request["id"], "requests", "handoff",
        (f"mail-{draft_id}-handoff", "Позиции из подготовленной заявки.", due_at, [], None, []),
    )
    return store.finish_handoff(context, draft_id, request_id=request["id"])


def create_incoming_mail_router(company_dependency, store, worker, queue_notification=None):
    router = APIRouter(
        prefix="/api/incoming-mail", tags=["incoming-mail"], route_class=IncomingMailRoute,
    )

    @router.get("/settings")
    def settings(context: CompanyContext = Depends(company_dependency)):
        return store.settings(context)

    @router.put("/settings")
    def configure(payload: ConfigurePilot, context: CompanyContext = Depends(company_dependency)):
        return worker.configure(context, enabled=payload.enabled, mailbox_ids=payload.mailboxIds)

    @router.get("/admin/users/{user_id}/settings")
    def admin_settings(
        user_id: AdminTargetUser, target_company: AdminTargetCompany,
        context: CompanyContext = Depends(company_dependency),
    ):
        return store.admin_settings(context, user_id, target_company)

    @router.put("/admin/users/{user_id}/settings")
    def configure_user(
        user_id: AdminTargetUser, target_company: AdminTargetCompany, payload: ConfigurePilot,
        context: CompanyContext = Depends(company_dependency),
    ):
        return worker.configure(
            context, enabled=payload.enabled, mailbox_ids=payload.mailboxIds,
            owner_id=user_id, company_id=target_company,
        )

    @router.get("/drafts")
    def drafts(context: CompanyContext = Depends(company_dependency)):
        return store.list_drafts(context)

    @router.get("/drafts/{draft_id}")
    def detail(draft_id: DraftKey, context: CompanyContext = Depends(company_dependency)):
        return store.get_draft(context, draft_id)

    @router.get("/drafts/{draft_id}/attachments/{attachment_id}")
    def attachment(
        draft_id: DraftKey, attachment_id: DraftKey, context: CompanyContext = Depends(company_dependency),
    ):
        file = store.get_attachment(context, draft_id, attachment_id)
        filename = quote(file["filename"], safe="")
        return Response(
            content=file["content"],
            media_type="application/octet-stream",
            headers={
                "Content-Disposition": f"attachment; filename*=UTF-8''{filename}",
                "X-Content-Type-Options": "nosniff",
            },
        )

    @router.patch("/drafts/{draft_id}")
    def edit(draft_id: DraftKey, payload: EditDraft, context: CompanyContext = Depends(company_dependency)):
        return store.edit_draft(
            context, draft_id, version=payload.version, items=[item.model_dump(exclude_unset=True) for item in payload.items],
            requisites=payload.requisites.model_dump() if payload.requisites is not None else None,
            client_id=_picked_client(payload),
        )

    @router.get("/drafts/{draft_id}/excel")
    def download_excel(draft_id: DraftKey, context: CompanyContext = Depends(company_dependency)):
        return Response(
            content=store.export_draft_excel(context, draft_id),
            media_type=draft_excel.CONTENT_TYPE,
            headers={
                "Content-Disposition": 'attachment; filename="draft-items.xlsx"',
                "X-Content-Type-Options": "nosniff",
            },
        )

    async def workbook_content(request: Request):
        if request.headers.get("content-type") not in {draft_excel.CONTENT_TYPE, "application/octet-stream"}:
            raise HTTPException(422, "Выберите файл Excel (.xlsx).")
        return await request.body()

    @router.post("/drafts/{draft_id}/excel/preview")
    def preview_excel(
        draft_id: DraftKey, context: CompanyContext = Depends(company_dependency),
        content: bytes = Depends(workbook_content),
    ):
        return store.preview_draft_excel(context, draft_id, content)

    @router.post("/drafts/{draft_id}/excel/apply")
    def apply_excel(
        draft_id: DraftKey, request: Request, context: CompanyContext = Depends(company_dependency),
        content: bytes = Depends(workbook_content),
    ):
        token = request.headers.get("x-draft-preview-token", "")
        if not re.fullmatch(r"[a-f0-9]{48}", token):
            raise IncomingMailInvalid("Подтвердите изменения после предпросмотра Excel.")
        return store.apply_draft_excel(context, draft_id, content, token)

    @router.post("/drafts/{draft_id}/delete")
    def delete(draft_id: DraftKey, payload: DraftVersion, context: CompanyContext = Depends(company_dependency)):
        store.delete_draft(context, draft_id, version=payload.version)
        return {"deleted": True}

    @router.post("/drafts/{draft_id}/reject")
    def reject(draft_id: DraftKey, payload: DraftVersion, context: CompanyContext = Depends(company_dependency)):
        return store.reject_draft(context, draft_id, version=payload.version)

    @router.post("/drafts/{draft_id}/handoff")
    def handoff(draft_id: DraftKey, payload: HandOffDraft, context: CompanyContext = Depends(company_dependency)):
        return _handoff(store, context, draft_id, payload, queue_notification)

    return router


async def run_incoming_mail_poller(worker, stop_event: asyncio.Event) -> None:
    while not stop_event.is_set():
        try:
            await asyncio.to_thread(worker.poll_once)
        except Exception:
            LOGGER.warning("Incoming mail pilot could not finish a polling cycle")
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=_POLL_INTERVAL_SECONDS)
        except asyncio.TimeoutError:
            pass
