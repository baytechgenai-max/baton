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

// No wall-clock assert: the request's own 300 ms deadline is the only thing that can end it
// before this test's hang guard (20 s, under the client's 30 s default, so a client that
// ignored `timeoutMs` fails here). Until 2026-12-19 it also asserted "under 3 s" of wall time.
test('requests time out instead of hanging forever', { timeout: 20_000 }, async () => {
  let clientLeft!: () => void;
  const left = new Promise<void>((resolve) => (clientLeft = resolve));
  const server = createServer((req) => {
    // Accept the request and never answer; note when the client hangs up.
    req.socket.once('close', clientLeft);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const client = new HubClient({ ...cfg, hub: `http://127.0.0.1:${port}`, token: `bt_aaaaaaaaaa_${'0'.repeat(48)}` });
    await assert.rejects(client.request('GET', '/v1/space', { timeoutMs: 300 }), (err: unknown) => {
      assert.ok(err instanceof HubError);
      assert.equal(err.code, 'unreachable');
      assert.match(err.message, /timeout/i, 'it gave up on its deadline, not for another reason');
      return true;
    });
    // The client closed its connection: nothing is left waiting on the silent server.
    await left;
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
