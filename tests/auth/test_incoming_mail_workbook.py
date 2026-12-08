import json
from datetime import datetime, timedelta, timezone
from io import BytesIO

import pytest
from openpyxl import load_workbook

from tests.auth.test_incoming_mail_api import PILOT_PATH, pilot
from tests.auth.test_incoming_mail_store import message, need_parts


XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@pytest.fixture
def draft_fixture(auth_api, pilot):
    context, headers, mail, patch_worker = pilot
    worker = patch_worker()
    mail.mail["selected-mailbox"] = {
        10: message("Запрос запчастей", need_parts(), message_id="<initial@customer.example>"),
        11: message("Второй запрос", need_parts(), message_id="<other@customer.example>"),
    }
    client = auth_api.client
    assert client.put(PILOT_PATH + "/settings", headers=headers, json={
        "enabled": True, "mailboxIds": ["selected-mailbox"],
    }).status_code == 200
    worker.poll_once()
    drafts = client.get(PILOT_PATH + "/drafts", headers=headers).json()["drafts"]
    draft_id = next(item["id"] for item in drafts if item["subject"] == "Запрос запчастей")
    other_id = next(item["id"] for item in drafts if item["subject"] == "Второй запрос")
    return context, headers, mail, worker, draft_id, other_id


def draft_path(draft_id):
    return f"{PILOT_PATH}/drafts/{draft_id}"


def save(workbook):
    stream = BytesIO()
    workbook.save(stream)
    workbook.close()
    return stream.getvalue()


def upload(client, path, headers, content, *, token=None):
    return client.post(path, headers={
        **headers,
        "Content-Type": XLSX,
        **({"X-Draft-Preview-Token": token} if token else {}),
    }, content=content)


def test_sorting_excel_preserves_ids_for_all_legacy_rows(auth_api, draft_fixture):
    context, headers, _, _, draft_id, _ = draft_fixture
    client = auth_api.client
    path = draft_path(draft_id)
    # Legacy data has no ID and may contain private or extra keys which the UI must never expose.
    legacy_items = [
        {"article": f"{number % 5:04d}", "name": f"Деталь {number:02d}", "quantity": "2",
         "purchasePrice": "6500"}
        for number in range(24)
    ]
    legacy_items[3]["name"] = "=часть артикула"
    with context.service.db.transaction() as conn:
        conn.execute("UPDATE incoming_mail_drafts SET items=? WHERE id=?", (json.dumps(legacy_items), draft_id))
    baseline = client.get(path, headers=headers).json()
    response = client.get(path + "/excel", headers=headers)
    assert response.status_code == 200
    assert response.headers["content-type"] == XLSX
    assert response.headers["cache-control"] == "no-store"
    workbook = load_workbook(BytesIO(response.content))
    sheet = workbook.active
    assert sheet.max_row == 25
    assert sheet["A2"].value == "0000" and sheet["A2"].data_type == "s"
    assert sheet["B5"].value == "=часть артикула" and sheet["B5"].data_type == "s"
    assert sheet.column_dimensions["F"].hidden
    assert next(iter(sheet.tables.values())).ref == "A1:F25"
    assert len({item["id"] for item in baseline["items"]}) == 24
    assert "purchasePrice" not in str(baseline)
    rows = [list(row) for row in sheet.iter_rows(min_row=2, values_only=True)]
    assert [row[5] for row in rows] == [item["id"] for item in baseline["items"]]
    sheet.delete_rows(2, 24)
    edited_id = rows[20][5]
    rows[20][3:5] = [0, "Предложение клиенту"]
    omitted_id = rows.pop(8)[5]
    for row in reversed(rows):
        sheet.append(row)
        # Excel retains the string type when sorting a whole table.
        sheet.cell(sheet.max_row, 2).data_type = "s"
    xlsx = save(workbook)
    checked = upload(client, path + "/excel/preview", headers, xlsx)
    assert checked.status_code == 200, checked.text
    preview = checked.json()
    assert preview["errors"] == []
    assert [entry["id"] for entry in preview["omitted"]] == [omitted_id]
    assert preview["changes"][0]["before"]["unitPrice"] is None
    assert preview["changes"][0]["after"]["unitPrice"] == "0"
    assert client.get(path, headers=headers).json()["items"] == baseline["items"]
    assert upload(client, path + "/excel/apply", headers, xlsx).status_code == 422
    wrong_file = upload(client, path + "/excel/apply", headers, response.content, token=preview["token"])
    assert wrong_file.status_code == 409
    updated = upload(client, path + "/excel/apply", headers, xlsx, token=preview["token"])
    assert updated.status_code == 200, updated.text
    expected = [
        {**item, "unitPrice": "0", "comment": "Предложение клиенту"} if item["id"] == edited_id else item
        for item in baseline["items"]
    ]
    assert client.get(path, headers=headers).json()["items"] == expected


