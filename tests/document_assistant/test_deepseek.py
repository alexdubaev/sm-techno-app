import http.client
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from stock_sync_web.assistant_deepseek import DeepSeekDocumentExtractor, MAX_OUTPUT_BYTES
from stock_sync_web.assistant_extraction import ExtractionError, ExtractionRequest


@pytest.fixture
def stub(monkeypatch):
    monkeypatch.setenv('DEEPSEEK_API_KEY', 'test-key')
    state = {'status': 200, 'body': b'', 'requests': []}
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            state['requests'].append((self.path, dict(self.headers), self.rfile.read(int(self.headers['Content-Length']))))
            body = state['responses'].pop(0) if 'responses' in state else state['body']
            if state.get('delay'): time.sleep(state['delay'])
            try:
                if state.get('header_trickle'):
                    for byte in b'HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n':
                        self.wfile.write(bytes([byte])); self.wfile.flush(); time.sleep(state['header_trickle'])
                    return
                self.send_response(state['status']); self.end_headers()
                if state.get('trickle'):
                    for byte in body:
                        self.wfile.write(bytes([byte])); self.wfile.flush(); time.sleep(state['trickle'])
                else: self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError): pass
        def log_message(self, *args): pass
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    yield state, lambda timeout: http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=timeout)
    server.shutdown(); server.server_close(); thread.join()


def response(result, *, reason='stop', **message):
    return json.dumps({'choices': [{'finish_reason': reason, 'message': {'role': 'assistant', 'content': json.dumps(result), **message}}]}).encode()


def good():
    return {'payload': {'rows': [{'article': '00123', 'requested_qty': '2', 'source_row': 1}]}, 'missing_fields': [], 'warnings': []}


def test_column_layout_uses_private_schema_without_changing_article_schema(stub):
    from stock_sync_web.assistant_extraction import CodexDocumentExtractor
    layout = {'payload': {'sheets': [{'sheetIndex': 1, 'articleColumn': 2, 'quantityColumn': None,
        'firstRow': 1, 'lastRow': 696, 'confident': True}]}, 'missing_fields': [], 'warnings': []}
    state, factory = stub; state['body'] = response(layout)
    result = DeepSeekDocumentExtractor(connection_factory=factory).extract(
        ExtractionRequest('articles', ['untrusted table preview'], [], [], table_layout=True))
    assert result.payload == layout['payload']
    sent = json.loads(state['requests'][0][2])
    assert 'column indices' in sent['messages'][0]['content'][0]['text']
    assert sent['thinking'] == {'type': 'disabled'}
    events = '\n'.join(json.dumps(e) for e in [
        {'type': 'item.completed', 'item': {'type': 'agent_message', 'text': json.dumps(layout)}},
        {'type': 'turn.completed'}])
    assert CodexDocumentExtractor.parse_events(events, 'articles', table_layout=True)['payload'] == layout['payload']
    with pytest.raises(ValueError): CodexDocumentExtractor.parse_events(events, 'articles')


def test_article_cells_use_private_schema_and_legacy_adapter_validation(stub):
    from stock_sync_web.assistant_extraction import CodexDocumentExtractor
    answer = {'payload': {'cells': [{'rowIndex': 2, 'article': '000123'},
        {'rowIndex': 3, 'article': None}]}, 'missing_fields': [], 'warnings': []}
    state, factory = stub; state['body'] = response(answer)
    result = DeepSeekDocumentExtractor(connection_factory=factory).extract(
        ExtractionRequest('articles', ['untrusted product descriptions'], [], [], article_cells=True))
    assert result.payload == answer['payload']
    sent = json.loads(state['requests'][0][2])
    assert sent['thinking'] == {'type': 'disabled'}
    events = '\n'.join(json.dumps(e) for e in [
        {'type': 'item.completed', 'item': {'type': 'agent_message', 'text': json.dumps(answer)}},
        {'type': 'turn.completed'}])
    assert CodexDocumentExtractor.parse_events(events, 'articles', article_cells=True)['payload'] == answer['payload']
    with pytest.raises(ValueError): CodexDocumentExtractor.parse_events(events, 'articles')


