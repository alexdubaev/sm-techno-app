from email.message import EmailMessage
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

from openpyxl import Workbook

from stock_sync_web.incoming_mail_extraction import extract_incoming_mail


def message_bytes(body, *, subject="Запрос запчастей", sender="zakupki@example.test", html=None):
    message = EmailMessage()
    message["From"] = sender
    message["To"] = "parts@example.test"
    message["Subject"] = subject
    message["Message-ID"] = "<mail-1@example.test>"
    message["In-Reply-To"] = "<prior@example.test>"
    message.set_content(body)
    if html is not None:
        message.add_alternative(html, subtype="html")
    return message.as_bytes()


def test_extracts_parts_request_fields_and_preserves_thread_identifiers():
    raw = message_bytes(
        "Просим поставить:\nАртикул: AB-10, Наименование: Ремень привода, Количество: 2\n"
        "ИНН: 500100732259\nКПП: 500101001\nООО Север"
    )

    result = extract_incoming_mail(raw)

    assert result.classification == "request"
    assert result.message_id == "<mail-1@example.test>"
    assert result.in_reply_to == "<prior@example.test>"
    assert result.items[0].article == "AB-10"
    assert result.items[0].name == "Ремень привода"
    assert result.items[0].quantity == "2"
    assert result.requisites.inn == "500100732259"
    assert result.requisites.kpp == "500101001"


def test_html_scripts_and_remote_images_are_not_in_extracted_body():
    raw = message_bytes("", html='<p>Пришлите фильтр 3 шт.</p><script>ИНН: 123</script><img src="https://tracker.test/pixel">')

    result = extract_incoming_mail(raw)

    assert result.classification == "review"
    assert "Пришлите фильтр 3 шт." in result.body
    assert "123" not in result.body
    assert "tracker.test" not in result.body


