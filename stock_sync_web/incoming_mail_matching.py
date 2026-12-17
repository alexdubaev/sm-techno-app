"""Pure, company-scoped client matching for reviewed incoming mail drafts."""
from __future__ import annotations

from dataclasses import dataclass
import re
from typing import Any, Iterable, Mapping

from stock_sync_web.bank_parser import normalize_inn, valid_inn

_PUBLIC_EMAIL_DOMAINS = frozenset({
    "gmail.com", "googlemail.com", "mail.ru", "inbox.ru", "list.ru", "bk.ru",
    "yandex.ru", "yandex.com", "yandex.by", "yandex.kz", "ya.ru",
    "outlook.com", "hotmail.com", "live.com", "icloud.com", "me.com",
    "rambler.ru", "proton.me", "protonmail.com",
})
_EMAIL_LOCAL_PART = re.compile(r"^[^\s@<>(),;:\\]+$")
_KPP = re.compile(r"^[0-9]{9}$")
_LIMITED_LIABILITY_FORM = re.compile(r"^(?:ооо|общество с ограниченной ответственностью)\b\s*")
_NAME_QUOTE_PAIRS = {("«", "»"), ('"', '"'), ("“", "”"), ("„", "“"), ("„", "”"), ("‟", "”")}


@dataclass(frozen=True)
class ClientMatch:
    """Matching decision; only candidate IDs and a user-facing reason escape."""

    mode: str
    client_id: int | None = None
    reason: str | None = None
    candidate_ids: tuple[int, ...] = ()
    create_local: bool = False


def _values(value: Any) -> tuple[str, ...]:
    if value is None:
        return ()
    if isinstance(value, str):
        raw = (value,)
    elif isinstance(value, Iterable):
        raw = tuple(str(item) for item in value if item is not None)
    else:
        raw = (str(value),)
    return tuple(dict.fromkeys(item.strip() for item in raw if item.strip()))


def _one_value(value: Any) -> tuple[str | None, bool]:
    values = _values(value)
    if len(values) > 1:
        return None, True
    return (values[0] if values else None), False


def _one_tax_value(value: Any) -> tuple[str | None, bool]:
    normalized = tuple(dict.fromkeys(normalize_inn(item) for item in _values(value) if normalize_inn(item)))
    if len(normalized) > 1:
        return None, True
    return (normalized[0] if normalized else None), False


def _normalize_email(value: Any) -> tuple[str, str] | None:
    if not isinstance(value, str):
        return None
    local, separator, domain = value.strip().rpartition("@")
    if not separator or not local or len(local) > 64 or not _EMAIL_LOCAL_PART.fullmatch(local):
        return None
    try:
        ascii_domain = domain.strip().rstrip(".").encode("idna").decode("ascii").lower()
    except (UnicodeError, AttributeError):
        return None
    labels = ascii_domain.split(".")
    if (
        len(ascii_domain) > 253
        or len(labels) < 2
        or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels)
    ):
        return None
    return local.casefold(), ascii_domain


def _candidate_id(candidate: Mapping[str, Any]) -> int | None:
    value = candidate.get("client_id", candidate.get("id"))
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _candidate_emails(candidate: Mapping[str, Any]) -> set[tuple[str, str]]:
    raw: list[Any] = []
    for key in ("emails", "email"):
        value = candidate.get(key)
        if isinstance(value, str):
            raw.append(value)
        elif isinstance(value, Iterable):
            raw.extend(value)
    contacts = candidate.get("contacts", ())
    if isinstance(contacts, Iterable) and not isinstance(contacts, (str, bytes, Mapping)):
        for contact in contacts:
            if isinstance(contact, Mapping):
                raw.append(contact.get("email"))
    return {parsed for value in raw if (parsed := _normalize_email(value)) is not None}


def _unique_candidates(candidates: Iterable[Mapping[str, Any]]) -> list[tuple[int, Mapping[str, Any]]]:
    result: dict[int, Mapping[str, Any]] = {}
    for candidate in candidates:
        if isinstance(candidate, Mapping) and (client_id := _candidate_id(candidate)) is not None:
            result.setdefault(client_id, candidate)
    return sorted(result.items())


def _review() -> ClientMatch:
    return ClientMatch("review")