def test_real_http_stub_sends_inline_images_and_validates(stub, tmp_path):
    state, factory = stub; state['body'] = response(good())
    image = tmp_path/'page.png'; image.write_bytes(b'fake-png')
    result = DeepSeekDocumentExtractor(connection_factory=factory).extract(ExtractionRequest('articles', ['00123'], [image], [5]))
    path, headers, body = state['requests'][0]; payload = json.loads(body)
    assert path == '/chat/completions' and headers['Authorization'] == 'Bearer test-key'
    assert payload['response_format'] == {'type': 'json_object'} and payload['model'] == 'deepseek-flash'
    assert payload['thinking'] == {'type': 'disabled'}
    assert payload['messages'][0]['content'][1]['image_url']['url'] == 'data:image/png;base64,ZmFrZS1wbmc='
    assert result.payload['rows'][0]['article'] == '00123'
    assert result.provenance == [{'assetId': 5, 'method': 'deepseek-flash', 'reviewed': False}]


@pytest.mark.parametrize('status,code', [(401,'provider_auth'),(403,'provider_auth'),(429,'provider_rate_limit'),(302,'provider_http'),(500,'provider_http')])
def test_http_errors_are_safe_and_not_redirected(stub, status, code):
    state, factory = stub; state.update(status=status, body=b'secret document server diagnostics')
    with pytest.raises(ExtractionError) as error:
        DeepSeekDocumentExtractor(connection_factory=factory).extract(ExtractionRequest('articles', [], [], []))
    assert error.value.code == code and 'secret' not in str(error.value) and len(state['requests']) == 1


@pytest.mark.parametrize('body', [b'', b'{', response(good(), reason='length'), response(good(), tool_calls=[{'id':'x'}]), response({'payload': {'rows': [{'article': 123, 'requested_qty': '2', 'source_row': 1}]}, 'missing_fields': [], 'warnings': []}), response({'payload': {'rows': []}, 'warnings': []})])
def test_invalid_output_is_rejected(stub, body):
    state, factory = stub; state['body'] = body
    with pytest.raises(ExtractionError) as error:
        DeepSeekDocumentExtractor(connection_factory=factory).extract(ExtractionRequest('articles', [], [], []))
    assert error.value.code == 'invalid_output'


@pytest.mark.parametrize('recovers', [True, False])
def test_stock_text_retries_invalid_structure_once(stub, monkeypatch, recovers):
    from types import SimpleNamespace
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from stock_sync_web.stock_valuation import create_stock_valuation_router

    state, factory = stub
    invalid = good()
    invalid['payload']['extra'] = 'PRIVATE_PROVIDER_DIAGNOSTIC'
    state['responses'] = [response(invalid), response(good() if recovers else invalid)]
    monkeypatch.setenv('DOCUMENT_ASSISTANT_PROVIDER', 'deepseek')
    monkeypatch.setattr(DeepSeekDocumentExtractor, '_connection', staticmethod(factory))
    app = FastAPI()
    app.include_router(create_stock_valuation_router(
        lambda: {'id': 1, 'role': 'user'}, lambda: SimpleNamespace(db=None)))
    result = TestClient(app).post('/api/stock/valuation/intake',
                                  files={'file': ('stock.txt', b'Filter 00123 - 2 units', 'text/plain')})
    assert len(state['requests']) == 2
    if recovers:
        assert result.status_code == 200
        assert result.json()['rows'] == [{'article': '00123', 'requestedQty': '2', 'sourceRow': 1}]
    else:
        assert result.status_code == 400
        assert 'PRIVATE_PROVIDER_DIAGNOSTIC' not in result.text


def test_timeout_and_output_limit(stub):
    state, factory = stub; state.update(delay=.2, body=response(good()))
    with pytest.raises(ExtractionError) as error:
        DeepSeekDocumentExtractor(connection_factory=factory, timeout=.05).extract(ExtractionRequest('articles', [], [], []))
    assert error.value.code == 'runtime_timeout'
    state.update(delay=0, body=b'x' * (MAX_OUTPUT_BYTES + 1))
    with pytest.raises(ExtractionError) as error:
        DeepSeekDocumentExtractor(connection_factory=factory).extract(ExtractionRequest('articles', [], [], []))
    assert error.value.code == 'runtime_output_limit'


def test_both_consumers_select_deepseek_without_key(monkeypatch, tmp_path):
    from stock_sync_web.assistant_service import DocumentAssistantService
    from stock_sync_web.assistant_deepseek import DeepSeekDocumentExtractor
    from stock_sync_web import stock_valuation
    monkeypatch.setenv('DOCUMENT_ASSISTANT_PROVIDER', 'deepseek')
    monkeypatch.setenv('DOCUMENT_ASSISTANT_TIMEOUT_SECONDS', '45')
    monkeypatch.delenv('DEEPSEEK_API_KEY', raising=False)
    service = DocumentAssistantService(object(), repository=object(), store=object())
    assert isinstance(service.extractor, DeepSeekDocumentExtractor)
    assert service.extractor.timeout == 45
    stock_extractor = stock_valuation.create_document_extractor(codex_factory=stock_valuation.CodexDocumentExtractor, deepseek_timeout=30)
    assert isinstance(stock_extractor, DeepSeekDocumentExtractor) and stock_extractor.timeout == 30