def test_excel_attachment_provides_request_rows_without_formula_evaluation():
    book = Workbook()
    sheet = book.active
    sheet.append(["Артикул", "Наименование", "Количество"])
    sheet.append(["00125", "Подшипник", 4])
    sheet.append(["=1+1", "Текст с формулой", "=2+2"])
    workbook = BytesIO()
    book.save(workbook)
    raw = message_bytes("Нужны эти запчасти, пожалуйста.")
    message = EmailMessage()
    message["From"] = "zakupki@example.test"
    message["Subject"] = "Запрос запчастей"
    message.set_content("Нужны эти запчасти, пожалуйста.")
    message.add_attachment(workbook.getvalue(), maintype="application", subtype="vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename="items.xlsx")

    result = extract_incoming_mail(message.as_bytes())

    assert result.classification == "review"
    assert result.items[0].article == "00125"
    assert result.items[0].quantity == "4"
    assert len(result.attachments) == 1
    assert "формул" in " ".join(result.checks).casefold()


def test_ordinary_reply_invoice_newsletter_and_quoted_request_are_not_new_requests():
    cases = [
        message_bytes("Спасибо, всё получили.", subject="Re: запрос запчастей"),
        message_bytes("Счёт на оплату запасных частей", subject="Счёт № 12"),
        message_bytes("Узнайте наши новости!", subject="Новости компании"),
        message_bytes("Добрый день\n> Просим поставить запасные части\nАртикул: A-1, Количество: 2"),
    ]

    assert [extract_incoming_mail(raw).classification for raw in cases] == ["ignore"] * len(cases)


def test_ambiguous_request_requires_review_and_unknown_values_stay_empty():
    raw = message_bytes("Здравствуйте, можете помочь с деталью для станка?")

    result = extract_incoming_mail(raw)

    assert result.classification == "review"
    assert result.items == ()
    assert result.requisites.inn is None


def test_malformed_mime_returns_review_instead_of_raising():
    result = extract_incoming_mail(b"From: \xff\nContent-Type: multipart/garbage\n\n\xff")

    assert result.classification == "review"
    assert result.checks


def test_sender_is_single_mailbox_address_and_multiple_senders_require_review():
    raw = message_bytes("Просим поставить запасные части:\nАртикул: BX-1, Наименование: Втулка, Количество: 3",
                        sender="Снабжение <buyer@example.test>")
    result = extract_incoming_mail(raw)
    assert result.sender == "buyer@example.test"

    multiple = message_bytes("Просим поставить запасные части:\nАртикул: BX-1, Наименование: Втулка, Количество: 3",
                             sender="Buyer <buyer@example.test>, Other <other@example.test>")
    ambiguous = extract_incoming_mail(multiple)
    assert ambiguous.sender is None
    assert ambiguous.classification == "review"


def test_conflicting_and_malformed_tax_ids_are_retained_and_require_review():
    raw = message_bytes(
        "Просим поставить запасные части:\nАртикул: BX-1, Наименование: Втулка, Количество: 3\n"
        "ИНН: 500100732259\nКПП: ???\nНаименование организации: ООО Север"
    )
    message = EmailMessage()
    message["From"] = "buyer@example.test"
    message["Subject"] = "Запрос запчастей"
    message.set_content(
        "Просим поставить запасные части:\nАртикул: BX-1, Наименование: Втулка, Количество: 3\n"
        "ИНН: 500100732259\nНаименование организации: ООО Север"
    )
    message.add_attachment(
        "ИНН: 500100732250\nКПП: ???\nНаименование организации: ООО Юг".encode(),
        maintype="text", subtype="plain", filename="details.txt",
    )

    result = extract_incoming_mail(message.as_bytes())

    assert result.requisites.inn == ("500100732259", "500100732250")
    assert result.requisites.kpp == "???"
    assert result.requisites.legal_name is None
    assert result.classification == "review"


def test_multipart_alternative_prefers_plain_text_and_preserves_quoted_source():
    message = EmailMessage()
    message["From"] = "Buyer <buyer@example.test>"
    message["Subject"] = "Re: Запрос запчастей"
    message.set_content("Подтверждаю предыдущий запрос.\n\n> Просим поставить запасные части.")
    message.add_alternative("<p>Запрос запчастей</p><p>Повторная HTML версия</p>", subtype="html")

    result = extract_incoming_mail(message.as_bytes())

    assert result.body.count("Подтверждаю предыдущий запрос.") == 1
    assert "Повторная HTML версия" not in result.body
    assert "> Просим поставить запасные части." in result.body
    assert result.classification == "ignore"


def test_equivalent_requisites_across_body_and_attachment_are_deduplicated():
    message = EmailMessage()
    message["From"] = "buyer@example.test"
    message["Subject"] = "Запрос запчастей"
    message.set_content(
        "Просим поставить запасные части:\nАртикул: BX-1, Наименование: Втулка, Количество: 3\nИНН: 500100732259"
    )
    message.add_attachment("ИНН: 500 100 732 259".encode(), maintype="text", subtype="plain", filename="details.txt")

    result = extract_incoming_mail(message.as_bytes())

    assert result.requisites.inn == "500100732259"


def test_malformed_labeled_inn_is_retained_and_requires_review():
    result = extract_incoming_mail(message_bytes(
        "Просим поставить запасные части:\nАртикул: BX-1, Наименование: Втулка, Количество: 3\nИНН: unknown"
    ))

    assert result.requisites.inn == "unknown"
    assert result.classification == "review"


def test_attached_rfc822_message_is_opaque_and_does_not_add_its_body():
    nested = message_bytes(
        "Просим поставить запасные части:\nАртикул: NESTED, Наименование: Секретная деталь, Количество: 9"
    )
    message = EmailMessage()
    message["From"] = "buyer@example.test"
    message["Subject"] = "Обычное письмо"
    message.set_content("Добрый день.")
    message.add_attachment(nested, maintype="message", subtype="rfc822", filename="forwarded.eml")

    result = extract_incoming_mail(message.as_bytes())

    assert not result.items
    assert "Секретная деталь" not in result.body
    assert result.attachments[0].media_type == "message/rfc822"


def test_multiline_structured_item_fields_are_kept_together():
    raw = message_bytes(
        "Просим поставить запасные части:\n"
        "Артикул: BX-1\nНаименование: Втулка\nКоличество: 3"
    )

    result = extract_incoming_mail(raw)

    assert result.classification == "request"
    assert [(item.article, item.name, item.quantity) for item in result.items] == [("BX-1", "Втулка", "3")]


def test_corrupt_xlsx_is_retained_and_marked_for_review():
    message = EmailMessage()
    message["From"] = "parts@example.test"
    message["Subject"] = "Запрос запчастей"
    message.set_content("Просим поставить эти запчасти.")
    message.add_attachment(b"not a zip", maintype="application", subtype="octet-stream", filename="items.xlsx")

    result = extract_incoming_mail(message.as_bytes())

    assert result.classification == "review"
    assert result.attachments[0].content == b"not a zip"
    assert result.attachments[0].parse_status == "unsupported"
    assert result.checks


def test_xlsx_with_xml_doctype_is_not_loaded():
    workbook = BytesIO()
    book = Workbook()
    book.active.append(["Артикул", "Наименование", "Количество"])
    book.save(workbook)
    source = ZipFile(BytesIO(workbook.getvalue()))
    unsafe = BytesIO()
    with source, ZipFile(unsafe, "w", ZIP_DEFLATED) as result:
        for entry in source.infolist():
            data = source.read(entry.filename)
            if entry.filename == "xl/worksheets/sheet1.xml":
                data = b'<!DOCTYPE worksheet [<!ENTITY x "unsafe">]>' + data
            result.writestr(entry.filename, data)

    message = EmailMessage()
    message["From"] = "parts@example.test"
    message["Subject"] = "Запрос запчастей"
    message.set_content("Просим поставить эти запчасти.")
    message.add_attachment(unsafe.getvalue(), maintype="application", subtype="vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename="items.xlsx")

    extracted = extract_incoming_mail(message.as_bytes())

    assert extracted.attachments[0].parse_status == "unsupported"
    assert any("безопасно" in check for check in extracted.checks)
