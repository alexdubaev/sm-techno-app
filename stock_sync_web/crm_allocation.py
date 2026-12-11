"""Administrative CRM responsibility and allocation in the current company."""

from datetime import datetime, timezone
import json
from zoneinfo import ZoneInfo

from stock_sync_web.bank_assignment_repository import BankAssignmentRepository
from stock_sync_web.manager_repository import ManagerRepository
from stock_sync_web.observer_access import is_observer_reader


ALLOCATION_SCHEMA = (
    """CREATE TABLE IF NOT EXISTS crm_client_allocations (
        id INTEGER PRIMARY KEY,
        client_id INTEGER NOT NULL REFERENCES crm_clients(id),
        manager_user_id INTEGER REFERENCES users(id),
        actor_user_id INTEGER NOT NULL REFERENCES users(id),
        assigned_at TEXT NOT NULL, ended_at TEXT, business_date TEXT NOT NULL
    )""",
    """CREATE UNIQUE INDEX IF NOT EXISTS crm_client_allocations_current
        ON crm_client_allocations(client_id) WHERE ended_at IS NULL""",
    """CREATE INDEX IF NOT EXISTS crm_client_allocations_bank_date
        ON crm_client_allocations(client_id, business_date)""",
    """CREATE TABLE IF NOT EXISTS crm_allocation_commits (
        actor_user_id INTEGER NOT NULL REFERENCES users(id),
        operation_key TEXT NOT NULL, parameters TEXT NOT NULL, result TEXT NOT NULL,
        PRIMARY KEY(actor_user_id, operation_key)
    )""",
)


def migrate(conn):
    for statement in ALLOCATION_SCHEMA:
        conn.execute(statement)
    if "region" not in {row["name"] for row in conn.execute("PRAGMA table_info(crm_clients)")}:
        conn.execute("ALTER TABLE crm_clients ADD COLUMN region TEXT")


class AllocationConflict(ValueError):
    def __init__(self, detail):
        super().__init__(detail["message"])
        self.detail = detail