def _tax_id_match(
    inn: str,
    kpp: str | None,
    requisites: Mapping[str, Any],
    candidates: list[tuple[int, Mapping[str, Any]]],
) -> ClientMatch:
    matches = []
    for client_id, candidate in candidates:
        candidate_inn = normalize_inn(candidate.get("inn"))
        if candidate_inn == inn and valid_inn(candidate_inn):
            matches.append((client_id, candidate))

    inn_matches = list(matches)
    if kpp is not None and inn_matches:
        matches = [
            (client_id, candidate)
            for client_id, candidate in matches
            if normalize_inn(candidate.get("kpp")) == kpp
        ]
        if not matches:
            return _review()
    if len(matches) > 1:
        return _review()
    if matches:
        client_id, candidate = matches[0]
        candidate_name = str(candidate.get("legal_name", candidate.get("full_name", "")) or "").strip()
        incoming_name = str(requisites.get("legal_name") or "").strip()
        incoming_type = str(requisites.get("legal_type") or "").strip().casefold()
        candidate_type = str(candidate.get("legal_type") or "").strip().casefold()
        if (
            (incoming_name and candidate_name and _name_key(incoming_name) != _name_key(candidate_name))
            or (incoming_type and candidate_type and incoming_type != candidate_type)
        ):
            return _review()
        return ClientMatch("existing_tax_id", client_id=client_id)

    legal_name = str(requisites.get("legal_name") or "").strip()
    legal_type = str(requisites.get("legal_type") or "").strip().casefold()
    if not legal_name:
        return _review()
    if len(inn) == 10 and legal_type not in {"", "legal_entity"}:
        return _review()
    if len(inn) == 10 and (kpp is None or not _KPP.fullmatch(kpp)):
        return _review()
    if len(inn) == 12 and (legal_type != "individual_entrepreneur" or kpp is not None):
        return _review()
    return ClientMatch("create_local", create_local=True)


def _name_key(value: str) -> str:
    normalized = " ".join(value.casefold().replace("ё", "е").split())
    form = _LIMITED_LIABILITY_FORM.match(normalized)
    name = normalized[form.end():] if form else normalized
    if len(name) > 1 and (name[0], name[-1]) in _NAME_QUOTE_PAIRS:
        name = name[1:-1].strip()
    return f"ооо {name}" if form else name


def resolve_incoming_client(
    sender: str,
    requisites: Mapping[str, Any] | None,
    candidates: Iterable[Mapping[str, Any]],
    *, suggest_domain: bool = True,
) -> ClientMatch:
    """Resolve only among CRM-provided candidates from the active company.

    A tax identifier takes precedence over email. Without one, exact sender
    addresses are checked first, followed by full corporate domains.
    """
    requisites = requisites if isinstance(requisites, Mapping) else {}
    candidate_rows = _unique_candidates(candidates)

    raw_inn, multiple_inns = _one_tax_value(requisites.get("inn"))
    raw_kpp, multiple_kpps = _one_tax_value(requisites.get("kpp"))
    if multiple_inns or multiple_kpps:
        return _review()

    if raw_inn:
        inn = raw_inn
        if not valid_inn(inn):
            return _review()
        kpp = normalize_inn(raw_kpp) if raw_kpp else None
        if kpp is not None and not _KPP.fullmatch(kpp):
            return _review()
        legal_type = str(requisites.get("legal_type") or "").strip().casefold()
        if (len(inn) == 10 and legal_type == "individual_entrepreneur") or (
            len(inn) == 12 and legal_type == "legal_entity"
        ):
            return _review()
        if len(inn) == 12 and kpp is not None:
            return _review()
        return _tax_id_match(inn, kpp, requisites, candidate_rows)

    sender_address = _normalize_email(sender)
    if sender_address is None:
        return ClientMatch("none")
    exact = [
        client_id for client_id, candidate in candidate_rows
        if sender_address in _candidate_emails(candidate)
    ]
    if exact:
        return _email_decision(exact, "suggested_address", "Совпал адрес отправителя")

    local, domain = sender_address
    del local
    if not suggest_domain or domain in _PUBLIC_EMAIL_DOMAINS:
        return ClientMatch("none")
    matches = [
        client_id for client_id, candidate in candidate_rows
        if any(candidate_domain == domain for _, candidate_domain in _candidate_emails(candidate))
    ]
    if matches:
        return _email_decision(matches, "suggested_domain", "Совпал корпоративный домен")
    return ClientMatch("none")


def _email_decision(ids: Iterable[int], mode: str, reason: str) -> ClientMatch:
    candidate_ids = tuple(sorted(set(ids)))
    if len(candidate_ids) == 1:
        return ClientMatch(mode, client_id=candidate_ids[0], reason=reason, candidate_ids=candidate_ids)
    return ClientMatch("multiple", candidate_ids=candidate_ids)
