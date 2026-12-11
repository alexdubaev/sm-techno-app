from __future__ import annotations

import tempfile
import unittest
import os
import json
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook
from io import BytesIO

os.environ.setdefault("SM_TECHNO_INITIAL_ADMIN_PASSWORD", "crm-api-test-password")

import stock_sync_api
from stock_sync_web.crm_repository import CrmRepository
from stock_sync_web.database import WebDatabase
from stock_sync_web.service import WebStockSyncService
from stock_sync_desktop.onec_api import OneCClientError


class CrmApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.service = WebStockSyncService(db=WebDatabase(Path(self.temp_dir.name) / "crm-api.db"))
        self.service.bootstrap()
        self.owner_id = self.service.db.create_user(username="owner", password="password", role="user")
        self.other_id = self.service.db.create_user(username="other", password="password", role="user")
        self.admin_id = self.service.db.create_user(
            username="admin-api",
            password="password",
            role="admin",
            full_name="Администратор Архива",
        )
        self.original_service = stock_sync_api.SERVICE
        stock_sync_api.SERVICE = self.service
        self.current_user = {"id": self.owner_id, "role": "user", "username": "owner"}
        stock_sync_api.app.dependency_overrides[stock_sync_api._get_current_user] = lambda: self.current_user
        self.client = TestClient(stock_sync_api.app)

    def tearDown(self) -> None:
        self.client.close()
        stock_sync_api.app.dependency_overrides.clear()
        stock_sync_api.SERVICE = self.original_service
        self.temp_dir.cleanup()

    def as_user(self, user_id: int, role: str = "user") -> None:
        self.current_user = {"id": user_id, "role": role, "username": "test"}

    @staticmethod
    def import_workbook(*, valid: bool = True) -> bytes:
        book = Workbook()
        book.active.title = "Клиенты"
        book.active.append(["Компания", "ИНН"])
        book.active.append(["Импорт API", "1234567890" if valid else None])
        output = BytesIO()
        book.save(output)
        return output.getvalue()

    def test_excel_import_preview_and_final_use_multipart_without_onec_calls(self) -> None:
        from unittest.mock import patch
        content = self.import_workbook()
        data = {"newTabName": "Загрузка", "includeExistingClients": "false"}
        files = {"file": ("crm.xlsx", content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}
        with patch.object(self.service, "sync_crm_counterparties_for_user", side_effect=AssertionError("1C invoked")) as sync_spy:
            preview = self.client.post("/api/crm/import/preview", data=data, files=files)
            self.assertEqual(200, preview.status_code, preview.text)
            self.assertEqual(1, preview.json()["clientsToCreate"])
            with self.service.db.connect() as conn:
                self.assertEqual(0, conn.execute("SELECT COUNT(*) FROM crm_clients").fetchone()[0])
            imported = self.client.post("/api/crm/import", data=data, files=files)
            self.assertEqual(200, imported.status_code, imported.text)
            self.assertEqual("Загрузка", imported.json()["targetTab"]["name"])
            self.assertEqual(0, sync_spy.call_count)

    def test_excel_final_revalidates_workbook_and_returns_structured_errors(self) -> None:
        valid_files = {"file": ("crm.xlsx", self.import_workbook())}
        data = {"newTabName": "Загрузка"}
        self.assertEqual(200, self.client.post("/api/crm/import/preview", data=data, files=valid_files).status_code)
        rejected = self.client.post("/api/crm/import", data=data, files={"file": ("crm.xlsx", self.import_workbook(valid=False))})
        self.assertEqual(400, rejected.status_code)
        self.assertEqual("insufficient_identity", rejected.json()["detail"]["errors"][0]["code"])
        with self.service.db.connect() as conn:
            self.assertEqual(0, conn.execute("SELECT COUNT(*) FROM crm_tabs WHERE name = 'Загрузка'").fetchone()[0])

    def test_excel_rename_keeps_serialized_names_consistent(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Старое", "inn": "1234567890"}).json()
        imported = self.client.post("/api/crm/import", data={"targetTabId": created["assignment"]["tabId"]}, files={"file": ("crm.xlsx", self.import_workbook())})
        self.assertEqual(200, imported.status_code, imported.text)
        card = self.client.get(f"/api/crm/clients/{created['client']['id']}").json()["client"]
        self.assertEqual("Импорт API", card["documentName"])
        self.assertEqual("Импорт API", card["name"])

    def test_client_note_api_replaces_one_workspace_note_and_history_accepts_only_calls(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Клиент с заметкой"}).json()
        client_id = created["client"]["id"]

        empty_note = self.client.get(f"/api/crm/clients/{client_id}/note")
        first_note = self.client.put(
            f"/api/crm/clients/{client_id}/note",
            json={"body": "Покупает под проекты; заранее согласовывать сроки."},
        )
        updated_note = self.client.put(
            f"/api/crm/clients/{client_id}/note",
            json={"body": "Покупает под проекты; согласовывать сроки заранее."},
        )
        rejected_event = self.client.post(
            f"/api/crm/clients/{client_id}/events",
            json={"kind": "meeting", "body": "Встреча состоялась"},
        )
        call = self.client.post(
            f"/api/crm/clients/{client_id}/events",
            json={"kind": "call", "body": "Согласовали сроки поставки."},
        )

        self.assertEqual(200, empty_note.status_code)
        self.assertIsNone(empty_note.json()["note"])
        self.assertEqual(200, first_note.status_code, first_note.text)
        self.assertEqual(first_note.json()["note"]["id"], updated_note.json()["note"]["id"])
        self.assertEqual(
            "Покупает под проекты; согласовывать сроки заранее.",
            updated_note.json()["note"]["body"],
        )
        self.assertEqual(400, rejected_event.status_code)
        self.assertEqual(201, call.status_code)
        self.assertEqual("call", call.json()["event"]["kind"])

    def test_excel_import_permissions_targets_and_invalid_file(self) -> None:
        files = {"file": ("crm.xlsx", self.import_workbook())}
        for path in ("/api/crm/import/preview", "/api/crm/import"):
            self.assertEqual(400, self.client.post(path, files=files).status_code)
            self.assertEqual(403, self.client.post(f"{path}?ownerId={self.other_id}", files=files, data={"newTabName": "Загрузка"}).status_code)
            self.as_user(self.admin_id, "admin")
            self.assertEqual(403, self.client.post(f"{path}?ownerId={self.owner_id}", files=files, data={"newTabName": "Загрузка"}).status_code)
            self.as_user(self.owner_id)
        malformed = self.client.post("/api/crm/import/preview", files={"file": ("broken.xlsx", b"broken")}, data={"newTabName": "Загрузка"})
        self.assertEqual(400, malformed.status_code)

    def test_excel_import_skips_matching_archived_primary_client_without_restoring_or_mutating_it(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Архивный импорт", "inn": "1234567890"},
        ).json()
        client_id = created["client"]["id"]
        target_tab_id = created["assignment"]["tabId"]
        self.link_primary_client(client_id, 1103)
        self.as_user(self.admin_id, "admin")
        archived = self.client.post(
            f"/api/crm/clients/{client_id}/primary-archive",
            json={"reason": "В архиве"},
        )
        self.as_user(self.owner_id)
        workbook = load_workbook(BytesIO(self.import_workbook()))
        contacts = workbook.create_sheet("Контакты")
        contacts.append(["Компания", "Контактное лицо", "Телефон"])
        contacts.append(["Импорт API", "Новый контакт", "+7 999 555-44-33"])
        imported_workbook = BytesIO()
        workbook.save(imported_workbook)
        workbook.close()
        content = imported_workbook.getvalue()
        request = {
            "data": {"targetTabId": str(target_tab_id)},
            "files": {"file": ("crm.xlsx", content)},
        }

        with patch.object(
            self.service,
            "sync_crm_counterparties_for_user",
            side_effect=AssertionError("1C invoked"),
        ) as sync_spy:
            preview = self.client.post("/api/crm/import/preview", **request)
            imported = self.client.post("/api/crm/import", **request)

        with self.service.db.connect() as conn:
            client_rows = conn.execute(
                "SELECT id, document_name, crm_archived_at, crm_archive_reason FROM crm_clients"
            ).fetchall()
            contact_count = conn.execute(
                "SELECT COUNT(*) FROM crm_contacts WHERE crm_client_id = ?", (client_id,)
            ).fetchone()[0]

        self.assertEqual(200, archived.status_code, archived.text)
        self.assertEqual(200, preview.status_code, preview.text)
        self.assertEqual(1, preview.json()["skippedArchived"])
        self.assertEqual(0, preview.json()["clientsToCreate"])
        self.assertEqual(0, preview.json()["clientsToUpdate"])
        self.assertEqual(0, preview.json()["clientsToAssign"])
        self.assertEqual(200, imported.status_code, imported.text)
        self.assertEqual(1, imported.json()["skippedArchived"])
        self.assertEqual(0, sync_spy.call_count)
        self.assertEqual(1, len(client_rows))
        self.assertEqual("Архивный импорт", client_rows[0]["document_name"])
        self.assertTrue(client_rows[0]["crm_archived_at"])
        self.assertEqual("В архиве", client_rows[0]["crm_archive_reason"])
        self.assertEqual(0, contact_count)

    def create_open_sync_conflict(self) -> tuple[int, dict[str, object]]:
        created = self.client.post("/api/crm/clients", json={"documentName": "Базовое имя"}).json()
        client_id = created["client"]["id"]
        self.service.db.update_crm_client_sync_state(client_id, sync_status="synced", synced=True)
        with self.service.db.transaction() as conn:
            conn.execute("UPDATE crm_clients SET document_name = ? WHERE id = ?", ("Локальное имя", client_id))
        self.service.db.merge_crm_client_fields_from_counterparty(
            client_id,
            {"document_name": "Имя из 1С", "email": "", "phone": ""},
        )
        conflict = self.client.get(f"/api/crm/clients/{client_id}/sync-conflicts").json()["items"][0]
        return client_id, conflict

    def link_primary_client(self, client_id: int, counterparty_id: int) -> None:
        with self.service.db.transaction() as conn:
            conn.execute(
                "INSERT INTO counterparties(id, onec_key, name, updated_at) VALUES (?, ?, ?, ?)",
                (counterparty_id, f"onec-{counterparty_id}", f"Компания {counterparty_id}", "2026-09-04T00:00:00"),
            )
            conn.execute(
                "UPDATE crm_clients SET linked_counterparty_id = ?, sync_status = 'synced' WHERE id = ?",
                (counterparty_id, client_id),
            )

    def test_admin_can_archive_list_and_restore_linked_primary_client_without_onec(self) -> None:
        client_id = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Короткое имя", "fullName": "Полное имя клиента", "inn": "1234567890"},
        ).json()["client"]["id"]
        self.link_primary_client(client_id, 1101)
        self.as_user(self.admin_id, "admin")

        with patch.object(
            self.service,
            "sync_crm_counterparties_for_user",
            side_effect=AssertionError("1C invoked"),
        ) as sync_spy:
            archived = self.client.post(
                f"/api/crm/clients/{client_id}/primary-archive",
                json={"reason": "  Неактуальный  "},
            )
            archive = self.client.get("/api/crm/primary-archive")
            repeated_archive = self.client.post(
                f"/api/crm/clients/{client_id}/primary-archive",
                json={"reason": "Повтор"},
            )
            restored = self.client.post(f"/api/crm/clients/{client_id}/primary-restore")
            repeated_restore = self.client.post(f"/api/crm/clients/{client_id}/primary-restore")

        self.assertEqual(200, archived.status_code, archived.text)
        self.assertEqual(200, archive.status_code, archive.text)
        self.assertEqual(409, repeated_archive.status_code, repeated_archive.text)
        self.assertEqual(200, restored.status_code, restored.text)
        self.assertEqual(409, repeated_restore.status_code, repeated_restore.text)
        self.assertEqual(0, sync_spy.call_count)

        payload = archive.json()
        self.assertEqual(0, payload["activeCount"])
        self.assertEqual(1, payload["archivedCount"])
        self.assertEqual(1, len(payload["items"]))
        row = payload["items"][0]
        self.assertEqual(client_id, row["id"])
        self.assertEqual("Полное имя клиента", row["fullName"])
        self.assertEqual("Неактуальный", row["archiveReason"])
        self.assertEqual(self.admin_id, row["archivedByUserId"])
        self.assertEqual("Администратор Архива", row["archivedByFullName"])
        self.assertTrue(row["archivedAt"])
        self.assertNotIn("username", row)
        self.assertNotIn("login", row)
        with self.service.db.connect() as conn:
            is_inactive = conn.execute("SELECT is_inactive FROM crm_clients WHERE id = ?", (client_id,)).fetchone()[0]
        self.assertEqual(0, is_inactive)

    def test_non_admin_cannot_list_archive_or_mutate_primary_archive(self) -> None:
        client_id = self.client.post("/api/crm/clients", json={"documentName": "Закрытая компания"}).json()["client"]["id"]
        self.link_primary_client(client_id, 1102)

        responses = [
            self.client.get("/api/crm/primary-archive"),
            self.client.post(f"/api/crm/clients/{client_id}/primary-archive", json={"reason": "Нет прав"}),
            self.client.post(f"/api/crm/clients/{client_id}/primary-restore"),
        ]

        self.assertEqual([403, 403, 403], [response.status_code for response in responses])

    def test_local_card_is_created_in_own_work_tab_without_onec(self) -> None:
        response = self.client.post("/api/crm/clients", json={"documentName": "Новый лид"})

        self.assertEqual(201, response.status_code)
        data = response.json()
        self.assertEqual("Новый лид", data["client"]["documentName"])
        self.assertEqual("local", data["client"]["syncStatus"])
        self.assertEqual("В работе", data["assignment"]["tabName"])
        self.assertIsNone(data["client"]["linkedCounterpartyId"])

    def test_crm_send_and_retry_are_rejected_without_creating_jobs(self) -> None:
        """A stale CRM browser must not queue a 1C create through legacy routes."""
        client_id = self.client.post(
            "/api/crm/clients", json={"documentName": "Локально"}
        ).json()["client"]["id"]

        send = self.client.post(f"/api/crm/clients/{client_id}/send-to-onec")
        retry = self.client.post(f"/api/crm/clients/{client_id}/retry-onec")
        with self.service.db.connect() as conn:
            jobs = conn.execute(
                "SELECT id FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)
            ).fetchall()

        self.assertEqual(409, send.status_code)
        self.assertEqual(409, retry.status_code)
        self.assertEqual([], jobs)

    def test_crm_send_and_retry_preserve_workspace_write_authorization(self) -> None:
        client_id = self.client.post(
            "/api/crm/clients", json={"documentName": "Локально"}
        ).json()["client"]["id"]
        self.as_user(self.admin_id, "admin")

        send = self.client.post(
            f"/api/crm/clients/{client_id}/send-to-onec?ownerId={self.owner_id}"
        )
        retry = self.client.post(
            f"/api/crm/clients/{client_id}/retry-onec?ownerId={self.owner_id}"
        )

        self.assertEqual(403, send.status_code)
        self.assertEqual(403, retry.status_code)

    def test_non_admin_cannot_supply_another_owner_context(self) -> None:
        response = self.client.get(f"/api/crm/tabs?ownerId={self.other_id}")

        self.assertEqual(403, response.status_code)

    def test_admin_must_explicitly_choose_owner_and_can_read_its_workspace(self) -> None:
        repo = CrmRepository(self.service.db)
        card = repo.create_local_client(actor_id=self.owner_id, values={"document_name": "Лид владельца"})
        work = repo.ensure_work_tab_for_actor(actor_id=self.owner_id, owner_id=self.owner_id)
        repo.assign_client_for_actor(actor_id=self.owner_id, owner_id=self.owner_id, client_id=card["id"], tab_id=work["id"])
        self.as_user(self.admin_id, "admin")

        missing_context = self.client.get("/api/crm/tabs")
        response = self.client.get(f"/api/crm/tabs?ownerId={self.owner_id}")

        self.assertEqual(400, missing_context.status_code)
        self.assertEqual(200, response.status_code)
        self.assertEqual(self.owner_id, response.json()["ownerId"])
        self.assertEqual("В работе", response.json()["items"][0]["name"])

    def test_personal_operations_and_admin_archive_are_server_guarded(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Лид"}).json()
        client_id = created["client"]["id"]
        tab_id = created["assignment"]["tabId"]
        contact = self.client.post(f"/api/crm/clients/{client_id}/contacts", json={"name": "Ирина", "isPrimary": True})
        event = self.client.post(f"/api/crm/clients/{client_id}/events", json={"kind": "call", "body": "Позвонили"})
        reminder = self.client.post(f"/api/crm/clients/{client_id}/reminders", json={"dueAt": "2026-09-05T10:00:00Z"})
        denied = self.client.post(f"/api/crm/clients/{client_id}/archive", json={"reason": "Нет"})

        self.assertEqual(201, contact.status_code)
        self.assertEqual(201, event.status_code)
        self.assertEqual(201, reminder.status_code)
        self.assertEqual(403, denied.status_code)
        self.as_user(self.admin_id, "admin")
        archived = self.client.post(f"/api/crm/clients/{client_id}/archive?ownerId={self.owner_id}", json={"reason": "Дубликат"})
        audit = self.client.get(f"/api/crm/clients/{client_id}/audit?ownerId={self.owner_id}")

        self.assertEqual(200, archived.status_code)
        self.assertEqual(200, audit.status_code)
        self.assertEqual(self.admin_id, audit.json()["items"][0]["actorUserId"])
        self.assertEqual(self.owner_id, audit.json()["items"][0]["ownerUserId"])
        self.assertEqual(tab_id, created["assignment"]["tabId"])

    def test_owner_can_create_personal_tab_and_move_local_lead(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Лид для переноса"}).json()
        client_id = created["client"]["id"]

        tab_response = self.client.post("/api/crm/tabs", json={"name": "Перезвонить"})

        self.assertEqual(201, tab_response.status_code)
        tab = tab_response.json()["tab"]
        moved = self.client.post(f"/api/crm/clients/{client_id}/move", json={"tabId": tab["id"]})

        self.assertEqual(200, moved.status_code)
        self.assertEqual("Перезвонить", moved.json()["assignment"]["tabName"])

    def test_local_lead_is_not_readable_by_another_user_and_admin_needs_context(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Закрытый лид"}).json()
        client_id = created["client"]["id"]

        self.as_user(self.other_id)
        denied = self.client.get(f"/api/crm/clients/{client_id}")
        self.assertEqual(403, denied.status_code)

        self.as_user(self.admin_id, "admin")
        missing_context = self.client.get(f"/api/crm/clients/{client_id}")
        self.assertEqual(400, missing_context.status_code)

    def test_owner_can_read_the_current_sync_conflict_values(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Базовое имя"}).json()
        client_id = created["client"]["id"]
        self.service.db.update_crm_client_sync_state(client_id, sync_status="synced", synced=True)
        with self.service.db.transaction() as conn:
            conn.execute("UPDATE crm_clients SET document_name = ? WHERE id = ?", ("Локальное имя", client_id))
        self.service.db.merge_crm_client_fields_from_counterparty(
            client_id,
            {"document_name": "Имя из 1С", "email": "", "phone": ""},
        )

        listed = self.client.get(f"/api/crm/clients/{client_id}/sync-conflicts")

        self.assertEqual(200, listed.status_code, listed.text)
        self.assertEqual(
            [{"fieldName": "documentName", "localValue": "Локальное имя", "remoteValue": "Имя из 1С", "sourceVersion": 1}],
            [{key: item[key] for key in ("fieldName", "localValue", "remoteValue", "sourceVersion")} for item in listed.json()["items"]],
        )

    def test_other_owner_cannot_read_or_resolve_a_sync_conflict(self) -> None:
        client_id, conflict = self.create_open_sync_conflict()

        self.as_user(self.other_id)
        listed = self.client.get(f"/api/crm/clients/{client_id}/sync-conflicts")
        resolved = self.client.post(
            f"/api/crm/clients/{client_id}/sync-conflicts/{conflict['id']}/resolve",
            json={"choice": "remote", "expectedUpdatedAt": conflict["updatedAt"]},
        )

        self.assertEqual(403, listed.status_code)
        self.assertEqual(403, resolved.status_code)

    def test_non_author_cannot_read_or_resolve_a_linked_card_sync_conflict(self) -> None:
        """A shared primary-list row does not make its field conflict public."""
        created = self.client.post("/api/crm/clients", json={"documentName": "Общий конфликт"}).json()
        client_id = created["client"]["id"]
        self.link_primary_client(client_id, 865)
        with self.service.db.transaction() as conn:
            conn.execute("UPDATE crm_clients SET document_name = ? WHERE id = ?", ("Локальное значение", client_id))
        self.service.db.merge_crm_client_fields_from_counterparty(
            client_id,
            {"document_name": "Значение из 1С", "email": "", "phone": ""},
        )
        conflict = self.client.get(f"/api/crm/clients/{client_id}/sync-conflicts").json()["items"][0]

        self.as_user(self.other_id)
        listed = self.client.get(f"/api/crm/clients/{client_id}/sync-conflicts")
        resolved = self.client.post(
            f"/api/crm/clients/{client_id}/sync-conflicts/{conflict['id']}/resolve",
            json={"choice": "remote", "expectedUpdatedAt": conflict["updatedAt"]},
        )

        self.assertEqual(403, listed.status_code)
        self.assertEqual(403, resolved.status_code)

    def test_stale_sync_conflict_version_keeps_the_conflict_open(self) -> None:
        client_id, conflict = self.create_open_sync_conflict()

        resolved = self.client.post(
            f"/api/crm/clients/{client_id}/sync-conflicts/{conflict['id']}/resolve",
            json={"choice": "remote", "expectedUpdatedAt": "устаревшая-версия"},
        )
        listed = self.client.get(f"/api/crm/clients/{client_id}/sync-conflicts")

        self.assertEqual(409, resolved.status_code)
        self.assertIn("уже изменён", resolved.json()["detail"])
        self.assertEqual([conflict["id"]], [item["id"] for item in listed.json()["items"]])

    def test_owner_can_resolve_current_sync_conflict_with_remote_value(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Базовое имя"}).json()
        client_id = created["client"]["id"]
        self.service.db.update_crm_client_sync_state(client_id, sync_status="synced", synced=True)
        with self.service.db.transaction() as conn:
            conn.execute("UPDATE crm_clients SET document_name = ? WHERE id = ?", ("Локальное имя", client_id))
        self.service.db.merge_crm_client_fields_from_counterparty(
            client_id,
            {"document_name": "Имя из 1С", "email": "", "phone": ""},
        )
        conflict = self.client.get(f"/api/crm/clients/{client_id}/sync-conflicts").json()["items"][0]

        resolved = self.client.post(
            f"/api/crm/clients/{client_id}/sync-conflicts/{conflict['id']}/resolve",
            json={"choice": "remote", "expectedUpdatedAt": conflict["updatedAt"]},
        )

        self.assertEqual(200, resolved.status_code, resolved.text)
        self.assertEqual("Имя из 1С", resolved.json()["client"]["documentName"])
        self.assertEqual("synced", resolved.json()["client"]["syncStatus"])
        self.assertEqual([], self.client.get(f"/api/crm/clients/{client_id}/sync-conflicts").json()["items"])
        audit = self.client.get(f"/api/crm/clients/{client_id}/audit")
        with self.service.db.connect() as conn:
            conflict_row = conn.execute("SELECT status, resolved_value_json, resolved_by_user_id FROM crm_sync_conflicts WHERE id = ?", (conflict["id"],)).fetchone()
            snapshot = conn.execute("SELECT last_synced_snapshot FROM crm_sync_state WHERE crm_client_id = ?", (client_id,)).fetchone()
        self.assertEqual(("resolved_remote", '"Имя из 1С"', self.owner_id), tuple(conflict_row))
        self.assertEqual("Имя из 1С", json.loads(snapshot["last_synced_snapshot"])["document_name"])
        self.assertEqual([(self.owner_id, self.owner_id, "resolve_sync_conflict", "remote")], [
            (item["actorUserId"], item["ownerUserId"], item["action"], item["reason"])
            for item in audit.json()["items"]
        ])

    def test_owner_can_keep_local_value_when_safe_remote_write_is_unavailable(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Базовое имя"}).json()
        client_id = created["client"]["id"]
        self.service.db.update_crm_client_sync_state(client_id, sync_status="synced", synced=True)
        with self.service.db.transaction() as conn:
            conn.execute("UPDATE crm_clients SET document_name = ? WHERE id = ?", ("Локальное имя", client_id))
        self.service.db.merge_crm_client_fields_from_counterparty(
            client_id,
            {"document_name": "Имя из 1С", "email": "", "phone": ""},
        )
        conflict = self.client.get(f"/api/crm/clients/{client_id}/sync-conflicts").json()["items"][0]

        resolved = self.client.post(
            f"/api/crm/clients/{client_id}/sync-conflicts/{conflict['id']}/resolve",
            json={"choice": "local", "expectedUpdatedAt": conflict["updatedAt"]},
        )

        self.assertEqual(200, resolved.status_code, resolved.text)
        self.assertEqual("Локальное имя", resolved.json()["client"]["documentName"])
        self.assertEqual("blocked_capability", resolved.json()["client"]["syncStatus"])
        audit = self.client.get(f"/api/crm/clients/{client_id}/audit")
        with self.service.db.connect() as conn:
            conflict_row = conn.execute("SELECT status, resolved_value_json, resolved_by_user_id FROM crm_sync_conflicts WHERE id = ?", (conflict["id"],)).fetchone()
            snapshot = conn.execute("SELECT last_synced_snapshot FROM crm_sync_state WHERE crm_client_id = ?", (client_id,)).fetchone()
        self.assertEqual(("resolved_local", '"Локальное имя"', self.owner_id), tuple(conflict_row))
        self.assertEqual("Имя из 1С", json.loads(snapshot["last_synced_snapshot"])["document_name"])
        self.assertEqual([(self.owner_id, self.owner_id, "resolve_sync_conflict", "local")], [
            (item["actorUserId"], item["ownerUserId"], item["action"], item["reason"])
            for item in audit.json()["items"]
        ])

    def test_admin_resolution_audit_keeps_the_actual_actor_and_selected_owner(self) -> None:
        client_id, conflict = self.create_open_sync_conflict()
        self.as_user(self.admin_id, "admin")

        resolved = self.client.post(
            f"/api/crm/clients/{client_id}/sync-conflicts/{conflict['id']}/resolve?ownerId={self.owner_id}",
            json={"choice": "remote", "expectedUpdatedAt": conflict["updatedAt"]},
        )
        audit = self.client.get(f"/api/crm/clients/{client_id}/audit?ownerId={self.owner_id}")

        self.assertEqual(200, resolved.status_code, resolved.text)
        self.assertEqual([(self.admin_id, self.owner_id, "resolve_sync_conflict", "remote")], [
            (item["actorUserId"], item["ownerUserId"], item["action"], item["reason"])
            for item in audit.json()["items"]
        ])

    def test_owner_can_save_palette_preference_for_own_row(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Лид с цветом"}).json()
        client_id = created["client"]["id"]
        tab_id = created["assignment"]["tabId"]
        initial = self.client.get(f"/api/crm/clients?tabId={tab_id}").json()["items"][0]["rowPreference"]

        response = self.client.put(
            f"/api/crm/clients/{client_id}/row-preference",
            json={"tabId": tab_id, "colorKey": "blue", "expectedOrderVersion": initial["orderVersion"]},
        )

        self.assertEqual(200, response.status_code)
        self.assertEqual("blue", response.json()["preference"]["colorKey"])
        self.assertEqual(initial["position"], response.json()["preference"]["position"])
        listed = self.client.get(f"/api/crm/clients?tabId={tab_id}")
        self.assertEqual("blue", listed.json()["items"][0]["rowPreference"]["colorKey"])
        self.assertEqual(initial["position"], listed.json()["items"][0]["rowPreference"]["position"])

    def test_primary_color_update_preserves_existing_position(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Связанная компания"}).json()
        client_id = created["client"]["id"]
        with self.service.db.transaction() as conn:
            conn.execute("INSERT INTO counterparties(id, onec_key, name, updated_at) VALUES (601, 'onec-601', 'Связанная компания', '2026-09-04T00:00:00')")
            conn.execute("UPDATE crm_clients SET linked_counterparty_id = 601, sync_status = 'synced' WHERE id = ?", (client_id,))
            conn.execute(
                "INSERT INTO crm_primary_row_preferences(owner_user_id, crm_client_id, color_key, position, updated_at) VALUES (?, ?, ?, ?, ?)",
                (self.owner_id, client_id, "blue", 5000, "2026-09-04T00:00:00"),
            )

        response = self.client.put(
            f"/api/crm/clients/{client_id}/primary-row-preference",
            json={"colorKey": "pink", "expectedOrderVersion": 1},
        )
        listed = self.client.get("/api/crm/clients?primaryOnly=true")

        self.assertEqual(200, response.status_code)
        self.assertEqual("pink", response.json()["preference"]["colorKey"])
        self.assertEqual(5000, response.json()["preference"]["position"])
        self.assertEqual("pink", listed.json()["items"][0]["primaryRowPreference"]["colorKey"])

    def test_primary_list_serializes_active_work_owners_without_private_user_fields(self) -> None:
        free_id = self.client.post("/api/crm/clients", json={"documentName": "Свободная"}).json()["client"]["id"]
        single_id = self.client.post("/api/crm/clients", json={"documentName": "Один владелец"}).json()["client"]["id"]
        shared_id = self.client.post("/api/crm/clients", json={"documentName": "Два владельца"}).json()["client"]["id"]
        self.link_primary_client(free_id, 1101)
        self.link_primary_client(single_id, 1102)
        self.link_primary_client(shared_id, 1103)
        with self.service.db.transaction() as conn:
            conn.execute("UPDATE users SET full_name = ? WHERE id = ?", ("Анна", self.owner_id))
        other_work = CrmRepository(self.service.db).ensure_work_tab_for_actor(actor_id=self.other_id, owner_id=self.other_id)
        repo = CrmRepository(self.service.db)
        repo.assign_client_for_actor(actor_id=self.other_id, owner_id=self.other_id, client_id=shared_id, tab_id=other_work["id"])

        self.as_user(self.admin_id, "admin")
        self.assertEqual(200, self.client.delete(f"/api/crm/clients/{free_id}/assignment?ownerId={self.owner_id}").status_code)
        self.as_user(self.owner_id)
        owner_items = {item["id"]: item for item in self.client.get("/api/crm/clients?primaryOnly=true").json()["items"]}
        self.as_user(self.other_id)
        other_items = {item["id"]: item for item in self.client.get("/api/crm/clients?primaryOnly=true").json()["items"]}

        self.assertEqual([], owner_items[free_id]["workOwners"])
        self.assertEqual([{"userId": self.owner_id, "fullName": "Анна"}], owner_items[single_id]["workOwners"])
        self.assertEqual(
            [{"userId": self.other_id, "fullName": ""}, {"userId": self.owner_id, "fullName": "Анна"}],
            owner_items[shared_id]["workOwners"],
        )
        self.assertEqual(owner_items[single_id]["workOwners"], other_items[single_id]["workOwners"])
        self.assertEqual(owner_items[shared_id]["workOwners"], other_items[shared_id]["workOwners"])
        self.assertNotIn("username", owner_items[shared_id]["workOwners"][0])

    def reference_client_rows(self, query: dict[str, str]) -> list[dict]:
        """Per-client assembly that predates the batched list, used as the expected shape."""
        repo = CrmRepository(self.service.db)
        actor_id = self.owner_id
        primary_only = query.get("primaryOnly") == "true"
        tab_id = int(query["tabId"]) if "tabId" in query else None
        cards = [card for card in repo.list_cards_for_actor(
            actor_id=actor_id, owner_id=actor_id, tab_id=tab_id, primary_only=primary_only) if bool(card.get("is_buyer"))]
        ids = [int(card["id"]) for card in cards]
        work_owners = repo.list_active_work_owners_for_client_ids(ids) if primary_only else {}
        contacts = repo.list_contacts_for_client_ids_for_actor(actor_id=actor_id, owner_id=actor_id, client_ids=ids)
        rows = []
        for card in cards:
            client_id = int(card["id"])
            assignment = repo.get_assignment_for_actor(actor_id=actor_id, owner_id=actor_id, client_id=client_id)
            tab = repo.get_tab_for_actor(actor_id=actor_id, owner_id=actor_id, tab_id=int(assignment["tab_id"])) if assignment else None
            version = repo.get_card_version_for_actor(actor_id=actor_id, owner_id=actor_id, client_id=client_id)
            preference = repo.get_row_preference_for_actor(
                actor_id=actor_id, owner_id=actor_id, tab_id=int(assignment["tab_id"]), client_id=client_id) if assignment else None
            primary = repo.get_primary_row_preference_for_actor(
                actor_id=actor_id, owner_id=actor_id, client_id=client_id) if primary_only else None
            rows.append(stock_sync_api._serialize_crm_client(
                card, assignment, tab, version=version, row_preference=preference, primary_row_preference=primary,
                work_owners=work_owners.get(client_id), contacts=contacts.get(client_id, [])))
        return rows

    def test_client_list_is_assembled_in_batches_with_the_same_json_as_before(self) -> None:
        tab = self.client.post("/api/crm/tabs", json={"name": "Вторая"}).json()["tab"]
        created = []
        for index in range(4):
            created.append(self.client.post("/api/crm/clients", json={
                "documentName": f"Пакетный {index}", "contactPerson": f"Контакт {index}", "phone": f"+7 900 000 00 0{index}",
            }).json()["client"]["id"])
        for index, client_id in enumerate(created[:3]):
            self.link_primary_client(client_id, 1300 + index)
        self.assertEqual(200, self.client.post(f"/api/crm/clients/{created[1]}/move", json={"tabId": tab["id"]}).status_code)
        work_tab = self.client.get("/api/crm/tabs").json()["items"][0]["id"]
        self.assertEqual(200, self.client.put(
            f"/api/crm/clients/{created[0]}/row-preference",
            json={"tabId": work_tab, "colorKey": "blue", "expectedOrderVersion": self.client.get(
                f"/api/crm/clients?tabId={work_tab}").json()["items"][0]["rowPreference"]["orderVersion"]}).status_code)
        new_fields = ("lastContactAt", "lastContactOutcome")
        per_client = ("get_assignment_for_actor", "get_tab_for_actor", "get_card_version_for_actor",
                      "get_row_preference_for_actor", "get_primary_row_preference_for_actor")
        for query in ({}, {"tabId": str(work_tab)}, {"tabId": str(tab["id"])}, {"primaryOnly": "true"}):
            with self.subTest(query=query):
                guards = [patch.object(CrmRepository, name, side_effect=AssertionError(name)) for name in per_client]
                for guard in guards:
                    guard.start()
                try:
                    response = self.client.get("/api/crm/clients", params=query)
                finally:
                    for guard in guards:
                        guard.stop()
                self.assertEqual(200, response.status_code, response.text)
                strip = lambda item: {key: value for key, value in item.items() if key not in new_fields}
                actual = [strip(item) for item in response.json()["items"]]
                self.assertEqual([strip(item) for item in self.reference_client_rows(query)], actual)
                self.assertTrue(actual)

    def test_client_list_reads_do_not_open_write_transactions_or_create_version_rows(self) -> None:
        client_id = self.client.post("/api/crm/clients", json={"documentName": "Без версии"}).json()["client"]["id"]
        with self.service.db.transaction() as conn:
            conn.execute("DELETE FROM crm_sync_state WHERE crm_client_id = ?", (client_id,))
        listed = self.client.get("/api/crm/clients")
        self.assertEqual(200, listed.status_code)
        self.assertEqual([1], [item["version"] for item in listed.json()["items"] if item["id"] == client_id])
        with self.service.db.connect() as conn:
            self.assertEqual(0, conn.execute("SELECT COUNT(*) FROM crm_sync_state WHERE crm_client_id = ?", (client_id,)).fetchone()[0])

    def test_client_list_reports_last_contact_date_without_outcome_for_the_legacy_company(self) -> None:
        silent, called = (self.client.post("/api/crm/clients", json={"documentName": name}).json()["client"]["id"]
                          for name in ("Без звонков", "Со звонком"))
        self.assertEqual(201, self.client.post(
            f"/api/crm/clients/{called}/events", json={"kind": "call", "body": "Согласовали сроки."}).status_code)
        listed = {item["id"]: item for item in self.client.get("/api/crm/clients").json()["items"]}
        self.assertIsNone(listed[silent]["lastContactAt"])
        self.assertIsNone(listed[silent]["lastContactOutcome"])
        events = self.client.get(f"/api/crm/clients/{called}/events").json()["items"]
        self.assertEqual(events[-1]["createdAt"], listed[called]["lastContactAt"])
        self.assertIsNone(listed[called]["lastContactOutcome"])
        self.assertEqual("owner", events[-1]["authorName"])

    def test_primary_work_owner_survives_move_and_disappears_after_archive_or_admin_deletion(self) -> None:
        moved_id = self.client.post("/api/crm/clients", json={"documentName": "Перемещённый"}).json()["client"]["id"]
        archived_id = self.client.post("/api/crm/clients", json={"documentName": "Архивный"}).json()["client"]["id"]
        deleted_id = self.client.post("/api/crm/clients", json={"documentName": "Удалённый"}).json()["client"]["id"]
        self.link_primary_client(moved_id, 1111)
        self.link_primary_client(archived_id, 1112)
        self.link_primary_client(deleted_id, 1113)
        tab = self.client.post("/api/crm/tabs", json={"name": "Другая"}).json()["tab"]
        self.assertEqual(200, self.client.post(f"/api/crm/clients/{moved_id}/move", json={"tabId": tab["id"]}).status_code)
        self.assertEqual(
            [{"userId": self.owner_id, "fullName": ""}],
            next(item for item in self.client.get("/api/crm/clients?primaryOnly=true").json()["items"] if item["id"] == moved_id)["workOwners"],
        )

        self.as_user(self.admin_id, "admin")
        self.assertEqual(200, self.client.post(f"/api/crm/clients/{archived_id}/archive?ownerId={self.owner_id}", json={"reason": "Архив"}).status_code)
        self.assertEqual(200, self.client.delete(f"/api/crm/clients/{deleted_id}/assignment?ownerId={self.owner_id}").status_code)
        self.as_user(self.owner_id)
        items = {item["id"]: item for item in self.client.get("/api/crm/clients?primaryOnly=true").json()["items"]}

        self.assertEqual([], items[archived_id]["workOwners"])
        self.assertEqual([], items[deleted_id]["workOwners"])

    def test_primary_endpoint_loads_work_owners_once_for_all_returned_clients(self) -> None:
        client_ids = []
        for index in range(4):
            client_id = self.client.post("/api/crm/clients", json={"documentName": f"Пакет {index}"}).json()["client"]["id"]
            self.link_primary_client(client_id, 1200 + index)
            client_ids.append(client_id)
        original = CrmRepository.list_active_work_owners_for_client_ids
        calls = []

        def record_batch(repository, ids):
            calls.append(list(ids))
            return original(repository, ids)

        with patch.object(CrmRepository, "list_active_work_owners_for_client_ids", new=record_batch):
            response = self.client.get("/api/crm/clients?primaryOnly=true")

        self.assertEqual(200, response.status_code, response.text)
        self.assertEqual(1, len(calls))
        self.assertCountEqual(client_ids, calls[0])
        self.assertEqual(4, len(response.json()["items"]))
        for item in response.json()["items"]:
            self.assertEqual([{"userId": self.owner_id, "fullName": ""}], item["workOwners"])

    def test_work_owner_repository_batches_large_client_id_inputs_in_one_query(self) -> None:
        repo = CrmRepository(self.service.db)
        client_ids = list(range(10_000, 10_250))
        statements: list[str] = []
        original_connect = self.service.db.connect

        def traced_connect():
            connection = original_connect()
            connection.set_trace_callback(statements.append)
            return connection

        with patch.object(self.service.db, "connect", side_effect=traced_connect):
            result = repo.list_active_work_owners_for_client_ids(client_ids)
            empty_result = repo.list_active_work_owners_for_client_ids([])

        owner_queries = [statement for statement in statements if "FROM crm_assignments AS a" in statement]
        self.assertEqual({}, result)
        self.assertEqual({}, empty_result)
        self.assertEqual(1, len(owner_queries))

    def test_crm_lists_only_counterparties_marked_as_buyers(self) -> None:
        buyer_id = self.client.post("/api/crm/clients", json={"documentName": "Покупатель"}).json()["client"]["id"]
        supplier_id = self.client.post("/api/crm/clients", json={"documentName": "Поставщик"}).json()["client"]["id"]
        self.link_primary_client(buyer_id, 701)
        self.link_primary_client(supplier_id, 702)
        with self.service.db.transaction() as conn:
            conn.execute("UPDATE crm_clients SET is_buyer = 0 WHERE id = ?", (supplier_id,))

        response = self.client.get("/api/crm/clients?primaryOnly=true")

        self.assertEqual(200, response.status_code, response.text)
        self.assertEqual([buyer_id], [item["id"] for item in response.json()["items"]])

    def test_primary_color_update_accepts_latest_list_order_version_for_another_row(self) -> None:
        first = self.client.post("/api/crm/clients", json={"documentName": "Первая связанная"}).json()["client"]["id"]
        second = self.client.post("/api/crm/clients", json={"documentName": "Вторая связанная"}).json()["client"]["id"]
        self.link_primary_client(first, 605)
        self.link_primary_client(second, 606)

        first_update = self.client.put(
            f"/api/crm/clients/{first}/primary-row-preference",
            json={"colorKey": "blue", "expectedOrderVersion": 0},
        )
        current = self.client.get("/api/crm/clients?primaryOnly=true")
        second_update = self.client.put(
            f"/api/crm/clients/{second}/primary-row-preference",
            json={"colorKey": "pink", "expectedOrderVersion": current.json()["orderVersion"]},
        )
        updated = self.client.get("/api/crm/clients?primaryOnly=true")

        self.assertEqual(200, first_update.status_code)
        self.assertEqual(1, current.json()["orderVersion"])
        self.assertEqual(200, second_update.status_code)
        self.assertEqual(2, updated.json()["orderVersion"])
        self.assertEqual(["blue", "pink"], [item["primaryRowPreference"]["colorKey"] for item in updated.json()["items"]])

    def test_primary_reorder_uses_neighbors_and_rejects_stale_version_without_erasing_color(self) -> None:
        first = self.client.post("/api/crm/clients", json={"documentName": "Первая"}).json()["client"]["id"]
        second = self.client.post("/api/crm/clients", json={"documentName": "Вторая"}).json()["client"]["id"]
        third = self.client.post("/api/crm/clients", json={"documentName": "Третья"}).json()["client"]["id"]
        for counterparty_id, client_id in enumerate((first, second, third), start=611):
            self.link_primary_client(client_id, counterparty_id)

        initial = self.client.get("/api/crm/clients?primaryOnly=true")
        colored = self.client.put(
            f"/api/crm/clients/{third}/primary-row-preference",
            json={"colorKey": "orange", "expectedOrderVersion": 0},
        )
        reordered = self.client.post(
            "/api/crm/primary/reorder",
            json={
                "clientId": third,
                "beforeClientId": second,
                "afterClientId": first,
                "expectedOrderVersion": 1,
            },
        )
        stale = self.client.post(
            "/api/crm/primary/reorder",
            json={
                "clientId": second,
                "beforeClientId": None,
                "afterClientId": None,
                "expectedOrderVersion": 1,
            },
        )
        current = self.client.get("/api/crm/clients?primaryOnly=true")

        self.assertEqual(200, initial.status_code)
        self.assertEqual(200, colored.status_code)
        self.assertEqual(200, reordered.status_code)
        self.assertEqual([first, third, second], reordered.json()["clientIds"])
        self.assertEqual(2, reordered.json()["orderVersion"])
        self.assertEqual(409, stale.status_code)
        self.assertIn("Конфликт версии", stale.json()["detail"])
        self.assertEqual([first, third, second], [item["id"] for item in current.json()["items"]])
        self.assertEqual("orange", current.json()["items"][1]["primaryRowPreference"]["colorKey"])
        self.assertEqual(2, current.json()["orderVersion"])

    def test_personal_color_uses_tab_order_version_without_rewriting_positions(self) -> None:
        first = self.client.post("/api/crm/clients", json={"documentName": "Первый"}).json()
        second = self.client.post("/api/crm/clients", json={"documentName": "Второй"}).json()
        tab_id = first["assignment"]["tabId"]
        first_id, second_id = first["client"]["id"], second["client"]["id"]
        before = self.client.get(f"/api/crm/clients?tabId={tab_id}").json()["items"]
        version = max(item["rowPreference"]["orderVersion"] for item in before)
        positions = {item["id"]: item["rowPreference"]["position"] for item in before}
        reordered = self.client.post(f"/api/crm/tabs/{tab_id}/reorder", json={"clientId": second_id, "beforeClientId": first_id, "afterClientId": None, "expectedOrderVersion": version})
        self.assertEqual(200, reordered.status_code)
        stale = self.client.put(f"/api/crm/clients/{first_id}/row-preference", json={"tabId": tab_id, "colorKey": "red", "expectedOrderVersion": version})
        self.assertEqual(409, stale.status_code)
        current = self.client.get(f"/api/crm/clients?tabId={tab_id}").json()["items"]
        self.assertEqual([second_id, first_id], [item["id"] for item in current])
        reordered_positions = {item["id"]: item["rowPreference"]["position"] for item in current}
        self.assertNotEqual(reordered_positions, positions)
        success_version = max(item["rowPreference"]["orderVersion"] for item in current)
        success = self.client.put(f"/api/crm/clients/{first_id}/row-preference", json={"tabId": tab_id, "colorKey": "red", "expectedOrderVersion": success_version})
        self.assertEqual(200, success.status_code)
        after = self.client.get(f"/api/crm/clients?tabId={tab_id}").json()["items"]
        self.assertEqual("red", next(item for item in after if item["id"] == first_id)["rowPreference"]["colorKey"])
        self.assertEqual({item["id"]: item["rowPreference"]["position"] for item in after}, {item["id"]: item["rowPreference"]["position"] for item in current})

    def test_personal_color_materializes_missing_preference_with_current_version(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Без предпочтения"}).json()
        client_id, tab_id = created["client"]["id"], created["assignment"]["tabId"]
        initial = self.client.get(f"/api/crm/clients?tabId={tab_id}").json()["items"][0]["rowPreference"]
        with self.service.db.transaction() as conn:
            conn.execute("DELETE FROM crm_row_preferences WHERE owner_user_id = ? AND tab_id = ? AND crm_client_id = ?", (self.owner_id, tab_id, client_id))
        response = self.client.put(f"/api/crm/clients/{client_id}/row-preference", json={"tabId": tab_id, "colorKey": "blue", "expectedOrderVersion": initial["orderVersion"]})
        self.assertEqual(200, response.status_code, response.text)
        preference = response.json()["preference"]
        self.assertEqual("blue", preference["colorKey"])
        self.assertEqual(0, preference["position"])
        self.assertGreater(preference["orderVersion"], initial["orderVersion"])

    def test_personal_color_materialization_preserves_missing_row_list_position(self) -> None:
        first = self.client.post("/api/crm/clients", json={"documentName": "Альфа"}).json()
        second = self.client.post("/api/crm/clients", json={"documentName": "Бета"}).json()
        third = self.client.post("/api/crm/clients", json={"documentName": "Гамма"}).json()
        tab_id = first["assignment"]["tabId"]
        first_id = first["client"]["id"]
        with self.service.db.transaction() as conn:
            conn.execute(
                "DELETE FROM crm_row_preferences WHERE owner_user_id = ? AND tab_id = ? AND crm_client_id = ?",
                (self.owner_id, tab_id, first_id),
            )
        before = self.client.get(f"/api/crm/clients?tabId={tab_id}").json()["items"]
        before_ids = [item["id"] for item in before]
        before_positions = {
            item["id"]: item["rowPreference"]["position"]
            for item in before
            if item["id"] != first_id
        }
        version = max(item["rowPreference"]["orderVersion"] for item in before if item["rowPreference"] is not None)

        response = self.client.put(
            f"/api/crm/clients/{first_id}/row-preference",
            json={"tabId": tab_id, "colorKey": "blue", "expectedOrderVersion": version},
        )

        self.assertEqual(200, response.status_code, response.text)
        after = self.client.get(f"/api/crm/clients?tabId={tab_id}").json()["items"]
        self.assertEqual(before_ids, [item["id"] for item in after])
        self.assertEqual(
            before_positions,
            {item["id"]: item["rowPreference"]["position"] for item in after if item["id"] != first_id},
        )

    def test_primary_preferences_require_linked_card_and_owner_scope(self) -> None:
        local = self.client.post("/api/crm/clients", json={"documentName": "Локальная карточка"}).json()["client"]["id"]
        linked = self.client.post("/api/crm/clients", json={"documentName": "Общая компания"}).json()["client"]["id"]
        self.link_primary_client(linked, 621)

        local_denied = self.client.put(
            f"/api/crm/clients/{local}/primary-row-preference",
            json={"colorKey": "pink", "expectedOrderVersion": 0},
        )
        owner_color = self.client.put(
            f"/api/crm/clients/{linked}/primary-row-preference",
            json={"colorKey": "pink", "expectedOrderVersion": 0},
        )
        self.as_user(self.other_id)
        owner_denied = self.client.put(
            f"/api/crm/clients/{linked}/primary-row-preference?ownerId={self.owner_id}",
            json={"colorKey": "pink", "expectedOrderVersion": 0},
        )
        other_color = self.client.put(
            f"/api/crm/clients/{linked}/primary-row-preference",
            json={"colorKey": "cyan", "expectedOrderVersion": 0},
        )
        self.as_user(self.owner_id)
        owner_list = self.client.get("/api/crm/clients?primaryOnly=true")
        self.as_user(self.admin_id, "admin")
        admin_without_owner = self.client.put(
            f"/api/crm/clients/{linked}/primary-row-preference",
            json={"colorKey": "pink", "expectedOrderVersion": 0},
        )
        admin_for_owner = self.client.put(
            f"/api/crm/clients/{linked}/primary-row-preference?ownerId={self.owner_id}",
            json={"colorKey": "pink", "expectedOrderVersion": 1},
        )

        self.assertEqual(400, local_denied.status_code)
        self.assertEqual(200, owner_color.status_code)
        self.assertEqual(403, owner_denied.status_code)
        self.assertEqual(200, other_color.status_code)
        self.assertEqual("pink", owner_list.json()["items"][0]["primaryRowPreference"]["colorKey"])
        self.assertEqual(400, admin_without_owner.status_code)
        self.assertEqual(403, admin_for_owner.status_code)

    def test_owner_can_reorder_between_neighbors_with_version(self) -> None:
        first = self.client.post("/api/crm/clients", json={"documentName": "Первый"}).json()
        second = self.client.post("/api/crm/clients", json={"documentName": "Второй"}).json()
        third = self.client.post("/api/crm/clients", json={"documentName": "Третий"}).json()
        tab_id = first["assignment"]["tabId"]

        response = self.client.post(
            f"/api/crm/tabs/{tab_id}/reorder",
            json={
                "clientId": third["client"]["id"],
                "beforeClientId": second["client"]["id"],
                "afterClientId": first["client"]["id"],
                "expectedOrderVersion": 0,
            },
        )

        self.assertEqual(200, response.status_code)
        self.assertEqual(1, response.json()["orderVersion"])
        self.assertEqual([first["client"]["id"], third["client"]["id"], second["client"]["id"]], response.json()["clientIds"])

        stale = self.client.post(
            f"/api/crm/tabs/{tab_id}/reorder",
            json={
                "clientId": second["client"]["id"],
                "beforeClientId": None,
                "afterClientId": None,
                "expectedOrderVersion": 0,
            },
        )

        self.assertEqual(409, stale.status_code)
        self.assertIn("Конфликт версии", stale.json()["detail"])

    def test_admin_can_leave_linked_client_only_in_primary_list(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Связанная компания"}).json()
        client_id = created["client"]["id"]
        with self.service.db.transaction() as conn:
            conn.execute("INSERT INTO counterparties(id, onec_key, name, updated_at) VALUES (501, 'onec-501', 'Связанная компания', '2026-09-04T00:00:00')")
            conn.execute("UPDATE crm_clients SET linked_counterparty_id = 501, sync_status = 'synced' WHERE id = ?", (client_id,))

        self.as_user(self.admin_id, "admin")
        response = self.client.delete(f"/api/crm/clients/{client_id}/assignment?ownerId={self.owner_id}")

        self.assertEqual(200, response.status_code)
        self.as_user(self.owner_id)
        detail = self.client.get(f"/api/crm/clients/{client_id}")
        self.assertIsNone(detail.json()["client"]["assignment"])

    def test_only_admin_can_archive_and_restore_local_card_in_selected_workspace(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Лид на архив"}).json()
        client_id = created["client"]["id"]

        denied = self.client.post(f"/api/crm/clients/{client_id}/local-archive", json={"reason": "Дубликат"})
        self.assertEqual(403, denied.status_code)

        self.as_user(self.admin_id, "admin")
        missing_context = self.client.post(f"/api/crm/clients/{client_id}/local-archive", json={"reason": "Дубликат"})
        stale_archive = self.client.post(
            f"/api/crm/clients/{client_id}/local-archive?ownerId={self.owner_id}",
            json={"reason": "Дубликат", "expectedVersion": 0},
        )

        self.assertEqual(400, missing_context.status_code)
        self.assertEqual(409, stale_archive.status_code)
        self.assertEqual("local", self.service.db.get_crm_client(client_id)["sync_status"])
        archived = self.client.post(
            f"/api/crm/clients/{client_id}/local-archive?ownerId={self.owner_id}",
            json={"reason": "Дубликат", "expectedVersion": 1},
        )
        self.assertEqual(200, archived.status_code)
        self.assertEqual(2, archived.json()["version"])
        self.assertEqual("archived", self.service.db.get_crm_client(client_id)["sync_status"])

        stale_restore = self.client.post(
            f"/api/crm/clients/{client_id}/local-restore?ownerId={self.owner_id}",
            json={"expectedVersion": 1},
        )

        self.assertEqual(409, stale_restore.status_code)
        self.assertEqual("archived", self.service.db.get_crm_client(client_id)["sync_status"])
        restored = self.client.post(
            f"/api/crm/clients/{client_id}/local-restore?ownerId={self.owner_id}",
            json={"expectedVersion": 2},
        )
        self.assertEqual(200, restored.status_code)
        self.assertEqual(3, restored.json()["version"])
        self.assertEqual("local", self.service.db.get_crm_client(client_id)["sync_status"])

    def test_local_restore_does_not_reopen_an_assignment_only_archive(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Лид с архивным назначением"}).json()
        client_id = created["client"]["id"]

        self.as_user(self.admin_id, "admin")
        assignment_archive = self.client.post(
            f"/api/crm/clients/{client_id}/archive?ownerId={self.owner_id}",
            json={"reason": "Скрыть из личного списка"},
        )
        local_restore = self.client.post(
            f"/api/crm/clients/{client_id}/local-restore?ownerId={self.owner_id}",
            json={"expectedVersion": 1},
        )

        self.assertEqual(200, assignment_archive.status_code)
        self.assertEqual(400, local_restore.status_code)
        self.assertEqual("local", self.service.db.get_crm_client(client_id)["sync_status"])
        self.as_user(self.owner_id)
        detail = self.client.get(f"/api/crm/clients/{client_id}")
        self.assertIsNone(detail.json()["client"]["assignment"])

    def test_assignment_restore_does_not_reopen_a_local_card_archive(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Локально архивированный лид"}).json()
        client_id = created["client"]["id"]

        self.as_user(self.admin_id, "admin")
        local_archive = self.client.post(
            f"/api/crm/clients/{client_id}/local-archive?ownerId={self.owner_id}",
            json={"reason": "Дубликат", "expectedVersion": 1},
        )
        assignment_restore = self.client.post(
            f"/api/crm/clients/{client_id}/restore?ownerId={self.owner_id}",
        )

        self.assertEqual(200, local_archive.status_code)
        self.assertEqual(400, assignment_restore.status_code)
        self.assertEqual("archived", self.service.db.get_crm_client(client_id)["sync_status"])
        self.as_user(self.owner_id)
        detail = self.client.get(f"/api/crm/clients/{client_id}")
        self.assertIsNone(detail.json()["client"]["assignment"])

    def test_card_update_rejects_stale_version_without_overwriting_data(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Версионный лид"}).json()
        client_id = created["client"]["id"]

        initial = self.client.get(f"/api/crm/clients/{client_id}")
        updated = self.client.patch(
            f"/api/crm/clients/{client_id}",
            json={"documentName": "Актуальное название", "expectedVersion": 1},
        )
        stale = self.client.patch(
            f"/api/crm/clients/{client_id}",
            json={"documentName": "Устаревшее название", "expectedVersion": 1},
        )

        self.assertEqual(200, initial.status_code)
        self.assertEqual(1, initial.json()["client"]["version"])
        self.assertEqual(200, updated.status_code)
        self.assertEqual("Актуальное название", updated.json()["client"]["documentName"])
        self.assertEqual(2, updated.json()["client"]["version"])
        self.assertEqual(409, stale.status_code)
        self.assertIn("Конфликт версии", stale.json()["detail"])
        self.assertEqual(
            "Актуальное название",
            self.client.get(f"/api/crm/clients/{client_id}").json()["client"]["documentName"],
        )

    def test_linked_crm_card_edit_stays_local_without_enqueuing_onec_update(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Связанная"}).json()
        client_id = created["client"]["id"]
        self.link_primary_client(client_id, 901)

        changed = self.client.patch(
            f"/api/crm/clients/{client_id}",
            json={"contactPerson": "Анна Петрова", "email": "local@example.test", "expectedVersion": 1},
        )
        with self.service.db.connect() as conn:
            jobs = conn.execute(
                "SELECT id FROM crm_sync_jobs WHERE crm_client_id = ?",
                (client_id,),
            ).fetchall()
            card = conn.execute(
                "SELECT email, sync_status FROM crm_clients WHERE id = ?", (client_id,)
            ).fetchone()

        self.assertEqual(200, changed.status_code, changed.text)
        self.assertEqual("Анна Петрова", changed.json()["client"]["contactPerson"])
        self.assertEqual("local@example.test", changed.json()["client"]["email"])
        self.assertEqual(2, changed.json()["client"]["version"])
        self.assertEqual("synced", changed.json()["client"]["syncStatus"])
        self.assertEqual([], jobs)
        self.assertEqual("local@example.test", card["email"])
        self.assertEqual("synced", card["sync_status"])

    def test_linked_crm_card_contact_person_can_be_cleared_locally(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Связанная", "contactPerson": "Анна"}).json()
        client_id = created["client"]["id"]
        self.link_primary_client(client_id, 902)

        cleared = self.client.patch(
            f"/api/crm/clients/{client_id}",
            json={"contactPerson": "", "expectedVersion": 1},
        )
        with self.service.db.connect() as conn:
            jobs = conn.execute("SELECT id FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)).fetchall()

        self.assertEqual(200, cleared.status_code, cleared.text)
        self.assertEqual("", cleared.json()["client"]["contactPerson"])
        self.assertEqual([], jobs)

    def test_contact_can_be_edited_and_deleted_only_in_local_crm(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Контакты"}).json()
        client_id = created["client"]["id"]
        contact = self.client.post(
            f"/api/crm/clients/{client_id}/contacts",
            json={"name": "Анна", "position": "Менеджер по закупкам", "email": "anna@example.test", "phone": "+79990000000", "isPrimary": True},
        ).json()["contact"]

        workspace = self.client.get("/api/crm/clients")

        updated = self.client.patch(
            f"/api/crm/clients/{client_id}/contacts/{contact['id']}",
            json={"name": "Анна Петрова", "position": "Коммерческий директор", "email": "petrova@example.test", "phone": "+79991111111", "isPrimary": False},
        )
        legacy_updated = self.client.patch(
            f"/api/crm/clients/{client_id}/contacts/{contact['id']}",
            json={"name": "Анна Петрова", "email": "petrova@example.test", "phone": "+79991111111", "isPrimary": False},
        )
        deleted = self.client.delete(f"/api/crm/clients/{client_id}/contacts/{contact['id']}")
        listed = self.client.get(f"/api/crm/clients/{client_id}/contacts")
        with self.service.db.connect() as conn:
            jobs = conn.execute("SELECT id FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)).fetchall()

        self.assertEqual(200, updated.status_code, updated.text)
        self.assertEqual(200, workspace.status_code, workspace.text)
        self.assertEqual(
            [{"id": contact["id"], "name": "Анна", "position": "Менеджер по закупкам", "email": "anna@example.test", "phone": "+79990000000", "isPrimary": True}],
            [
                {key: item[key] for key in ("id", "name", "position", "email", "phone", "isPrimary")}
                for item in workspace.json()["items"][0]["contacts"]
            ],
        )
        self.assertEqual({"name": "Анна Петрова", "position": "Коммерческий директор", "email": "petrova@example.test", "phone": "+79991111111", "isPrimary": False}, {key: updated.json()["contact"][key] for key in ("name", "position", "email", "phone", "isPrimary")})
        self.assertEqual(200, legacy_updated.status_code, legacy_updated.text)
        self.assertEqual("Коммерческий директор", legacy_updated.json()["contact"]["position"])
        self.assertEqual(200, deleted.status_code, deleted.text)
        self.assertEqual([], listed.json()["items"])
        self.assertEqual([], jobs)

    @unittest.skip("Retired CRM outbound 1C update workflow")
    def test_due_sync_worker_blocks_automatic_update_without_proven_conditional_write(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Безопасная очередь"}).json()
        client_id = created["client"]["id"]
        with self.service.db.transaction() as conn:
            conn.execute("INSERT INTO counterparties(id, onec_key, name, updated_at) VALUES (802, 'onec-802', 'Безопасная очередь', '2026-09-04T00:00:00')")
            conn.execute("UPDATE crm_clients SET linked_counterparty_id = 802, sync_status = 'synced' WHERE id = ?", (client_id,))
        with self.service.db.transaction() as conn:
            conn.execute(
                "INSERT INTO counterparties(id, onec_key, name, updated_at) VALUES (503, 'onec-503', 'Безопасная очередь', '2026-09-04T00:00:00')"
            )
            conn.execute(
                "UPDATE crm_clients SET linked_counterparty_id = 503, sync_status = 'synced' WHERE id = ?",
                (client_id,),
            )
        self.client.patch(
            f"/api/crm/clients/{client_id}",
            json={"documentName": "Безопасная очередь 2", "expectedVersion": 1},
        )

        result = self.service.run_due_crm_sync_jobs()
        with self.service.db.connect() as conn:
            job = conn.execute("SELECT status FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)).fetchone()
            card = conn.execute("SELECT sync_status, sync_error FROM crm_clients WHERE id = ?", (client_id,)).fetchone()

        self.assertEqual({"processed": 1, "blocked": 1}, result)
        self.assertEqual("blocked_capability", job["status"])
        self.assertEqual("blocked_capability", card["sync_status"])
        self.assertEqual(
            "CRM не отправляет клиентов или изменения в 1С; создание выполняется в разделе «Клиенты».",
            card["sync_error"],
        )

    @unittest.skip("Retired CRM outbound 1C update workflow")
    def test_due_sync_worker_recovers_a_stale_running_job_after_restart(self) -> None:
        """A worker crash must not leave an outbox job permanently claimed."""
        created = self.client.post("/api/crm/clients", json={"documentName": "Перезапуск очереди"}).json()
        client_id = created["client"]["id"]
        with self.service.db.transaction() as conn:
            conn.execute("INSERT INTO counterparties(id, onec_key, name, updated_at) VALUES (804, 'onec-804', 'Перезапуск очереди', '2026-09-04T00:00:00')")
            conn.execute("UPDATE crm_clients SET linked_counterparty_id = 804, sync_status = 'synced' WHERE id = ?", (client_id,))
        self.client.patch(
            f"/api/crm/clients/{client_id}",
            json={"email": "restart@example.test", "expectedVersion": 1},
        )
        with self.service.db.transaction() as conn:
            conn.execute(
                "UPDATE crm_sync_jobs SET status = 'running', claimed_at = ? WHERE crm_client_id = ?",
                ("1970-01-01T00:00:00+00:00", client_id),
            )

        result = self.service.run_due_crm_sync_jobs()
        with self.service.db.connect() as conn:
            job = conn.execute("SELECT status FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)).fetchone()

        self.assertEqual({"processed": 1, "blocked": 1}, result)
        self.assertEqual("blocked_capability", job["status"])

    @unittest.skip("Retired CRM outbound 1C update workflow")
    def test_new_edit_stays_pending_when_an_older_claimed_job_finishes(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Гонка очереди"}).json()
        client_id = created["client"]["id"]
        with self.service.db.transaction() as conn:
            conn.execute("INSERT INTO counterparties(id, onec_key, name, updated_at) VALUES (803, 'onec-803', 'Гонка очереди', '2026-09-04T00:00:00')")
            conn.execute("UPDATE crm_clients SET linked_counterparty_id = 803, sync_status = 'synced' WHERE id = ?", (client_id,))
        self.client.patch(f"/api/crm/clients/{client_id}", json={"email": "first@example.test", "expectedVersion": 1})
        claimed = self.service.db.claim_next_crm_sync_job()
        self.client.patch(f"/api/crm/clients/{client_id}", json={"phone": "70000000000", "expectedVersion": 2})
        self.service.db.block_crm_sync_job(int(claimed["id"]), message="Старая попытка")
        with self.service.db.connect() as conn:
            jobs = conn.execute("SELECT status FROM crm_sync_jobs WHERE crm_client_id = ? ORDER BY id", (client_id,)).fetchall()
            card = conn.execute("SELECT sync_status FROM crm_clients WHERE id = ?", (client_id,)).fetchone()

        self.assertEqual(["blocked_capability", "pending"], [job["status"] for job in jobs])
        self.assertEqual("pending", card["sync_status"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_stale_create_completion_keeps_newer_local_edit_pending(self) -> None:
        """A create response must link the card without clearing a newer local edit."""
        class EditingDuringCreateOneC:
            def __init__(self, client: TestClient, test_case: unittest.TestCase, client_id: int) -> None:
                self.client = client
                self.test_case = test_case
                self.client_id = client_id

            def find_counterparty_by_identity(self, **_: object) -> None:
                return None

            def create_counterparty(self, _: dict[str, object]) -> dict[str, object]:
                edit = self.client.patch(
                    f"/api/crm/clients/{self.client_id}",
                    json={"email": "newer@example.test", "expectedVersion": 1},
                )
                self.test_case.assertEqual(200, edit.status_code, edit.text)
                return {
                    "Ref_Key": "race-created-1",
                    "Description": "Созданная гонка",
                    "НаименованиеПолное": "Созданная гонка",
                    "ИНН": "7707083893",
                    "КПП": "770701001",
                }

        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Созданная гонка", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        claimed = self.service.db.claim_next_crm_sync_job()
        self.assertIsNotNone(claimed)
        fake_onec = EditingDuringCreateOneC(self.client, self, client_id)
        self.service.build_user_client = lambda **_: fake_onec  # type: ignore[method-assign]

        outcome = self.service._process_crm_create_job(claimed or {})
        with self.service.db.connect() as conn:
            jobs = conn.execute(
                "SELECT status FROM crm_sync_jobs WHERE crm_client_id = ? ORDER BY id", (client_id,)
            ).fetchall()
            card = conn.execute(
                "SELECT linked_counterparty_id, sync_status FROM crm_clients WHERE id = ?", (client_id,)
            ).fetchone()

        self.assertEqual("completed", outcome)
        self.assertEqual("pending", card["sync_status"])
        self.assertIsNotNone(card["linked_counterparty_id"])
        self.assertEqual(["completed", "pending"], [job["status"] for job in jobs])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_preclaim_edit_keeps_explicit_create_job_before_worker_runs(self) -> None:
        """Editing a queued local lead must not replace its explicit create intent."""
        class SuccessfulOneC:
            def find_counterparty_by_identity(self, **_: object) -> None:
                return None

            def create_counterparty(self, _: dict[str, object]) -> dict[str, object]:
                return {
                    "Ref_Key": "preclaim-create-1",
                    "Description": "До получения заявки",
                    "НаименованиеПолное": "До получения заявки",
                    "ИНН": "7707083893",
                    "КПП": "770701001",
                }

        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "До получения заявки", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        edit = self.client.patch(
            f"/api/crm/clients/{client_id}",
            json={"email": "queued-edit@example.test", "expectedVersion": 1},
        )
        self.assertEqual(200, edit.status_code, edit.text)
        self.service.build_user_client = lambda **_: SuccessfulOneC()  # type: ignore[method-assign]

        result = self.service.run_due_crm_sync_jobs(limit=1)
        with self.service.db.connect() as conn:
            jobs = conn.execute(
                "SELECT operation, status FROM crm_sync_jobs WHERE crm_client_id = ? ORDER BY id", (client_id,)
            ).fetchall()
            card = conn.execute(
                "SELECT linked_counterparty_id, sync_status FROM crm_clients WHERE id = ?", (client_id,)
            ).fetchone()

        self.assertEqual({"processed": 1, "completed": 1}, result)
        self.assertIsNotNone(card["linked_counterparty_id"])
        self.assertEqual("pending", card["sync_status"])
        self.assertEqual([("create", "completed"), ("update", "pending")], [(job["operation"], job["status"]) for job in jobs])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_stale_create_completion_keeps_newer_running_job_pending(self) -> None:
        """A newer claimed update is still outstanding when an older create returns."""
        class ClaimingEditDuringCreateOneC:
            def __init__(self, client: TestClient, test_case: unittest.TestCase, client_id: int, service: WebStockSyncService) -> None:
                self.client = client
                self.test_case = test_case
                self.client_id = client_id
                self.service = service

            def find_counterparty_by_identity(self, **_: object) -> None:
                return None

            def create_counterparty(self, _: dict[str, object]) -> dict[str, object]:
                edit = self.client.patch(
                    f"/api/crm/clients/{self.client_id}",
                    json={"email": "running-edit@example.test", "expectedVersion": 1},
                )
                self.test_case.assertEqual(200, edit.status_code, edit.text)
                self.test_case.assertIsNotNone(self.service.db.claim_next_crm_sync_job())
                return {
                    "Ref_Key": "running-race-1",
                    "Description": "Гонка выполняющейся заявки",
                    "НаименованиеПолное": "Гонка выполняющейся заявки",
                    "ИНН": "7707083893",
                    "КПП": "770701001",
                }

        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Гонка выполняющейся заявки", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        claimed_create = self.service.db.claim_next_crm_sync_job()
        self.assertIsNotNone(claimed_create)
        self.service.build_user_client = lambda **_: ClaimingEditDuringCreateOneC(self.client, self, client_id, self.service)  # type: ignore[method-assign]

        outcome = self.service._process_crm_create_job(claimed_create or {})
        with self.service.db.connect() as conn:
            jobs = conn.execute(
                "SELECT operation, status FROM crm_sync_jobs WHERE crm_client_id = ? ORDER BY id", (client_id,)
            ).fetchall()
            card = conn.execute(
                "SELECT linked_counterparty_id, sync_status FROM crm_clients WHERE id = ?", (client_id,)
            ).fetchone()

        self.assertEqual("completed", outcome)
        self.assertIsNotNone(card["linked_counterparty_id"])
        self.assertEqual("pending", card["sync_status"])
        self.assertEqual([("create", "completed"), ("update", "running")], [(job["operation"], job["status"]) for job in jobs])

    def test_export_returns_only_the_current_owner_crm_workbook(self) -> None:
        self.client.post("/api/crm/clients", json={"documentName": "Экспорт владельца", "inn": "001234567890"})
        self.as_user(self.other_id)
        self.client.post("/api/crm/clients", json={"documentName": "Чужой экспорт"})
        self.as_user(self.owner_id)

        response = self.client.get("/api/crm/export?scope=all")
        workbook = load_workbook(BytesIO(response.content))

        self.assertEqual(200, response.status_code)
        self.assertIn("attachment", response.headers["content-disposition"])
        self.assertEqual(["Клиенты", "Контакты"], workbook.sheetnames)
        self.assertEqual("Экспорт владельца", workbook["Клиенты"]["A2"].value)
        self.assertEqual(2, workbook["Клиенты"].max_row)

    def test_export_all_includes_primary_clients_without_personal_assignment(self) -> None:
        self.client.post("/api/crm/clients", json={"documentName": "Личный экспорт"})
        shared = self.client.post("/api/crm/clients", json={"documentName": "Общий экспорт"}).json()
        self.link_primary_client(shared["client"]["id"], 911)

        self.as_user(self.admin_id, "admin")
        removed = self.client.delete(
            f"/api/crm/clients/{shared['client']['id']}/assignment?ownerId={self.owner_id}"
        )
        self.assertEqual(200, removed.status_code, removed.text)
        self.as_user(self.owner_id)

        response = self.client.get("/api/crm/export?scope=all")
        workbook = load_workbook(BytesIO(response.content))

        self.assertEqual(200, response.status_code)
        self.assertEqual(
            {"Личный экспорт", "Общий экспорт"},
            {row[0] for row in workbook["Клиенты"].iter_rows(min_row=2, values_only=True)},
        )

    def test_primary_archive_omits_client_and_contacts_from_export_until_restore(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={
                "documentName": "Экспортный архив",
                "inn": "7700000001",
                "contactPerson": "Ирина",
                "phone": "+7 900 111-22-33",
            },
        ).json()
        client_id = created["client"]["id"]
        self.link_primary_client(client_id, 912)

        def exported_values() -> tuple[list[object], list[object]]:
            response = self.client.get("/api/crm/export?scope=all")
            self.assertEqual(200, response.status_code, response.text)
            workbook = load_workbook(BytesIO(response.content), read_only=True)
            try:
                clients = [row[0] for row in workbook["Клиенты"].iter_rows(min_row=2, values_only=True)]
                contacts = [row[1] for row in workbook["Контакты"].iter_rows(min_row=2, values_only=True)]
                return clients, contacts
            finally:
                workbook.close()

        before_archive = exported_values()
        self.as_user(self.admin_id, "admin")
        archived = self.client.post(
            f"/api/crm/clients/{client_id}/primary-archive",
            json={"reason": "Пауза"},
        )
        self.as_user(self.owner_id)
        while_archived = exported_values()
        self.as_user(self.admin_id, "admin")
        restored = self.client.post(f"/api/crm/clients/{client_id}/primary-restore")
        self.as_user(self.owner_id)
        after_restore = exported_values()

        self.assertEqual(200, archived.status_code, archived.text)
        self.assertEqual((["Экспортный архив"], ["Ирина"]), before_archive)
        self.assertEqual(([], []), while_archived)
        self.assertEqual(200, restored.status_code, restored.text)
        self.assertEqual((["Экспортный архив"], ["Ирина"]), after_restore)

    def test_new_lead_stores_initial_contact_and_client_note_in_the_owner_crm(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={
                "documentName": "Личный первый контакт",
                "contactPerson": "Анна",
                "email": "anna@example.test",
                "phone": "+7 900 000-00-00",
                "telegram": "@anna_company",
                "maxLink": "https://max.ru/anna_company",
                "notes": "Перезвонить после выставки",
            },
        )
        client_id = created.json()["client"]["id"]

        contacts = self.client.get(f"/api/crm/clients/{client_id}/contacts")
        events = self.client.get(f"/api/crm/clients/{client_id}/events")
        note = self.client.get(f"/api/crm/clients/{client_id}/note")
        with self.service.db.connect() as conn:
            card = conn.execute("SELECT contact_person, email, phone, notes, telegram, max_link FROM crm_clients WHERE id = ?", (client_id,)).fetchone()

        self.assertEqual(201, created.status_code)
        self.assertEqual("", created.json()["client"]["email"])
        self.assertEqual("", created.json()["client"]["phone"])
        self.assertEqual("@anna_company", created.json()["client"]["telegram"])
        self.assertEqual("https://max.ru/anna_company", created.json()["client"]["maxLink"])
        self.assertEqual([{"name": "Анна", "email": "anna@example.test", "phone": "+7 900 000-00-00", "isPrimary": True}], [
            {key: contact[key] for key in ("name", "email", "phone", "isPrimary")}
            for contact in contacts.json()["items"]
        ])
        self.assertEqual([], events.json()["items"])
        self.assertEqual("Перезвонить после выставки", note.json()["note"]["body"])
        self.assertEqual((None, None, None, None, "@anna_company", "https://max.ru/anna_company"), tuple(card))

    def test_create_lead_rolls_back_all_rows_when_initial_client_note_insert_fails(self) -> None:
        with self.service.db.transaction() as conn:
            conn.execute("""
                CREATE TRIGGER fail_initial_crm_client_note
                BEFORE INSERT ON crm_client_notes
                BEGIN SELECT RAISE(ABORT, 'injected initial client note failure'); END
            """)

        response = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Атомарный лид", "contactPerson": "Ирина", "email": "irina@example.test", "phone": "+79990000000", "notes": "Первый комментарий"},
        )
        with self.service.db.connect() as conn:
            counts = {table: conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] for table in ("crm_clients", "crm_assignments", "crm_contacts", "crm_client_notes")}

        self.assertEqual(400, response.status_code)
        self.assertEqual({"crm_clients": 0, "crm_assignments": 0, "crm_contacts": 0, "crm_client_notes": 0}, counts)

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_explicit_onec_create_persists_a_job_without_calling_onec(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Очередной лид", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]

        response = self.client.post(f"/api/crm/clients/{client_id}/send-to-onec")
        with self.service.db.connect() as conn:
            job = conn.execute(
                "SELECT operation, author_user_id, status FROM crm_sync_jobs WHERE crm_client_id = ?",
                (client_id,),
            ).fetchone()

        self.assertEqual(202, response.status_code, response.text)
        self.assertEqual("queued", response.json()["sync"]["status"])
        self.assertEqual("pending", response.json()["client"]["syncStatus"])
        self.assertIsNotNone(job)
        self.assertEqual("create", job["operation"])
        self.assertEqual(self.owner_id, job["author_user_id"])
        self.assertEqual("pending", job["status"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_explicit_onec_create_persists_a_stable_idempotency_key(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Идемпотентный лид", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]

        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        with self.service.db.connect() as conn:
            columns = {row["name"] for row in conn.execute("PRAGMA table_info(crm_sync_jobs)").fetchall()}
            jobs = conn.execute("SELECT id, idempotency_key FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)).fetchall()

        self.assertIn("idempotency_key", columns)
        self.assertEqual(1, len(jobs))
        self.assertEqual(f"crm-create-{client_id}", jobs[0]["idempotency_key"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_archived_local_lead_never_runs_an_already_queued_onec_create(self) -> None:
        """An administrative archive must cancel the pending remote-create intent."""
        class RecordingOneC:
            def __init__(self) -> None:
                self.lookup_calls = 0
                self.create_calls = 0

            def find_counterparty_by_identity(self, **_: object) -> None:
                self.lookup_calls += 1
                return None

            def create_counterparty(self, _: dict[str, object]) -> dict[str, object]:
                self.create_calls += 1
                return {
                    "Ref_Key": "must-not-be-created",
                    "Description": "Архивный лид",
                    "НаименованиеПолное": "Архивный лид",
                    "ИНН": "7707083893",
                    "КПП": "770701001",
                }

        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Архивный лид", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        queued = self.client.post(f"/api/crm/clients/{client_id}/send-to-onec")

        self.as_user(self.admin_id, "admin")
        archived = self.client.post(
            f"/api/crm/clients/{client_id}/local-archive?ownerId={self.owner_id}",
            json={"reason": "Отменено", "expectedVersion": queued.json()["client"]["version"]},
        )
        fake_onec = RecordingOneC()
        self.service.build_user_client = lambda **_: fake_onec  # type: ignore[method-assign]

        result = self.service.run_due_crm_sync_jobs()
        with self.service.db.connect() as conn:
            job = conn.execute(
                "SELECT status FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)
            ).fetchone()
            card = conn.execute(
                "SELECT linked_counterparty_id, sync_status FROM crm_clients WHERE id = ?", (client_id,)
            ).fetchone()

        self.assertEqual(202, queued.status_code, queued.text)
        self.assertEqual(200, archived.status_code, archived.text)
        self.assertEqual({}, result)
        self.assertEqual(0, fake_onec.lookup_calls)
        self.assertEqual(0, fake_onec.create_calls)
        self.assertEqual("completed", job["status"])
        self.assertIsNone(card["linked_counterparty_id"])
        self.assertEqual("archived", card["sync_status"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_archived_local_lead_stays_unlinked_when_a_claimed_create_finishes(self) -> None:
        """A create already sent to 1C must not revive a subsequently archived lead."""
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Гонка архива", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        queued = self.client.post(f"/api/crm/clients/{client_id}/send-to-onec")
        claimed = self.service.db.claim_next_crm_sync_job()
        self.assertIsNotNone(claimed)

        with self.service.db.transaction() as conn:
            conn.execute(
                "INSERT INTO counterparties(id, onec_key, name, updated_at) VALUES (?, ?, ?, ?)",
                (870, "onec-870", "Гонка архива", "2026-09-04T00:00:00"),
            )

        self.as_user(self.admin_id, "admin")
        archived = self.client.post(
            f"/api/crm/clients/{client_id}/local-archive?ownerId={self.owner_id}",
            json={"reason": "Архивировать после POST", "expectedVersion": queued.json()["client"]["version"]},
        )
        self.service.db.complete_crm_create_job(int(claimed["id"]), counterparty_id=870)

        with self.service.db.connect() as conn:
            job = conn.execute("SELECT status FROM crm_sync_jobs WHERE id = ?", (claimed["id"],)).fetchone()
            card = conn.execute(
                "SELECT linked_counterparty_id, sync_status, is_inactive FROM crm_clients WHERE id = ?", (client_id,)
            ).fetchone()

        self.assertEqual(202, queued.status_code, queued.text)
        self.assertEqual(200, archived.status_code, archived.text)
        self.assertEqual("completed", job["status"])
        self.assertIsNone(card["linked_counterparty_id"])
        self.assertEqual("archived", card["sync_status"])
        self.assertEqual(1, card["is_inactive"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_restoring_archived_local_lead_does_not_revive_cancelled_onec_create(self) -> None:
        """Restoring a card must require a new explicit request before 1C creation."""
        class RecordingOneC:
            def __init__(self) -> None:
                self.lookup_calls = 0
                self.create_calls = 0

            def find_counterparty_by_identity(self, **_: object) -> None:
                self.lookup_calls += 1
                return None

            def create_counterparty(self, _: dict[str, object]) -> dict[str, object]:
                self.create_calls += 1
                return {}

        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Восстановленный лид", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        queued = self.client.post(f"/api/crm/clients/{client_id}/send-to-onec")

        self.as_user(self.admin_id, "admin")
        archived = self.client.post(
            f"/api/crm/clients/{client_id}/local-archive?ownerId={self.owner_id}",
            json={"reason": "Отменено", "expectedVersion": queued.json()["client"]["version"]},
        )
        restored = self.client.post(
            f"/api/crm/clients/{client_id}/local-restore?ownerId={self.owner_id}",
            json={"expectedVersion": archived.json()["version"]},
        )
        fake_onec = RecordingOneC()
        self.service.build_user_client = lambda **_: fake_onec  # type: ignore[method-assign]

        result = self.service.run_due_crm_sync_jobs()
        with self.service.db.connect() as conn:
            job = conn.execute(
                "SELECT status FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)
            ).fetchone()

        self.assertEqual(202, queued.status_code, queued.text)
        self.assertEqual(200, archived.status_code, archived.text)
        self.assertEqual(200, restored.status_code, restored.text)
        self.assertEqual({}, result)
        self.assertEqual(0, fake_onec.lookup_calls)
        self.assertEqual(0, fake_onec.create_calls)
        self.assertEqual("completed", job["status"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_archived_local_lead_cannot_queue_another_onec_create(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Закрытый лид", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]

        self.as_user(self.admin_id, "admin")
        archived = self.client.post(
            f"/api/crm/clients/{client_id}/local-archive?ownerId={self.owner_id}",
            json={"reason": "Отменено", "expectedVersion": created["client"]["version"]},
        )
        self.as_user(self.owner_id)
        requeue = self.client.post(f"/api/crm/clients/{client_id}/send-to-onec")
        with self.service.db.connect() as conn:
            jobs = conn.execute(
                "SELECT status FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)
            ).fetchall()
            card = conn.execute(
                "SELECT sync_status FROM crm_clients WHERE id = ?", (client_id,)
            ).fetchone()

        self.assertEqual(200, archived.status_code, archived.text)
        self.assertEqual(400, requeue.status_code)
        self.assertIn("архив", requeue.json()["detail"].casefold())
        self.assertEqual([], jobs)
        self.assertEqual("archived", card["sync_status"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_archived_local_lead_cannot_retry_a_blocked_onec_create(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Архивный повтор", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.service.save_system_settings({"base_url": "https://onec.example.test"})
        queued = self.client.post(f"/api/crm/clients/{client_id}/send-to-onec")
        blocked = self.service.run_due_crm_sync_jobs()

        self.as_user(self.admin_id, "admin")
        archived = self.client.post(
            f"/api/crm/clients/{client_id}/local-archive?ownerId={self.owner_id}",
            json={"reason": "Отменено", "expectedVersion": queued.json()["client"]["version"]},
        )
        self.as_user(self.owner_id)
        retry = self.client.post(f"/api/crm/clients/{client_id}/retry-onec")
        with self.service.db.connect() as conn:
            job = conn.execute(
                "SELECT status FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)
            ).fetchone()
            card = conn.execute(
                "SELECT sync_status FROM crm_clients WHERE id = ?", (client_id,)
            ).fetchone()

        self.assertEqual(202, queued.status_code, queued.text)
        self.assertEqual({"processed": 1, "blocked": 1}, blocked)
        self.assertEqual(200, archived.status_code, archived.text)
        self.assertEqual(400, retry.status_code)
        self.assertIn("архив", retry.json()["detail"].casefold())
        self.assertEqual("blocked_credentials", job["status"])
        self.assertEqual("archived", card["sync_status"])

    def test_archived_local_lead_cannot_link_an_existing_onec_counterparty(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Архивное связывание", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        with self.service.db.transaction() as conn:
            conn.execute(
                "INSERT INTO counterparties(id, onec_key, name, inn, kpp, updated_at) "
                "VALUES (904, 'onec-904', 'Контрагент архива', '7707083893', '770701001', '2026-09-04T00:00:00')"
            )

        self.as_user(self.admin_id, "admin")
        archived = self.client.post(
            f"/api/crm/clients/{client_id}/local-archive?ownerId={self.owner_id}",
            json={"reason": "Отменено", "expectedVersion": created["client"]["version"]},
        )
        self.as_user(self.owner_id)
        link = self.client.post(
            f"/api/crm/clients/{client_id}/link-existing",
            json={"counterpartyId": 904, "expectedVersion": archived.json()["version"]},
        )
        with self.service.db.connect() as conn:
            card = conn.execute(
                "SELECT linked_counterparty_id, sync_status FROM crm_clients WHERE id = ?", (client_id,)
            ).fetchone()

        self.assertEqual(200, archived.status_code, archived.text)
        self.assertEqual(400, link.status_code)
        self.assertIn("архив", link.json()["detail"].casefold())
        self.assertIsNone(card["linked_counterparty_id"])
        self.assertEqual("archived", card["sync_status"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_create_worker_blocks_missing_submitter_onec_credentials_without_fallback(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Лид без учётных данных", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.service.save_system_settings({"base_url": "https://onec.example.test"})
        self.service.update_user_profile(
            user_id=self.admin_id,
            full_name="Администратор",
            onec_username="admin-onec",
            onec_password="admin-password",
        )
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)

        result = self.service.run_due_crm_sync_jobs()
        with self.service.db.connect() as conn:
            job = conn.execute(
                "SELECT author_user_id, status FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)
            ).fetchone()
            card = conn.execute(
                "SELECT sync_status, sync_error FROM crm_clients WHERE id = ?", (client_id,)
            ).fetchone()

        self.assertEqual({"processed": 1, "blocked": 1}, result)
        self.assertEqual(self.owner_id, job["author_user_id"])
        self.assertEqual("blocked_credentials", job["status"])
        self.assertEqual("blocked_credentials", card["sync_status"])
        self.assertIn("учётные данные", card["sync_error"].casefold())

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_submitter_can_explicitly_retry_a_blocked_credential_create_job(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Повторный лид", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.service.save_system_settings({"base_url": "https://onec.example.test"})
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        self.assertEqual({"processed": 1, "blocked": 1}, self.service.run_due_crm_sync_jobs())
        self.service.update_user_profile(
            user_id=self.owner_id,
            full_name="Владелец",
            onec_username="owner-onec",
            onec_password="owner-password",
        )

        response = self.client.post(f"/api/crm/clients/{client_id}/retry-onec")
        with self.service.db.connect() as conn:
            job = conn.execute(
                "SELECT author_user_id, status, claimed_at FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)
            ).fetchone()
            card = conn.execute(
                "SELECT sync_status, sync_error FROM crm_clients WHERE id = ?", (client_id,)
            ).fetchone()

        self.assertEqual(202, response.status_code, response.text)
        self.assertEqual("queued", response.json()["sync"]["status"])
        self.assertEqual(self.owner_id, job["author_user_id"])
        self.assertEqual("pending", job["status"])
        self.assertIsNone(job["claimed_at"])
        self.assertEqual("pending", card["sync_status"])
        self.assertIsNone(card["sync_error"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_non_submitter_cannot_retry_a_blocked_credential_create_job(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Чужая заявка", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.service.save_system_settings({"base_url": "https://onec.example.test"})
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        self.assertEqual({"processed": 1, "blocked": 1}, self.service.run_due_crm_sync_jobs())

        self.as_user(self.admin_id, "admin")
        response = self.client.post(f"/api/crm/clients/{client_id}/retry-onec?ownerId={self.owner_id}")

        self.assertEqual(403, response.status_code)
        self.assertIn("только автор", response.json()["detail"].casefold())

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_create_worker_blocks_revoked_submitter_onec_access(self) -> None:
        class RevokedAccessOneC:
            def find_counterparty_by_identity(self, **_: object) -> dict[str, object] | None:
                raise OneCClientError("1С вернула HTTP 401: доступ отозван")

            def create_counterparty(self, _: dict[str, object]) -> dict[str, object]:
                raise AssertionError("Создание без действующего доступа 1С запрещено")

        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Лид с отозванным доступом", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        self.service.build_user_client = lambda **_: RevokedAccessOneC()  # type: ignore[method-assign]

        result = self.service.run_due_crm_sync_jobs()
        with self.service.db.connect() as conn:
            job = conn.execute("SELECT status FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)).fetchone()
            card = conn.execute("SELECT sync_status, sync_error FROM crm_clients WHERE id = ?", (client_id,)).fetchone()

        self.assertEqual({"processed": 1, "blocked": 1}, result)
        self.assertEqual("blocked_credentials", job["status"])
        self.assertEqual("blocked_credentials", card["sync_status"])
        self.assertIn("доступ", card["sync_error"].casefold())

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_create_worker_recovers_an_unknown_post_without_a_second_create(self) -> None:
        class UnknownPostOneC:
            def __init__(self) -> None:
                self.created_cards: list[dict[str, object]] = []
                self.remote: dict[str, object] | None = None
                self.lookup_count = 0

            def find_counterparty_by_identity(self, **_: object) -> dict[str, object] | None:
                self.lookup_count += 1
                return self.remote if self.lookup_count >= 3 else None

            def create_counterparty(self, card: dict[str, object]) -> dict[str, object]:
                self.created_cards.append(dict(card))
                self.remote = {
                    "Ref_Key": "crm-queue-1",
                    "Description": "Очередной лид",
                    "НаименованиеПолное": "Очередной лид",
                    "ИНН": "7707083893",
                    "КПП": "770701001",
                }
                raise OneCClientError("Соединение оборвалось после POST")

        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Очередной лид", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        fake_onec = UnknownPostOneC()
        self.service.build_user_client = lambda **_: fake_onec  # type: ignore[method-assign]

        first = self.service.run_due_crm_sync_jobs()
        with self.service.db.transaction() as conn:
            conn.execute("UPDATE crm_sync_jobs SET available_at = ? WHERE crm_client_id = ?", ("1970-01-01T00:00:00+00:00", client_id))
        second = self.service.run_due_crm_sync_jobs()
        with self.service.db.connect() as conn:
            job = conn.execute("SELECT status, attempt_count FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)).fetchone()
            card = conn.execute("SELECT linked_counterparty_id, sync_status FROM crm_clients WHERE id = ?", (client_id,)).fetchone()

        self.assertEqual({"processed": 1, "retried": 1}, first)
        self.assertEqual({"processed": 1, "completed": 1}, second)
        self.assertEqual(1, len(fake_onec.created_cards))
        self.assertEqual("completed", job["status"])
        self.assertEqual(2, job["attempt_count"])
        self.assertIsNotNone(card["linked_counterparty_id"])
        self.assertEqual("synced", card["sync_status"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_create_worker_never_repeats_an_unknown_post_while_identity_is_not_visible(self) -> None:
        """Eventual 1C visibility after POST must not turn a timeout into a duplicate."""
        class DelayedUnknownPostOneC:
            def __init__(self) -> None:
                self.created_cards: list[dict[str, object]] = []
                self.lookup_count = 0

            def find_counterparty_by_identity(self, **_: object) -> None:
                self.lookup_count += 1
                return None

            def create_counterparty(self, card: dict[str, object]) -> dict[str, object]:
                self.created_cards.append(dict(card))
                raise OneCClientError("Соединение оборвалось после POST")

        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Отложенная видимость", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        fake_onec = DelayedUnknownPostOneC()
        self.service.build_user_client = lambda **_: fake_onec  # type: ignore[method-assign]

        first = self.service.run_due_crm_sync_jobs()
        with self.service.db.transaction() as conn:
            conn.execute("UPDATE crm_sync_jobs SET available_at = ? WHERE crm_client_id = ?", ("1970-01-01T00:00:00+00:00", client_id))
        second = self.service.run_due_crm_sync_jobs()
        with self.service.db.connect() as conn:
            job = conn.execute("SELECT status, payload FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)).fetchone()

        self.assertEqual({"processed": 1, "retried": 1}, first)
        self.assertEqual({"processed": 1, "retried": 1}, second)
        self.assertEqual(1, len(fake_onec.created_cards))
        self.assertEqual("pending", job["status"])
        self.assertTrue(json.loads(job["payload"])["post_uncertain"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_create_worker_blocks_a_non_retriable_validation_error(self) -> None:
        """A rejected payload is not an uncertain POST and must not be retried."""
        class ValidationRejectingOneC:
            def find_counterparty_by_identity(self, **_: object) -> None:
                return None

            def create_counterparty(self, _: dict[str, object]) -> dict[str, object]:
                raise OneCClientError("1С вернула HTTP 400: некорректные реквизиты")

        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Некорректные реквизиты", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        self.service.build_user_client = lambda **_: ValidationRejectingOneC()  # type: ignore[method-assign]

        result = self.service.run_due_crm_sync_jobs()
        with self.service.db.connect() as conn:
            job = conn.execute("SELECT status, available_at FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)).fetchone()
            card = conn.execute("SELECT sync_status FROM crm_clients WHERE id = ?", (client_id,)).fetchone()

        self.assertEqual({"processed": 1, "blocked": 1}, result)
        self.assertEqual("blocked_validation", job["status"])
        self.assertEqual("blocked_validation", card["sync_status"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_create_worker_blocks_a_metadata_error_without_retry(self) -> None:
        """A publication capability error cannot become safe by retrying the same payload."""
        class MetadataRejectingOneC:
            def find_counterparty_by_identity(self, **_: object) -> None:
                return None

            def create_counterparty(self, _: dict[str, object]) -> dict[str, object]:
                raise OneCClientError("В OData metadata Контрагенты не найдено обязательное поле")

        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Неполная публикация", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        self.service.build_user_client = lambda **_: MetadataRejectingOneC()  # type: ignore[method-assign]

        result = self.service.run_due_crm_sync_jobs()
        with self.service.db.connect() as conn:
            job = conn.execute("SELECT status FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)).fetchone()

        self.assertEqual({"processed": 1, "blocked": 1}, result)
        self.assertEqual("blocked_validation", job["status"])

    @unittest.skip("Retired CRM outbound 1C workflow")
    def test_create_worker_blocks_a_preexisting_identity_for_manual_linking(self) -> None:
        class ExistingOneC:
            def __init__(self) -> None:
                self.create_calls = 0

            def find_counterparty_by_identity(self, **_: object) -> dict[str, object]:
                return {
                    "Ref_Key": "existing-crm-queue-1",
                    "Description": "Уже существует",
                    "НаименованиеПолное": "Уже существует",
                    "ИНН": "7707083893",
                    "КПП": "770701001",
                }

            def create_counterparty(self, _: dict[str, object]) -> dict[str, object]:
                self.create_calls += 1
                raise AssertionError("Создание при найденном совпадении запрещено")

        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Лид с совпадением", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        self.assertEqual(202, self.client.post(f"/api/crm/clients/{client_id}/send-to-onec").status_code)
        fake_onec = ExistingOneC()
        self.service.build_user_client = lambda **_: fake_onec  # type: ignore[method-assign]

        result = self.service.run_due_crm_sync_jobs()
        with self.service.db.connect() as conn:
            job = conn.execute("SELECT status FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)).fetchone()
            card = conn.execute("SELECT linked_counterparty_id, sync_status FROM crm_clients WHERE id = ?", (client_id,)).fetchone()

        self.assertEqual({"processed": 1, "blocked": 1}, result)
        self.assertEqual(0, fake_onec.create_calls)
        self.assertEqual("blocked_duplicate", job["status"])
        self.assertIsNone(card["linked_counterparty_id"])
        self.assertEqual("blocked_duplicate", card["sync_status"])

    def test_owner_can_confirm_matching_existing_onec_counterparty(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Лид для связывания", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        with self.service.db.transaction() as conn:
            conn.execute(
                "INSERT INTO counterparties(id, onec_key, name, inn, kpp, updated_at) "
                "VALUES (901, 'onec-901', 'Найденная компания', '7707083893', '770701001', '2026-09-04T00:00:00')"
            )

        response = self.client.post(
            f"/api/crm/clients/{client_id}/link-existing",
            json={"counterpartyId": 901, "expectedVersion": 1},
        )

        self.assertEqual(200, response.status_code)
        self.assertEqual(901, response.json()["client"]["linkedCounterpartyId"])
        self.assertEqual("synced", response.json()["client"]["syncStatus"])
        self.assertEqual(2, response.json()["client"]["version"])
        audit = self.client.get(f"/api/crm/clients/{client_id}/audit")
        self.assertEqual("link_existing_counterparty", audit.json()["items"][-1]["action"])

    def test_link_candidates_show_only_same_legal_identity(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Лид для проверки", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]
        with self.service.db.transaction() as conn:
            conn.execute(
                "INSERT INTO counterparties(id, onec_key, name, inn, kpp, updated_at) "
                "VALUES (902, 'onec-902', 'Точное совпадение', '7707083893', '770701001', '2026-09-04T00:00:00')"
            )
            conn.execute(
                "INSERT INTO counterparties(id, onec_key, name, inn, kpp, updated_at) "
                "VALUES (903, 'onec-903', 'Другая КПП', '7707083893', '770799999', '2026-09-04T00:00:00')"
            )

        response = self.client.get(f"/api/crm/clients/{client_id}/link-candidates")

        self.assertEqual(200, response.status_code)
        self.assertEqual(
            [{"id": 902, "onecKey": "onec-902", "name": "Точное совпадение", "inn": "7707083893", "kpp": "770701001"}],
            response.json()["items"],
        )

    def test_link_confirmation_keeps_owner_context_server_guarded(self) -> None:
        created = self.client.post(
            "/api/crm/clients",
            json={"documentName": "Закрытый кандидат", "inn": "7707083893", "kpp": "770701001"},
        ).json()
        client_id = created["client"]["id"]

        denied = self.client.post(
            f"/api/crm/clients/{client_id}/link-existing?ownerId={self.other_id}",
            json={"counterpartyId": 901, "expectedVersion": 1},
        )
        self.as_user(self.admin_id, "admin")
        missing_context = self.client.post(
            f"/api/crm/clients/{client_id}/link-existing",
            json={"counterpartyId": 901, "expectedVersion": 1},
        )

        self.assertEqual(403, denied.status_code)
        self.assertEqual(400, missing_context.status_code)

    def test_local_lead_update_without_identity_does_not_enqueue_onec_sync(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Локальный без ИНН"}).json()
        client_id = created["client"]["id"]

        response = self.client.patch(
            f"/api/crm/clients/{client_id}",
            json={"documentName": "Локальный без ИНН: уточнён", "expectedVersion": 1},
        )
        with self.service.db.connect() as conn:
            jobs = conn.execute(
                "SELECT id FROM crm_sync_jobs WHERE crm_client_id = ?", (client_id,)
            ).fetchall()
            card = conn.execute(
                "SELECT sync_status FROM crm_clients WHERE id = ?", (client_id,)
            ).fetchone()

        self.assertEqual(200, response.status_code)
        self.assertEqual([], jobs)
        self.assertEqual("local", card["sync_status"])

    def test_active_lists_exclude_inactive_card_with_legacy_active_assignment(self) -> None:
        created = self.client.post("/api/crm/clients", json={"documentName": "Неактивный лид"}).json()
        client_id = created["client"]["id"]
        tab_id = created["assignment"]["tabId"]
        with self.service.db.transaction() as conn:
            conn.execute("UPDATE crm_clients SET is_inactive = 1, sync_status = 'archived' WHERE id = ?", (client_id,))

        response = self.client.get(f"/api/crm/clients?tabId={tab_id}")

        self.assertEqual(200, response.status_code)
        self.assertEqual([], response.json()["items"])


if __name__ == "__main__":
    unittest.main()
