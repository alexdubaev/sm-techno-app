from email.message import EmailMessage
from io import BytesIO
from pathlib import Path
import subprocess
import time
from zipfile import ZipFile

from docx import Document
from openpyxl import Workbook
from PIL import Image, ImageDraw, ImageFont
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
import pytest

from document_runtime.errors import ExtractionError
from stock_sync_web import incoming_mail_documents
from stock_sync_web.incoming_mail_documents import PartialAttachmentError, read_attachment_text
from stock_sync_web.incoming_mail_extraction import extract_incoming_mail


def _saved(document):
    output = BytesIO()
    document.save(output)
    return output.getvalue()


def test_office_text_preserves_word_rows_and_excel_articles():
    document = Document()
    document.add_paragraph('ИНН: 7701234567')
    row = document.add_table(rows=1, cols=3).rows[0]
    for cell, value in zip(row.cells, ['00321', 'Подшипник', '2']):
        cell.text = value

    workbook = Workbook()
    sheet = workbook.active
    sheet.append([321, 'Подшипник', 2])
    sheet['A1'].number_format = '00000'

    assert read_attachment_text('Заявка.docx', _saved(document)) == ('ИНН: 7701234567\n00321\tПодшипник\t2',)
    assert '00321\tПодшипник\t2' in read_attachment_text('Заявка.xlsx', _saved(workbook))[0]


def test_legacy_excel_retains_literal_article():
    source = Path(__file__).parents[1] / 'document_assistant' / 'fixtures' / 'synthetic.xls'
    assert '00123\t2' in read_attachment_text(source.name, source.read_bytes())[0]


def _native_pdf(attachment_size=0):
    document = PdfWriter()
    page = document.add_blank_page(350, 200)
    font = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'),
                             NameObject('/BaseFont'): NameObject('/Helvetica')})
    page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): font})})
    stream = DecodedStreamObject()
    stream.set_data(b'BT /F1 14 Tf 10 80 Td (Company tax registration 7701234567) Tj ET')
    page[NameObject('/Contents')] = stream
    if attachment_size:
        document.add_attachment("catalog.dat", b"X" * attachment_size)
    output = BytesIO()
    document.write(output)
    return output.getvalue()


def test_native_pdf_extracts_text_without_ocr():
    assert 'Company tax registration 7701234567' in read_attachment_text('company.pdf', _native_pdf())[0]


def test_large_pdf_and_following_attachments_remain_available_to_classification():
    pdf = _native_pdf(attachment_size=15 * 1024 * 1024)
    msg = EmailMessage()
    msg["From"] = "buyer@example.test"
    msg.set_content("Прошу проверить позиции.")
    msg.add_attachment(pdf, maintype="application", subtype="pdf", filename="catalog.pdf")
    msg.add_attachment(b"\x00\x01", maintype="application", subtype="octet-stream", filename="unknown.data")
    for number in range(10):
        msg.add_attachment("ИНН: 7701234567", filename=f"company-{number}.txt")

    extracted = extract_incoming_mail(msg.as_bytes())

    assert len(extracted.attachments) == 12
    assert extracted.attachments[0].content == pdf and extracted.attachments[0].parse_status == "parsed"
    assert extracted.attachments[1].parse_status == "unsupported"
    assert extracted.attachments[-1].filename == "company-9.txt"
    assert extracted.requisites.inn == "7701234567"


def test_corrupt_file_and_expired_budget_fail_explicitly():
    with pytest.raises(ExtractionError) as error:
        read_attachment_text('details.docx', b'not a document')
    assert error.value.code == 'extraction_failed'
    with pytest.raises(ExtractionError) as error:
        read_attachment_text('details.txt', b'Company registration', deadline=time.monotonic() - 1)
    assert error.value.code == 'extraction_timeout'


