"""Personal mailbox storage and TLS transports for the two supported providers."""

import base64
import binascii
import imaplib
import logging
import os
import re
import smtplib
import sqlite3
import ssl
import subprocess
from contextlib import closing, contextmanager, nullcontext
from dataclasses import dataclass, field

from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException

from stock_sync_web.company_context import LEGACY_COMPANY_ID
from stock_sync_web.vps_integrity import registered_tenant_ids, verify_company_database


LOGGER = logging.getLogger(__name__)
TIMEOUT = 6
KEY_ENV = "SM_TECHNO_MAIL_CREDENTIAL_KEY"


@dataclass(frozen=True)
class MailProvider:
    imap_host: str
    smtp_host: str
    mx: frozenset[str]


PROVIDERS = {
    "yandex": MailProvider("imap.yandex.ru", "smtp.yandex.ru", frozenset({"mx.yandex.net", "mx.yandex.ru"})),
    "reg_ru": MailProvider("mail.hosting.reg.ru", "mail.hosting.reg.ru",
                           frozenset({"mx1.hosting.reg.ru", "mx2.hosting.reg.ru"})),
}
YANDEX_DOMAINS = frozenset({"ya.ru", "yandex.ru", "yandex.com", "yandex.kz", "yandex.by"})


@dataclass(frozen=True)
class MailAccount:
    id: str
    company_id: str
    owner_user_id: int
    address: str
    provider: str
    encrypted_password: bytes = field(repr=False)
    revision: int

    def public(self):
        return {"id": self.id, "address": self.address, "provider": self.provider, "revision": self.revision}


def get_owned_account(conn, company_id, owner_user_id):
    row = conn.execute(
        """SELECT id, company_id, owner_user_id, address, provider, encrypted_password, revision
           FROM mail_accounts WHERE company_id=? AND owner_user_id=?""", (company_id, owner_user_id),
    ).fetchone()
    return MailAccount(**dict(row)) if row else None


def _address_is_linked(conn, company_id, owner_id, address):
    # A tenant that has never been opened after the mail migration has no mailbox table.
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mail_accounts'").fetchone():
        return False
    return conn.execute(
        "SELECT 1 FROM mail_accounts WHERE company_id=? AND owner_user_id=? AND lower(address)=?",
        (company_id, owner_id, address.lower()),
    ).fetchone() is not None


@contextmanager
def connect_transaction(platform_db, context, address):
    owner_id = context.actor["id"]
    company_id = context.company_id
    # Mailboxes are stored in separate databases. Serialize new links on the platform DB
    # so that two companies cannot both pass the same-address check before inserting.
    try:
        with platform_db.transaction(immediate=True) as platform:
            if company_id != LEGACY_COMPANY_ID and _address_is_linked(platform, LEGACY_COMPANY_ID, owner_id, address):
                raise HTTPException(409, "Этот ящик уже подключён вами в другой компании.")
            for other_id in registered_tenant_ids(platform_db.db_path):
                if other_id == company_id:
                    continue
                path = platform_db.db_path.parent / "companies" / other_id / "stock_sync.db"
                verify_company_database(path, other_id)
                with closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)) as other:
                    if _address_is_linked(other, other_id, owner_id, address):
                        raise HTTPException(409, "Этот ящик уже подключён вами в другой компании.")
            target = nullcontext(platform) if company_id == LEGACY_COMPANY_ID else context.service.db.transaction(immediate=True)
            with target as conn:
                yield conn
    except (OSError, sqlite3.Error, RuntimeError) as exc:
        LOGGER.warning("Mail links could not be checked (%s)", type(exc).__name__)
        raise HTTPException(503, "Не удалось проверить привязку почтового ящика.") from None


def migrate(conn: sqlite3.Connection):
    conn.execute("""CREATE TABLE IF NOT EXISTS mail_accounts (
        id TEXT PRIMARY KEY NOT NULL, company_id TEXT NOT NULL,
        owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        address TEXT NOT NULL, provider TEXT NOT NULL CHECK(provider IN ('yandex','reg_ru')),
        encrypted_password BLOB NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0),
        UNIQUE(company_id,owner_user_id))""")
    conn.execute("""CREATE TABLE IF NOT EXISTS mail_domain_profiles (
        company_id TEXT NOT NULL, domain TEXT NOT NULL, provider TEXT NOT NULL CHECK(provider IN ('yandex','reg_ru')),
        PRIMARY KEY(company_id,domain))""")


def credential_cipher():
    try:
        key = os.environ.get(KEY_ENV, "").encode("ascii")
        raw = base64.b64decode(key, altchars=b"-_", validate=True)
        if len(raw) != 32 or base64.urlsafe_b64encode(raw) != key:
            raise ValueError
        return Fernet(key)
    except (ValueError, binascii.Error):
        raise HTTPException(503, "Хранилище почтовых паролей недоступно.") from None


