import base64
import json
from dataclasses import replace
from email.message import EmailMessage
from io import BytesIO

import pytest
from openpyxl import Workbook

from stock_sync_web.incoming_mail_extraction import MailAttachment, extract_incoming_mail
from stock_sync_web.incoming_mail_provider import classify_mail_files


class Endpoint:
    def __init__(self, replies):
        self.replies = iter(replies)
        self.calls = []
        self.sock = self

    def connect(self):
        pass

    def close(self):
        pass

    def request(self, method, path, *, headers, body):
        self.calls.append((method, path, headers["Content-Type"], body))

    def getresponse(self):
        status, payload = next(self.replies)
        class Reply:
            def read(self, size):
                return json.dumps(payload).encode()[:size]
        reply = Reply()
        reply.status = status
        return reply

    def factory(self, timeout):
        assert timeout > 0
        return self


def letter(*files):
    msg = EmailMessage()
    msg["From"] = "customer@example.test"
    msg["Subject"] = "Confidential subject"
    msg.set_content("Прошу подобрать подшипник SKF6205.\nПароль: TOPSECRET\n> PRIVATE QUOTED HISTORY")
    return replace(extract_incoming_mail(msg.as_bytes()), attachments=files)


def answer(kind="request", unclear=()):
    return {"choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": json.dumps({
        "kind": kind, "items": [{"article": "A1", "name": None, "quantity": "3"}] if kind == "request" else [],
        "requisites": {"inn": None, "kpp": None, "legal_name": None}, "unclear_files": list(unclear),
    })}}]}


def test_routes_workbook_and_picture_and_removes_workbook_after_classification():
    book = Workbook(write_only=True)
    book.create_sheet().append(["A1", 3])
    output = BytesIO()
    book.save(output)
    data = output.getvalue()
    picture = b"\x89PNG\r\n\x1a\n" + b"synthetic-image"
    mail = letter(
        MailAttachment("secret-customer-name.dat", data, "application/octet-stream", "parsed"),
        MailAttachment("photo.any", picture, "application/octet-stream", "unsupported"),
    )
    api = Endpoint([(200, {"id": "file-api-test1"}), (200, answer(unclear=["F2"])), (200, {"deleted": True})])
    result = classify_mail_files(mail, "fixture", connection_factory=api.factory)
    assert result["kind"] == "request" and result["items"][0]["quantity"] == "3"
    assert result["unclear_files"] == ["photo.any"]
    assert [(method, path) for method, path, _, _ in api.calls] == [
        ("POST", "/files"), ("POST", "/chat/completions"), ("DELETE", "/files/file-api-test1"),
    ]
    upload = api.calls[0][3]
    assert upload.index(b'name="purpose"') < upload.index(b'name="file"') and b"user_data" in upload
    assert data in upload and b"3600" in upload
    chat = api.calls[1][3]
    assert base64.b64encode(picture) in chat
    for private in [b"secret-customer-name", b"TOPSECRET", b"PRIVATE QUOTED HISTORY", b"Confidential subject", b"customer@example.test"]:
        assert private not in upload and private not in chat
    content = json.loads(chat)["messages"][1]["content"]
    assert {"type": "file", "file_id": "file-api-test1"} in content


def test_revoking_after_first_upload_only_allows_cleanup():
    mail = letter(*[MailAttachment(f"doc-{i}.pdf", b"%PDF-1.6", "application/pdf", "parsed") for i in range(2)])
    api = Endpoint([(200, {"id": "file-api-doc"}), (200, {"deleted": True})])
    active = iter([True, False])
    assert classify_mail_files(mail, "fixture", connection_factory=api.factory, still_current=lambda: next(active)) is None
    assert [(method, path) for method, path, _, _ in api.calls] == [("POST", "/files"), ("DELETE", "/files/file-api-doc")]
    assert b"rich_layout_recognition" in api.calls[0][3]


def test_unknown_format_and_failed_upload_are_accounted_for_individually():
    mail = letter(MailAttachment("a.unknown", b"xyz", "application/octet-stream", "unsupported"),
                  MailAttachment("b.doc", b"document", "application/msword", "parsed"))
    mail = replace(mail, evidence=(("attachment:b.doc", "recognized locally"),))
    api = Endpoint([(400, {}), (200, answer(kind="ordinary"))])
    result = classify_mail_files(mail, "fixture", connection_factory=api.factory)
    assert result["unclear_files"] == ["a.unknown"] and b"recognized locally" in api.calls[1][3]


def test_invalid_model_cells_are_flagged_without_losing_other_rows():
    reply = answer()
    message = reply["choices"][0]["message"]
    decision = json.loads(message["content"])
    decision["items"] += [
        {"article": "A" * 65, "name": "Клапан", "quantity": "позже"},
        {"article": "B2", "name": "\ud800", "quantity": "0"},
        {"article": "C3", "name": None, "quantity": "2,50"},
    ]
    decision["requisites"]["legal_name"] = "ООО\x01"
    message["content"] = json.dumps(decision)
    api = Endpoint([(200, reply)])
    mail = letter(MailAttachment("photo", b"\x89PNG\r\n\x1a\n", "image/png", "parsed"))
    result = classify_mail_files(mail, "fixture", connection_factory=api.factory)
    assert result["invalid_fields"] and result["requisites"]["legal_name"] is None
    assert [(r["article"], r["name"], r["quantity"]) for r in result["items"]] == [
        ("A1", None, "3"), (None, "Клапан", None), ("B2", None, None), ("C3", None, "2.5"),
    ]
    json.dumps(result, ensure_ascii=False).encode("utf-8")


@pytest.mark.parametrize("reply", [(429, {}), (200, answer(unclear=["not-a-file"])), (200, {"choices": []})])
def test_invalid_or_failed_inference_cleans_files_without_inventing_a_result(reply):
    mail = letter(MailAttachment("doc.pdf", b"%PDF-1.6", "application/pdf", "parsed"))
    api = Endpoint([(200, {"id": "file-api-doc"}), reply, (200, {"deleted": True})])
    assert classify_mail_files(mail, "fixture", connection_factory=api.factory) is None
    assert api.calls[-1][:2] == ("DELETE", "/files/file-api-doc")
