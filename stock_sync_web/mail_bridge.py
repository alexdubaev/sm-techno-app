"""Short-lived, process-local Roundcube grants for the single-worker CRM runtime."""

import asyncio
import hashlib
import hmac
import logging
import os
import re
import secrets
import socket
import threading
from contextlib import ExitStack, asynccontextmanager, contextmanager
from dataclasses import dataclass, replace
from time import monotonic
from urllib.parse import urlsplit

import uvicorn
from fastapi import APIRouter, FastAPI, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from stock_sync_desktop.database import utc_now
from stock_sync_web.company_context import CompanyAccessDenied
from stock_sync_web.incoming_mail_reply import (
    ReplyScope, acknowledge_delivery, authorize_delivery_in_tx, prepare_compose, prepare_launch, reject_delivery,
    validate_delivery,
)
from stock_sync_web.mail_accounts import account_password, get_owned_account

ACCESS_ROLES = {"user", "manager", "admin"}
LEASE_SECONDS = 1800
OPAQUE = r"^[A-Za-z0-9_-]{32,128}$"


def unavailable():
    return HTTPException(503, "Веб-почта временно недоступна.")


def denied():
    return HTTPException(403, "Доступ к почте закрыт.")


def runtime_settings():
    crm = os.getenv("SM_TECHNO_MAIL_CRM_ORIGIN", "")
    mail = os.getenv("SM_TECHNO_MAIL_ORIGIN", "")
    key = os.getenv("SM_TECHNO_MAIL_BRIDGE_SECRET", "")
    if not re.fullmatch(OPAQUE, key):
        raise unavailable()
    try:
        hosts = [urlsplit(s) for s in (crm, mail)]
        for raw, url in zip((crm, mail), hosts):
            if (not re.fullmatch(r"https?://[a-z0-9.-]+(?::[1-9][0-9]{0,4})?", raw)
                    or not url.hostname or url.hostname.endswith(".") or url.port == 0):
                raise unavailable()
        loopback = os.getenv("SM_TECHNO_MAIL_LOCAL_LOOPBACK") == "1"
        if loopback:
            if not (hosts[0].hostname == hosts[1].hostname in {"localhost", "127.0.0.1"}
                    and all(url.scheme == "http" for url in hosts)
                    and (hosts[0].port or 80) != (hosts[1].port or 80)):
                raise unavailable()
        elif not (all(url.scheme == "https" and "." in url.hostname for url in hosts)
                  and hosts[0].hostname != hosts[1].hostname):
            raise unavailable()
    except ValueError:
        raise unavailable() from None
    return mail, key


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


@dataclass(frozen=True)
class Grant:
    session_hash: str
    owner: int
    company: str
    account: str
    revision: int
    expiry: float
    reply: ReplyScope | None = None


