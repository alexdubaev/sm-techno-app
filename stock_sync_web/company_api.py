from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field, StrictBool

from stock_sync_web.assistant_extraction import (
    DocumentSourceReader,
    ExtractionError,
    ExtractionRequest,
    create_document_extractor,
    validate_payload,
)
from stock_sync_web.assistant_requisites import complete_requisites_review
from stock_sync_web.assistant_service import _extraction_slots
from stock_sync_web.assistant_storage import LocalPrivateDocumentStore, UploadLimitError, UploadLimits
from stock_sync_web.company_context import get_seller_requisites
from stock_sync_web.deepseek_usage import sink_for
from stock_sync_web.documents import CLIENT_TEMPLATE_FIELDS


class CreateCompany(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    operationKey: str = Field(min_length=1, max_length=128)
    requisites: dict[str, str | None]


class ChangeMembership(BaseModel):
    role: Literal["admin", "manager", "observer", "supplier"]
    username: str | None = Field(default=None, max_length=128)


class RequestsPermissions(BaseModel):
    canViewColleagueRequests: StrictBool


def _management_action(action, *args, **kwargs):
    try:
        return action(*args, **kwargs)
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


def _owner_required(registry, actor):
    if not registry.is_owner(actor):
        raise HTTPException(403, "Управлять созданием компаний может только владелец.")


def create_company_router(get_platform_user, get_registry):
    router = APIRouter(prefix="/api/companies")

    @router.get("")
    def list_companies(actor=Depends(get_platform_user), registry=Depends(get_registry)):
        return {"items": _management_action(registry.list_for_user, actor), "isOwner": registry.is_owner(actor)}

    @router.post("")
    def create_company(payload: CreateCompany, actor=Depends(get_platform_user), registry=Depends(get_registry)):
        _owner_required(registry, actor)
        _management_action(validate_payload, "requisites", payload.requisites, partial=True)
        fields = {key: (value or "").strip() for key, value in payload.requisites.items()}
        if not fields.get("document_name") or not fields.get("inn"):
            raise HTTPException(400, "Проверьте наименование для документов и ИНН продавца.")
        if any(len(value) > 4000 for value in fields.values()):
            raise HTTPException(400, "Одно из полей реквизитов слишком длинное.")
        return _management_action(
            registry.create_company, actor, name=payload.name, operation_key=payload.operationKey, organization=fields,
        )

    @router.post("/seller-preview")
    def preview_seller(file: UploadFile = File(...), actor=Depends(get_platform_user), registry=Depends(get_registry)):
        _owner_required(registry, actor)
        if not _extraction_slots.acquire(blocking=False):
            raise HTTPException(429, "Распознавание занято. Повторите попытку позже.")
        try:
            with TemporaryDirectory(prefix="sm-techno-seller-") as directory:
                root = Path(directory)
                limits = UploadLimits()
                store = LocalPrivateDocumentStore(root / "private", root)
                staged = store.stage_upload(file.file, file.filename or "", file.content_type or "", limits)
                texts, images = DocumentSourceReader(limits).read(staged.path, root)
                extractor = create_document_extractor(usage_sink=sink_for(registry.db))
                result = extractor.extract(ExtractionRequest("requisites", texts, images, []))
                validate_payload("requisites", result.payload, partial=True)
                reviewed = complete_requisites_review(result.as_dict())
                return {
                    "requisites": {key: reviewed["payload"].get(key) for key in CLIENT_TEMPLATE_FIELDS},
                    "missingFields": [key for key in reviewed["missing_fields"] if key in CLIENT_TEMPLATE_FIELDS],
                    "warnings": reviewed["warnings"],
                }
        except UploadLimitError as exc:
            raise HTTPException(413, str(exc)) from exc
        except (ValueError, ExtractionError) as exc:
            message = exc.public_message if isinstance(exc, ExtractionError) else str(exc)
            raise HTTPException(400, f"{message} Загрузите PDF или читаемый снимок.") from exc
        finally:
            _extraction_slots.release()

    @router.get("/{company_id}/seller")
    def read_seller(company_id: str, actor=Depends(get_platform_user), registry=Depends(get_registry)):
        context = _management_action(registry.resolve, actor, company_id)
        return {"requisites": get_seller_requisites(context.service)}

    @router.get("/{company_id}/members")
    def list_members(company_id: str, actor=Depends(get_platform_user), registry=Depends(get_registry)):
        return {"items": _management_action(registry.list_members, actor, company_id)}

    @router.get("/{company_id}/candidates")
    def list_candidates(company_id: str, username: str | None = None,
                        actor=Depends(get_platform_user), registry=Depends(get_registry)):
        return {"items": _management_action(registry.list_account_candidates, actor, company_id, username=username)}

    @router.put("/{company_id}/members/{user_id}")
    def set_membership(company_id: str, user_id: int, payload: ChangeMembership,
                       actor=Depends(get_platform_user), registry=Depends(get_registry)):
        return _management_action(
            registry.set_membership, actor, company_id, user_id, payload.role, username=payload.username,
        )

    @router.patch("/{company_id}/members/{user_id}/requests-permissions")
    def update_requests_permissions(company_id: str, user_id: int, payload: RequestsPermissions,
                                    actor=Depends(get_platform_user), registry=Depends(get_registry)):
        return _management_action(
            registry.set_requests_permissions, actor, company_id, user_id,
            can_view_colleague_requests=payload.canViewColleagueRequests,
        )

    @router.delete("/{company_id}/members/{user_id}")
    def remove_membership(company_id: str, user_id: int, actor=Depends(get_platform_user), registry=Depends(get_registry)):
        _management_action(registry.remove_membership, actor, company_id, user_id)
        return {"ok": True}

    return router
