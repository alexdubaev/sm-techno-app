import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import ts from 'typescript';

async function loadRoute() {
  const source = await readFile(new URL('../app/api/[...path]/route.ts', import.meta.url), 'utf8');
  const patched = source.replace('const READ_TIMEOUT_MS = 60_000;', 'const READ_TIMEOUT_MS = 300;');
  assert.notEqual(patched, source, 'the read timeout constant is expected in the route');
  const { outputText } = ts.transpileModule(patched, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  return import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
}

test('the read timeout stops at response headers: a slow file body is not cut off', { timeout: 8000 }, async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/octet-stream' });
    response.write('first;');
    setTimeout(() => response.end('second'), 900);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const previous = process.env.BACKEND_API_BASE_URL;
  try {
    process.env.BACKEND_API_BASE_URL = `http://127.0.0.1:${server.address().port}`;
    const { GET } = await loadRoute();
    const response = await GET(new Request('http://synthetic.test/api/crm/export'), { params: Promise.resolve({ path: ['crm', 'export'] }) });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'first;second');
  } finally {
    if (previous === undefined) delete process.env.BACKEND_API_BASE_URL;
    else process.env.BACKEND_API_BASE_URL = previous;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a backend that never sends headers is still cut by the read timeout', { timeout: 8000 }, async () => {
  const server = createServer(() => {});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const previous = process.env.BACKEND_API_BASE_URL;
  try {
    process.env.BACKEND_API_BASE_URL = `http://127.0.0.1:${server.address().port}`;
    const { GET } = await loadRoute();
    const response = await GET(new Request('http://synthetic.test/api/crm/clients'), { params: Promise.resolve({ path: ['crm', 'clients'] }) });
    assert.equal(response.status, 502);
  } finally {
    if (previous === undefined) delete process.env.BACKEND_API_BASE_URL;
    else process.env.BACKEND_API_BASE_URL = previous;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
