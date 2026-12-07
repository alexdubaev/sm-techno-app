"""Optional DeepSeek classification of redacted incoming-mail evidence."""

import http.client
import json
import os
import re
import socket
import ssl
import threading
import time
from collections.abc import Callable
from dataclasses import replace

from stock_sync_web.incoming_mail_extraction import MailExtraction


_LOCAL_CLASSIFICATION_REVIEW = "Нужно проверить, относится ли письмо к запросу на запчасти."
_MAX_EVIDENCE_LINES = 20
_MAX_RESPONSE_BYTES = 16 * 1024
_TIMEOUT_SECONDS = 8.0
_PART_CATEGORIES = {
    "bearing": re.compile(r"\b(?:подшипник\w*|bearing[s]?)\b", re.IGNORECASE),
    "belt": re.compile(r"\b(?:ремен[ьи]\w*|рем[её]нь|belt[s]?)\b", re.IGNORECASE),
    "filter": re.compile(r"\b(?:фильтр\w*|filter[s]?)\b", re.IGNORECASE),
    "gasket": re.compile(r"\b(?:прокладк\w*|gasket[s]?)\b", re.IGNORECASE),
    "gear": re.compile(r"\b(?:шестер[её]н\w*|gear[s]?)\b", re.IGNORECASE),
    "seal": re.compile(r"\b(?:сальник\w*|манжет\w*|oil seal[s]?)\b", re.IGNORECASE),
    "spare_part": re.compile(r"\b(?:запчаст\w*|запасн\w* част\w*|spare part[s]?)\b", re.IGNORECASE),
    "valve": re.compile(r"\b(?:клапан\w*|valve[s]?)\b", re.IGNORECASE),
}
_PROMPT = (
    "Assess only the provided coarse line counts and vocabulary categories. "
    "Decide whether they are consistent with a spare parts request. "
    "Do not infer missing data. For unclear evidence use uncertain. "
    "Return a JSON object with one field, for example "
    '{"classification":"parts_request"}. '
    "Other permitted classifications are not_parts_request and uncertain."
)


def _connection(timeout: float) -> http.client.HTTPSConnection:
    return http.client.HTTPSConnection(
        "api.deepseek.com", timeout=timeout, context=ssl.create_default_context()
    )


def _part_evidence(extraction: MailExtraction) -> dict[str, int | list[str]] | None:
    items = extraction.items[:_MAX_EVIDENCE_LINES]
    categories = [
        category
        for category, pattern in _PART_CATEGORIES.items()
        if any(pattern.search((item.name or "")[:160]) for item in items)
    ]
    if not categories:
        return None
    return {
        "part_categories": categories,
        "line_count": len(items),
        "lines_with_article": sum(bool(item.article) for item in items),
        "lines_with_quantity": sum(bool(item.quantity) for item in items),
    }


def _unique_json_fields(pairs):
    fields = {}
    for key, value in pairs:
        if key in fields:
            raise ValueError("Duplicate JSON field")
        fields[key] = value
    return fields


def _is_parts_request(raw: bytes) -> bool:
    if len(raw) > _MAX_RESPONSE_BYTES:
        return False
    envelope = json.loads(raw, object_pairs_hook=_unique_json_fields)
    choices = envelope.get("choices") if isinstance(envelope, dict) else None
    if not isinstance(choices, list) or len(choices) != 1 or not isinstance(choices[0], dict):
        return False
    choice = choices[0]
    message = choice.get("message")
    if choice.get("finish_reason") != "stop" or not isinstance(message, dict):
        return False
    if (
        message.get("role") != "assistant"
        or message.get("tool_calls") is not None
        or message.get("function_call") is not None
        or message.get("refusal")
        or not isinstance(message.get("content"), str)
    ):
        return False
    decision = json.loads(message["content"], object_pairs_hook=_unique_json_fields)
    return decision == {"classification": "parts_request"}


def _classify(evidence, key, connection_factory) -> bool:
    payload = {
        "model": "deepseek-flash",
        "messages": [
            {"role": "system", "content": _PROMPT},
            {"role": "user", "content": json.dumps(evidence)},
        ],
        "response_format": {"type": "json_object"},
        "thinking": {"type": "disabled"},
        "max_tokens": 64,
        "stream": False,
    }
    headers = {
        "Authorization": "Bearer " + key,
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    connection = connection_factory(_TIMEOUT_SECONDS)
    timer = None
    try:
        connection.connect()
        remaining = deadline - time.monotonic()
        if remaining <= 0 or connection.sock is None:
            return False
        transport = connection.sock

        def abort_request():
            try:
                transport.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

        timer = threading.Timer(remaining, abort_request)
        timer.daemon = True
        timer.start()
        connection.request(
            "POST", "/chat/completions", body=json.dumps(payload).encode("utf-8"), headers=headers
        )
        response = connection.getresponse()
        return (
            response.status == 200
            and _is_parts_request(response.read(_MAX_RESPONSE_BYTES + 1))
            and time.monotonic() < deadline
        )
    finally:
        if timer is not None:
            timer.cancel()
            timer.join()
        connection.close()


def enrich_mail_extraction(
    extraction: MailExtraction,
    *,
    connection_factory: Callable[[float], http.client.HTTPSConnection] | None = None,
) -> MailExtraction:
    """Resolve classification uncertainty without sending mail text or altering fields."""
    enabled = os.getenv("SM_TECHNO_INCOMING_MAIL_DEEPSEEK_ENABLED", "").strip().casefold()
    if enabled not in {"1", "true", "yes", "on"}:
        return extraction
    if (
        extraction.classification != "review"
        or extraction.checks != (_LOCAL_CLASSIFICATION_REVIEW,)
        or not extraction.sender
        or not extraction.items
        or any(not (item.article and item.name and item.quantity) for item in extraction.items)
    ):
        return extraction
    key = (os.getenv("DEEPSEEK_API_KEY") or "").strip()
    if not (key and len(key) <= 4096 and key.isascii() and all(32 < ord(char) < 127 for char in key)):
        return extraction
    evidence = _part_evidence(extraction)
    if not evidence:
        return extraction
    try:
        confirmed = _classify(evidence, key, connection_factory or _connection)
    except (OSError, http.client.HTTPException, UnicodeError, ValueError, RecursionError):
        return extraction
    return replace(extraction, classification="request", checks=()) if confirmed else extraction