def test_invalid_foreign_and_stale_workbooks_leave_draft_unchanged(auth_api, draft_fixture, monkeypatch):
    context, headers, _, _, draft_id, other_id = draft_fixture
    client = auth_api.client
    path = draft_path(draft_id)
    baseline = client.get(path, headers=headers).json()
    original = client.get(path + "/excel", headers=headers).content
    workbook = load_workbook(BytesIO(original))
    sheet = workbook.active
    sheet["D2"] = -30
    sheet["E2"] = "=1+2"
    sheet.append([sheet.cell(2, col).value for col in range(1, 7)])
    checked = upload(client, path + "/excel/preview", headers, save(workbook))
    assert checked.status_code == 200 and checked.json()["token"] is None
    assert [entry["row"] for entry in checked.json()["errors"]] == [2, 3]

    workbook = load_workbook(BytesIO(original))
    workbook.active["C2"] = "много"
    workbook.active["D2"] = -1
    workbook.active["E2"] = "=1+2"
    invalid = save(workbook)
    checked = upload(client, path + "/excel/preview", headers, invalid)
    assert checked.status_code == 200 and checked.json()["token"] is None
    assert len(checked.json()["errors"]) == 3
    assert upload(client, path + "/excel/apply", headers, invalid, token="a" * 48).status_code == 409
    assert upload(client, draft_path(other_id) + "/excel/preview", headers, original).status_code == 422
    assert client.get(path, headers=headers).json()["items"] == baseline["items"]

    registry = auth_api.service.company_registry
    monkeypatch.setenv("SM_TECHNO_OWNER_USER_ID", str(context.actor["id"]))
    second = registry.create_company(context.actor, name="SIRNICE", operation_key="workbook-tenant-fixture")
    other_company = {**headers, "X-Company-Id": second["id"]}
    assert client.get(path + "/excel", headers=other_company).status_code == 404
    assert upload(client, path + "/excel/preview", other_company, original).status_code == 404
    assert client.post(path + "/delete", headers=other_company, json={"version": baseline["version"]}).status_code == 404

    auth_api.service.create_user(
        username="different-workbook-user", password="different-fixture-password", role="admin",
        full_name="Другой владелец",
    )
    different = auth_api.bearer(auth_api.login("different-workbook-user", "different-fixture-password"))
    assert client.get(path + "/excel", headers=different).status_code in {403, 404}
    assert upload(client, path + "/excel/preview", different, original).status_code in {403, 404}
    assert client.post(path + "/delete", headers=different, json={"version": baseline["version"]}).status_code in {403, 404}

    workbook = load_workbook(BytesIO(original))
    workbook.active["D2"] = 15.75
    valid = save(workbook)
    checked = upload(client, path + "/excel/preview", headers, valid)
    assert checked.status_code == 200
    updated = client.patch(path, headers=headers, json={
        "version": baseline["version"],
        "items": [{**baseline["items"][0], "unitPrice": "", "comment": "Обновление в CRM"}],
    })
    assert updated.status_code == 200
    assert updated.json()["items"][0]["unitPrice"] is None
    assert upload(client, path + "/excel/preview", headers, valid).status_code == 409
    assert upload(client, path + "/excel/apply", headers, valid, token=checked.json()["token"]).status_code == 409
    assert client.get(path, headers=headers).json()["items"] == updated.json()["items"]


def test_pending_counts_every_accessible_draft_and_deleted_letters_stay_closed(auth_api, draft_fixture):
    context, headers, mail, worker, draft_id, other_id = draft_fixture
    client = auth_api.client
    path = draft_path(draft_id)
    queue_path = PILOT_PATH + "/drafts"
    with context.service.db.transaction() as conn:
        conn.executemany(
            """INSERT INTO incoming_mail_drafts(id,company_id,owner_user_id,mailbox_id,status,version,
               client_id,suggested_client_id,match_kind,match_reason,candidate_ids,requisites,items,
               review_fields,new_client,created_at,updated_at)
               SELECT ?,company_id,owner_user_id,mailbox_id,status,version,
                   client_id,suggested_client_id,match_kind,match_reason,candidate_ids,requisites,items,
                   review_fields,new_client,created_at,updated_at
               FROM incoming_mail_drafts WHERE id=?""",
            [(f"fixture-{number:03d}", draft_id) for number in range(101)],
        )
    queue = client.get(queue_path, headers=headers).json()
    assert len(queue["drafts"]) == 100 and queue["stats"]["pending"] == 103

    version = client.get(path, headers=headers).json()["version"]
    assert client.post(path + "/delete", headers=headers, json={"version": version + 1}).status_code == 409
    removed = client.post(path + "/delete", headers=headers, json={"version": version})
    assert removed.status_code == 200 and removed.json() == {"deleted": True}
    assert client.get(path, headers=headers).status_code == 404

    second_path = draft_path(other_id)
    second_version = client.get(second_path, headers=headers).json()["version"]
    due = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
    transferred = client.post(second_path + "/handoff", headers=headers, json={
        "version": second_version, "confirmed": True, "dueAt": due,
    })
    assert transferred.status_code == 200, transferred.text
    assert client.post(
        second_path + "/delete", headers=headers, json={"version": transferred.json()["version"]},
    ).status_code == 409

    rejected_path = draft_path("fixture-000")
    rejected = client.post(rejected_path + "/reject", headers=headers, json={"version": version})
    assert rejected.status_code == 200
    assert client.get(queue_path, headers=headers).json()["stats"]["pending"] == 100
    assert client.post(rejected_path + "/delete", headers=headers, json={"version": rejected.json()["version"]}).status_code == 200
    assert client.get(queue_path, headers=headers).json()["stats"]["rejected"] == 1

    mail.mail["selected-mailbox"].update({
        12: message("Повтор исходного письма", need_parts(), message_id="<initial@customer.example>"),
        13: message("Уточнение", need_parts(), message_id="<followup@customer.example>", in_reply_to="<initial@customer.example>"),
        14: message("Ещё одно уточнение", need_parts(), in_reply_to="<followup@customer.example>"),
    })
    assert worker.poll_once() == 0
    assert worker.poll_once() == 0
    assert client.get(queue_path, headers=headers).json()["stats"]["pending"] == 100
    with context.service.db.transaction() as conn:
        assert [tuple(row) for row in conn.execute(
            "SELECT uid, status FROM incoming_mail_messages WHERE draft_id=? ORDER BY uid", (draft_id,),
        )] == [(10, "draft"), (12, "closed_thread"), (13, "closed_thread"), (14, "closed_thread")]