def test_word_attachment_with_embedded_macro_is_rejected():
    document = Document()
    document.add_paragraph('Читаемый текст внутри документа')
    content = BytesIO(_saved(document))
    with ZipFile(content, 'a') as archive:
        archive.writestr('word/vbaProject.bin', b'synthetic placeholder')
    with pytest.raises(ExtractionError) as error:
        read_attachment_text('requisites.docx', content.getvalue())
    assert error.value.code == 'extraction_failed'


def test_missing_broker_disables_legacy_word_converter(monkeypatch):
    monkeypatch.delenv('DOCUMENT_ASSISTANT_CONVERTER_SOCKET', raising=False)
    source = Path(__file__).parents[1] / 'document_assistant' / 'fixtures' / 'synthetic.doc'
    with pytest.raises(ExtractionError) as error:
        read_attachment_text(source.name, source.read_bytes())
    assert error.value.code == 'converter_unavailable'


def test_missing_ocr_preserves_word_text_in_partial_result(monkeypatch):
    document = Document()
    document.add_paragraph('Готовые позиции')
    scan = BytesIO()
    Image.new('RGB', (100, 100), 'white').save(scan, format='PNG')
    scan.seek(0)
    document.add_picture(scan)

    def unavailable(*_):
        raise ExtractionError('ocr_unavailable')

    monkeypatch.setattr(incoming_mail_documents, '_ocr_page', unavailable)
    with pytest.raises(PartialAttachmentError) as error:
        read_attachment_text('requisites.docx', _saved(document))
    assert error.value.texts == ('Готовые позиции',)


_FONT = Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')


def _has_ocr_runtime():
    if not Path('/usr/bin/tesseract').is_file() or not _FONT.is_file():
        return False
    languages = subprocess.run(
        ['/usr/bin/tesseract', '--list-langs'], env={'LC_ALL': 'C'}, capture_output=True, timeout=5,
    )
    return languages.returncode == 0 and {b'rus', b'eng'} <= set(languages.stdout.splitlines())


@pytest.mark.skipif(not _has_ocr_runtime(), reason='Requires Linux Tesseract with Russian/English models and the test font')
@pytest.mark.parametrize('suffix', ['.png', '.jpeg', '.pdf', '.docx'])
def test_local_ocr_reads_tax_requisites_from_image_or_scan(suffix):
    image = Image.new('RGB', (1250, 360), 'white')
    font = ImageFont.truetype(str(_FONT), size=60)
    draw = ImageDraw.Draw(image)
    draw.text((40, 35), 'ИНН: 7701234567', font=font, fill='black')
    draw.text((40, 140), 'КПП: 770101001', font=font, fill='black')
    draw.text((40, 245), 'Bearing BRG-201', font=font, fill='black')
    output = BytesIO()
    image.save(output, format={'.png': 'PNG', '.jpeg': 'JPEG', '.pdf': 'PDF', '.docx': 'PNG'}[suffix])
    if suffix == '.docx':
        document = Document()
        document.add_heading('Реквизиты', level=1)
        output.seek(0)
        document.add_picture(output)
        payload = _saved(document)
    else:
        payload = output.getvalue()

    if suffix == '.png':
        message = EmailMessage()
        message['From'] = 'buyer@example.test'
        message['To'] = 'pilot@example.test'
        message['Subject'] = 'По наличию'
        message.set_content('Добрый день! Есть ли подшипник BRG-201? Нам бы три штуки. Реквизиты приложены.')
        message.add_attachment(payload, maintype='image', subtype='png', filename='requisites.png')
        extraction = extract_incoming_mail(message.as_bytes())
        assert extraction.classification in {'request', 'review'}
        assert extraction.attachments[0].parse_status == 'parsed'
        assert extraction.requisites.inn == '7701234567' and extraction.requisites.kpp == '770101001'
        return

    text = '\n'.join(read_attachment_text('requisites' + suffix, payload))
    assert 'ИНН' in text and '7701234567' in text and '770101001' in text
