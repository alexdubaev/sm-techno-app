import threading
from time import monotonic
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from stock_sync_web import mail_accounts as mail
from stock_sync_web.company_context import LEGACY_COMPANY_ID, CompanyContext


class MailRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def protected(request: Request):
            try:
                if request.method in {"POST", "PUT", "DELETE", "PATCH"}:
                    limit = 16 * 1024
                    length = request.headers.get("content-length", "0")
                    if not length.isascii() or not length.isdigit():
                        raise HTTPException(400, "Некорректный размер запроса.")
                    if len(length) > 8 or int(length) > limit:
                        raise HTTPException(413, "Слишком большой запрос.")
                    data = bytearray()
                    async for chunk in request.stream():
                        if len(chunk) + len(data) > limit:
                            raise HTTPException(413, "Слишком большой запрос.")
                        data.extend(chunk)

                    async def receive():
                        return {"type": "http.request", "body": bytes(data), "more_body": False}
                    request = Request(request.scope, receive)
                response = await handler(request)
            except RequestValidationError:
                # Validation errors include raw input, even for malformed secret fields.
                raise HTTPException(422, "Некорректные данные почты.", headers={"Cache-Control": "no-store"}) from None
            except HTTPException as exc:
                exc.headers = {**(exc.headers or {}), "Cache-Control": "no-store"}
                raise
            response.headers["Cache-Control"] = "no-store"
            return response

        return protected


class PasswordInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    password: SecretStr = Field(min_length=1, max_length=1024)

    def value(self):
        value = self.password.get_secret_value()
        if any(ord(c) < 32 or ord(c) == 127 or 0xd800 <= ord(c) <= 0xdfff for c in value):
            raise HTTPException(422, "Некорректный почтовый пароль.")
        return value


class ConnectInput(PasswordInput):
    address: str = Field(min_length=3, max_length=254)


class DomainInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: Literal["yandex", "reg_ru"]


UNREAD_CACHE_SECONDS = 30


def owned_account(context):
    with context.service.db.transaction() as conn:
        return mail.get_owned_account(conn, context.company_id, context.actor["id"])


def create_mail_router(company_dependency, session_dependency, bearer_token, bridge, get_platform_db):
    router = APIRouter(prefix="/api/mail", route_class=MailRoute)
    # Process-local, one entry per mailbox, shared by every tab and session of its owner. The key carries
    # the credential revision, so changing the password or the mailbox never serves an old count.
    unread_cache: dict[tuple[str, int], tuple[float, int]] = {}
    unread_lock = threading.Lock()

    def drop_unread(account_id):
        with unread_lock:
            for key in [key for key in unread_cache if key[0] == account_id]:
                del unread_cache[key]

    def mail_context(context: CompanyContext = Depends(company_dependency)):
        if context.actor["role"] not in {"user", "manager", "admin"}:
            raise HTTPException(403, "Почта недоступна.")
        return context

    @router.post("/launch")
    def launch(request: Request, context=Depends(mail_context)):
        return bridge.launch(bearer_token(request.headers.get("authorization")), context)

    @router.post("/revoke")
    def revoke(request: Request, actor=Depends(session_dependency)):
        company = request.headers.get("X-Company-Id", LEGACY_COMPANY_ID)
        bridge.revoke(bearer_token(request.headers.get("authorization")), company)
        return {"revoked": True}

    @router.get("/account")
    def account(context=Depends(mail_context)):
        current = owned_account(context)
        return {"account": current.public() if current else None}

    @router.post("/account")
    def connect(payload: ConnectInput, request: Request, context=Depends(mail_context)):
        if request.headers.getlist("X-Company-Id") != [context.company_id]:
            raise HTTPException(400, "Выберите компанию, в которой подключаете почту.")
        if owned_account(context):
            raise HTTPException(409, "Ящик уже подключён.")
        address, domain = mail.normalize_address(payload.address)
        password = payload.value()
        cipher = mail.credential_cipher()
        db = context.service.db
        provider = mail.resolve_provider(domain, context.company_id, db)
        mail.verify_connection(address, password, provider)
        owner = context.actor["id"]
        with mail.connect_transaction(get_platform_db(), context, address) as conn:
            result = conn.execute(
                """INSERT INTO mail_accounts(id,company_id,owner_user_id,address,provider,encrypted_password,revision)
                   VALUES (?,?,?,?,?,?,1) ON CONFLICT(company_id,owner_user_id) DO NOTHING""",
                (uuid4().hex, context.company_id, owner, address, provider, cipher.encrypt(password.encode())),
            )
            if result.rowcount == 0:
                raise HTTPException(409, "Ящик уже подключён.")
            return {"account": mail.get_owned_account(conn, context.company_id, owner).public()}

    @router.put("/account/password")
    def rotate(payload: PasswordInput, context=Depends(mail_context)):
        current = owned_account(context)
        if current is None:
            raise HTTPException(404, "Почтовый ящик не подключён.")
        password = payload.value()
        cipher = mail.credential_cipher()
        mail.verify_connection(current.address, password, current.provider)
        drop_unread(current.id)
        with context.service.db.transaction(immediate=True) as conn:
            result = conn.execute(
                """UPDATE mail_accounts SET encrypted_password=?, revision=revision+1
                   WHERE id=? AND company_id=? AND owner_user_id=? AND revision=?""",
                (cipher.encrypt(password.encode()), current.id, context.company_id, context.actor["id"], current.revision),
            )
            if result.rowcount == 0:
                raise HTTPException(409, "Подключение изменилось. Обновите страницу.")
            return {"account": mail.get_owned_account(conn, context.company_id, context.actor["id"]).public()}

    @router.delete("/account")
    def disconnect(context=Depends(mail_context)):
        current = owned_account(context)
        if current:
            drop_unread(current.id)
        with context.service.db.transaction(immediate=True) as conn:
            conn.execute("DELETE FROM mail_accounts WHERE company_id=? AND owner_user_id=?",
                         (context.company_id, context.actor["id"]))
        return {"account": None}

    @router.put("/domain-profiles/{domain}")
    def set_profile(domain: str, payload: DomainInput, context=Depends(mail_context)):
        if context.actor["role"] != "admin":
            raise HTTPException(403, "Доступно только администратору компании.")
        domain = mail.normalize_domain(domain)
        if domain in mail.YANDEX_DOMAINS and payload.provider != "yandex":
            raise HTTPException(422, "Для этого домена доступен только Яндекс.")
        with context.service.db.transaction(immediate=True) as conn:
            conn.execute("""INSERT INTO mail_domain_profiles(company_id,domain,provider) VALUES (?,?,?)
                            ON CONFLICT(company_id,domain) DO UPDATE SET provider=excluded.provider""",
                         (context.company_id, domain, payload.provider))
        return {"domain": domain, "provider": payload.provider}

    @router.get("/unread")
    def unread(context=Depends(mail_context)):
        current = owned_account(context)
        if current is None:
            return {"status": "unconfigured", "accountId": None, "count": None}
        key = (current.id, current.revision)
        now = monotonic()
        with unread_lock:
            cached = unread_cache.get(key)
        if cached and now - cached[0] < UNREAD_CACHE_SECONDS:
            return {"status": "ok", "accountId": current.id, "count": cached[1]}
        count = mail.read_inbox_status(current)
        if count is not None:
            drop_unread(current.id)
            with unread_lock:
                unread_cache[key] = (now, count)
        return {"status": "unavailable" if count is None else "ok", "accountId": current.id, "count": count}

    return router
