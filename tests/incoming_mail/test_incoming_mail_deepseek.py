import json
from dataclasses import replace

import pytest

from stock_sync_web.incoming_mail_deepseek import enrich_mail_extraction
from stock_sync_web.incoming_mail_extraction import (
    MailAttachment,
    MailExtraction,
    MailItem,
    MailRequisites,
)


_CLASSIFICATION_REVIEW = "Нужно проверить, относится ли письмо к запросу на запчасти."


@pytest.fixture
def extraction():
    return MailExtraction(
        classification="review",
        sender="reviewer@example.test",
        subject="Внутренняя переписка проекта Фиалка",
        message_id="<private-message@example.test>",
        in_reply_to=None,
        references=("<private-thread@example.test>",),
        body="Части заказа. Номер телефона: 8005550101. PRIVATE_TEST_PAYLOAD.",
        items=(MailItem("PRIVATE_ARTICLE", "Подшипник проекта Фиалка", "123456789", "private-source"),),
        requisites=MailRequisites("1234567890", "012345678", "Частная компания"),
        attachments=(MailAttachment("private-file.xlsx", b"private-file-content", "application/octet-stream", "parsed"),),
        checks=(_CLASSIFICATION_REVIEW,),
    )


@pytest.fixture
def enabled(monkeypatch):
    monkeypatch.setenv("SM_TECHNO_INCOMING_MAIL_DEEPSEEK_ENABLED", "1")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "fixture-value-only")


def _reply(classification):
    return {
        "choices": [{
            "finish_reason": "stop",
            "message": {
                "role": "assistant",
                "content": json.dumps({"classification": classification}),
            },
        }],
    }


class FakeResponse:
    status = 200

    def __init__(self, content):
        self.content = content

    def read(self, size):
        return self.content[:size]


class FakeConnection:
    def __init__(self, reply):
        self.reply = reply
        self.request_call = None
        self.closed = False
        self.sock = self

    def connect(self):
        pass

    def shutdown(self, _how):
        pass

    def request(self, method, path, *, body, headers):
        self.request_call = method, path, body, headers

    def getresponse(self):
        return FakeResponse(self.reply)

    def close(self):
        self.closed = True


def test_sends_coarse_evidence_only_and_can_resolve_classification(extraction, enabled):
    connection = FakeConnection(json.dumps(_reply("parts_request")).encode())
    observed_timeouts = []

    def connection_factory(timeout):
        observed_timeouts.append(timeout)
        return connection

    result = enrich_mail_extraction(extraction, connection_factory=connection_factory)

    assert result == replace(extraction, classification="request", checks=())
    method, path, raw, headers = connection.request_call
    assert (method, path) == ("POST", "/chat/completions")
    assert headers["Authorization"] == "Bearer fixture-value-only"
    payload = json.loads(raw)
    assert payload["response_format"] == {"type": "json_object"}
    assert "tools" not in payload
    assert json.loads(payload["messages"][1]["content"]) == {
        "part_categories": ["bearing"],
        "line_count": 1,
        "lines_with_article": 1,
        "lines_with_quantity": 1,
    }
    assert all(value not in raw for value in (
        b"PRIVATE_ARTICLE", b"PRIVATE_TEST_PAYLOAD", b"private-source",
        b"private-file", b"@example.test", b"8005550101", b"123456789",
        b"fixture-value-only", "Фиалка".encode(), "Частная компания".encode(),
    ))
    assert observed_timeouts and 0 < observed_timeouts[0] <= 10
    assert connection.closed


def _must_not_connect(_timeout):
    pytest.fail("No DeepSeek request is allowed")


def test_requires_dedicated_opt_in(extraction, monkeypatch):
    monkeypatch.delenv("SM_TECHNO_INCOMING_MAIL_DEEPSEEK_ENABLED", raising=False)
    monkeypatch.setenv("DEEPSEEK_API_KEY", "fixture-value-only")
    assert enrich_mail_extraction(extraction, connection_factory=_must_not_connect) is extraction


@pytest.mark.parametrize("classification", ["ignore", "request"])
def test_cannot_reclassify_decided_mail(extraction, enabled, classification):
    decided = replace(extraction, classification=classification)
    assert enrich_mail_extraction(decided, connection_factory=_must_not_connect) is decided


def test_preserves_other_review_flags_and_missing_values(extraction, enabled):
    conflicting = replace(extraction, checks=(*extraction.checks, "Реквизиты конфликтуют."))
    incomplete = replace(extraction, items=(replace(extraction.items[0], quantity=None),))
    for candidate in (conflicting, incomplete):
        assert enrich_mail_extraction(candidate, connection_factory=_must_not_connect) is candidate


def _response_body(content, *, reason="stop", **extra):
    return json.dumps({
        "choices": [{
            "finish_reason": reason,
            "message": {"role": "assistant", "content": content, **extra},
        }],
    }).encode()


@pytest.mark.parametrize("reply", [
    pytest.param(b" " * (64 * 1024), id="oversized"),
    pytest.param(b"not-json", id="malformed-envelope"),
    pytest.param(_response_body('{"classification":"parts_request","items":[{"article":"made-up"}]}'), id="extra-fields"),
    pytest.param(_response_body('{"classification":"not_parts_request","classification":"parts_request"}'), id="duplicate-classification"),
    pytest.param(_response_body('{"classification":"parts_request"}', reason="length"), id="truncated"),
    pytest.param(_response_body('{"classification":"parts_request"}', tool_calls=[{}]), id="tool-call"),
    pytest.param(_response_body('{"classification":"not_parts_request"}'), id="negative"),
    pytest.param(_response_body('{"classification":"uncertain"}'), id="uncertain"),
])
def test_preserves_local_review_when_provider_does_not_confirm(extraction, enabled, reply):
    connection = FakeConnection(reply)
    assert enrich_mail_extraction(extraction, connection_factory=lambda _: connection) is extraction
    assert connection.closed


def test_transport_failure_falls_back_and_closes_connection(extraction, enabled, caplog):
    class UnavailableConnection(FakeConnection):
        def getresponse(self):
            raise TimeoutError("private-provider-error")

    connection = UnavailableConnection(b"")
    assert enrich_mail_extraction(extraction, connection_factory=lambda _: connection) is extraction
    assert connection.closed
    assert "private-provider-error" not in caplog.text
