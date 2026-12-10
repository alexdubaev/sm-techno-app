from email.message import EmailMessage

from stock_sync_web import incoming_mail_triage as triage
from stock_sync_web.incoming_mail_extraction import extract_incoming_mail


def _letter(body="Добрый день"):
    mail = EmailMessage()
    mail["From"] = "customer@example.test"
    mail.set_content(body)
    mail.add_attachment(b"opaque", maintype="application", subtype="octet-stream", filename="photo.dat")
    return extract_incoming_mail(mail.as_bytes())


def _decision(kind, *, inn=None, unclear=()):
    return {"kind": kind, "items": [], "requisites": {"inn": inn, "kpp": None, "legal_name": None},
            "unclear_files": list(unclear)}


def test_originals_only_for_authorized_companies_and_current_mailbox(monkeypatch):
    sent = []
    monkeypatch.setenv("SM_TECHNO_INCOMING_MAIL_FILE_COMPANIES", "company-a,company-b")
    monkeypatch.setenv("SM_TECHNO_INCOMING_MAIL_DEEPSEEK_ENABLED", "1")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "synthetic")
    monkeypatch.setattr(triage, "enrich_mail_extraction", lambda original: original)
    def provider(extraction, _key, *, still_current):
        assert still_current()
        sent.append(extraction.attachments[0].content)
        return _decision("requisites", inn="7707083893")
    monkeypatch.setattr(triage, "classify_mail_files", provider)
    letter = _letter()
    assert triage.enrich_for_company(letter, "company-c", lambda: True) is letter
    assert triage.enrich_for_company(letter, "company-a", lambda: False) is letter
    for company in ("company-a", "company-b"):
        result = triage.enrich_for_company(letter, company, lambda: True)
        assert result.requisites.inn == "7707083893"
        assert result.classification == "review" and not result.allow_client_creation
    assert sent == [b"opaque", b"opaque"]


def test_ordinary_file_stays_in_mail_but_unreadable_file_is_visible():
    letter = _letter()
    assert triage._apply_decision(letter, _decision("ordinary")).classification == "ignore"
    result = triage._apply_decision(letter, _decision("ordinary", unclear=["photo.dat"]))
    assert result.classification == "review" and any("photo.dat" in reason for reason in result.checks)


def test_attachment_result_does_not_replace_conflicting_local_requisites_or_duplicate_order_lines():
    letter = _letter("Прошу поставить подшипник.\nАртикул: BX-1; Наименование: Подшипник; Количество: 3\nИНН: 7707083893")
    result = _decision("request", inn="7701234567")
    result["items"] = [{"article": "BX-1", "name": "Подшипник", "quantity": "9"}]
    verified = triage._apply_decision(letter, result)
    assert verified.requisites.inn == ("7707083893", "7701234567")
    assert not verified.allow_client_creation
    assert len(verified.items) == 1 and verified.items[0].quantity == "3"
    assert any("Количество" in check for check in verified.checks)
    ordinary = triage._apply_decision(letter, _decision("ordinary"))
    assert ordinary.classification == "review" and ordinary.items == letter.items
