import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import ts from 'typescript';

async function loadRoute() {
  const source = await readFile(new URL('../app/api/[...path]/route.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  return import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));
}

test('a cancelled browser request closes the upstream connection', { timeout: 5000 }, async () => {
  let upstreamClosed;
  const closed = new Promise((resolve) => { upstreamClosed = resolve; });
  const server = createServer((request) => {
    request.on('close', () => upstreamClosed(true));
    // Never answer: the backend would keep working until the proxy drops the connection.
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const previous = process.env.BACKEND_API_BASE_URL;
  try {
    process.env.BACKEND_API_BASE_URL = `http://127.0.0.1:${server.address().port}`;
    const { GET } = await loadRoute();
    const controller = new AbortController();
    const pending = GET(new Request('http://synthetic.test/api/crm/clients', { signal: controller.signal }), {
      params: Promise.resolve({ path: ['crm', 'clients'] }),
    });
    setTimeout(() => controller.abort(), 100);
    const response = await pending;
    assert.equal(response.status, 502);
    assert.equal(await Promise.race([closed, new Promise((resolve) => setTimeout(() => resolve(false), 1500))]), true);
  } finally {
    if (previous === undefined) delete process.env.BACKEND_API_BASE_URL;
    else process.env.BACKEND_API_BASE_URL = previous;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('ordinary reads have a proxy timeout while long routes do not', async () => {
  const source = await readFile(new URL('../app/api/[...path]/route.ts', import.meta.url), 'utf8');
  assert.match(source, /setTimeout\(\(\) => timeout\.abort\(\), READ_TIMEOUT_MS\)/);
  assert.match(source, /clearTimeout\(timer\)/);
  assert.match(source, /signal,/);
});
