import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, truncate, utimes, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { startHub } from 'baton-hub';
import type { RunningHub } from 'baton-hub';
import { HubClient } from '../src/client.js';
import { sweepConfigTemporaries, writeConfigFile } from '../src/config.js';
import { startGateway } from '../src/http.js';
import { GALLERY_LIMIT, buildServer } from '../src/server.js';
import type { GalleryContent } from 'baton-protocol';
import { programArgs } from './entry.js';

/**
 * Engine loop 2 (2026-12-11): the agent side of crash leftovers, oversized uploads,
 * slow clients on the HTTP gateway, and its shutdown helper staying in step with the hub's.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
let dir = '';
let hub: RunningHub;
let token = '';

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-robust-test-'));
  hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0, limits: { maxArtifactBytes: 64 * 1024 } });
  token = (await HubClient.createSpace(hub.url, 'robust')).token;
});

after(async () => {
  await hub?.close();
  await rm(dir, { recursive: true, force: true });
});

test('a crashed config write leaves a temporary that the next write sweeps; look-alikes and fresh ones stay', async () => {
  const cfgDir = path.join(dir, 'cfg-sweep');
  await mkdir(cfgDir, { recursive: true });
  const file = path.join(cfgDir, 'config.json');
  const hour = (Date.now() - 3600_000) / 1000;
  const plant = async (name: string, old: boolean): Promise<string> => {
    const p = path.join(cfgDir, name);
    await writeFile(p, '{"tok');
    if (old) await utimes(p, hour, hour);
    return p;
  };
  const orphan = await plant('config.json.0a1b2c3d.tmp', true);
  const keep = [
    await plant('config.json.0a1b2c3d.tmp.bak', true),
    await plant('config.json.ZZZZZZZZ.tmp', true),
    await plant('other.json.0a1b2c3d.tmp', true),
    await plant('config.json.tmp', true),
    await plant('config.json.feedbeef.tmp', false), // a concurrent `baton` mid-write
  ];
  const saved = process.env.BATON_CONFIG;
  process.env.BATON_CONFIG = file;
  try {
    await writeConfigFile({ hub: 'http://hub.example', token: 'bt_x' });
  } finally {
    if (saved === undefined) delete process.env.BATON_CONFIG;
    else process.env.BATON_CONFIG = saved;
  }
  assert.equal(existsSync(orphan), false, 'the crash leftover is gone');
  for (const p of keep) assert.equal(existsSync(p), true, `${path.basename(p)} is kept`);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { hub: 'http://hub.example', token: 'bt_x' });
  // Nothing new was left behind by the write itself.
  assert.deepEqual((await readdir(cfgDir)).sort(), ['config.json', ...keep.map((p) => path.basename(p))].sort());
  // With an explicit cutoff after the fresh file, it goes too.
  assert.equal(await sweepConfigTemporaries(file, Date.now() + 1000), 1);
  assert.equal(existsSync(keep[4]!), false);
});

async function mcpClient(fetchImpl: typeof fetch): Promise<Client> {
  const server = buildServer(new HubClient({ hub: hub.url, token, user: 'alice', agent: 'claude-code', machine: 'a1' }, fetchImpl));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'robust-test', version: '0.0.0' });
  await client.connect(clientSide);
  return client;
}

test('baton_publish refuses a local file over the hub limit before reading it', async () => {
  const calls: string[] = [];
  const recording: typeof fetch = (input, init) => {
    calls.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`);
    return fetch(input, init);
  };
  const client = await mcpClient(recording);
  try {
    // Sparse: 2 GB on paper, no disk used. Reading it would exhaust memory long before the hub could refuse it.
    const huge = path.join(dir, 'huge.log');
    await writeFile(huge, '');
    await truncate(huge, 2 * 1024 * 1024 * 1024);
    const res: any = await client.callTool({ name: 'baton_publish', arguments: { path: huge } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /2048\.0 MB, over this hub's limit of 64\.0 KB per artifact/);
    assert.deepEqual(calls, ['GET /v1/hub'], 'nothing was uploaded');

    const small = path.join(dir, 'small.md');
    await writeFile(small, '# fits\n');
    const ok: any = await client.callTool({ name: 'baton_publish', arguments: { path: small } });
    assert.notEqual(ok.isError, true, ok.content[0].text);
    assert.equal(calls.filter((c) => c === 'GET /v1/hub').length, 1, 'the hub limits are fetched once per client');
  } finally {
    await client.close();
  }
});

test('`baton push` refuses an oversized file with a clear message', async () => {
  const huge = path.join(dir, 'huge.bin');
  await writeFile(huge, '');
  await truncate(huge, 100 * 1024);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('BATON_')) env[k] = v;
  Object.assign(env, { BATON_CONFIG: path.join(dir, 'push.json'), BATON_HUB: hub.url, BATON_TOKEN: token });
  const res = await new Promise<{ code: number; stderr: string }>((resolve) =>
    execFile(process.execPath, [...programArgs('cli'), 'push', huge], { env }, (err, _out, stderr) =>
      resolve({ code: err ? 1 : 0, stderr }),
    ),
  );
  assert.equal(res.code, 1);
  assert.match(res.stderr, /100\.0 KB, over this hub's limit of 64\.0 KB per artifact/);
});

// No wall-clock comparisons: the gateway's headers timeout is set far below the default (15 s)
// and its close grace far above the test timeout (a hang guard), so a close that waited out
// the grace hangs into the guard and fails.
test('the HTTP gateway caps request bodies, cuts off slow-loris headers, and closes without waiting out its grace', { timeout: 120_000 }, async () => {
  const gateway = await startGateway({ hub: hub.url, port: 0, headersTimeoutMs: 300, closeGraceMs: 3_600_000 });
  let closed = false;
  try {
    const big = await fetch(gateway.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { pad: 'x'.repeat(5 * 1024 * 1024) } }),
    }).catch((err: unknown) => err);
    // On Windows the gateway's 413 and close arrive while the client is still sending, and the
    // TCP reset discards the reply: the client sees a failed fetch instead. Either way it was refused.
    if (big instanceof Error) assert.equal(process.platform, 'win32', `the oversized body was refused without a 413: ${big.message}`);
    else assert.equal((big as Response).status, 413);

    const reply = await new Promise<string>((resolve) => {
      let got = '';
      const socket = net.connect(gateway.port, '127.0.0.1', () => socket.write('POST /mcp HTTP/1.1\r\nHost: x\r\n'));
      socket.on('error', () => {});
      // Keep reading: a socket that does not read never sees the gateway hang up.
      socket.on('data', (d) => (got += String(d)));
      socket.on('close', () => resolve(got));
    });
    assert.match(reply, /^HTTP\/1\.1 408/);

    // A fresh connection (not one the client pooled from a reset request above, as on Windows).
    const health = await fetch(gateway.url.replace('/mcp', '/healthz'), { headers: { connection: 'close' } })
      .catch(() => fetch(gateway.url.replace('/mcp', '/healthz'), { headers: { connection: 'close' } }));
    assert.equal(health.status, 200, 'still serving');
    // Idle keep-alive connections from the requests above must not hold close() for the 120 s grace.
    await gateway.close();
    closed = true;
  } finally {
    if (!closed) await gateway.close();
  }
});

test('the HTTP gateway does not wait on close for a connection that never sent a request', { timeout: 120_000 }, async () => {
  const gateway = await startGateway({ hub: hub.url, port: 0, closeGraceMs: 3_600_000 });
  let closed = false;
  try {
    // fetch and browsers keep spare connections open ahead of their next request;
    // closeIdleConnections() leaves those alone, so close() used to wait them out.
    const spare = net.connect(gateway.port, '127.0.0.1');
    spare.on('error', () => {});
    await new Promise((resolve) => spare.once('connect', resolve));
    const dropped = new Promise((resolve) => spare.once('close', resolve));
    spare.resume();
    await gateway.close();
    closed = true;
    await dropped;
  } finally {
    if (!closed) await gateway.close();
  }
});

test("the agent's shutdown helper stays identical to the hub's", async () => {
  const body = (s: string): string => s.slice(s.indexOf('*/') + 2);
  const mine = await readFile(path.join(here, '..', 'src', 'shutdown.ts'), 'utf8');
  const hubs = await readFile(path.join(here, '..', '..', 'backend', 'src', 'shutdown.ts'), 'utf8');
  assert.equal(body(mine), body(hubs), 'code/src/shutdown.ts drifted from backend/src/shutdown.ts');
});

