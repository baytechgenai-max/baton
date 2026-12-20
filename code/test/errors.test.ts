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
    // A loopback hub is this machine's: say how to start one.
    assert.match(err.message, /start `baton up --local` in another terminal/);
    return true;
  });
  // A hub elsewhere is someone else's to start: no local advice.
  const far = new HubClient({ ...cfg, hub: 'http://baton-hub.invalid:9', token: `bt_aaaaaaaaaa_${'0'.repeat(48)}` });
  await assert.rejects(far.list(), (err: unknown) => {
    assert.ok(err instanceof HubError);
    assert.ok(!/baton up --local/.test(err.message), err.message);
    return true;
  });
});

test('no space configured: the error names the one-machine start and the join', async () => {
  const client = new HubClient({ ...cfg, hub: 'http://127.0.0.1:9', token: '' });
  await assert.rejects(client.list(), (err: unknown) => {
    assert.ok(err instanceof HubError);
    assert.equal(err.code, 'no_token');
    assert.match(err.message, /baton up --local/);
    assert.match(err.message, /baton join <invite-url>/);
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
  // Accept the request and never answer; count the connections the client still holds open.
  let open = 0;
  const server = createServer(() => {});
  server.on('connection', (socket) => {
    open++;
    socket.once('close', () => open--);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  // A test that hits its guard never reaches the finally below: do not keep the process alive.
  server.unref();
  const port = (server.address() as { port: number }).port;
  try {
    const client = new HubClient({ ...cfg, hub: `http://127.0.0.1:${port}`, token: `bt_aaaaaaaaaa_${'0'.repeat(48)}` });
    await assert.rejects(client.request('GET', '/v1/space', { timeoutMs: 300 }), (err: unknown) => {
      assert.ok(err instanceof HubError);
      assert.equal(err.code, 'unreachable');
      assert.match(err.message, /timeout/i, 'it gave up on its deadline, not for another reason');
      return true;
    });
    // The client let go of its connection (if the deadline came before the connection did,
    // there was none): nothing is left waiting on the silent server.
    while (open > 0) await new Promise((resolve) => setImmediate(resolve));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
