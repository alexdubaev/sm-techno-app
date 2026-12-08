import pytest
from email.message import EmailMessage

from stock_sync_web.incoming_mail_extraction import extract_incoming_mail


@pytest.mark.parametrize(("reply_headers", "expected"), [
    ([], "orders@example.test"),
    ([("Reply-To", "Purchasing <replies@example.test>")], "replies@example.test"),
    ([("Reply-To", "a@example.test, b@example.test")], None),
    ([("Reply-To", "")], None),
    ([("Reply-To", "Policy: a@example.test;")], None),
    ([("Reply-To", "a@example.test"), ("Reply-To", "b@example.test")], None),
])
def test_reply_target_does_not_change_recognized_sender(reply_headers, expected):
    message = EmailMessage()
    message["From"] = "Purchasing <orders@example.test>"
    message["Subject"] = "Запрос запчастей"
    message.set_content("Добрый день! Нужен подшипник BRG-201, 3 шт.")
    raw = "".join(f"{key}: {value}\r\n" for key, value in reply_headers).encode() + message.as_bytes()
    extraction = extract_incoming_mail(raw)
    assert extraction.sender == "orders@example.test"
    assert extraction.reply_address == expected
