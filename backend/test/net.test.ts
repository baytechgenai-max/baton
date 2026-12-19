import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { burstClient } from './net.js';

/** Resolve once `check()` holds, re-checking on each turn of the event loop (no sleeps). */
async function until(check: () => boolean): Promise<void> {
  while (!check()) await new Promise((resolve) => setImmediate(resolve));
}

// The property the burst tests rely on, checked against a server that holds every answer
// (a hub that gets no CPU): never more connections at once than the pool allows, so the
// kernel's listen queue (128 on macOS) cannot overflow, and every request is answered once
// the server moves again. No clock involved.
test('a burst through the pool never holds more than maxSockets connections, and every request is answered', { timeout: 120_000 }, async () => {
  const held: http.ServerResponse[] = [];
  let open = 0;
  let peak = 0;
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    req.resume();
    req.on('end', () => held.push(res));
  });
  server.on('connection', (socket) => {
    open++;
    peak = Math.max(peak, open);
    socket.on('close', () => open--);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  // A test that hits its guard never reaches the finally below: do not keep the process alive.
  server.unref();
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const client = burstClient(20);
  try {
    const all = Array.from({ length: 300 }, (_, i) => client.request(url, { method: 'POST', body: `#${i}` }));
    // The server is "stopped": the pool's 20 requests are inside it, the other 280 wait in the pool.
    await until(() => held.length === 20);
    assert.equal(peak, 20);
    assert.equal(requests, 20);
    // The server moves again: answer as requests arrive until all 300 have been.
    let answered = 0;
    while (answered < 300) {
      await until(() => held.length > 0);
      held.shift()!.end('ok');
      answered++;
    }
    const results = await Promise.all(all);
    assert.ok(results.every((r) => r.status === 200 && r.body === 'ok'));
    assert.equal(requests, 300);
    assert.ok(peak <= 20, `peak ${peak} connections`);
    assert.ok(client.connections <= 20);
  } finally {
    client.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
