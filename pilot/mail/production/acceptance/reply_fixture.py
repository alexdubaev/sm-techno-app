"""Read and seed messages inside the closed, synthetic acceptance mailbox container."""

import hashlib
import imaplib
import json
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from pathlib import Path
import re
import ssl
import sys


FIXTURE = Path("/run/fixture")
SOURCE = "manager@example.test"
CLIENT = "operator@ya.ru"


def main(action, token, *args):
    if action in {"receipt-ready", "receipt-release"}:
        assert re.fullmatch(r"recover-[0-9a-f-]{36}", token)
        marker = Path("/tmp") / token
        if action == "receipt-release":
            marker.with_suffix(".release").touch()
        else:
            print(int(marker.with_suffix(".ready").is_file()))
        return
    accounts = json.loads((FIXTURE / "mailboxes.json").read_text())
    mailbox = CLIENT if action == "proof" else SOURCE
    with imaplib.IMAP4_SSL("localhost", 993, ssl_context=ssl.create_default_context(cafile=str(FIXTURE / "ca.pem")),
                          timeout=5) as imap:
        imap.login(mailbox, accounts[mailbox])
        imap.select("INBOX")
        original_id = f"<{token}@fixture.test>"
        ancestor = f"<previous-{token}@fixture.test>"
        if action == "seed":
            recipient, = args
            assert recipient in {CLIENT, "unavailable@fixture.test"}
            original = EmailMessage()
            original["Message-ID"] = original_id
            original["References"] = ancestor
            original["In-Reply-To"] = ancestor
            original["From"] = "Client <orders@fixture.test>"
            original["Reply-To"] = f"Purchasing <{recipient}>"
            original["Mail-Reply-To"] = "alternate@fixture.test"
            original["To"] = SOURCE
            original["Subject"] = f"Запрос запчастей {token}"
            original.set_content("Прошу подобрать подшипник.\nАртикул: BRG-201; Наименование: Подшипник; Количество: 3")
            original.add_alternative("<p>Запрос на подшипник<img src='cid:original-image'></p>", subtype="html")
            html = original.get_payload()[-1]
            html.add_related(b"synthetic-inline-image", maintype="image", subtype="png", cid="<original-image>")
            original.add_attachment(b"customer original attachment", maintype="text", subtype="plain",
                                    filename="original-customer-file.txt")
            assert imap.append("INBOX", None, None, original.as_bytes(policy=policy.SMTP))[0] == "OK"
        elif action == "delete":
            status, data = imap.uid("search", None, "HEADER", "Message-ID", f'"{original_id}"')
            assert status == "OK" and len(data[0].split()) == 1
            assert imap.uid("store", data[0], "+FLAGS", r"(\Deleted)")[0] == "OK"
            assert imap.expunge()[0] == "OK"
        elif action == "proof":
            status, data = imap.uid("search", None, "HEADER", "In-Reply-To", f'"{original_id}"')
            assert status == "OK"
            messages = []
            for uid in data[0].split():
                status, parts = imap.uid("fetch", uid, "(BODY.PEEK[])")
                assert status == "OK"
                message = BytesParser(policy=policy.default).parsebytes(parts[0][1])
                attached = [{
                    "file": part.get_filename(), "mimeType": part.get_content_type(),
                    "sha256": hashlib.sha256(part.get_payload(decode=True)).hexdigest(),
                } for part in message.walk() if part.get_filename() or part.get_content_disposition() in {"attachment", "inline"}]
                messages.append({
                    "from": message["From"].addresses[0].addr_spec,
                    "to": [address.addr_spec for address in message["To"].addresses],
                    "cc": str(message.get("Cc") or ""),
                    "bcc": str(message.get("Bcc") or ""),
                    "subject": str(message["Subject"]),
                    "replyTo": str(message["In-Reply-To"]),
                    "references": str(message["References"]),
                    "body": message.get_body(preferencelist=("plain",)).get_content().splitlines()[0],
                    "attachments": attached,
                })
            print(json.dumps(messages))
        else:
            raise ValueError("Unknown reply fixture operation")


if __name__ == "__main__":
    main(*sys.argv[1:])