def test_large_image_is_rejected_before_network(stub, tmp_path):
    from stock_sync_web.assistant_deepseek import MAX_INPUT_BYTES
    state, factory = stub
    image = tmp_path/'large.png'
    with image.open('wb') as stream: stream.truncate(MAX_INPUT_BYTES + 1)
    with pytest.raises(ExtractionError) as error:
        DeepSeekDocumentExtractor(connection_factory=factory).extract(ExtractionRequest('articles', [], [image], []))
    assert error.value.code == 'input_limit' and state['requests'] == []


def test_overall_deadline_cannot_be_extended_by_trickling_response(stub):
    state, factory = stub; state.update(body=response(good()), trickle=.02)
    started = time.monotonic()
    with pytest.raises(ExtractionError) as error:
        DeepSeekDocumentExtractor(connection_factory=factory, timeout=.12).extract(ExtractionRequest('articles', [], [], []))
    assert error.value.code == 'runtime_timeout' and time.monotonic() - started < 1


def test_overall_deadline_cannot_be_extended_by_trickling_headers(stub):
    state, factory = stub; state['header_trickle'] = .04
    started = time.monotonic()
    with pytest.raises(ExtractionError) as error:
        DeepSeekDocumentExtractor(connection_factory=factory, timeout=.12).extract(ExtractionRequest('articles', [], [], []))
    assert error.value.code == 'runtime_timeout' and time.monotonic() - started < .8

def test_usage_recorded_for_invalid_model_output(stub):
    state, factory = stub
    state['body'] = json.dumps({'usage': {'prompt_tokens': 12, 'completion_tokens': 3, 'total_tokens': 15}, 'choices': []}).encode()
    recorded = []
    with pytest.raises(ExtractionError):
        DeepSeekDocumentExtractor(connection_factory=factory, usage_sink=lambda *args: recorded.append(args)).extract(ExtractionRequest('articles', [], [], []))
    assert len(recorded) == 1
    assert recorded[0][2] == {'prompt_tokens': 12, 'completion_tokens': 3, 'total_tokens': 15}

def test_usage_records_errors_and_sink_failure_never_breaks_success(stub):
    state, factory = stub
    records = []
    state.update(status=500, body=b'')
    with pytest.raises(ExtractionError):
        DeepSeekDocumentExtractor(connection_factory=factory, usage_sink=lambda *args: records.append(args)).extract(ExtractionRequest('articles', [], [], []))
    assert len(records) == 1 and records[0][1:] == ('failed', None)
    state.update(status=200, body=response(good()))
    def failed_sink(*args): raise OSError('storage offline')
    result = DeepSeekDocumentExtractor(connection_factory=factory, usage_sink=failed_sink).extract(ExtractionRequest('articles', [], [], []))
    assert result.payload['rows'][0]['article'] == '00123'


def test_deepseek_invoice_with_russian_formats_is_accepted(stub, tmp_path):
    state, factory = stub
    payload={'invoice_number':'256','date':'6 ноября 2026 г.','buyer_inn':'7709999999','buyer_kpp':'770901001','buyer_document_name':'ООО Покупатель',
        'currency':'RUB','total_amount':'360 000,00','vat_amount':'64 918,03','amount_in_words':'Триста шестьдесят тысяч рублей 00 копеек',
        'lines':[{'article':'SYN-220','name':'SYN-220 Головка','qty':1,'unit':'шт','unit_price_incl_vat':'360 000','unit_price_excl_vat':'295 081,97',
            'vat_amount':'64 918,03','total_amount':360000,'row_no':'1'}]}
    state['body'] = response({'payload': payload, 'missing_fields': [], 'warnings': []})
    result = DeepSeekDocumentExtractor(connection_factory=factory, timeout=5).extract(ExtractionRequest('invoice', ['счёт'], [], [7]))
    assert result.payload['date'] == '2026-11-06'
    assert result.payload['lines'][0]['unit_price_excl_vat'] == '295081.97'
    assert result.payload['lines'][0]['total_amount'] == '360000'
    assert result.payload['lines'][0]['row_no'] == 1
    sent = json.loads(state['requests'][0][2])['messages'][0]['content'][0]['text']
    assert 'no thousands separators' in sent
    assert 'thinking' not in json.loads(state['requests'][0][2])
