"""Bounded local text extraction for mail attachments with no document execution."""

from __future__ import annotations

from dataclasses import replace
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time
from zipfile import ZipFile

from PIL import Image

from document_runtime.broker import BrokerConverter
from document_runtime.errors import ExtractionError
from stock_sync_web.assistant_extraction import DocumentSourceReader, FORMATS
from stock_sync_web.assistant_storage import UploadLimits
from stock_sync_web.incoming_mail_extraction import MAX_MESSAGE_BYTES


_LIMITS = UploadLimits(
    max_bytes=MAX_MESSAGE_BYTES,
    max_expanded_bytes=24 * 1024 * 1024,
    max_pages=12,
    max_pixels=24_000_000,
)
_LEGACY_OFFICE = frozenset({'.doc', '.rtf', '.odt'})
_RASTER_FORMATS = frozenset({'.png', '.jpg', '.jpeg', '.tif', '.tiff', '.webp', '.heic', '.heif'})
_MAX_TEXT_CHARS = 100_000
_MAX_DOCX_IMAGES = 4
_ATTACHMENT_SECONDS = 18.0
_OCR_PAGE_SECONDS = 6.0
_OCR_BINARY = '/usr/bin/tesseract'


class PartialAttachmentError(ExtractionError):
    def __init__(self, texts: tuple[str, ...]):
        super().__init__('partial_attachment', 'Часть вложения требует проверки.')
        self.texts = texts


def _remaining(deadline: float) -> float:
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise ExtractionError('extraction_timeout', 'Время распознавания вложения истекло.')
    return seconds


def _ocr_page(image: Path, workspace: Path, deadline: float) -> str:
    _remaining(deadline)
    sanitized = image.with_name(f'{image.stem}-ocr.png')
    with Image.open(image) as rendered:
        rendered.info.clear()
        rendered.save(sanitized, format='PNG')
    # The reader supplies a locally rasterized PNG. Input paths, languages and
    # options never come from the sender. The OCR process receives no app secrets.
    with TemporaryDirectory(prefix='ocr-', dir=workspace) as private:
        output = Path(private) / 'page.txt'
        try:
            with output.open('wb') as stdout:
                result = subprocess.run(
                    [_OCR_BINARY, str(sanitized), 'stdout', '-l', 'rus+eng'],
                    cwd=private,
                    env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C.UTF-8', 'TMPDIR': private, 'OMP_THREAD_LIMIT': '1'},
                    stdin=subprocess.DEVNULL,
                    stdout=stdout,
                    stderr=subprocess.DEVNULL,
                    timeout=min(_OCR_PAGE_SECONDS, _remaining(deadline)),
                    check=False,
                )
        except subprocess.TimeoutExpired:
            raise ExtractionError('extraction_timeout', 'Время распознавания страницы истекло.') from None
        except OSError:
            raise ExtractionError('ocr_unavailable', 'Распознавание изображений недоступно.') from None
        if result.returncode:
            raise ExtractionError('ocr_failed', 'Не удалось прочитать изображение.')
        if output.stat().st_size > 4 * _MAX_TEXT_CHARS:
            raise ExtractionError('text_limit', 'Во вложении слишком много текста для автоматического разбора.')
        return output.read_text(encoding='utf-8').strip()


def _docx_images(source: Path, workspace: Path, deadline: float) -> list[Path]:
    # This fallback runs only after DocumentSourceReader validates the archive.
    # Internal image members are read into new files, never extracted by archive paths.
    with ZipFile(source) as archive:
        members = [member for member in archive.infolist()
                   if member.filename.startswith('word/media/')
                   and Path(member.filename).suffix.lower() in _RASTER_FORMATS]
        if not members:
            return []
        if len(members) > _MAX_DOCX_IMAGES:
            raise ExtractionError('image_limit', 'Во вложении слишком много изображений для автоматического разбора.')
        reader = DocumentSourceReader(limits=replace(
            _LIMITS, max_pages=_LIMITS.max_pages // len(members), max_pixels=_LIMITS.max_pixels // len(members),
        ))
        rendered = []
        for index, member in enumerate(members):
            _remaining(deadline)
            image = workspace / f'embedded-{index}{Path(member.filename).suffix.lower()}'
            image.write_bytes(archive.read(member))
            _, pages = reader.read(image, workspace)
            rendered.extend(pages)
    return rendered


def read_attachment_text(filename: str, payload: bytes, *, deadline: float | None = None) -> tuple[str, ...]:
    """Return local text fragments or a sanitized failure for manual review."""
    cutoff = time.monotonic() + _ATTACHMENT_SECONDS
    if deadline is not None:
        cutoff = min(cutoff, deadline)
    _remaining(cutoff)
    suffix = Path(filename).suffix.lower()
    if suffix not in FORMATS:
        raise ExtractionError('unsupported_format', 'Формат вложения требует ручной проверки.')
    if not payload or len(payload) > _LIMITS.max_bytes:
        raise ExtractionError('input_limit', 'Вложение пустое или превышает допустимый размер.')

    converter = None
    if suffix in _LEGACY_OFFICE:
        socket_path = os.environ.get('DOCUMENT_ASSISTANT_CONVERTER_SOCKET')
        if not socket_path:
            raise ExtractionError('converter_unavailable', 'Разбор старого формата Office недоступен.')
        converter = BrokerConverter(socket_path, timeout=_remaining(cutoff))

    fragments: list[str] = []
    try:
        with TemporaryDirectory(prefix='sm-techno-mail-attachment-') as private:
            workspace = Path(private)
            source = workspace / f'attachment{suffix}'
            source.write_bytes(payload)
            reader = DocumentSourceReader(limits=_LIMITS, converter=converter)
            _remaining(cutoff)
            try:
                texts, images = reader.read(source, workspace)
            except ExtractionError as error:
                if suffix != '.docx' or error.code != 'empty_source':
                    raise
                texts, images = [], []
            observed = [text.strip() for text in texts if text.strip()]
            used_chars = sum(map(len, observed))
            if used_chars > _MAX_TEXT_CHARS:
                raise ExtractionError('text_limit', 'Во вложении слишком много текста для автоматического разбора.')
            fragments.extend(observed)
            _remaining(cutoff)
            if suffix == '.docx':
                images = _docx_images(source, workspace, cutoff)
            if images:
                read_image = False
                for image in images:
                    text = _ocr_page(image, workspace, cutoff)
                    if text:
                        used_chars += len(text)
                        if used_chars > _MAX_TEXT_CHARS:
                            raise ExtractionError('text_limit', 'Во вложении слишком много текста для автоматического разбора.')
                        fragments.append(text)
                        read_image = True
                if not read_image:
                    raise ExtractionError('empty_source', 'На изображениях не найден читаемый текст.')
            _remaining(cutoff)
    except ExtractionError:
        if fragments:
            raise PartialAttachmentError(tuple(fragments)) from None
        raise
    except Exception:
        # File readers may raise format-specific exceptions that contain private input.
        if fragments:
            raise PartialAttachmentError(tuple(fragments)) from None
        raise ExtractionError('extraction_failed', 'Не удалось безопасно разобрать вложение.') from None

    if not fragments:
        raise ExtractionError('empty_source', 'Во вложении не найден читаемый текст.')
    return tuple(fragments)