class CrmAllocationRepository:
    def __init__(self, db, *, refresh_pending=None):
        self.db = db
        self.refresh_pending = refresh_pending

    @staticmethod
    def _active_admin(conn, actor_id):
        return bool(conn.execute("SELECT 1 FROM users WHERE id=? AND is_active=1 AND role='admin'", (actor_id,)).fetchone())

    @classmethod
    def _require_admin(cls, conn, actor_id):
        if not cls._active_admin(conn, actor_id):
            raise PermissionError("Распределять клиентов может только администратор компании.")

    @classmethod
    def can_view_company_records(cls, conn, actor_id):
        return is_observer_reader(actor_id) or cls._active_admin(conn, actor_id)

    @classmethod
    def client_scope(cls, conn, actor_id, client_id_sql):
        if cls.can_view_company_records(conn, actor_id):
            return "1=1", ()
        return (
            f"""EXISTS(SELECT 1 FROM crm_client_allocations ca
                JOIN crm_clients acl_client ON acl_client.id=ca.client_id
                JOIN users acl_user ON acl_user.id=ca.manager_user_id AND acl_user.is_active=1
                WHERE ca.client_id={client_id_sql} AND ca.manager_user_id=? AND ca.ended_at IS NULL
                    AND acl_client.is_inactive=0 AND acl_client.crm_archived_at IS NULL)""",
            (actor_id,),
        )

    @classmethod
    def require_client(cls, conn, actor_id, client_id):
        scope, params = cls.client_scope(conn, actor_id, "c.id")
        row = conn.execute(f"SELECT c.* FROM crm_clients c WHERE c.id=? AND ({scope})", (client_id, *params)).fetchone()
        if not row:
            raise PermissionError("Нет доступа к карточке клиента.")
        return row

    @staticmethod
    def current_manager(conn, client_id):
        row = conn.execute(
            "SELECT manager_user_id FROM crm_client_allocations WHERE client_id=? AND ended_at IS NULL",
            (client_id,),
        ).fetchone()
        return row["manager_user_id"] if row else None

    @staticmethod
    def _managers(conn):
        return [dict(row) for row in conn.execute("""SELECT id,COALESCE(NULLIF(full_name,''),username) AS name
            FROM users WHERE is_active=1 AND role='user' ORDER BY name,id""")]

    @staticmethod
    def _parameters(payload):
        ids = payload.get("managerIds")
        count = payload.get("perManager")
        location = payload.get("cityOrRegion") or ""
        released = payload.get("includeReleased", False)
        if not isinstance(ids, list) or not ids or any(type(i) is not int or i < 1 for i in ids) or len(set(ids)) != len(ids):
            raise ValueError("Выберите менеджеров без повторов.")
        if type(count) is not int or not 1 <= count <= 1000:
            raise ValueError("Укажите количество клиентов на менеджера от 1 до 1000.")
        if not isinstance(location, str) or len(location) > 250 or type(released) is not bool:
            raise ValueError("Некорректные параметры очереди.")
        return sorted(ids), count, location.strip().casefold(), released

    @staticmethod
    def _available(conn, location, released, *, random_order=False):
        conn.create_function("crm_location", 1, lambda value: (value or "").strip().casefold(), deterministic=True)
        order = " ORDER BY random()" if random_order else ""
        return conn.execute("""SELECT c.id,c.city,c.region FROM crm_clients c
            LEFT JOIN crm_client_allocations a ON a.client_id=c.id AND a.ended_at IS NULL
            WHERE c.is_buyer=1 AND c.is_inactive=0 AND c.crm_archived_at IS NULL
                AND (a.id IS NULL OR (a.manager_user_id IS NULL AND ?))
                AND (?='' OR crm_location(c.city)=? OR crm_location(c.region)=?)""" + order,
            (released, location, location, location)).fetchall()

    @classmethod
    def _validate_managers(cls, conn, ids):
        if not set(ids) <= {row["id"] for row in cls._managers(conn)}:
            raise ValueError("Выберите активных менеджеров компании.")

    @classmethod
    def _preview(cls, conn, ids, count, available):
        cls._validate_managers(conn, ids)
        return dict(available=len(available), requested=len(ids)*count,
                    counts=[dict(managerId=manager, count=count) for manager in ids])

    def preview(self, actor_id, payload):
        ids, count, location, released = self._parameters(payload)
        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            self._require_admin(conn, actor_id)
            return self._preview(conn, ids, count, self._available(conn, location, released))

    def queue(self, actor_id):
        with self.db.transaction() as conn:
            conn.execute("BEGIN")
            if not self.can_view_company_records(conn, actor_id):
                self._require_admin(conn, actor_id)
            rows = conn.execute("""SELECT c.id, COALESCE(NULLIF(c.document_name,''), NULLIF(c.full_name,''), c.name) AS name,
                c.city,c.region,a.manager_user_id AS managerId,a.assigned_at AS changedAt,
                CASE WHEN a.id IS NOT NULL AND a.manager_user_id IS NULL THEN 1 ELSE 0 END AS released
                FROM crm_clients c LEFT JOIN crm_client_allocations a ON a.client_id=c.id AND a.ended_at IS NULL
                WHERE c.is_buyer=1 AND c.is_inactive=0 AND c.crm_archived_at IS NULL
                ORDER BY c.id DESC""").fetchall()
            return dict(items=[dict(row) for row in rows], managers=self._managers(conn),
                        locations=sorted({row[col].strip() for row in rows for col in ("city", "region") if row[col] and row[col].strip()}, key=str.casefold))

    def history(self, actor_id, client_id):
        with self.db.transaction() as conn:
            if not self.can_view_company_records(conn, actor_id):
                self._require_admin(conn, actor_id)
            return [dict(row) for row in conn.execute("""SELECT manager_user_id AS managerId, actor_user_id AS actorId,
                assigned_at AS assignedAt, ended_at AS endedAt FROM crm_client_allocations
                WHERE client_id=? ORDER BY id DESC""", (client_id,))]

    def _change(self, conn, actor_id, client_id, manager_user_id, instant):
        previous = self.current_manager(conn, client_id)
        if previous == manager_user_id:
            return False
        timestamp = instant.isoformat(timespec="microseconds")
        day = instant.astimezone(ZoneInfo("Europe/Moscow")).date().isoformat()
        conn.execute("UPDATE crm_client_allocations SET ended_at=? WHERE client_id=? AND ended_at IS NULL",
                     (timestamp, client_id))
        conn.execute("""INSERT INTO crm_client_allocations(client_id, manager_user_id, actor_user_id, assigned_at, business_date)
            VALUES (?,?,?,?,?)""", (client_id, manager_user_id, actor_id, timestamp, day))
        if previous is not None:
            conn.execute("DELETE FROM crm_row_preferences WHERE owner_user_id=? AND crm_client_id=?", (previous, client_id))
            conn.execute("DELETE FROM crm_assignments WHERE owner_user_id=? AND crm_client_id=?", (previous, client_id))
        manager_account = None
        if manager_user_id is not None:
            ManagerRepository._sync_accounts(conn)
            manager_account = conn.execute("SELECT id FROM manager_accounts WHERE user_id=?", (manager_user_id,)).fetchone()["id"]
            conn.execute("""INSERT OR IGNORE INTO crm_tabs(owner_user_id,name,system_kind,sort_order,created_at,updated_at)
                VALUES (?,'Обзвон','work',0,?,?)""", (manager_user_id, timestamp, timestamp))
            tab = conn.execute("SELECT id FROM crm_tabs WHERE owner_user_id=? AND system_kind='work'", (manager_user_id,)).fetchone()
            conn.execute("DELETE FROM crm_assignments WHERE owner_user_id=? AND crm_client_id=?",
                         (manager_user_id, client_id))
            conn.execute("""INSERT INTO crm_assignments(owner_user_id,crm_client_id,tab_id,created_at,updated_at)
                VALUES (?,?,?,?,?)""", (manager_user_id, client_id, tab["id"], timestamp, timestamp))
        version = conn.execute("SELECT version FROM crm_sales_assignment_versions WHERE client_id=?", (client_id,)).fetchone()
        BankAssignmentRepository(self.db)._set_assignment_in_transaction(
            conn, dict(id=actor_id, role="admin"), client_id, manager_account, day,
            "Распределение клиентов CRM", version["version"] if version else 0,
            refresh_pending=(lambda connection, cid: self.refresh_pending(connection, cid, actor_id))
            if self.refresh_pending is not None else None,
        )
        return True

    def change(self, actor_id, client_id, manager_user_id, expected_manager_user_id):
        with self.db.transaction(immediate=True) as conn:
            self._require_admin(conn, actor_id)
            client = self.require_client(conn, actor_id, client_id)
            current = self.current_manager(conn, client_id)
            if current != expected_manager_user_id:
                raise AllocationConflict(dict(message="Закрепление изменилось. Обновите общую базу.", managerId=current))
            if client["is_inactive"] or client["crm_archived_at"]:
                raise ValueError("Нельзя распределить неактивного или архивного клиента.")
            if manager_user_id is not None:
                self._validate_managers(conn, [manager_user_id])
            self._change(conn, actor_id, client_id, manager_user_id, datetime.now(timezone.utc))
            return dict(clientId=client_id, managerId=manager_user_id)

    def assign_new_client(self, conn, actor_id, client_id):
        """Allocate a card inserted by this manager in the same transaction."""
        eligible = conn.execute("""SELECT 1 FROM users u JOIN crm_clients c ON c.crm_owner_user_id=u.id
            WHERE u.id=? AND u.is_active=1 AND u.role='user' AND c.id=? AND c.is_inactive=0
              AND c.crm_archived_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM crm_client_allocations a WHERE a.client_id=c.id)""",
            (actor_id, client_id)).fetchone()
        if not eligible:
            raise PermissionError("Только активный менеджер может закрепить за собой добавленного клиента.")
        self._change(conn, actor_id, client_id, actor_id, datetime.now(timezone.utc))

    def commit(self, actor_id, payload, operation_key):
        if not isinstance(operation_key, str) or not operation_key.strip() or len(operation_key) > 128:
            raise ValueError("Укажите ключ операции распределения.")
        ids, count, location, released = self._parameters(payload)
        parameters = json.dumps([ids, count, location, released], ensure_ascii=False)
        with self.db.transaction(immediate=True) as conn:
            self._require_admin(conn, actor_id)
            previous = conn.execute("""SELECT parameters,result FROM crm_allocation_commits
                WHERE actor_user_id=? AND operation_key=?""", (actor_id, operation_key)).fetchone()
            if previous:
                if previous["parameters"] != parameters:
                    raise AllocationConflict(dict(message="Ключ уже использован для другого распределения."))
                return json.loads(previous["result"])
            available = self._available(conn, location, released, random_order=True)
            result = self._preview(conn, ids, count, available)
            if result["available"] < result["requested"]:
                raise AllocationConflict(dict(result, message="В очереди недостаточно свободных клиентов."))
            instant = datetime.now(timezone.utc)
            allocations = []
            for index, manager in enumerate(ids):
                assigned_ids = [row["id"] for row in available[index*count:(index+1)*count]]
                for client_id in assigned_ids:
                    self._change(conn, actor_id, client_id, manager, instant)
                allocations.append(dict(managerId=manager, clientIds=assigned_ids))
            result.update(allocations=allocations)
            conn.execute("INSERT INTO crm_allocation_commits VALUES (?,?,?,?)",
                         (actor_id, operation_key, parameters, json.dumps(result)))
            return result
