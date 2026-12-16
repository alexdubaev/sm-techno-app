from __future__ import annotations

import json
import os
import shutil
from dataclasses import dataclass
from threading import Lock
from typing import TYPE_CHECKING, Any
from uuid import uuid4
from zoneinfo import ZoneInfo

from stock_sync_desktop.database import utc_now
from stock_sync_web.database import WebDatabase
from stock_sync_web.vps_integrity import (
    COMPANY_DATABASE_IDENTITY_SCHEMA,
    storage_operation_lock,
    verify_company_database,
)

if TYPE_CHECKING:
    from stock_sync_web.service import WebStockSyncService


LEGACY_COMPANY_ID = "00000000000000000000000000000001"
COMPANY_ACCESS_DENIED = "Компания недоступна."
COMPANY_TIMEZONE = ZoneInfo("Europe/Moscow")

_COMPANIES = """CREATE TABLE IF NOT EXISTS platform_companies (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_by INTEGER NOT NULL,
    operation_key TEXT NOT NULL,
    UNIQUE (created_by, operation_key)
)"""
_MEMBERSHIPS = """CREATE TABLE IF NOT EXISTS platform_company_memberships (
    company_id TEXT NOT NULL REFERENCES platform_companies(id),
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'observer', 'supplier', 'revoked')),
    can_view_colleague_requests INTEGER NOT NULL DEFAULT 1 CHECK (can_view_colleague_requests IN (0, 1)),
    PRIMARY KEY (company_id, user_id)
)"""


class CompanyAccessDenied(PermissionError):
    pass


_SELLER_SETTINGS_KEY = "local_seller_requisites"


def get_seller_requisites(service: WebStockSyncService) -> dict[str, str] | None:
    if service.onec_enabled:
        return None
    stored = service.db.get_settings().get(_SELLER_SETTINGS_KEY)
    return json.loads(stored) if stored else None


def _configured_document_seller() -> dict[str, str] | None:
    raw = os.environ.get("SM_TECHNO_DOCUMENT_SELLER_FALLBACK_JSON", "").strip()
    if not raw:
        return None
    try:
        seller = json.loads(raw)
    except json.JSONDecodeError:
        raise ValueError("Некорректная настройка временных реквизитов продавца.") from None
    if not isinstance(seller, dict) or not all(isinstance(value, str) for value in seller.values()):
        raise ValueError("Некорректная настройка временных реквизитов продавца.")
    return {key: value.strip() for key, value in seller.items()}


@dataclass(frozen=True)
class CompanyCapabilities:
    onec: bool


@dataclass(frozen=True)
class CompanyContext:
    company_id: str
    actor: dict[str, Any]
    service: WebStockSyncService
    timezone: ZoneInfo
    capabilities: CompanyCapabilities
    can_view_colleague_requests: bool = True
    company_name: str = ""


