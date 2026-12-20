import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { HubClient, HubError } from '../src/client.js';
import { ipBytes, loadOrCreateCert, parsePin, pinnedFetch, selfSignedCert } from '../src/tls.js';
import { up } from '../src/up.js';
import type { UpState } from '../src/up.js';
import { programArgs } from './entry.js';

/**
 * `baton up --tls`: the hub and MCP gateway speak HTTPS with a self-signed certificate,
 * and clients accept that exact certificate (by its SHA-256 fingerprint) and no other.
 */

const cli = programArgs('cli');
const LOOP = '127.0.0.1';

let dir = '';
let state: UpState | undefined;
let pin = '';
let wrongPin = '';
const children: ChildProcess[] = [];
const clients: Client[] = [];

function code(err: unknown): string {
  return err instanceof HubError ? err.code : `not a HubError: ${String(err)}`;
}

/** Run the CLI with its own config file; BATON_* from the outer environment is dropped. */
function baton(config: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('BATON_')) env[k] = v;
  env.BATON_CONFIG = path.join(dir, config);
  return new Promise((resolve) => {
    execFile(process.execPath, [...cli, ...args], { env }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
  });
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-tls-test-'));
  state = await up({ dataDir: path.join(dir, 'hub'), port: 0, mcpPort: 0, host: LOOP, publicHost: LOOP, name: 'tls space', tls: true });
  pin = parsePin(state.tls!.fingerprint)!;
  wrongPin = parsePin(selfSignedCert([LOOP]).fingerprint)!;
});

after(async () => {
  await Promise.allSettled(clients.map((c) => c.close()));
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGINT');
      await exited;
    }
  }
  await state?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('the certificate is valid X.509 that names the hosts, and its fingerprint is what is printed', () => {
  const made = selfSignedCert(['192.168.1.20', LOOP, '::1', 'localhost', 'fe80::1:2']);
  const x509 = new X509Certificate(made.cert);
  assert.ok(x509.verify(x509.publicKey), 'self-signed: verifies with its own key');
  assert.equal(x509.fingerprint256, made.fingerprint);
  assert.equal(x509.checkIP('192.168.1.20'), '192.168.1.20');
  assert.equal(x509.checkIP('::1'), '::1');
  assert.equal(x509.checkHost('localhost'), 'localhost');
  assert.equal(x509.ca, false);
  assert.ok(new Date(x509.validTo).getTime() > Date.now() + 800 * 24 * 3600 * 1000);
  assert.ok(new Date(x509.validFrom).getTime() <= Date.now());
  assert.deepEqual([...ipBytes('::ffff:10.0.0.1')], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 10, 0, 0, 1]);
  // Every way a person might paste the fingerprint reads the same.
  const hex = parsePin(made.fingerprint)!;
  assert.match(hex, /^[0-9a-f]{64}$/);
  for (const typed of [`sha256:${made.fingerprint}`, made.fingerprint.toLowerCase(), made.fingerprint.replace(/:/g, ' '), `SHA-256/${hex}`]) {
    assert.equal(parsePin(typed), hex, typed);
  }
  assert.equal(parsePin('sha256:AB:CD'), null);
  assert.equal(parsePin('not a fingerprint'), null);
});

test('the certificate is kept across restarts (the pin stays valid) and renewed near expiry', async () => {
  const certDir = path.join(dir, 'certs');
  const first = await loadOrCreateCert(certDir, [LOOP]);
  assert.equal(first.created, true);
  if (process.platform !== 'win32') assert.equal((await stat(path.join(certDir, 'key.pem'))).mode & 0o777, 0o600); // no POSIX modes on Windows
  const again = await loadOrCreateCert(certDir, [LOOP]);
  assert.equal(again.created, false);
  assert.equal(again.fingerprint, first.fingerprint);
  const later = await loadOrCreateCert(certDir, [LOOP], new Date(Date.now() + 820 * 24 * 3600 * 1000));
  assert.equal(later.renewed, true);
  assert.notEqual(later.fingerprint, first.fingerprint);
});