test('baton_gallery reports the real inbox total and its page size, so a capped page can say so', { timeout: 120_000 }, async () => {
  const bob = new HubClient({ hub: hub.url, token, user: 'bob', agent: 'codex', machine: 'b1' });
  const sent = GALLERY_LIMIT + 5;
  for (let i = 0; i < sent; i++) await bob.publish({ name: `handoffs/${i}.md`, content: `# ${i}`, to: 'alice' });
  const client = await mcpClient(fetch);
  try {
    const res: any = await client.callTool({ name: 'baton_gallery', arguments: {} });
    assert.notEqual(res.isError, true, res.content?.[0]?.text);
    const g = res.structuredContent as GalleryContent;
    assert.equal(g.limit, GALLERY_LIMIT);
    assert.equal(g.inbox.length, GALLERY_LIMIT, 'the inbox page is capped');
    assert.equal(g.inbox_total, sent, 'the total is the real count');
    assert.equal(g.artifacts.length, GALLERY_LIMIT, 'a full page: there may be more');
    assert.ok(g.artifacts.every((a) => !('acks' in a) && !('preview' in a)), 'listing-shaped rows');
    assert.match(res.content[0].text, new RegExp(`${sent} open handoff\\(s\\) for alice/claude-code@a1 \\(newest ${GALLERY_LIMIT} shown\\)`));
  } finally {
    await client.close();
  }
});
