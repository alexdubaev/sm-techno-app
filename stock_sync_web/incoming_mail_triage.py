"""Apply the mailbox owner's company-scoped document processing policy."""

import os
from dataclasses import replace

from stock_sync_web.incoming_mail_deepseek import enrich_mail_extraction
from stock_sync_web.incoming_mail_extraction import MailItem, MailRequisites
from stock_sync_web.incoming_mail_provider import classify_mail_files


_LOCAL_UNCERTAINTY = {
    "Не удалось определить назначение вложения. Проверьте его в исходном письме.",
    "Нужно проверить, относится ли письмо к запросу на запчасти.",
}


def _merge_positions(local, proposed, source):
    items = list(local)
    remaining = set(range(len(local)))
    conflict = False
    for row in proposed:
        candidate = MailItem(row["article"], row["name"], row["quantity"], source)
        if not (candidate.article or candidate.name):
            continue
        # Consume each occurrence once; repeated lines can be deliberate.
        matches = [i for i in sorted(remaining) if (
            candidate.article and local[i].article and candidate.article.casefold() == local[i].article.casefold()
            or candidate.name and local[i].name and candidate.name.casefold() == local[i].name.casefold()
            and not (candidate.article and local[i].article)
        )]
        if not matches:
            items.append(candidate)
            continue
        idx = next((i for i in matches if local[i].quantity == candidate.quantity), matches[0])
        remaining.remove(idx)
        item = local[idx]
        conflict |= bool(item.quantity and candidate.quantity and item.quantity != candidate.quantity)
        items[idx] = replace(item, article=item.article or candidate.article, name=item.name or candidate.name,
                             quantity=item.quantity or candidate.quantity)
    return tuple(items), conflict


def _apply_decision(extraction, decision):
    unclear = set(decision["unclear_files"])
    kind = decision["kind"]
    if extraction.auto_intake and kind == "request":
        extraction = replace(extraction, confirmed_request=True)
    checks = [line for line in extraction.checks if line not in _LOCAL_UNCERTAINTY]
    for attachment in extraction.attachments:
        if attachment.filename not in unclear:
            marker = f"Не удалось безопасно разобрать вложение {attachment.filename}."
            checks = [line for line in checks if line != marker]
    checks.extend(f"Не удалось распознать «{name}». Проверьте оригинал письма." for name in sorted(unclear))
    attachments = tuple(replace(a, parse_status="parsed") if a.filename not in unclear and kind != "unclear"
                        else a for a in extraction.attachments)
    if decision.get("invalid_fields"):
        checks.append("Часть полей DeepSeek не удалось проверить. Сверьте позиции и реквизиты с оригиналом.")
    if kind == "ordinary" and not unclear and not decision.get("invalid_fields"):
        local_evidence = extraction.items or extraction.requisites.inn or extraction.requisites.kpp
        if extraction.classification == "ignore" or (extraction.classification != "request" and not local_evidence):
            return replace(extraction, classification="ignore", attachments=attachments)
        checks.append("Разбор письма и вложений дал разные результаты. Проверьте запрос.")
    if kind == "unclear":
        checks.append("Не удалось определить назначение письма. Проверьте оригинал.")
    requisites = extraction.requisites
    observed = decision["requisites"]
    fields = {}
    confirmed = True
    for key in ("inn", "kpp", "legal_name"):
        local = getattr(requisites, key)
        suggested = observed[key]
        fields[key] = local or suggested
        if suggested and (not isinstance(local, str) or local.strip().casefold() != suggested.strip().casefold()):
            confirmed = False
            if local and key in ("inn", "kpp"):
                previous = (local,) if isinstance(local, str) else local
                fields[key] = tuple(dict.fromkeys((*previous, suggested)))
    if not confirmed:
        checks.append("Сверьте реквизиты, прочитанные DeepSeek, с оригиналом.")
    if kind == "requisites":
        checks.append("Во вложении реквизиты. Сверьте данные клиента.")
    source = "attachment:" + (extraction.attachments[0].filename if len(extraction.attachments) == 1 else "вложения письма")
    items, conflict = _merge_positions(extraction.items, decision["items"], source)
    if conflict:
        checks.append("Количество в распознанных позициях расходится. Сверьте его с оригиналом.")
    if kind == "request" and not items:
        checks.append("Не удалось выделить позиции заявки. Проверьте вложения.")
    elif any(not (item.article and item.name and item.quantity) for item in items):
        checks.append("В одной или нескольких позициях не распознаны все поля.")
    return replace(extraction, classification="review" if checks or kind != "request" else "request",
                   checks=tuple(dict.fromkeys(checks)), items=items, attachments=attachments, requisites=MailRequisites(**fields),
                   allow_client_creation=extraction.allow_client_creation and confirmed)


def enrich_for_company(extraction, company_id, still_current):
    authorized = {value.strip() for value in os.getenv("SM_TECHNO_INCOMING_MAIL_FILE_COMPANIES", "").split(",") if value.strip()}
    if company_id not in authorized or not extraction.attachments:
        return enrich_mail_extraction(extraction) if still_current() else extraction
    enabled = os.getenv("SM_TECHNO_INCOMING_MAIL_DEEPSEEK_ENABLED", "").strip().lower() in {"1", "true", "on", "yes"}
    key = os.getenv("DEEPSEEK_API_KEY", "").strip()
    if not still_current():
        return extraction
    decision = classify_mail_files(extraction, key, still_current=still_current) if enabled and key else None
    if decision is None:
        reason = "DeepSeek не завершил разбор вложений. Проверьте результат CRM и оригинал письма."
        return replace(extraction, classification="review", checks=(*extraction.checks, reason))
    return _apply_decision(extraction, decision)
