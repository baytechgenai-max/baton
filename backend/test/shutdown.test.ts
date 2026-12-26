import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { onShutdown, shutdownSignals } from '../src/shutdown.js';
import type { ShutdownSignal, SignalSource } from '../src/shutdown.js';
import { Store } from '../src/store.js';

/**
 * Engine loop 2 (2026-12-11): shutdown on every platform. Windows never delivers SIGTERM,
 * so the hub also stops on SIGINT, SIGBREAK (Ctrl+Break) and SIGHUP (console closed), and
 * a stop drains in-flight writes before the process exits.
 */

class FakeProcess extends EventEmitter implements SignalSource {
  exits: number[] = [];
  exit(code = 0): void {
    this.exits.push(code);
  }
  send(signal: ShutdownSignal): void {
    this.emit(signal);
  }
}

const quiet = (): void => {};
/** Let settled promises run their callbacks. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('the signals handled per platform: Windows adds Ctrl+Break and console close; POSIX leaves SIGHUP to nohup', () => {
  assert.deepEqual(shutdownSignals('win32').sort(), ['SIGBREAK', 'SIGHUP', 'SIGINT', 'SIGTERM']);
  assert.deepEqual(shutdownSignals('linux').sort(), ['SIGINT', 'SIGTERM']);
  assert.deepEqual(shutdownSignals('darwin').sort(), ['SIGINT', 'SIGTERM']);
});

for (const signal of ['SIGINT', 'SIGBREAK', 'SIGHUP', 'SIGTERM'] as const) {
  test(`on Windows, ${signal} closes once and exits 0`, async () => {
    const proc = new FakeProcess();
    let closes = 0;
    let finish!: () => void;
    onShutdown(
      () => {
        closes++;
        return new Promise<void>((resolve) => (finish = resolve));
      },
      { platform: 'win32', source: proc, log: quiet },
    );
    proc.send(signal);
    await flush();
    assert.equal(closes, 1);
    assert.deepEqual(proc.exits, [], 'does not exit before the hub has flushed');
    finish();
    await flush();
    assert.deepEqual(proc.exits, [0]);
  });
}

test('on POSIX, SIGHUP is not handled', () => {
  const proc = new FakeProcess();
  onShutdown(async () => {}, { platform: 'linux', source: proc, log: quiet });
  assert.equal(proc.listenerCount('SIGHUP'), 0);
  assert.equal(proc.listenerCount('SIGBREAK'), 0);
  assert.equal(proc.listenerCount('SIGINT'), 1);
  assert.equal(proc.listenerCount('SIGTERM'), 1);
});

test('a second signal exits at once; a failed or stuck close exits 1; handlers can be removed', async () => {
  const twice = new FakeProcess();
  onShutdown(() => new Promise<void>(() => {}), { platform: 'win32', source: twice, log: quiet });
  twice.send('SIGINT');
  twice.send('SIGBREAK');
  assert.deepEqual(twice.exits, [1]);

  const failing = new FakeProcess();
  onShutdown(() => Promise.reject(new Error('disk gone')), { platform: 'linux', source: failing, log: quiet });
  failing.send('SIGTERM');
  await flush();
  assert.deepEqual(failing.exits, [1]);

  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const stuck = new FakeProcess();
    onShutdown(() => new Promise<void>(() => {}), { platform: 'linux', source: stuck, log: quiet, timeoutMs: 8000 });
    stuck.send('SIGINT');
    mock.timers.tick(7999);
    assert.deepEqual(stuck.exits, [], 'still waiting just before the deadline');
    mock.timers.tick(1);
    assert.deepEqual(stuck.exits, [1]);
  } finally {
    mock.timers.reset();
  }

  const removed = new FakeProcess();
  const off = onShutdown(async () => {}, { platform: 'win32', source: removed, log: quiet });
  off();
  for (const s of shutdownSignals('win32')) assert.equal(removed.listenerCount(s), 0);
});

test('a close that throws synchronously exits 1, and a late close does not exit a second time (round 39)', async () => {
  const throwing = new FakeProcess();
  onShutdown(
    (() => {
      throw new Error('synchronous failure');
    }) as unknown as () => Promise<void>,
    { platform: 'linux', source: throwing, log: quiet },
  );
  throwing.send('SIGTERM');
  await flush();
  assert.deepEqual(throwing.exits, [1]);

  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const late = new FakeProcess();
    let finish!: () => void;
    onShutdown(() => new Promise<void>((resolve) => (finish = resolve)), { platform: 'linux', source: late, log: quiet, timeoutMs: 1000 });
    late.send('SIGINT');
    await flush(); // close() has been called and is pending
    mock.timers.tick(1000);
    assert.deepEqual(late.exits, [1], 'the deadline exits 1');
    finish();
    await flush();
    assert.deepEqual(late.exits, [1], 'the close finishing after the deadline does not also exit 0');
  } finally {
    mock.timers.reset();
  }
});

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.ts');

// The hub's own stop deadline (8 s, tested with a mock clock above) is lifted here with
// BATON_STOP_TIMEOUT_MS: on a loaded machine the real stop took longer and the hub exited 1
// (2026-12-19, load ~60). This test is about what a stop keeps, not how fast it is; its
// timeout is a hang guard.
test('SIGINT mid-burst: the hub answers in-flight requests, keeps every accepted publish, exits 0 with a clean log', { skip: process.platform === 'win32', timeout: 300_000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-sigint-'));
  try {
    const child = spawn(process.execPath, ['--import', 'tsx', cli, '--port', '0', '--data', dir], {
      cwd: path.dirname(cli),
      env: { ...process.env, BATON_WRITES_PER_MINUTE: '1000000', BATON_STOP_TIMEOUT_MS: '3600000' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (out += d));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    const output = (pattern: RegExp): Promise<void> =>
      new Promise((resolve, reject) => {
        const check = (): void => {
          if (!pattern.test(out)) return;
          child.stdout.off('data', check);
          child.stderr.off('data', check);
          resolve();
        };
        child.stdout.on('data', check);
        child.stderr.on('data', check);
        child.once('exit', () => reject(new Error(`hub exited before printing ${pattern}:\n${out}`)));
        check();
      });
    await output(/listening on (http:\/\/\S+)/);
    const url = /listening on (http:\/\/\S+)/.exec(out)![1]!;
    const port = Number(new URL(url).port);
    const made = (await (await fetch(url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"s"}' })).json()) as any;

    const accepted: string[] = [];
    let answered = 0;
    const burst = Array.from({ length: 300 }, (_, i) =>
      fetch(url + '/v1/artifacts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${made.token}` },
        body: JSON.stringify({ name: `burst/${i}.md`, content: `# ${i}\n${'x'.repeat(2000)}` }),
      })
        .then((res) => {
          answered++;
          if (res.status === 201) accepted.push(`burst/${i}.md`);
          return res.status;
        })
        .catch(() => 'reset'),
    );
    // One request the hub is provably in the middle of: its headers were parsed (the hub
    // answered 100 Continue) and its body is sent only after the hub has begun stopping.
    const body = JSON.stringify({ name: 'in-flight.md', content: '# sent after the signal' });
    const inflight = net.connect(port, '127.0.0.1');
    let raw = '';
    inflight.setEncoding('utf8').on('data', (d: string) => (raw += d));
    const rawClosed = new Promise<void>((resolve) => inflight.on('close', () => resolve()));
    inflight.on('error', () => {});
    const continued = new Promise<void>((resolve) => {
      const check = (): void => {
        if (raw.includes('100 Continue')) {
          inflight.off('data', check);
          resolve();
        }
      };
      inflight.on('data', check);
    });
    inflight.write(
      `POST /v1/artifacts HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${made.token}\r\nContent-Type: application/json\r\n` +
        `Content-Length: ${Buffer.byteLength(body)}\r\nExpect: 100-continue\r\nConnection: close\r\n\r\n`,
    );
    await continued;

    await new Promise<void>((resolve) => {
      const check = (): void => {
        if (answered >= 20) resolve();
        else setImmediate(check);
      };
      check();
    });
    child.kill('SIGINT');
    await output(/SIGINT received/);
    // write, not end: a half-closed client makes Node abort the request. `Connection: close` ends it after the reply.
    inflight.write(body);
    await rawClosed;
    const outcomes = await Promise.all(burst);
    const code = await exited;

    assert.equal(code, 0, out);
    assert.match(out, /SIGINT received/);
    assert.match(out, /stopped/);
    // The request in progress when the signal came was answered, not cut off.
    assert.match(raw, /HTTP\/1\.1 201/, raw);
    accepted.push('in-flight.md');
    for (const o of outcomes) assert.ok(o === 201 || o === 503 || o === 'reset', `unexpected outcome ${o}`);

    // Everything the hub said it stored is on disk, and the log has no torn record.
    const log = await readFile(path.join(dir, 'spaces', made.space.id, 'log.jsonl'), 'utf8');
    assert.ok(log.endsWith('\n'));
    for (const line of log.split('\n').filter(Boolean)) JSON.parse(line);
    const store = new Store(dir);
    await store.init();
    const stored = new Set(store.list(made.space.id, { limit: 500 }).map((a) => a.name));
    for (const name of accepted) assert.ok(stored.has(name), `${name} was acknowledged with 201 but is missing`);
    for (const a of store.list(made.space.id, { limit: 500 })) await store.readBlob(a);
    const leftovers = (await readdir(path.join(dir, 'blobs'), { recursive: true })).filter((f) => String(f).endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
