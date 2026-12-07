"""Local-only mail acceptance. Run with the project's Python environment."""

import argparse
import base64
import datetime
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile

from cryptography import x509
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
ROOT = Path(tempfile.gettempdir()).resolve() / "sm-techno-release-mail-acceptance"
PROCESS_KEYS = {"PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "HOME", "USERPROFILE",
                "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "LANG", "LC_ALL"}


def write_fixture_tls(target):
    target.mkdir(mode=0o700)
    now = datetime.datetime.now(datetime.timezone.utc)
    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Temporary mail acceptance CA")])
    cert = (x509.CertificateBuilder().issuer_name(ca_name).not_valid_before(now - datetime.timedelta(minutes=1))
            .not_valid_after(now + datetime.timedelta(days=7)))
    ca = (cert.subject_name(ca_name).public_key(ca_key.public_key()).serial_number(x509.random_serial_number())
          .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True).sign(ca_key, hashes.SHA256()))
    names = ["localhost", "imap.yandex.ru", "smtp.yandex.ru", "mail.hosting.reg.ru"]
    peer = (cert.subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, names[0])]))
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(name) for name in names]), critical=False)
            .sign(ca_key, hashes.SHA256()))
    for name, value in (("ca.pem", ca), ("server.pem", peer)):
        (target / name).write_bytes(value.public_bytes(serialization.Encoding.PEM))
    (target / "server.key").write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                         serialization.NoEncryption()))
    (target / "mailboxes.json").write_text(json.dumps({addr: secrets.token_urlsafe(24) for addr in
                                                       ("operator@ya.ru", "manager@example.test")}), encoding="utf-8")


def configure(directory, mode):
    directory.mkdir(parents=True, mode=0o700, exist_ok=False)
    port = 17480 if mode == "synthetic" else 17490
    settings = {
        "MAIL_FIXTURE_DIR": directory.as_posix(),
        "MAIL_FIXTURE_SUBNET": "198.18.47" if mode == "synthetic" else "198.18.48",
        "MAIL_TEST_API_PORT": str(port + 1),
        "SM_TECHNO_MAIL_PORT": str(port + 2),
        "SM_TECHNO_MAIL_LOCAL_LOOPBACK": "1",
        "SM_TECHNO_MAIL_CRM_ORIGIN": f"http://localhost:{port}",
        "SM_TECHNO_MAIL_ORIGIN": f"http://localhost:{port + 2}",
        "SM_TECHNO_CREDENTIAL_KEY": Fernet.generate_key().decode(),
        "SM_TECHNO_MAIL_CREDENTIAL_KEY": Fernet.generate_key().decode(),
        "SM_TECHNO_INITIAL_ADMIN_PASSWORD": secrets.token_urlsafe(24),
        "SM_TECHNO_MAIL_BRIDGE_SECRET": secrets.token_urlsafe(32),
        "SM_TECHNO_MAIL_SESSION_KEY": base64.b64encode(secrets.token_bytes(32)).decode(),
    }
    (directory / "runtime.env").write_text("".join(f"{key}='{value}'\n" for key, value in settings.items()),
                                           encoding="utf-8")
    (directory / "crm-login.txt").write_text("admin\n" + settings["SM_TECHNO_INITIAL_ADMIN_PASSWORD"], encoding="utf-8")
    if mode == "synthetic":
        write_fixture_tls(directory / "tls")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["synthetic", "manual"])
    parser.add_argument("action", choices=["start", "stop", "status", "validate"])
    args = parser.parse_args()
    directory = ROOT / args.mode
    if not directory.exists():
        if args.action not in {"start", "validate"}:
            parser.error("This acceptance environment has not been created.")
        configure(directory, args.mode)
    environment = {k: v for k, v in os.environ.items() if k.upper() in PROCESS_KEYS}
    # All Compose variables come from this dedicated env file, including the project name and ports.
    command = ["docker", "compose", "--project-directory", str(REPO), "--env-file", str(directory / "runtime.env"),
               "-p", f"crm-mail-release-{args.mode}", "-f", str(HERE / "compose.yaml"), "-f", str(REPO / "compose.mail.yaml")]
    if args.mode == "synthetic":
        command.extend(["-f", str(HERE / "synthetic.yaml")])
    action = {"start": ["up", "--detach", "--build"], "stop": ["down"], "status": ["ps"],
              "validate": ["config", "--quiet"]}[args.action]
    subprocess.run([*command, *action], check=True, env=environment, cwd=REPO)
    if args.action == "start":
        print(f"CRM login stored in {directory / 'crm-login.txt'}")


if __name__ == "__main__":
    main()
