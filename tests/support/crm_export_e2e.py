"""Synthetic-only seed for browser downloads from the real CRM screen."""

import re


def install_crm_export_fixture(api):
    from fastapi import Depends, HTTPException

    from stock_sync_web.crm_allocation import CrmAllocationRepository
    from stock_sync_web.crm_repository import CrmRepository
    from stock_sync_web.crm_phone_statuses import set_phone_status

    @api.app.post("/api/e2e/crm-export")
    def seed(payload: dict, context=Depends(api._get_company_context)):
        if context.actor["role"] != "admin":
            raise HTTPException(403, "Только администратор.")
        run = payload["run"]
        if not re.fullmatch(r"[a-z0-9-]{1,45}", run):
            raise HTTPException(400, "Некорректный идентификатор теста.")
        db = context.service.db
        repo = CrmRepository(db)
        shared = db.crm_allocation_enabled
        actor = context.actor["id"]
        prefix = f"Экспорт-тест {run}"
        password = "isolated-export-password"
        managers = []
        for suffix in ("owner", "peer"):
            username = f"export-{run}-{suffix}"
            manager_id = api.SERVICE.create_user(username=username, password=password, role="user", full_name=username)
            if shared:
                api.get_company_registry().set_membership(context.actor, context.company_id, manager_id, "manager", username=username)
            managers.append((username, manager_id))
        (username, manager_id), (_, peer_id) = managers
        tab_name = "Обзвон сегодня"
        tab_id = repo.create_tab_for_actor(actor_id=manager_id, owner_id=manager_id, name=tab_name)["id"]

        def client(label, owner=manager_id, **values):
            return db.create_crm_client_card({"document_name": f"{prefix} {label}", "is_buyer": True, **values},
                                             owner_user_id=owner)["id"]

        def assign(client_id, owner=manager_id):
            if shared:
                CrmAllocationRepository(db).change(actor, client_id, owner, None)
            if owner == manager_id:
                repo.assign_client_for_actor(actor_id=owner, owner_id=owner, client_id=client_id, tab_id=tab_id)

        def link(client_id):
            with db.transaction() as conn:
                counterparty_id = conn.execute(
                    "INSERT INTO counterparties(onec_key,name,updated_at) VALUES (?, ?, 't')",
                    (f"export-{run}-{client_id}", prefix),
                ).lastrowid
                conn.execute("UPDATE crm_clients SET linked_counterparty_id=? WHERE id=?", (counterparty_id, client_id))

        target = client("00", city="Казань", inn="001234567890", phone="0012300; +7 900 100-10-10",
                        email="office@example.test", contact_person="Общий отдел",
                        notes="Общие сведения синтетического клиента")
        assign(target)
        excluded_by_filter = client("без почты")
        assign(excluded_by_filter)
        total = 54 if shared else 2
        for idx in range(1, total):
            other = client(f"{idx:02d}", email=f"test{idx}@example.test")
            assign(other)
            if not shared:
                link(other)
        if not shared:
            link(target)
        private = client("недоступный", owner=peer_id)
        if shared:
            assign(private, peer_id)
        else:
            peer_tab = repo.ensure_work_tab_for_actor(actor_id=peer_id, owner_id=peer_id)
            repo.assign_client_for_actor(actor_id=peer_id, owner_id=peer_id, client_id=private, tab_id=peer_tab["id"])
        for name, phone, email in (
            ("Мария", "001225", "maria@example.test"), ("Иван", "+7 900 111-22-33", "ivan@example.test"),
        ):
            repo.add_contact_for_actor(actor_id=manager_id, owner_id=manager_id, client_id=target,
                                       name=name, position="Снабжение", phone=phone, email=email, is_primary=name == "Мария")
        repo.save_client_note_for_actor(actor_id=manager_id, owner_id=manager_id, client_id=target, body="=личная заметка")
        repo.add_event_for_actor(actor_id=manager_id, owner_id=manager_id, client_id=target, kind="call", body="Перезвонить завтра")
        if shared:
            set_phone_status(db, manager_id, target, "001225", "reached")
            repo.add_event_for_actor(actor_id=actor, owner_id=actor, client_id=target, kind="call", body="Общий результат")
        else:
            repo.save_client_note_for_actor(actor_id=peer_id, owner_id=peer_id, client_id=target, body="Скрытая заметка коллеги")
        return {"username": username, "password": password, "prefix": prefix, "tabName": tab_name, "tabId": tab_id,
                "target": target, "private": private, "managerId": manager_id, "peerId": peer_id, "total": total}
