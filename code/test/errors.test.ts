import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { HubClient, HubError } from '../src/client.js';

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

const cfg = { user: 'alice', agent: 'cli', machine: 'test' };

test('an unreachable hub gives one clear error instead of a stack trace', async () => {
  const port = await freePort();
  const client = new HubClient({ ...cfg, hub: `http://127.0.0.1:${port}`, token: `bt_aaaaaaaaaa_${'0'.repeat(48)}` });
  await assert.rejects(client.list(), (err: unknown) => {
    assert.ok(err instanceof HubError);
    assert.equal(err.code, 'unreachable');
    assert.match(err.message, /Cannot reach the Baton hub at http:\/\/127\.0\.0\.1:\d+/);
    assert.match(err.message, /Is it running/);
    return true;
  });
});

test('a hub that is not a Baton hub produces a readable error, not a crash', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html>some other service</html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const client = new HubClient({ ...cfg, hub: `http://127.0.0.1:${port}`, token: `bt_aaaaaaaaaa_${'0'.repeat(48)}` });
    await assert.rejects(client.list(), (err: unknown) => {
      assert.ok(err instanceof HubError);
      assert.equal(err.code, 'bad_response');
      assert.match(err.message, /not a Baton hub/);
      return true;
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('requests time out instead of hanging forever', async () => {
  const server = createServer(() => {
    // Accept the request and never answer.
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const client = new HubClient({ ...cfg, hub: `http://127.0.0.1:${port}`, token: `bt_aaaaaaaaaa_${'0'.repeat(48)}` });
    const started = Date.now();
    await assert.rejects(client.request('GET', '/v1/space', { timeoutMs: 300 }));
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 3000, `should give up quickly, took ${elapsed} ms`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