// Hang guard, not a speed budget (it replaced a 10 s abort on the stream request, 2026-12-19).
test('baton up --tls serves HTTPS only, and the pinned client connects', { timeout: 120_000 }, async () => {
  assert.ok(state);
  for (const url of [state.hub, state.localHub, state.invite, state.mcp]) assert.equal(new URL(url).protocol, 'https:', url);
  assert.match(state.tls!.pin, /^sha256:([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  const port = new URL(state.hub).port;
  // Plain HTTP on the same port gets no answer.
  await assert.rejects(fetch(`http://${LOOP}:${port}/v1/hub`));

  const right = new HubClient({ hub: state.hub, token: state.token, user: 'bob', agent: 'codex', machine: 'b1', pin });
  const s = await right.space();
  assert.equal(s.space.name, 'tls space');
  assert.equal(s.role, 'write');
  assert.equal(new URL(s.hub).protocol, 'https:');
  // Streams work through the pinned fetch (`baton watch` uses it).
  const pinned = pinnedFetch(pin);
  const events = await pinned(`${state.hub}/v1/events`, { headers: { authorization: `Bearer ${state.token}` } });
  assert.equal(events.status, 200);
  assert.match(events.headers.get('content-type') ?? '', /event-stream/);
  await events.body?.cancel();
  // The web page is served too (the UI, or its not-built placeholder in a test without a build).
  const page = await pinned(`${state.hub}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /^<!doctype html/i);
});

test('a client without the pin, or pinned to another certificate, is refused with a clear message', async () => {
  assert.ok(state);
  const base = { hub: state.hub, token: state.token, user: 'mallory', agent: 'x', machine: 'm' };
  // No pin: the self-signed certificate is not trusted, and the error says how to fix it.
  const err1 = await new HubClient(base).space().catch((e: unknown) => e);
  assert.equal(code(err1), 'untrusted_certificate');
  assert.match((err1 as Error).message, /--pin sha256:/);
  // The wrong pin: refused, naming both fingerprints.
  const err2 = await new HubClient({ ...base, pin: wrongPin }).space().catch((e: unknown) => e);
  assert.equal(code(err2), 'pin_mismatch');
  assert.ok((err2 as Error).message.includes(state.tls!.fingerprint), (err2 as Error).message);
  assert.match((err2 as Error).message, /token was not sent/);
  // A pin with a plain http:// hub address is refused before anything is sent.
  const err3 = await new HubClient({ ...base, hub: `http://${LOOP}:1`, pin }).space().catch((e: unknown) => e);
  assert.equal(code(err3), 'pin_needs_https');
});

test('on a mismatch nothing reaches the server: no request, no token', async () => {
  // A server with another certificate, standing in for an interceptor, counts requests.
  const decoy = selfSignedCert([LOOP]);
  let requests = 0;
  const server = https.createServer({ cert: decoy.cert, key: decoy.key }, (_req, res) => {
    requests++;
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, LOOP, resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const client = new HubClient({ hub: `https://${LOOP}:${port}`, token: 'bt_secret', user: 'u', agent: 'a', machine: 'm', pin });
    assert.equal(code(await client.space().catch((e: unknown) => e)), 'pin_mismatch');
    assert.equal(requests, 0);
    // The same server is reachable with its own pin, so the count above is meaningful.
    const ok = await pinnedFetch(decoy.fingerprint)(`https://${LOOP}:${port}/`);
    assert.equal(ok.status, 200);
    assert.equal(requests, 1);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('the token lock still applies over HTTPS', async () => {
  assert.ok(state);
  const pinned = pinnedFetch(pin);
  assert.equal((await pinned(`${state.hub}/v1/space`)).status, 401);
  assert.equal((await pinned(`${state.hub}/v1/space`, { headers: { authorization: 'Bearer bt_abcdefghij_' + '0'.repeat(48) } })).status, 401);
  // Space creation needs the admin token `baton up` keeps to itself.
  const made = await pinned(`${state.hub}/v1/spaces`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"x"}' });
  assert.equal(made.status, 403);
  // The MCP gateway over HTTPS still wants a space token.
  const mcp = await pinned(state.mcp, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(mcp.status, 401);
});

test('the MCP gateway over HTTPS works for a pinned client and reaches the hub pinned', async () => {
  assert.ok(state);
  const transport = new StreamableHTTPClientTransport(new URL(state.mcp), {
    fetch: pinnedFetch(pin),
    requestInit: { headers: { authorization: `Bearer ${state.token}`, 'x-baton-user': 'bob', 'x-baton-agent': 'claude-code', 'x-baton-machine': 'b1' } },
  });
  const agent = new Client({ name: 'tls-test', version: '0.0.0' });
  await agent.connect(transport);
  clients.push(agent);
  const res: any = await agent.callTool({ name: 'baton_publish', arguments: { name: 'notes/tls.md', content: 'over https', to: 'carol' } });
  assert.notEqual(res.isError, true, JSON.stringify(res));
  const back = await new HubClient({ hub: state.hub, token: state.token, user: 'carol', agent: 'cli', machine: 'c1', pin }).fetchRef('notes/tls.md', undefined, { content: true });
  assert.equal(back.content, 'over https');
  assert.equal(back.author.user, 'bob');
});

test('the CLI: join with the pin works and saves it; a wrong or missing pin is refused and saves nothing', async () => {
  assert.ok(state);
  const noPin = await baton('nopin.json', ['join', state.invite]);
  assert.equal(noPin.code, 1);
  assert.match(noPin.stderr, /does not trust/);
  assert.match(noPin.stderr, /--pin sha256:/);
  const wrong = await baton('wrong.json', ['join', state.invite, '--pin', wrongPin]);
  assert.equal(wrong.code, 1);
  assert.match(wrong.stderr, /presented a certificate with SHA-256 fingerprint/);
  assert.match(wrong.stderr, /pin_mismatch/);
  const garbage = await baton('garbage.json', ['join', state.invite, '--pin', 'sha256:12:34']);
  assert.equal(garbage.code, 1);
  assert.match(garbage.stderr, /--pin must be/);
  for (const f of ['nopin.json', 'wrong.json', 'garbage.json']) assert.equal(existsSync(path.join(dir, f)), false, f);

  const joined = await baton('dave.json', ['join', state.invite, '--user', 'dave', '--pin', state.tls!.pin]);
  assert.equal(joined.code, 0, joined.stderr);
  assert.match(joined.stdout, /certificate pinned/);
  const cfg = JSON.parse(await readFile(path.join(dir, 'dave.json'), 'utf8'));
  assert.equal(cfg.pin, pin);
  assert.equal(cfg.hub, state.hub);
  // Later commands use the saved pin.
  const ls = await baton('dave.json', ['ls', '--json']);
  assert.equal(ls.code, 0, ls.stderr);
  assert.ok(JSON.parse(ls.stdout).artifacts.some((a: any) => a.name === 'notes/tls.md'));
});

test('baton up --tls prints one line that a second machine runs as is', async () => {
  const child = spawn(
    process.execPath,
    [...cli, 'up', 'printed', '--tls', '--host', LOOP, '--public-host', LOOP, '--port', '0', '--mcp-port', '0', '--data', path.join(dir, 'hub2'), '--for', 'erin'],
    { env: { ...process.env, BATON_CONFIG: path.join(dir, 'owner2.json') }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  children.push(child);
  let out = '';
  let err = '';
  child.stderr?.on('data', (d) => (err += d));
  const printed = await new Promise<string>((resolve, reject) => {
    child.stdout!.on('data', (d) => {
      out += d;
      if (out.includes('Ctrl-C stops the hub')) resolve(out);
    });
    child.once('exit', (c) => reject(new Error(`baton up --tls exited with ${c}: ${err}`)));
  });
  assert.match(printed, /Baton is up over HTTPS/);
  const fingerprint = /SHA-256 fingerprint: ((?:[0-9A-F]{2}:){31}[0-9A-F]{2})/.exec(printed)?.[1];
  assert.ok(fingerprint, printed);
  const line = printed.split('\n').map((l) => l.trim()).find((l) => l.startsWith('baton join https://'));
  assert.ok(line, printed);
  assert.ok(line.endsWith(`--pin sha256:${fingerprint}`), line);
  // The zero-install remote MCP snippet is not offered with --tls.
  assert.equal(printed.includes('claude mcp add --transport http'), false);
  // Run the line exactly as printed, on "another machine" (its own config).
  const joined = await baton('erin.json', line.split(' ').slice(1));
  assert.equal(joined.code, 0, joined.stderr);
  assert.match(joined.stdout, /Joined space "printed" .* as erin\//);
  // The owner's own config on the hub machine is pinned as well.
  const owner = JSON.parse(await readFile(path.join(dir, 'owner2.json'), 'utf8'));
  assert.equal(owner.pin, parsePin(fingerprint));
  assert.equal(new URL(owner.hub).protocol, 'https:');
});

test('baton up --tls --for hana,ivan prints one pinned line per person', async () => {
  const child = spawn(
    process.execPath,
    [...cli, 'up', 'pair', '--tls', '--host', LOOP, '--public-host', LOOP, '--port', '0', '--mcp-port', '0', '--data', path.join(dir, 'hub3'), '--for', 'hana,ivan'],
    { env: { ...process.env, BATON_CONFIG: path.join(dir, 'owner3.json') }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  children.push(child);
  let out = '';
  let err = '';
  child.stderr?.on('data', (d) => (err += d));
  const printed = await new Promise<string>((resolve, reject) => {
    child.stdout!.on('data', (d) => {
      out += d;
      if (out.includes('Ctrl-C stops the hub')) resolve(out);
    });
    child.once('exit', (c) => reject(new Error(`baton up --tls exited with ${c}: ${err}`)));
  });
  const fingerprint = /SHA-256 fingerprint: ((?:[0-9A-F]{2}:){31}[0-9A-F]{2})/.exec(printed)?.[1];
  assert.ok(fingerprint, printed);
  const lines = printed.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('baton join https://'));
  assert.deepEqual(lines.map((l) => /--user (\S+)/.exec(l)?.[1]), ['hana', 'ivan']);
  for (const l of lines) assert.ok(l.endsWith(`--pin sha256:${fingerprint}`), l);
  assert.equal(printed.includes('claude mcp add --transport http'), false);
  const joined = await baton('ivan.json', lines[1]!.split(' ').slice(1));
  assert.equal(joined.code, 0, joined.stderr);
  assert.match(joined.stdout, /as ivan\/.*certificate pinned/);
});

test('a restart keeps the certificate, so a machine that joined earlier keeps working', async () => {
  assert.ok(state);
  const before = state.tls!.fingerprint;
  const hubPort = Number(new URL(state.hub).port);
  await state.close();
  state = await up({ dataDir: path.join(dir, 'hub'), port: hubPort, mcpPort: 0, host: LOOP, publicHost: LOOP, tls: true });
  assert.equal(state.tls!.fingerprint, before);
  assert.equal(state.tls!.created, false);
  assert.equal(state.created, false, 'the space is reused');
  const ls = await baton('dave.json', ['ls', '--json']);
  assert.equal(ls.code, 0, ls.stderr);
});