class Ticket(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticket: str = Field(pattern=OPAQUE)


class Lease(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lease: str = Field(pattern=OPAQUE)


class ComposeClaim(Lease):
    compose_id: str = Field(pattern=r"^[a-f0-9]{13,32}$")


class SendClaim(ComposeClaim):
    address: str = Field(min_length=3, max_length=254)
    original_id: str = Field(min_length=5, max_length=255)
    references: str = Field(min_length=5, max_length=8192)
    outbound_id: str = Field(min_length=5, max_length=255)
    filename: str = Field(min_length=1, max_length=255)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class DeliveryReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")
    company: str = Field(pattern=r"^[a-f0-9]{32}$")
    permit: str = Field(pattern=OPAQUE)
    outbound_id: str = Field(min_length=5, max_length=255)


class MailBridge:
    def __init__(self, service, route_class):
        self.service = service
        self.lock = threading.Lock()
        self.tickets = {}
        self.leases = {}
        # Lease deadlines live apart from the grant: a successful check slides the deadline
        # while the grant (and its reply scope) stays comparable by value.
        self.lease_expiry = {}
        self.available = threading.Event()

        @asynccontextmanager
        async def lifespan(_):
            self.available.set()
            try:
                yield
            finally:
                self.available.clear()

        self.private_app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
        private = APIRouter(prefix="/_internal/mail", route_class=route_class)

        @private.post("/redeem")
        def redeem(payload: Ticket, x_mail_bridge_key: str = Header("")):
            self.authorize_service(x_mail_bridge_key)
            lease = secrets.token_urlsafe(32)
            lease_key = digest(lease)
            with self.lock:
                grant = self.tickets.pop(digest(payload.ticket), None)
                if not grant or grant.expiry <= monotonic():
                    raise denied()
                self.leases[lease_key] = grant
                self.lease_expiry[lease_key] = monotonic() + LEASE_SECONDS
            account = self.checked_lease(lease_key)
            password = account_password(account)
            return {"mailbox": account.address, "provider": account.provider, "lease": lease, "password": password,
                    **({"reply": grant.reply.native_source()} if grant.reply else {})}

        @private.post("/check")
        def check(payload: Lease, x_mail_bridge_key: str = Header("")):
            self.authorize_service(x_mail_bridge_key)
            key = digest(payload.lease)
            account = self.checked_lease(key)
            self.extend_lease(key)
            return {"mailbox": account.address, "provider": account.provider}

        @private.post("/reply-compose")
        def reply_compose(payload: ComposeClaim, x_mail_bridge_key: str = Header("")):
            self.authorize_service(x_mail_bridge_key)
            key, grant, context, account = self.checked_reply(payload.lease)
            if grant.reply.compose_id:
                raise denied()
            workbook = prepare_compose(context, grant.reply, account)
            with self.lock:
                if self.leases.get(key) != grant:
                    raise denied()
                self.leases[key] = replace(grant, reply=replace(
                    grant.reply, compose_id=payload.compose_id, filename=workbook["name"], sha256=workbook["sha256"],
                ))
            return workbook

        @private.post("/reply-authorize")
        def reply_authorize(payload: SendClaim, x_mail_bridge_key: str = Header("")):
            self.authorize_service(x_mail_bridge_key)
            key, grant, context, account = self.checked_reply(payload.lease)
            if not grant.reply.compose_id:
                raise denied()
            validate_delivery(context, grant.reply, payload)
            # Take database locks in platform-to-tenant order. The lease guard survives the
            # commit so a concurrent revoke either prevents the insert or follows issuance.
            with ExitStack() as lease_guard:
                with self.reply_issuance_transaction(grant, context) as (platform, conn, current_context):
                    lease_guard.enter_context(self.lock)
                    if self.leases.get(key) != grant or self.lease_expiry.get(key, 0) <= monotonic():
                        raise denied()
                    self.require_live_session(platform, grant)
                    permit = authorize_delivery_in_tx(
                        conn, current_context, grant.reply, account, key, payload.outbound_id,
                    )
            return {"company": grant.company, "permit": permit}

        @private.post("/reply-delivered")
        def reply_delivered(payload: DeliveryReceipt, x_mail_bridge_key: str = Header("")):
            self.authorize_service(x_mail_bridge_key)
            acknowledge_delivery(self.receipt_database(payload.company), payload.permit, payload.outbound_id)
            return {"acknowledged": True}

        @private.post("/reply-rejected")
        def reply_rejected(payload: DeliveryReceipt, x_mail_bridge_key: str = Header("")):
            self.authorize_service(x_mail_bridge_key)
            reject_delivery(self.receipt_database(payload.company), payload.permit, payload.outbound_id)
            return {"rejected": True}

        self.private_app.include_router(private)

    def receipt_database(self, company):
        registry = self.service().company_registry
        with registry.db.transaction() as conn:
            existing = conn.execute("SELECT 1 FROM platform_companies WHERE id=?", (company,)).fetchone()
        if not existing:
            raise denied()
        # The receipt is bound to the committed permit, not to the sender's live CRM session.
        return registry._service(company).db

    @staticmethod
    def authorize_service(value):
        _, expected = runtime_settings()
        if not value.isascii() or not hmac.compare_digest(value, expected):
            raise denied()

    def extend_lease(self, key):
        # Only a lease that just passed the live check and is still held may slide.
        with self.lock:
            if key in self.leases:
                self.lease_expiry[key] = monotonic() + LEASE_SECONDS

    def checked_lease(self, key):
        with self.lock:
            grant = self.leases.get(key)
        try:
            account = self.live_account(grant, key=key)
        except HTTPException:
            with self.lock:
                self.leases.pop(key, None)
                self.lease_expiry.pop(key, None)
            raise
        with self.lock:
            if key not in self.leases:
                raise denied()
        return account

    def checked_reply(self, lease):
        key = digest(lease)
        with self.lock:
            grant = self.leases.get(key)
        if not grant or not grant.reply:
            raise denied()
        context = self.live_context(grant, key)
        return key, grant, context, self.live_account(grant, context, key)

    @staticmethod
    def require_live_session(conn, grant):
        now = utc_now()
        live = conn.execute(
            """SELECT 1 FROM app_sessions JOIN users ON users.id=app_sessions.user_id
               WHERE token_hash=? AND user_id=? AND users.is_active=1
               AND expires_at>? AND absolute_expires_at>?""",
            (grant.session_hash, grant.owner, now, now),
        ).fetchone()
        if not live:
            raise denied()

    @contextmanager
    def reply_issuance_transaction(self, grant, context):
        registry = self.service().company_registry
        tenant = context.service.db
        with registry.db.transaction(immediate=True) as platform:
            actor = registry._account(platform, grant.owner)
            role = registry._role(platform, grant.company, actor) if actor else None
            if role not in ACCESS_ROLES or not registry._company(platform, grant.company):
                raise denied()
            current = replace(context, actor={**actor, "role": registry._scoped_role(role), "is_active": True})
            if tenant.db_path == registry.db.db_path:
                yield platform, platform, current
            else:
                with tenant.transaction(immediate=True) as conn:
                    yield platform, conn, current

    def live_context(self, grant, key):
        if not grant or self.lease_expiry.get(key, 0) <= monotonic():
            raise denied()
        service = self.service()
        with service.db.transaction() as conn:
            self.require_live_session(conn, grant)
        try:
            context = service.company_registry.resolve({"id": grant.owner}, grant.company)
        except CompanyAccessDenied:
            raise denied() from None
        if context.actor["role"] not in ACCESS_ROLES:
            raise denied()
        return context

    def live_account(self, grant, context=None, key=None):
        context = context or self.live_context(grant, key)
        with context.service.db.transaction() as conn:
            account = get_owned_account(conn, grant.company, grant.owner)
        if not account or account.id != grant.account or account.revision != grant.revision:
            raise denied()
        return account

    def forget(self, session_hash, keep_company=None, only_company=None):
        now = monotonic()
        for store in (self.tickets, self.leases):
            for key, grant in list(store.items()):
                scoped = (grant.session_hash == session_hash and grant.company != keep_company
                          and (only_company is None or grant.company == only_company))
                deadline = self.lease_expiry.get(key, 0) if store is self.leases else grant.expiry
                if scoped or deadline <= now:
                    del store[key]
        for key in [key for key in self.lease_expiry if key not in self.leases]:
            del self.lease_expiry[key]

    def revoke(self, token, company):
        with self.lock:
            self.forget(digest(token), only_company=company)

    def observe_company(self, token, company):
        if not token or not (self.tickets or self.leases):
            return
        with self.lock:
            self.forget(digest(token), keep_company=company)

    def launch(self, token, context):
        if not self.available.is_set():
            raise unavailable()
        origin, _ = runtime_settings()
        with context.service.db.transaction() as conn:
            owner = context.actor["id"]
            account = get_owned_account(conn, context.company_id, owner)
            if account is None:
                raise HTTPException(404, "Почтовый ящик не подключён.")
        return self.issue_ticket(token, context, account, origin)

    def launch_reply(self, token, context, request_id, offer_id):
        scope, account = prepare_launch(context, request_id, offer_id)
        if not self.available.is_set():
            raise unavailable()
        origin, _ = runtime_settings()
        return self.issue_ticket(token, context, account, origin, reply=scope)

    def issue_ticket(self, token, context, account, origin, reply=None):
        with self.lock:
            session_hash = digest(token)
            self.forget(session_hash)
            ticket = secrets.token_urlsafe(32)
            self.tickets[digest(ticket)] = Grant(session_hash, context.actor["id"], context.company_id, account.id,
                                                 account.revision, monotonic() + 45, reply)
        return {"ticket": ticket, "launchUrl": origin + "/webmail/"}

    @contextmanager
    def listener(self):
        # Only the optional overlay assigns this alias on the private network.
        if os.getenv("SM_TECHNO_MAIL_PRIVATE_LISTENER") != "1":
            yield
            return
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            try:
                runtime_settings()
                listener.bind((socket.gethostbyname("mail-authority"), 8011))
                listener.listen()
            except (OSError, HTTPException) as exc:
                logging.getLogger(__name__).error("Private mail listener unavailable (%s)", type(exc).__name__)
                yield
                return
            server = uvicorn.Server(uvicorn.Config(self.private_app, lifespan="on", access_log=False,
                                                    log_config=None, proxy_headers=False))
            worker = threading.Thread(target=lambda: asyncio.run(server.serve(sockets=[listener])), daemon=True)
            worker.start()
            try:
                yield
            finally:
                server.should_exit = True
                worker.join(timeout=5)
