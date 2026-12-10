from email import policy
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
    sheet.append([125, "Подшипник", 4])
    sheet["A2"].number_format = "00000"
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


def test_export_without_sheet_dimensions_or_extension_is_classified_by_content():
    for rows in (
        [["Артикул", "Наименование", "Количество"], ["AB-123", "Муфта", 4]],
        [["ИНН", "7707083893"], ["КПП", "773601001"]],
    ):
        book = Workbook(write_only=True)
        sheet = book.create_sheet()
        for row in rows:
            sheet.append(row)
        data = BytesIO()
        book.save(data)
        message = EmailMessage()
        message["From"] = "customer@example.test"
        message.set_content("Добрый день")
        message.add_attachment(data.getvalue(), maintype="application", subtype="octet-stream", filename="export")
        result = extract_incoming_mail(message.as_bytes())
        assert result.attachments[0].parse_status == "parsed"
        assert result.classification in {"request", "review"}
        if rows[0][0] == "ИНН":
            assert result.requisites.inn == "7707083893" and not result.items
        else:
            assert [(item.article, item.quantity) for item in result.items] == [("AB-123", "4")]


def test_ambiguous_request_requires_review_and_unknown_values_stay_empty():
    raw = message_bytes("Здравствуйте, можете помочь с деталью для станка?")

    result = extract_incoming_mail(raw)

    assert result.classification == "review"
    assert result.items == ()
    assert result.requisites.inn is None


def test_unknown_filename_with_text_is_read_and_unclear_contents_are_reported():
    msg = EmailMessage()
    msg["From"] = "customer@example.test"
    msg.set_content("Добрый день")
    msg.add_attachment(b"zzz qqq ???", maintype="application", subtype="octet-stream", filename="export.data")
    result = extract_incoming_mail(msg.as_bytes())
    assert result.attachments[0].parse_status == "parsed"
    assert result.classification == "review"
    assert any("назначение вложения" in check for check in result.checks)


def test_malformed_mime_returns_review_instead_of_raising():
    result = extract_incoming_mail(b"From: \xff\nContent-Type: multipart/garbage\n\n\xff")

    assert result.classification == "review"
    assert result.checks


def test_streaming_mime_preserves_binary_attachment_and_reports_excessive_structure(monkeypatch):
    from stock_sync_web import incoming_mail_extraction as mail

    original = b"\x00\r\n\xff\r\n"
    msg = EmailMessage(policy=policy.SMTP)
    msg["Subject"] = "Example"
    msg.set_content("Test")
    msg.add_attachment(original, maintype="application", subtype="octet-stream", filename="stream.bin", cte="binary")
    raw = msg.as_bytes()
    assert extract_incoming_mail(raw).attachments[0].content == original
    monkeypatch.setattr(mail, "_MIME_OBJECT_BUDGET", 2)
    review = extract_incoming_mail(raw)
    assert review.classification == "review" and review.subject == "Example"
    assert "Проверьте оригинал" in review.checks[0]


def test_unnamed_inline_and_singlepart_binary_content_reaches_review():
    msg = EmailMessage()
    msg.set_content("Добрый день")
    msg.add_attachment(b"%PDF-1.7 synthetic", maintype="application", subtype="pdf", disposition="inline")
    inline = extract_incoming_mail(msg.as_bytes())
    assert inline.attachments[0].content == b"%PDF-1.7 synthetic"
    assert inline.attachments[0].filename == "attachment.pdf"
    raw = b"Content-Type: application/octet-stream\r\n\r\n\x01\x02"
    single = extract_incoming_mail(raw)
    assert single.attachments[0].content == b"\x01\x02"
    assert single.classification == "review"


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


def test_smtp_line_endings_do_not_hide_a_new_request():
    message = EmailMessage(policy=policy.SMTP)
    message["From"] = "buyer@example.test"
    message["Subject"] = "Запрос"
    message.set_content("Здравствуйте.\nПодшипники для станка.\nРеквизиты во вложении.")
    message.add_attachment(b"unreadable", maintype="application", subtype="octet-stream", filename="details.docx")

    result = extract_incoming_mail(message.as_bytes())

    assert result.classification == "review"
    assert result.evidence == (("body", "Здравствуйте.\nПодшипники для станка.\nРеквизиты во вложении."),)
    assert result.model_eligible


def test_free_form_availability_request_and_quantities_without_field_labels():
    result = extract_incoming_mail(message_bytes(
        "Подскажите, есть ли подшипник SKF 6205-2RS, 4 штуки?", subject="Проверка наличия"
    ))

    assert result.classification == "request"
    assert [(item.article, item.name, item.quantity) for item in result.items] == [("6205-2RS", "подшипник SKF", "4")]


def test_dash_before_quantity_does_not_turn_a_dimension_into_an_article():
    result = extract_incoming_mail(message_bytes("Подшипник диаметром 25 — 2 шт.", subject="Запрос"))

    assert [(item.article, item.name, item.quantity) for item in result.items] == [(None, "Подшипник диаметром 25", "2")]


def test_ambiguous_free_form_request_survives_without_inventing_a_quantity():
    result = extract_incoming_mail(message_bytes(
        "Что по наличию муфты для станка?", subject="Добрый день"
    ))

    assert result.classification == "review"
    assert all(item.quantity is None for item in result.items)
    assert result.model_eligible


def test_word_attachment_requisites_are_read_and_kept_out_of_the_email_body():
    from docx import Document

    document = Document()
    document.add_paragraph('ООО «Механика»')
    document.add_paragraph('ИНН/КПП 5001007322 / 500101001')
    data = BytesIO()
    document.save(data)
    message = EmailMessage(policy=policy.SMTP)
    message['From'] = 'buyer@example.test'
    message['Subject'] = 'Наличие запчастей'
    message.set_content('Сколько стоит подшипник SKF 6205-2RS, 4 штуки?')
    message.add_attachment(data.getvalue(), maintype='application', subtype='octet-stream', filename='company.docx')

    result = extract_incoming_mail(message.as_bytes())

    assert result.attachments[0].parse_status == 'parsed'
    assert result.requisites.inn == '5001007322'
    assert result.requisites.kpp == '500101001'
    assert result.requisites.legal_name == 'ООО «Механика»'
    assert '5001007322' not in result.body


def test_bulk_mail_and_quote_only_replies_do_not_reach_the_model():
    newsletter = EmailMessage()
    newsletter['From'] = 'news@example.test'
    newsletter['Subject'] = 'Запрос запчастей'
    newsletter['List-ID'] = '<sale.news.example.test>'
    newsletter.set_content('Сколько стоит подшипник SKF 6205-2RS, 4 штуки?')
    quote_only = message_bytes('Спасибо.\n> Нужен заказ запчастей\n> Подшипник 6205-2RS, 4 штуки.', subject='Re: Запрос')

    for raw in (newsletter.as_bytes(), quote_only):
        result = extract_incoming_mail(raw)
        assert result.classification == 'ignore'
        assert not result.model_eligible


def test_current_free_form_order_still_counts_when_the_message_has_quoted_history():
    result = extract_incoming_mail(message_bytes(
        'Можете отгрузить подшипник ABC-72, 4 шт.?\n> Подшипник OLD-80, 99 шт.',
        subject='Re: Расчёт цены',
    ))

    assert result.classification == 'request'
    assert [(item.article, item.quantity) for item in result.items] == [('ABC-72', '4')]
    assert 'OLD-80' in result.body
    assert all('OLD-80' not in text for _, text in result.evidence)