class CompanyRegistry:
    def __init__(self, platform_service: WebStockSyncService):
        self.platform_service = platform_service
        self.db = platform_service.db
        self._services = {LEGACY_COMPANY_ID: platform_service}
        self._service_lock = Lock()
        with self.db.transaction(immediate=True) as conn:
            conn.execute(_COMPANIES)
            self._migrate_memberships(conn)
            conn.execute(
                """INSERT OR IGNORE INTO platform_companies
                   (id, name, created_by, operation_key) VALUES (?, ?, 0, '')""",
                (LEGACY_COMPANY_ID, "СМ ТЕХНО"),
            )

    @staticmethod
    def _migrate_memberships(conn):
        conn.execute(_MEMBERSHIPS)
        schema = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='platform_company_memberships'"
        ).fetchone()["sql"]
        if "'supplier'" in schema and "can_view_colleague_requests" in schema:
            return

        conn.execute(_MEMBERSHIPS.replace("platform_company_memberships", "platform_company_memberships_next"))
        conn.execute(
            """INSERT INTO platform_company_memberships_next (company_id, user_id, role)
               SELECT company_id, user_id, role FROM platform_company_memberships"""
        )
        conn.execute("DROP TABLE platform_company_memberships")
        conn.execute("ALTER TABLE platform_company_memberships_next RENAME TO platform_company_memberships")

    @staticmethod
    def owner_user_id() -> int | None:
        raw = os.environ.get("SM_TECHNO_OWNER_USER_ID", "").strip()
        try:
            user_id = int(raw)
        except ValueError:
            return None
        return user_id if user_id > 0 else None

    def is_owner(self, actor: dict[str, Any]) -> bool:
        return (
            actor.get("role") not in {"observer", "supplier"}
            and actor.get("id") is not None
            and actor.get("id") == self.owner_user_id()
        )

    def _database_path(self, company_id):
        return self.db.db_path.parent / "companies" / company_id / "stock_sync.db"

    def _storage_path(self, company_id):
        return self.platform_service._storage_operation_root() / "companies" / company_id

    def _new_service(self, company_id, *, initialize=True):
        from stock_sync_web.service import WebStockSyncService

        root = self._storage_path(company_id)
        use_seller_fallback = company_id == os.environ.get("SM_TECHNO_OFFER_SELLER_FALLBACK_COMPANY_ID", "").strip()
        return WebStockSyncService(
            db=WebDatabase(self._database_path(company_id), initialize=initialize),
            commercial_offer_storage_dir=root / "commercial_offers",
            document_storage_dir=root / "documents",
            onec_enabled=False,
            offer_seller_fallback_template=(
                self.platform_service.commercial_offer_template_path if use_seller_fallback else None
            ),
            document_seller_fallback=_configured_document_seller() if use_seller_fallback else None,
        )

    def _verify_company_files(self, company_id):
        # Opening SQLite without checking would silently initialize an empty company.
        database_path = self._database_path(company_id)
        if not database_path.is_file() or not self._storage_path(company_id).is_dir():
            raise RuntimeError("Данные компании недоступны.")
        verify_company_database(database_path, company_id)

    def _service(self, company_id, *, read_only=False):
        if company_id != LEGACY_COMPANY_ID:
            self._verify_company_files(company_id)
        with self._service_lock:
            service = self._services.get(company_id)
            if service is None:
                if read_only:
                    return self._new_service(company_id, initialize=False)
                service = self._services[company_id] = self._new_service(company_id)
            return service

    @staticmethod
    def _account(conn, user_id):
        row = conn.execute(
            "SELECT id, username, role, full_name FROM users WHERE id=? AND is_active=1",
            (user_id,),
        ).fetchone()
        return dict(row) if row is not None else None

    @staticmethod
    def _platform_role(account):
        return "manager" if account["role"] in {"user", "manager"} else account["role"]

    @staticmethod
    def _membership(conn, company_id, user_id):
        return conn.execute(
            """SELECT role, can_view_colleague_requests FROM platform_company_memberships
               WHERE company_id=? AND user_id=?""", (company_id, user_id),
        ).fetchone()

    @staticmethod
    def _role(conn, company_id, account):
        return CompanyRegistry._effective_role(company_id, account, CompanyRegistry._membership(conn, company_id, account["id"]))

    @staticmethod
    def _effective_role(company_id, account, row):
        membership = row["role"] if row is not None else None
        if membership == "revoked":
            return None
        if account["role"] == "observer":
            return "observer" if membership == "observer" else None
        if account["role"] == "supplier":
            return "supplier" if membership == "supplier" else None
        if membership == "supplier" and account["role"] in {"admin", "user", "manager"}:
            return "supplier"
        if membership == "observer" or account["role"] not in {"admin", "user", "manager"}:
            return None
        if company_id == LEGACY_COMPANY_ID:
            # Legacy permissions still read users.role in the business database.
            return CompanyRegistry._platform_role(account)
        return membership

    @staticmethod
    def _company(conn, company_id):
        return conn.execute(
            "SELECT id, name FROM platform_companies WHERE id=?", (company_id,)
        ).fetchone()

    @staticmethod
    def _company_view(company, role):
        legacy = company["id"] == LEGACY_COMPANY_ID
        return {
            "id": company["id"],
            "name": company["name"],
            "role": role,
            "isLegacy": legacy,
            "timezone": COMPANY_TIMEZONE.key,
            "capabilities": {"onec": legacy and role != "supplier"},
        }

    def list_for_user(self, actor):
        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            account = self._account(conn, actor["id"])
            if account is None:
                raise CompanyAccessDenied(COMPANY_ACCESS_DENIED)
            companies = conn.execute(
                "SELECT id, name FROM platform_companies ORDER BY id<>?, name, id",
                (LEGACY_COMPANY_ID,),
            ).fetchall()
            return [
                self._company_view(company, role)
                for company in companies
                if (role := self._role(conn, company["id"], account)) is not None
            ]

    def resolve(self, actor, company_id=None, *, allow_supplier=False):
        selected = LEGACY_COMPANY_ID if company_id is None else company_id
        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            company = self._company(conn, selected)
            account = self._account(conn, actor["id"])
            membership = self._membership(conn, selected, account["id"]) if company and account else None
            role = self._effective_role(selected, account, membership) if company and account else None
        if role is None or (role == "supplier" and not allow_supplier):
            raise CompanyAccessDenied(COMPANY_ACCESS_DENIED)

        service = self._service(selected, read_only=role == "observer")
        legacy = selected == LEGACY_COMPANY_ID
        scoped_role = self._scoped_role(role)
        if legacy:
            scoped_actor = {**account, **actor, "role": scoped_role, "is_active": True}
        else:
            if role != "observer":
                self._reconcile_projected_members(service, selected)
            scoped_actor = {
                "id": account["id"],
                "username": account["username"],
                "full_name": account["full_name"],
                "role": scoped_role,
                "is_active": True,
            }
        can_view_colleagues = role in {"admin", "observer"} or (
            role == "manager" and (membership is None or bool(membership["can_view_colleague_requests"]))
        )
        return CompanyContext(
            selected, scoped_actor, service, COMPANY_TIMEZONE, CompanyCapabilities(legacy and role != "supplier"),
            can_view_colleague_requests=can_view_colleagues,
            company_name=company["name"],
        )

    @staticmethod
    def _scoped_role(role):
        return "user" if role in {"manager", "revoked"} else role

    @staticmethod
    def _upsert_projected_user(conn, account, role):
        now = utc_now()
        conn.execute(
            """INSERT INTO users (id, username, password_hash, role, full_name, is_active, created_at, updated_at)
               VALUES (?, ?, '!', ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET role=excluded.role, full_name=excluded.full_name,
                   is_active=excluded.is_active, updated_at=excluded.updated_at""",
            (
                account["id"], f"account-{account['id']}", CompanyRegistry._scoped_role(role),
                account["full_name"] or account["username"], role != "revoked", now, now,
            ),
        )

    def _project_account(self, service, account, role):
        with storage_operation_lock(service._storage_operation_root()), service.db.transaction(immediate=True) as conn:
            self._upsert_projected_user(conn, account, role)

    def _active_company_accounts(self, company_id):
        with self.db.transaction() as conn:
            return conn.execute(
                """SELECT u.id, u.username, u.full_name, m.role
                   FROM platform_company_memberships m JOIN users u ON u.id=m.user_id
                   WHERE m.company_id=? AND m.role<>'revoked' AND u.is_active=1
                     AND (u.role='observer')=(m.role='observer')
                     AND (u.role<>'supplier' OR m.role='supplier')""", (company_id,),
            ).fetchall()

    @staticmethod
    def _active_projection(conn):
        return {
            row["id"]: (row["role"], row["full_name"])
            for row in conn.execute("SELECT id, role, full_name FROM users WHERE is_active=1")
        }

    @staticmethod
    def _expected_projection(accounts):
        return {
            account["id"]: (CompanyRegistry._scoped_role(account["role"]),
                            account["full_name"] or account["username"])
            for account in accounts
        }

    def _reconcile_projected_members(self, service, company_id):
        # A platform account may be renamed, deactivated or deleted by the legacy
        # account API. Preserve local historical foreign keys while synchronizing
        # eligibility for future assignments.
        accounts = self._active_company_accounts(company_id)
        with service.db.transaction() as conn:
            if self._active_projection(conn) == self._expected_projection(accounts):
                return

        with storage_operation_lock(self.platform_service._storage_operation_root()):
            accounts = self._active_company_accounts(company_id)
            expected = self._expected_projection(accounts)
            with storage_operation_lock(service._storage_operation_root()), service.db.transaction(immediate=True) as conn:
                active = self._active_projection(conn)
                conn.executemany(
                    "UPDATE users SET is_active=0, updated_at=? WHERE id=?",
                    [(utc_now(), user_id) for user_id in active.keys() - expected.keys()],
                )
                for account in accounts:
                    user_id = account["id"]
                    if active.get(user_id) != expected[user_id]:
                        self._upsert_projected_user(conn, account, account["role"])

    def create_company(self, actor, *, name, operation_key, organization=None):
        if not self.is_owner(actor):
            raise PermissionError("Создать компанию может только владелец.")
        name = str(name or "").strip()
        operation_key = str(operation_key or "").strip()
        if not name or len(name) > 160 or not operation_key or len(operation_key) > 128:
            raise ValueError("Укажите название компании и ключ операции.")
        if organization is not None and not isinstance(organization, dict):
            raise ValueError("Проверьте реквизиты организации.")

        company_id = None
        try:
            with storage_operation_lock(self.platform_service._storage_operation_root()), self.db.transaction(immediate=True) as conn:
                owner = self._account(conn, actor["id"])
                if owner is None or owner["role"] in {"observer", "supplier"}:
                    raise PermissionError(COMPANY_ACCESS_DENIED)
                existing = conn.execute(
                    """SELECT id, name FROM platform_companies
                       WHERE created_by=? AND operation_key=?""", (owner["id"], operation_key),
                ).fetchone()
                if existing:
                    self._verify_company_files(existing["id"])
                    return self._company_view(existing, "admin")

                new_id = uuid4().hex
                if os.path.lexists(self._database_path(new_id).parent) or os.path.lexists(self._storage_path(new_id)):
                    raise RuntimeError("Каталоги для новой компании уже существуют.")
                company_id = new_id
                service = self._new_service(company_id)
                self._project_account(service, owner, "admin")
                if organization:
                    key = f"local-{company_id}"
                    document_name = organization.get("document_name") or organization.get("full_name") or organization.get("name") or name
                    service.db.upsert_organizations([{
                        "onec_key": key, "name": document_name,
                        "inn": organization.get("inn"), "kpp": organization.get("kpp"),
                    }])
                    service.db.save_settings({
                        "default_organization_key": key,
                        _SELLER_SETTINGS_KEY: json.dumps(
                            {**organization, "document_name": document_name}, ensure_ascii=False,
                        ),
                    })
                with service.db.transaction(immediate=True) as tenant_conn:
                    tenant_conn.execute(COMPANY_DATABASE_IDENTITY_SCHEMA)
                    tenant_conn.execute("INSERT INTO company_database_identity VALUES (1, ?)", (company_id,))
                verify_company_database(service.db.db_path, company_id)
                conn.execute(
                    """INSERT INTO platform_companies (id, name, created_by, operation_key)
                       VALUES (?, ?, ?, ?)""", (company_id, name, owner["id"], operation_key),
                )
                conn.execute(
                    """INSERT INTO platform_company_memberships (company_id, user_id, role)
                       VALUES (?, ?, 'admin')""", (company_id, owner["id"]),
                )
        except Exception:
            if company_id is not None:
                shutil.rmtree(self._database_path(company_id).parent, ignore_errors=True)
                shutil.rmtree(self._storage_path(company_id), ignore_errors=True)
            raise

        with self._service_lock:
            self._services[company_id] = service
        return self._company_view({"id": company_id, "name": name}, "admin")

    def _require_management(self, conn, actor, company_id, *, allow_observer=False):
        company = self._company(conn, company_id)
        account = self._account(conn, actor["id"])
        if not company or not account:
            raise PermissionError(COMPANY_ACCESS_DENIED)
        role = self._role(conn, company_id, account)
        if account["role"] == "observer":
            if allow_observer and role == "observer":
                return
            raise PermissionError(COMPANY_ACCESS_DENIED)
        if not self.is_owner(actor) and role != "admin":
            raise PermissionError(COMPANY_ACCESS_DENIED)

    def _account_views(self, actor, company_id, *, members, username=None):
        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            self._require_management(conn, actor, company_id, allow_observer=members)
            if not members and username is None and not self.is_owner(actor):
                raise PermissionError("Укажите точный логин существующего сотрудника.")
            if username is None:
                accounts = conn.execute(
                    "SELECT id, username, role, full_name FROM users WHERE is_active=1 ORDER BY username, id",
                )
            else:
                accounts = conn.execute(
                    "SELECT id, username, role, full_name FROM users WHERE is_active=1 AND username=?",
                    (username.strip().lower(),),
                )
            result = []
            for account in accounts:
                membership = self._membership(conn, company_id, account["id"])
                role = self._effective_role(company_id, account, membership)
                if (role is not None) != members:
                    continue
                if not members and not self.is_owner(actor) and account["id"] == self.owner_user_id():
                    continue
                view = {
                    "userId": account["id"],
                    "username": account["username"],
                    "fullName": account["full_name"] or "",
                    "role": role,
                    "isOwner": account["id"] == self.owner_user_id(),
                }
                if members and role == "manager":
                    view["canViewColleagueRequests"] = membership is None or bool(membership["can_view_colleague_requests"])
                if (members and role == "supplier") or (not members and (
                    company_id == LEGACY_COMPANY_ID or account["role"] in {"observer", "supplier"}
                )):
                    view["platformRole"] = self._platform_role(account)
                result.append(view)
            return result

    def list_members(self, actor, company_id):
        return self._account_views(actor, company_id, members=True)

    def list_account_candidates(self, actor, company_id, *, username: str | None = None):
        return self._account_views(actor, company_id, members=False, username=username)

    def set_membership(self, actor, company_id, user_id, role, *, username: str | None = None):
        if role not in {"admin", "manager", "observer", "supplier"}:
            raise ValueError("Выберите роль сотрудника.")
        return self._write_membership(actor, company_id, user_id, role, username=username)

    def remove_membership(self, actor, company_id, user_id):
        self._write_membership(actor, company_id, user_id, "revoked")

    def _write_membership(self, actor, company_id, user_id, role, *, username=None):
        with storage_operation_lock(self.platform_service._storage_operation_root()), self.db.transaction(immediate=True) as conn:
            self._require_management(conn, actor, company_id)
            account = self._account(conn, user_id)
            if account is None:
                raise LookupError("Активная учётная запись не найдена.")
            previous = self._role(conn, company_id, account)
            owner = self.is_owner(actor)
            if not owner and previous is None and (
                role not in {"manager", "observer", "supplier"} or (username or "").strip().lower() != account["username"]
                or user_id == self.owner_user_id()
            ):
                raise LookupError("Активная учётная запись не найдена.")
            if user_id == self.owner_user_id():
                raise PermissionError("Нельзя изменить доступ владельца.")
            if (previous == "admin" or role == "admin" or (company_id == LEGACY_COMPANY_ID and account["role"] == "admin")) and not owner:
                raise PermissionError("Права администратора меняет только владелец.")
            if role != "revoked" and (role == "observer") != (account["role"] == "observer"):
                raise ValueError("Роль наблюдателя меняется в разделе «Пользователи».")
            if account["role"] == "supplier" and role not in {"supplier", "revoked"}:
                raise ValueError("Для учётной записи снабженца доступна только роль снабженца.")
            legacy = company_id == LEGACY_COMPANY_ID
            if legacy and role not in {"revoked", "supplier"} and role != self._platform_role(account):
                raise ValueError("Роль в СМ ТЕХНО меняется в разделе «Пользователи».")
            if not legacy:
                self._project_account(self._service(company_id), account, role)
            self._persist_membership(conn, company_id, user_id, role, reset_request_permissions=previous not in (None, "manager"))
        return {
            "userId": account["id"],
            "username": account["username"],
            "fullName": account["full_name"] or "",
            "role": None if role == "revoked" else role,
            "isOwner": False,
        }

    @staticmethod
    def _persist_membership(conn, company_id, user_id, role, *, reset_request_permissions=False):
        conn.execute(
            """INSERT INTO platform_company_memberships (company_id, user_id, role)
               VALUES (?, ?, ?) ON CONFLICT (company_id, user_id) DO UPDATE SET role=excluded.role,
               can_view_colleague_requests=CASE WHEN excluded.role='revoked' AND ? THEN 1 ELSE can_view_colleague_requests END""",
            (company_id, user_id, role, reset_request_permissions),
        )
        if company_id == LEGACY_COMPANY_ID and role in {"supplier", "revoked"}:
            conn.execute(
                "UPDATE app_shortcut_devices SET revoked_at=COALESCE(revoked_at, ?) WHERE user_id=?",
                (utc_now(), user_id),
            )

    def manager_company_access(self, actor, accounts):
        """Editable manager memberships in the current administrator's scope."""
        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            self._require_management(conn, actor, LEGACY_COMPANY_ID)
            administrator = self._account(conn, actor["id"])
            managed = [
                row["id"] for row in conn.execute("SELECT id FROM platform_companies")
                if self.is_owner(actor) or self._role(conn, row["id"], administrator) == "admin"
            ]
            return {
                account["id"]: {
                    company_id: role == "manager" for company_id in managed
                    if (role := self._role(conn, company_id, account)) in (None, "manager")
                }
                for account in accounts
                if account["id"] != self.owner_user_id() and account["is_active"]
                and self._platform_role(account) == "manager"
            }

    def change_manager_company_access(self, conn, actor, user_id, changes, *, username):
        """Apply only explicit changes inside the account's platform transaction."""
        self._require_management(conn, actor, LEGACY_COMPANY_ID)
        account = self._account(conn, user_id)
        if account is None or user_id == self.owner_user_id() or self._platform_role(account) != "manager":
            raise PermissionError("Выбор компаний доступен только для активного менеджера.")
        for company_id, enabled in changes.items():
            self._require_management(conn, actor, company_id)
            previous = self._role(conn, company_id, account)
            if previous not in (None, "manager"):
                raise PermissionError("Роль сотрудника меняется в разделе «Компании».")
            if enabled and previous is None and not self.is_owner(actor) and username != account["username"]:
                raise PermissionError("Укажите точный логин существующего сотрудника.")
            if enabled != (previous == "manager"):
                self._persist_membership(conn, company_id, user_id, "manager" if enabled else "revoked")
        # Tenant projections are reconciled from committed platform memberships
        # before tenant requests. The access decision itself uses the platform DB.

    def set_requests_permissions(self, actor, company_id, user_id, *, can_view_colleague_requests: bool):
        with storage_operation_lock(self.platform_service._storage_operation_root()), self.db.transaction(immediate=True) as conn:
            self._require_management(conn, actor, company_id)
            account = self._account(conn, user_id)
            if account is None or self._role(conn, company_id, account) != "manager":
                raise LookupError("Активный менеджер компании не найден.")
            conn.execute(
                """INSERT INTO platform_company_memberships (company_id, user_id, role, can_view_colleague_requests)
                   VALUES (?, ?, 'manager', ?)
                   ON CONFLICT (company_id, user_id) DO UPDATE SET
                   can_view_colleague_requests=excluded.can_view_colleague_requests""",
                (company_id, user_id, can_view_colleague_requests),
            )
        return {"canViewColleagueRequests": can_view_colleague_requests}
