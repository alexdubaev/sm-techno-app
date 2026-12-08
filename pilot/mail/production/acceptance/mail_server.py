"""Closed synthetic IMAPS/SMTPS fixture. Only the two generated mailboxes can receive mail."""

import asyncio
import base64
import hashlib
import hmac
import imaplib
import json
import re
import signal
import ssl
import subprocess
import threading
from email import policy
from email.parser import BytesParser
from pathlib import Path

from aiosmtpd.controller import Controller
from aiosmtpd.smtp import AuthResult, LoginPassword

ROOT = Path("/run/fixture")
MAILBOXES = json.loads((ROOT / "mailboxes.json").read_text())


class Submission:
    def authenticate(self, server, session, envelope, mechanism, data):
        if isinstance(data, LoginPassword):
            user = data.login.decode("ascii", errors="replace")
            if user in MAILBOXES and hmac.compare_digest(data.password, MAILBOXES[user].encode()):
                return AuthResult(success=True, auth_data=user)
        return AuthResult(success=False, handled=False)

    async def handle_MAIL(self, server, session, envelope, address, mail_options):
        if address != session.auth_data:
            return "553 Sender mismatch"
        envelope.mail_from = address
        return "250 Sender accepted"

    async def handle_RCPT(self, server, session, envelope, address, rcpt_options):
        if address not in MAILBOXES:
            return "550 Recipient outside fixture"
        envelope.rcpt_tos.append(address)
        return "250 Recipient accepted"

    async def handle_DATA(self, server, session, envelope):
        # The recovery test disconnects Roundcube from the synthetic CRM authority after permit issuance.
        headers = BytesParser(policy=policy.default).parsebytes(envelope.original_content, headersonly=True)
        recovery = re.fullmatch(r"Re: Запрос запчастей (recover-[0-9a-f-]{36})", str(headers.get("Subject")))
        if recovery:
            marker = Path("/tmp") / recovery[1]
            marker.with_suffix(".ready").touch()
            for _ in range(80):
                if marker.with_suffix(".release").exists():
                    break
                await asyncio.sleep(0.05)
            else:
                return "451 Synthetic acceptance barrier timed out"
        for recipient in set(envelope.rcpt_tos):
            with imaplib.IMAP4_SSL("localhost", 993, ssl_context=ssl.create_default_context(cafile=str(ROOT / "ca.pem")),
                                  timeout=5) as imap:
                imap.login(recipient, MAILBOXES[recipient])
                if imap.append("INBOX", None, None, envelope.original_content)[0] != "OK":
                    return "451 Append failed"
        return "250 Accepted"


def main():
    users = Path("/run/acceptance-dovecot-users")
    users.write_text("".join(
        f"{name}:{{SHA256}}{base64.b64encode(hashlib.sha256(secret.encode()).digest()).decode()}\n"
        for name, secret in MAILBOXES.items()
    ))
    users.chmod(0o644)
    subprocess.run(["install", "-d", "-o", "vmail", "-g", "vmail", "/srv/mail"], check=True)
    child = subprocess.Popen(["dovecot", "-F", "-c", "/opt/mail/dovecot.conf"])
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(ROOT / "server.pem", ROOT / "server.key")
    smtp = Submission()
    # TLS wraps the socket from the first byte on port 465.
    controller = Controller(smtp, hostname="0.0.0.0", port=465, ssl_context=tls,
                            authenticator=smtp.authenticate, auth_required=True, auth_require_tls=False)
    stopped = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stopped.set())
    try:
        controller.start()
        while not stopped.wait(0.5):
            if child.poll() is not None:
                raise RuntimeError("IMAP fixture stopped")
    finally:
        controller.stop()
        child.terminate()
        child.wait(timeout=10)


if __name__ == "__main__":
    main()