def account_password(account: MailAccount) -> str:
    try:
        return credential_cipher().decrypt(account.encrypted_password).decode("utf-8")
    except (InvalidToken, UnicodeError):
        raise HTTPException(503, "Хранилище почтовых паролей недоступно.") from None


def normalize_domain(value: str) -> str:
    try:
        domain = value.strip().lower().encode("idna").decode("ascii")
    except UnicodeError:
        domain = ""
    if len(domain) > 253 or "." not in domain or not all(
        re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
        for label in domain.split(".")
    ):
        raise HTTPException(422, "Некорректный почтовый домен.")
    return domain


def normalize_address(value: str) -> tuple[str, str]:
    local, sep, suffix = value.strip().rpartition("@")
    if not sep or not 1 <= len(local) <= 64 or not all(
        re.fullmatch(r"[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+", atom) for atom in local.split(".")
    ):
        raise HTTPException(422, "Некорректный почтовый адрес.")
    domain = normalize_domain(suffix)
    address = f"{local}@{domain}"
    if len(address) > 254:
        raise HTTPException(422, "Некорректный почтовый адрес.")
    return address, domain


def lookup_mx(domain: str) -> set[str]:
    fqdn = normalize_domain(domain) + "."
    if os.name == "nt":
        command = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                   f"(Resolve-DnsName -Name '{fqdn}' -Type MX -DnsOnly -QuickTimeout -ErrorAction Stop) "
                   "| Where-Object { $_.Type -eq 'MX' -and $_.Section -eq 'Answer' } "
                   "| ForEach-Object { $_.NameExchange }"]
    else:
        command = ["dig", "-r", "+short", "+tries=1", "+time=3", fqdn, "MX"]
    output = subprocess.run(command, capture_output=True, check=True, timeout=TIMEOUT, text=True).stdout
    names = set()
    for line in output.splitlines():
        if os.name == "nt":
            name = line.strip()
        else:
            match = re.fullmatch(r"\d+\s+(\S+)", line.strip())
            if not match:
                return set()
            name = match[1]
        names.add(name.lower().removesuffix("."))
    return names


def resolve_provider(domain, company_id, db):
    domain = normalize_domain(domain)
    if domain in YANDEX_DOMAINS:
        return "yandex"
    with db.transaction() as conn:
        profile = conn.execute(
            "SELECT provider FROM mail_domain_profiles WHERE company_id=? AND domain=?", (company_id, domain),
        ).fetchone()
    if profile:
        return profile["provider"]
    try:
        hosts = lookup_mx(domain)
    except (OSError, UnicodeError, subprocess.SubprocessError) as exc:
        LOGGER.warning("Mail DNS unavailable (%s)", type(exc).__name__)
        hosts = set()
    for name, provider in PROVIDERS.items():
        if hosts and hosts <= provider.mx:
            return name
    raise HTTPException(422, "Не удалось определить почтовый сервис. Обратитесь к администратору компании.")


def inbox_count(address, password, provider):
    with imaplib.IMAP4_SSL(PROVIDERS[provider].imap_host, 993, ssl_context=ssl.create_default_context(),
                          timeout=TIMEOUT) as imap:
        # The stdlib quotes only the password. Dot-atom addresses can include IMAP wildcards.
        imap.login(f'"{address}"', password)
        status, rows = imap.status("INBOX", "(UNSEEN)")
        if status == "OK" and rows and isinstance(rows[0], bytes):
            result = re.fullmatch(rb'(?:"INBOX"|INBOX) \(UNSEEN ([0-9]{1,10})\)', rows[0], re.IGNORECASE)
            if result:
                return int(result[1])
        raise imaplib.IMAP4.error("Invalid INBOX STATUS")


def verify_connection(address, password, provider):
    try:
        inbox_count(address, password, provider)
        with smtplib.SMTP_SSL(PROVIDERS[provider].smtp_host, 465, context=ssl.create_default_context(),
                              timeout=TIMEOUT) as smtp:
            smtp.login(address, password)
    except (OSError, EOFError, imaplib.IMAP4.error, smtplib.SMTPException, UnicodeError) as exc:
        LOGGER.warning("Mail verification failed (%s)", type(exc).__name__)
        raise HTTPException(422, "Не удалось проверить подключение почты.") from None


def read_inbox_status(account):
    try:
        return inbox_count(account.address, account_password(account), account.provider)
    except (OSError, EOFError, imaplib.IMAP4.error, HTTPException, UnicodeError) as exc:
        LOGGER.warning("Mail INBOX unavailable (%s)", type(exc).__name__)
        return None
