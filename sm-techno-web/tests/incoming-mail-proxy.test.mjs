import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import ts from 'typescript';

test('workbook proxy forwards the confirmation and bounds streaming uploads', { timeout: 5000 }, async () => {
  const calls = [];
  const server = createServer(async (request, response) => {
    const body = [];
    for await (const chunk of request) body.push(chunk);
    calls.push({ path: request.url, headers: request.headers, body: Buffer.concat(body) });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end('{}');
  });
  const previous = process.env.BACKEND_API_BASE_URL;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    process.env.BACKEND_API_BASE_URL = 'http://127.0.0.1:' + server.address().port;
    const source = await readFile(new URL('../app/api/[...path]/route.ts', import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    });
    const { POST } = await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
    const bytes = Uint8Array.of(80, 75, 0, 5);
    const token = 'a'.repeat(48);
    const contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const headers = {
      Authorization: 'Bearer fixture',
      'X-Company-Id': 'company-fixture',
      'X-Draft-Preview-Token': token,
      'Content-Type': contentType,
    };
    const proxy = (action, init) => {
      const path = ['incoming-mail', 'drafts', 'fixture-draft', 'excel', action];
      return POST(new Request('http://synthetic.test/api/' + path.join('/'), {
        method: 'POST', headers, body: bytes, ...init,
      }), { params: Promise.resolve({ path }) });
    };

    const apply = await proxy('apply');
    assert.equal(apply.status, 200);
    assert.equal(apply.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await apply.json(), {});
    assert.equal(calls[0].path, '/api/incoming-mail/drafts/fixture-draft/excel/apply');
    assert.equal(calls[0].headers['x-draft-preview-token'], token);
    assert.equal(calls[0].headers['x-company-id'], 'company-fixture');
    assert.equal(calls[0].headers['content-type'], contentType);
    assert.equal(calls[0].headers.authorization, 'Bearer fixture');
    assert.deepEqual(calls[0].body, Buffer.from(bytes));

    const preview = await proxy('preview');
    assert.equal(preview.status, 200);
    await preview.json();
    assert.equal(calls[1].headers['x-draft-preview-token'], undefined);

    const blocked = await proxy('apply', { headers: { ...headers, 'Content-Length': String(1024 * 1024 + 1) } });
    assert.equal(blocked.status, 413);
    assert.equal(calls.length, 2);
  } finally {
    if (previous === undefined) delete process.env.BACKEND_API_BASE_URL;
    else process.env.BACKEND_API_BASE_URL = previous;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
