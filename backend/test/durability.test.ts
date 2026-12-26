import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { NODE_IO, Store } from '../src/store.js';
import type { DiskIO, StoreEvent } from '../src/store.js';

/**
 * Engine loop 3 (2026-12-11): opt-in `fsync` (StoreOptions.fsync, HubOptions.fsync,
 * BATON_FSYNC=1). Default off. With it on, every byte an acknowledged write depends on is
 * flushed before the call returns, in an order a power cut cannot invert: a blob's data
 * before its name, its name before the log record that points at it, the record before
 * the caller hears success. Real flushes run underneath (NODE_IO), so this also proves
 * they work on this platform, directories included.
 *
 * Loop 4 (2026-12-11): group commit. Records are appended under the space's queue and
 * flushed after it, so concurrent writers share one log flush; directory flushes are
 * shared the same way; a publish of bytes another publish is still flushing waits for
 * that flush. The tests hold flushes open with gates instead of timing anything.
 *
 * Loop 5 (2026-12-11): reads go through `Store.view`, which waits until everything
 * appended is flushed (so no reader sees a record a failed flush takes back), `seq` is
 * the durable one, and a durable start flushes what an earlier run without fsync wrote.
 */

const alice = { user: 'alice', agent: 'claude-code', machine: 'a1' };
const bob = { user: 'bob', agent: 'codex', machine: 'b1' };

/** Real disk I/O that records every write and flush in order. */
class Recorder implements DiskIO {
  readonly ops: string[] = [];
  /** Appends (`append <name or record type>`) and completed gated flushes, in order. */
  readonly timeline: string[] = [];
  failSync = false;
  failTruncate = false;
  /** Path flushes (relative) that fail with EIO. */
  readonly failPaths = new Set<string>();
  /** Whole-file writes (relative, `.TMP` temps as {@link rel} names them) that fail with ENOSPC. */
  readonly failWrites = new Set<string>();
  logSyncs = 0;
  /** Every log flush waits for this first (then may fail with `failSync`). */
  logGate: Promise<void> = Promise.resolve();
  /** Path flushes (relative paths) that wait for a gate. */
  readonly pathGates = new Map<string, Promise<void>>();
  /** Appends of a put record (by artifact name) that wait for a gate before writing. */
  readonly appendGates = new Map<string, Promise<void>>();
  private watchers: { test: () => boolean; resolve: () => void }[] = [];
  constructor(private readonly root: string) {}
  /** Resolve once `test` holds after some operation (checked now and after every one). */
  until(test: () => boolean): Promise<void> {
    if (test()) return Promise.resolve();
    return new Promise((resolve) => this.watchers.push({ test, resolve }));
  }
  private note(op: string, list: string[] = this.ops): void {
    list.push(op);
    this.watchers = this.watchers.filter((w) => (w.test() ? (w.resolve(), false) : true));
  }
  private rel(file: string): string {
    return path.relative(this.root, file).split(path.sep).join('/').replace(/\.[a-z0-9]{6}\.tmp$/, '.TMP');
  }
  /**
   * Test hook run before each append: return how many bytes to write (a short write), throw
   * code 'ENOSPC' for a failed write, or null to append normally.
   */
  appendFault: ((data: Buffer, offset: number) => number | 'ENOSPC' | null) | null = null;
  async append(handle: FileHandle, data: Buffer, offset: number): Promise<number> {
    if (this.appendFault) {
      const r = this.appendFault(data, offset);
      if (r === 'ENOSPC') throw Object.assign(new Error('ENOSPC: injected fault, append'), { code: 'ENOSPC' });
      if (r !== null) return (await handle.write(data, offset, r)).bytesWritten;
    }
    // A record appended after a torn tail is preceded by the store's TORN_BREAK ("#\n").
    const rec = JSON.parse(data.toString('utf8', offset).replace(/^#\n/, '').trim());
    const gate = rec.t === 'put' ? this.appendGates.get(rec.a.name) : undefined;
    if (gate) {
      this.note(`appending ${rec.a.name}`);
      await gate;
    }
    const n = await NODE_IO.append(handle, data, offset);
    this.note(`append ${rec.t}`);
    this.note(`append ${rec.t === 'put' ? rec.a.name : rec.t}`, this.timeline);
    return n;
  }
  /** Every cut-back (`truncate`) waits for this first (then may fail with `failTruncate`). */
  truncateGate: Promise<void> = Promise.resolve();
  async truncate(handle: FileHandle, size: number): Promise<void> {
    this.note('truncate');
    await this.truncateGate;
    if (this.failTruncate) throw Object.assign(new Error('EIO: i/o error, ftruncate'), { code: 'EIO' });
    return NODE_IO.truncate(handle, size);
  }
  write(file: string, data: string | Buffer): Promise<void> {
    const rel = this.rel(file);
    this.note(`write ${rel}`);
    if (this.failWrites.has(rel)) return Promise.reject(Object.assign(new Error('ENOSPC: injected fault, write'), { code: 'ENOSPC' }));
    return NODE_IO.write(file, data);
  }
  async sync(handle: FileHandle): Promise<void> {
    this.logSyncs++;
    this.note('sync log');
    await this.logGate;
    if (this.failSync) throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
    await NODE_IO.sync!(handle);
    this.note('synced log', this.timeline);
  }
  async syncPath(file: string): Promise<void> {
    const rel = this.rel(file) || '.';
    this.note(`sync ${rel}`);
    const gate = this.pathGates.get(rel);
    if (gate) await gate;
    if (this.failPaths.has(rel)) throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' });
    await NODE_IO.syncPath!(file);
    if (gate) this.note(`synced ${rel}`, this.timeline);
  }
  /**
   * A delayed write error on a handle's close (after the handle really closed), as NFS and
   * similar filesystems report it; null for none. `flags` is the handle's open flags.
   */
  closeFault: (flags: string, n: number) => NodeJS.ErrnoException | null = () => null;
  private readonly closes = new Map<string, number>();
  async open(file: string, flags: string, mode?: number): Promise<FileHandle> {
    const handle = await open(file, flags, mode);
    return new Proxy(handle, {
      get: (target, prop, receiver) => {
        if (prop === 'close') {
          return async (): Promise<void> => {
            await target.close();
            const n = (this.closes.get(flags) ?? 0) + 1;
            this.closes.set(flags, n);
            const err = this.closeFault(flags, n);
            if (err) throw err;
          };
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    }) as FileHandle;
  }
}

function deferred(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const blobFile = (dir: string, data: Buffer): string => path.join(dir, 'blobs', sha(data).slice(0, 2), sha(data));
const count = (list: string[], op: string): number => list.filter((x) => x === op).length;

async function tempDir(tag: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `baton-durable-${tag}-`));
}

test('fsync is off by default: no flush calls at all', async () => {
  const dir = await tempDir('off');
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io);
    await store.init();
    assert.equal(store.durable, false);
    const space = (await store.createSpace('s')).space.id;
    const put = await store.put(space, { name: 'a.md', data: Buffer.from('# a\n'), to: 'bob' }, alice);
    await store.ack(space, put.artifact.id, bob);
    assert.deepEqual(
      io.ops.filter((op) => op.startsWith('sync')),
      [],
    );
    await store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('fsync on: data before name, name before the log record, record before success', async () => {
  const dir = await tempDir('order');
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    assert.equal(store.durable, true);
    // An empty data directory: the startup flush has only the two roots and the marker.
    assert.deepEqual(io.ops, ['sync blobs', 'sync spaces', 'write durable.json.TMP', 'sync durable.json.TMP', 'sync .']);
    io.ops.length = 0;
    const space = (await store.createSpace('s')).space.id;
    assert.deepEqual(io.ops, [
      'sync spaces',
      `write spaces/${space}/space.json.TMP`,
      `sync spaces/${space}/space.json.TMP`,
      `sync spaces/${space}`,
    ]);

    io.ops.length = 0;
    const data = Buffer.from('# plan\n');
    const put = await store.put(space, { name: 'plan.md', data, to: 'bob' }, alice);
    const shard = `blobs/${put.artifact.sha256.slice(0, 2)}`;
    assert.deepEqual(io.ops, [
      'sync blobs', // a new shard directory's own entry
      `write ${shard}/${put.artifact.sha256}.TMP`,
      `sync ${shard}/${put.artifact.sha256}.TMP`, // bytes before the rename
      `sync ${shard}`, // the rename before the record that points at it
      'append put',
      'sync log',
      `sync spaces/${space}`, // the log file's own entry, once
    ]);

    // Later records in the same space: one append and one flush each.
    io.ops.length = 0;
    await store.ack(space, put.artifact.id, bob, 'on it');
    assert.deepEqual(io.ops, ['append ack', 'sync log']);

    // The same bytes again under another name: the blob exists, only the record is written.
    io.ops.length = 0;
    await store.put(space, { name: 'copy.md', data }, alice);
    assert.deepEqual(io.ops, ['append put', 'sync log']);
    await store.close();

    // A reopened store has everything, and flushes its first append's entry again.
    const again = new Store(dir, undefined, io, { fsync: true });
    await again.init();
    assert.equal(again.get(space, put.artifact.id).acks?.[0]?.note, 'on it');
    io.ops.length = 0;
    await again.share(space, put.artifact.id);
    assert.deepEqual(io.ops, ['append share', 'sync log', `sync spaces/${space}`]);
    await again.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('fsync on: concurrent writers share one log flush, and events go out in order after it', async () => {
  const dir = await tempDir('group');
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    const events: StoreEvent[] = [];
    store.on('event', (e: StoreEvent) => events.push(e));

    // Hold the first log flush open while 16 publishes append behind it.
    const held = deferred();
    io.logGate = held.promise;
    const puts = Array.from({ length: 16 }, (_, i) => store.put(space, { name: `d/${i}.md`, data: Buffer.from(`# ${i}\n`) }, alice));
    await io.until(() => count(io.ops, 'append put') === 16);
    assert.equal(io.logSyncs, 1, 'one flush is running (it started for the first record)');
    assert.equal(events.length, 0, 'no event before its record is flushed');
    held.open();
    const done = await Promise.all(puts);
    // The running flush covered the first record; one more covered the other fifteen.
    assert.equal(io.logSyncs, 2, 'sixteen concurrent publishes, two log flushes');
    assert.deepEqual(
      events.map((e) => e.seq),
      Array.from({ length: 16 }, (_, i) => i + 1),
      'events in sequence order, each once',
    );
    assert.deepEqual(done.map((d) => d.artifact.seq).sort((x, y) => x - y), events.map((e) => e.seq));

    // A lone writer still pays exactly one flush, with no delay.
    await store.ack(space, done[0]!.artifact.id, bob);
    assert.equal(io.logSyncs, 3);
    await store.close();

    const again = new Store(dir);
    await again.init();
    assert.equal(again.list(space, { limit: 100 }).length, 16);
    assert.equal(again.seq(space), 17);
    await again.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('fsync on: no 201 and no event before the flush that covers the record; a delete keeps the blob until then', async () => {
  const dir = await tempDir('reply');
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    const app = createApp(store, { writesPerMinute: 1e9 });
    const call = (method: string, p: string, body?: unknown, token?: string): Promise<Response> =>
      Promise.resolve(
        app.request(p, {
          method,
          headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
    const made = (await (await call('POST', '/v1/spaces', { name: 's' })).json()) as any;
    const events: StoreEvent[] = [];
    store.on('event', (e: StoreEvent) => events.push(e));

    // The publish appends, its flush starts and is held. A second publish then gets
    // through the same space's queue and appends too, which proves the first one's
    // request handling has long finished everything it does before replying.
    const held = deferred();
    io.logGate = held.promise;
    let replied = false;
    const first = call('POST', '/v1/artifacts', { name: 'one.md', content: '# one\n' }, made.token).then((r) => {
      replied = true;
      io.timeline.push('reply one.md');
      return r;
    });
    await io.until(() => io.ops.includes('sync log'));
    const second = call('POST', '/v1/artifacts', { name: 'two.md', content: '# two\n' }, made.token);
    await io.until(() => io.timeline.includes('append two.md'));
    assert.equal(replied, false, 'no reply while the record is not on stable storage');
    assert.equal(events.length, 0, 'no live event either');
    held.open();
    const res = await first;
    assert.equal(res.status, 201);
    assert.equal((await second).status, 201);
    assert.ok(io.timeline.indexOf('synced log') < io.timeline.indexOf('reply one.md'), io.timeline.join(', '));
    assert.deepEqual(events.map((e) => e.type), ['published', 'published']);

    // A delete: the blob stays until the delete record is flushed (else a power cut
    // could keep the old record and lose its bytes).
    const id = ((await res.json()) as any).artifact.id as string;
    const blob = blobFile(dir, Buffer.from('# one\n'));
    const heldDel = deferred();
    io.logGate = heldDel.promise;
    const syncsBefore = io.logSyncs;
    let deleted = false;
    const del = call('DELETE', `/v1/artifacts/${id}`, undefined, made.token).then((r) => {
      deleted = true;
      return r;
    });
    await io.until(() => io.logSyncs > syncsBefore);
    assert.equal(existsSync(blob), true, 'bytes kept while the delete is unflushed');
    assert.equal(deleted, false);
    heldDel.open();
    assert.equal((await del).status, 200);
    assert.equal(existsSync(blob), false, 'bytes removed once the delete is durable');
    await store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('fsync on: a publish of bytes another publish is still flushing waits for that flush', async () => {
  const dir = await tempDir('samebytes');
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    const same = Buffer.from('# shared bytes\n');
    const shard = `blobs/${sha(same).slice(0, 2)}`;
    // Other bytes in another shard, so their directory flush is not the held one.
    let n = 0;
    let other = Buffer.from(`# other ${n}\n`);
    while (sha(other).slice(0, 2) === sha(same).slice(0, 2)) other = Buffer.from(`# other ${++n}\n`);

    // Publish A renames the blob into place; its directory flush is held.
    const held = deferred();
    io.pathGates.set(shard, held.promise);
    const a = store.put(space, { name: 'a.md', data: same }, alice);
    await io.until(() => io.ops.includes(`sync ${shard}`));
    assert.equal(existsSync(blobFile(dir, same)), true, 'the name is visible before it is flushed');
    // B publishes the same bytes. Before loop 4 it saw the file, skipped the blob and
    // appended at once. C (other bytes, started after B) appends meanwhile; then A's
    // flush is let go.
    const b = store.put(space, { name: 'b.md', data: same }, bob);
    const c = store.put(space, { name: 'c.md', data: other }, bob);
    await io.until(() => io.timeline.includes('append c.md') || io.timeline.includes('append b.md'));
    held.open();
    await Promise.all([a, b, c]);
    const t = io.timeline;
    assert.ok(t.indexOf(`synced ${shard}`) >= 0, t.join(', '));
    assert.ok(t.indexOf('append b.md') > t.indexOf(`synced ${shard}`), `B's record waits for A's directory flush: ${t.join(', ')}`);
    assert.ok(t.indexOf('append b.md') > t.indexOf('append c.md'), t.join(', '));
    assert.equal(count(io.ops, `write ${shard}/${sha(same)}.TMP`), 1, 'the bytes were written once');
    await store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('fsync on: a failed shared flush fails every waiter, leaves log and memory as before, and pauses writes until restart', async () => {
  const dir = await tempDir('fail');
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    const app = createApp(store, { writesPerMinute: 1e9 });
    const made = await store.createSpace('s');
    const space = made.space.id;
    const first = await store.put(space, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
    const log = path.join(dir, 'spaces', space, 'log.jsonl');
    const before = await readFile(log, 'utf8');
    const events: StoreEvent[] = [];
    store.on('event', (e: StoreEvent) => events.push(e));

    // Four writers append behind one held flush, which then fails.
    const held = deferred();
    io.logGate = held.promise;
    const names = ['b', 'c', 'd', 'e'];
    const outcomes = names.map((x) =>
      store.put(space, { name: `${x}.md`, data: Buffer.from(`# ${x}\n`) }, alice).then(
        () => 'saved',
        (err: { code?: string; status?: number }) => `${err.status} ${err.code}`,
      ),
    );
    await io.until(() => count(io.ops, 'append put') === 5);
    io.failSync = true;
    held.open();
    assert.deepEqual(await Promise.all(outcomes), names.map(() => '503 storage_failed'), 'every waiter hears it');
    io.failSync = false;

    assert.equal(await readFile(log, 'utf8'), before, 'the unflushed records were cut back off');
    assert.deepEqual(store.list(space, {}).map((a) => a.name), ['a.md'], 'memory matches the log again');
    assert.equal(store.seq(space), 1);
    assert.equal(events.length, 0, 'no event for a write that failed');
    for (const x of names) assert.equal(existsSync(blobFile(dir, Buffer.from(`# ${x}\n`))), false, `no orphan blob for ${x}.md`);

    // The space takes no more writes (after a failed fsync the page cache cannot be
    // trusted); reads keep working; the HTTP answer is 503.
    await assert.rejects(store.ack(space, first.artifact.id, bob), { code: 'storage_failed' });
    const res = await app.request('/v1/artifacts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${made.token}` },
      body: JSON.stringify({ name: 'f.md', content: '# f\n' }),
    });
    assert.equal(res.status, 503);
    assert.equal(((await res.json()) as any).error.code, 'storage_failed');
    assert.equal(store.get(space, first.artifact.id).name, 'a.md');
    await store.close();

    // A restart replays what the disk holds and takes writes again.
    const again = new Store(dir, undefined, io, { fsync: true });
    await again.init();
    await again.put(space, { name: 'g.md', data: Buffer.from('# g\n') }, alice);
    assert.deepEqual(again.list(space, {}).map((a) => a.name).sort(), ['a.md', 'g.md']);
    await again.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('fsync on: when the cut-back after a failed flush fails, memory still holds only flushed records (round 3 fault fuzz), and a restart does not replay them (review 2026-12-13)', async () => {
  // Round 3: the reload replayed the whole file, so a publish that had answered 503
  // storage_failed was listed until (and after) the restart. The fix reloads the flushed
  // prefix and, when ftruncate fails, rewrites the log as that prefix.
  // Review 2026-12-13: when the rewrite fails too, a sidecar (`log.cut.json`) names the bytes
  // of the failed writes, written before the 503 goes out; replay skips them while they still
  // match, and the startup compaction then drops them and the sidecar. Only when that write
  // fails as well does the store warn that a restart may replay them.
  for (const variant of ['rewrite', 'sidecar', 'nothing works'] as const) {
    const dir = await tempDir('cutback');
    const { warn, error } = console;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
    console.error = () => {};
    try {
      const io = new Recorder(dir);
      const store = new Store(dir, undefined, io, { fsync: true });
      await store.init();
      const space = (await store.createSpace('s')).space.id;
      await store.put(space, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
      const log = path.join(dir, 'spaces', space, 'log.jsonl');
      const cutFile = path.join(dir, 'spaces', space, 'log.cut.json');
      const before = await readFile(log, 'utf8');

      const held = deferred();
      io.logGate = held.promise;
      const b = store.put(space, { name: 'b.md', data: Buffer.from('# b\n') }, alice).then(
        () => 'saved',
        (err: { status?: number; code?: string }) => `${err.status} ${err.code}`,
      );
      await io.until(() => count(io.ops, 'append put') === 2);
      io.failSync = true;
      io.failTruncate = true;
      // The second chance, rewriting the log as its flushed prefix, fails as well.
      if (variant !== 'rewrite') io.failPaths.add(`spaces/${space}/log.jsonl.TMP`);
      if (variant === 'nothing works') io.failPaths.add(`spaces/${space}/log.cut.json.TMP`);
      held.open();
      assert.equal(await b, '503 storage_failed', variant);
      assert.deepEqual((await store.view(space, () => store.list(space))).map((a) => a.name), ['a.md'], 'the failed publish is not served');
      assert.equal(store.seq(space), 1);
      const replayWarning = warnings.some((w) => w.includes('a restart may replay writes that were reported as failed'));
      assert.equal(replayWarning, variant === 'nothing works', `${variant}: the operator is told only when nothing worked`);
      if (variant === 'rewrite') assert.equal(await readFile(log, 'utf8'), before, 'the log was rewritten as its flushed prefix');
      if (variant === 'sidecar') {
        assert.notEqual(await readFile(log, 'utf8'), before, 'the failed record is still in the log');
        assert.ok(existsSync(cutFile), 'the sidecar names it');
      }
      await store.close();
      if (variant === 'nothing works') continue;

      const again = new Store(dir, undefined, new Recorder(dir), { fsync: true });
      await again.init();
      assert.deepEqual(again.list(space).map((a) => a.name), ['a.md'], `${variant}: a restart does not bring it back`);
      assert.equal(again.seq(space), 1);
      assert.equal(existsSync(cutFile), false, 'the startup compaction dropped the failed bytes and the sidecar');
      await again.put(space, { name: 'c.md', data: Buffer.from('# c\n') }, alice);
      await again.close();
      const third = new Store(dir);
      await third.init();
      assert.deepEqual(third.list(space).map((a) => a.name), ['c.md', 'a.md'], 'later writes replay normally');
      assert.deepEqual(third.list(space).map((a) => a.seq), [2, 1]);
      await third.close();
    } finally {
      console.warn = warn;
      console.error = error;
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('fsync on: overlapping log cuts are all skipped on replay, so a failed write behind an earlier cut never comes back (round 40)', async () => {
  // Found by test/store-faults.test.ts (seed 5, fsync on): "space … seq 1 before restart, 2
  // after". A publish's record landed whole but its close failed (delayed ENOSPC → 507
  // disk_full) and the cut-back failed too, leaving the record in the log and a cut from the
  // last durable byte (P) to the end of that record (Q) in log.cut.json. An ack appended after
  // it, behind a TORN_BREAK, and its flush failed (503 storage_failed); the cut-back failed
  // again (ftruncate and the rewrite), so the sidecar got a second cut from the same P to the
  // end of the ack (R), covering the first cut. Replay took the first cut and skipped the
  // wider one as "overlapping", leaving [Q, R) — the ack — to be replayed: a write reported
  // 503 was applied after the restart. The union of every matching cut is now removed.
  const dir = await tempDir('cuts-overlap');
  const { error } = console;
  console.error = () => {};
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    const a = await store.put(space, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
    const log = path.join(dir, 'spaces', space, 'log.jsonl');
    const cutFile = path.join(dir, 'spaces', space, 'log.cut.json');
    const p = (await readFile(log)).length;
    assert.equal(store.seq(space), 1);

    // A record written whole whose close fails, with its cut-back failing too: it stays in the
    // log, named by the sidecar, and is not applied in memory.
    let failAppendClose = false;
    io.closeFault = (flags) => {
      if (flags !== 'a' || !failAppendClose) return null;
      failAppendClose = false;
      return Object.assign(new Error('ENOSPC: injected delayed write error'), { code: 'ENOSPC' });
    };
    io.failTruncate = true;
    failAppendClose = true;
    await assert.rejects(
      store.put(space, { name: 'b.md', data: Buffer.from('# b\n') }, alice),
      (err: unknown) => (err as { status?: number; code?: string }).status === 507 && (err as { code?: string }).code === 'disk_full',
    );
    assert.equal(store.seq(space), 1);
    assert.deepEqual(store.list(space).map((x) => x.name), ['a.md']);
    const q = (await readFile(log)).length;
    assert.ok(q > p, 'the record whose close failed is still in the log');
    const first = JSON.parse(await readFile(cutFile, 'utf8')) as { cuts: { from: number; to: number }[] };
    assert.deepEqual(first.cuts.map((c) => [c.from, c.to]), [[p, q]], 'the sidecar names it');

    // The ack after it lands behind a TORN_BREAK. Its flush fails and the cut-back fails again
    // (ftruncate and the rewrite), so the sidecar gets a wider cut starting at the same P.
    io.failSync = true;
    io.failPaths.add(`spaces/${space}/log.jsonl.TMP`);
    await assert.rejects(store.ack(space, a.artifact.id, bob), { code: 'storage_failed' });
    const r = (await readFile(log)).length;
    assert.ok(r > q + 2, 'the ack landed behind the TORN_BREAK');
    assert.equal(store.seq(space), 1, 'in memory the ack was not applied');
    assert.equal(store.get(space, a.artifact.id).acks?.length, 0);
    const cuts = JSON.parse(await readFile(cutFile, 'utf8')) as { cuts: { from: number; to: number }[] };
    assert.deepEqual(cuts.cuts.map((c) => [c.from, c.to]), [[p, q], [p, r]], 'an overlapping, wider cut');
    await store.close();

    // A restart removes both ranges: the ack that answered 503 stays gone and seq is unchanged.
    const again = new Store(dir, undefined, new Recorder(dir), { fsync: true });
    await again.init();
    assert.equal(again.seq(space), 1, 'a restart does not apply the ack that answered 503');
    assert.deepEqual(again.list(space).map((x) => x.name), ['a.md']);
    assert.equal(again.get(space, a.artifact.id).acks?.length, 0);
    assert.equal(existsSync(cutFile), false, 'the startup compaction dropped the cut bytes and the sidecar');
    await again.put(space, { name: 'c.md', data: Buffer.from('# c\n') }, alice);
    await again.close();

    const third = new Store(dir);
    await third.init();
    assert.deepEqual(third.list(space).map((x) => x.name).sort(), ['a.md', 'c.md']);
    assert.deepEqual(third.list(space).map((x) => x.seq).sort(), [1, 2]);
    await third.close();
  } finally {
    console.error = error;
    await rm(dir, { recursive: true, force: true });
  }
});

test('a log cut that starts at a TORN_BREAK does not glue the unterminated line to the next record on replay (round 40)', async () => {
  // Found by test/store-faults.test.ts (seed 5, fsync on, with timing jitter). A publish
  // short-wrote its record without its newline and was reported failed; the cut-back failed,
  // so the unterminated line stayed. The next append (an ack) landed behind a TORN_BREAK
  // ("#\n"), its close failed and its cut-back failed too, so log.cut.json named the range
  // starting at that TORN_BREAK — mid-line, right after the unterminated record. A publish
  // after the cut succeeded. On restart, deleting the cut range joined the unterminated line
  // to that publish's record: both parsed as one broken line, so the acknowledged publish
  // was silently dropped. Each cut range is now replaced by a line no record parses.
  const dir = await tempDir('cut-break');
  const { warn, error } = console;
  console.warn = () => {};
  console.error = () => {};
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io); // fsync off: the append failures alone write the sidecar
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    const a = await store.put(space, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
    const log = path.join(dir, 'spaces', space, 'log.jsonl');
    const cutFile = path.join(dir, 'spaces', space, 'log.cut.json');

    // b.md: a short write lands the record without its trailing newline; the next write fails
    // ENOSPC and the cut-back fails, so the unterminated line stays and tornTail is set.
    io.failTruncate = true;
    io.appendFault = (data, offset) => (offset === 0 ? data.length - 1 : 'ENOSPC');
    await assert.rejects(
      store.put(space, { name: 'b.md', data: Buffer.from('# b\n') }, alice),
      (err: unknown) => (err as { status?: number; code?: string }).status === 507,
    );
    io.appendFault = null;
    const tornEnd = (await readFile(log)).length;
    assert.equal((await readFile(log))[tornEnd - 1], '}'.charCodeAt(0), 'the failed record stopped before its newline');

    // The ack lands behind a TORN_BREAK; its close fails and its cut-back fails, so the
    // sidecar names [#\n + the ack record], starting mid-line right after the torn one.
    let failClose = false;
    io.closeFault = (flags) => {
      if (flags !== 'a' || !failClose) return null;
      failClose = false;
      return Object.assign(new Error('ENOSPC: injected delayed write error'), { code: 'ENOSPC' });
    };
    failClose = true;
    await assert.rejects(
      store.ack(space, a.artifact.id, bob),
      (err: unknown) => (err as { status?: number; code?: string }).status === 507,
    );
    const cutEnd = (await readFile(log)).length;
    const bytes = await readFile(log);
    assert.equal(bytes.subarray(tornEnd, tornEnd + 2).toString(), '#\n', 'the cut starts at the TORN_BREAK');
    const cuts = JSON.parse(await readFile(cutFile, 'utf8')) as { cuts: { from: number; to: number }[] };
    assert.deepEqual(cuts.cuts.map((c) => [c.from, c.to]), [[tornEnd, cutEnd]]);

    await store.close();

    // The next start replays with the cut (covering the ack) and cannot compact, so the cut
    // and its bytes stay; it sees the log ending in a newline, so the publish that follows
    // lands right after the cut with no TORN_BREAK of its own.
    const next = new Recorder(dir);
    next.failWrites.add(`spaces/${space}/log.jsonl.TMP`);
    const restarted = new Store(dir, undefined, next);
    await restarted.init();
    assert.ok(existsSync(cutFile), 'compaction failed, so the cut sidecar is still needed');
    assert.equal(restarted.seq(space), 1);
    const c = await restarted.put(space, { name: 'c.md', data: Buffer.from('# c\n') }, alice);
    await restarted.close();
    assert.equal(c.artifact.seq, 2);
    assert.equal((await readFile(log))[cutEnd], '{'.charCodeAt(0), 'the publish lands directly after the cut');

    const again = new Store(dir);
    await again.init();
    assert.deepEqual(
      again.list(space).map((x) => x.name).sort(),
      ['a.md', 'c.md'],
      'the unterminated line neither comes back nor swallows the publish after the cut',
    );
    assert.equal(again.seq(space), 2);
    assert.equal(again.get(space, a.artifact.id).acks?.length, 0, 'the ack that answered 507 was not applied');
    assert.equal(existsSync(cutFile), false, 'the compaction dropped the cut bytes and the sidecar');
    await again.close();
  } finally {
    console.warn = warn;
    console.error = error;
    await rm(dir, { recursive: true, force: true });
  }
});

test('a log cut sidecar is honoured only while its bytes match, and kept until a compaction succeeds (review 2026-12-13)', async () => {
  const dir = await tempDir('sidecar');
  const { warn } = console;
  console.warn = () => {};
  try {
    const store = new Store(dir);
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    await store.put(space, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
    const log = path.join(dir, 'spaces', space, 'log.jsonl');
    const from = (await readFile(log)).length;
    await store.put(space, { name: 'b.md', data: Buffer.from('# b\n') }, alice);
    await store.close();
    const bytes = await readFile(log);
    const cutFile = path.join(dir, 'spaces', space, 'log.cut.json');
    const cut = { from, to: bytes.length, sha256: sha(bytes.subarray(from)) };

    // Stale: the bytes it names are not what the log holds there. Ignored, then removed.
    await writeFile(cutFile, JSON.stringify({ cuts: [{ ...cut, sha256: sha(Buffer.from('other')) }] }));
    const stale = new Store(dir);
    await stale.init();
    assert.deepEqual(stale.list(space).map((a) => a.name), ['b.md', 'a.md']);
    assert.equal(existsSync(cutFile), false);
    await stale.close();

    // Matching, but the compaction that would drop the bytes cannot write: the sidecar
    // stays and keeps working; later appends replay.
    await writeFile(cutFile, JSON.stringify({ cuts: [cut] }));
    const noRoom: DiskIO = { ...NODE_IO, write: async () => Promise.reject(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })) };
    const full = new Store(dir, undefined, noRoom);
    await full.init();
    assert.deepEqual(full.list(space).map((a) => a.name), ['a.md']);
    assert.ok(existsSync(cutFile));
    await full.put(space, { name: 'c.md', data: Buffer.from('# a\n') }, alice);
    await full.close();
    const later = new Store(dir);
    await later.init();
    assert.deepEqual(later.list(space).map((a) => a.name), ['c.md', 'a.md']);
    assert.equal(existsSync(cutFile), false, 'compacted, so the sidecar is gone');
    await later.close();
    const last = new Store(dir);
    await last.init();
    assert.deepEqual(last.list(space).map((a) => a.name), ['c.md', 'a.md']);
    await last.close();
  } finally {
    console.warn = warn;
    await rm(dir, { recursive: true, force: true });
  }
});

test('fsync on: a durable start flushes a log-cut sidecar an earlier run without fsync left, before the space directory (round 41)', async () => {
  // flushExisting exists so a durable start does not acknowledge new writes over data an earlier
  // run without fsync left in the page cache. The log-cut sidecar is part of that data: its cuts
  // are what keeps a write that answered 503 from replaying after a restart. It used to be the
  // one file in a space directory skipped (its name was flushed with the directory, not its bytes).
  const dir = await tempDir('sidecar-startup');
  const { warn } = console;
  console.warn = () => {};
  try {
    const plain = new Store(dir);
    await plain.init();
    const space = (await plain.createSpace('s')).space.id;
    await plain.put(space, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
    const log = path.join(dir, 'spaces', space, 'log.jsonl');
    const from = (await readFile(log)).length;
    await plain.put(space, { name: 'b.md', data: Buffer.from('# b\n') }, alice);
    await plain.close();
    const bytes = await readFile(log);
    const cutFile = path.join(dir, 'spaces', space, 'log.cut.json');
    const cut = { from, to: bytes.length, sha256: sha(bytes.subarray(from)) };
    await writeFile(cutFile, JSON.stringify({ cuts: [cut] }) + '\n');
    assert.equal(existsSync(path.join(dir, 'durable.json')), false);

    const io = new Recorder(dir);
    const durable = new Store(dir, undefined, io, { fsync: true });
    await durable.init();
    const syncs = io.ops.filter((op) => op.startsWith('sync '));
    const at = (op: string): number => {
      const i = syncs.indexOf(op);
      assert.ok(i >= 0, `${op} in ${syncs.join(', ')}`);
      return i;
    };
    assert.ok(at(`sync spaces/${space}/log.jsonl`) < at(`sync spaces/${space}/log.cut.json`), 'the sidecar is flushed after the log');
    assert.ok(at(`sync spaces/${space}/log.cut.json`) < at(`sync spaces/${space}`), 'its bytes before the directory entry');
    assert.ok(at(`sync spaces/${space}`) < at('sync spaces'));
    assert.ok(io.ops.indexOf(`sync spaces/${space}/log.cut.json`) < io.ops.indexOf('write durable.json.TMP'), 'the sidecar before the marker');
    // The cut was applied, and the startup compaction then dropped its bytes and the sidecar.
    assert.deepEqual(durable.list(space).map((a) => a.name), ['a.md']);
    assert.equal(existsSync(cutFile), false);
    await durable.close();

    // A sidecar that cannot be flushed refuses the durable start, like a log that cannot be.
    await new Store(dir).init();
    const now = await readFile(log);
    await writeFile(cutFile, JSON.stringify({ cuts: [{ from: 0, to: now.length, sha256: sha(now) }] }) + '\n');
    const failing = new Recorder(dir);
    failing.failPaths.add(`spaces/${space}/log.cut.json`);
    await assert.rejects(new Store(dir, undefined, failing, { fsync: true }).init(), /BATON_FSYNC/);
    assert.equal(existsSync(path.join(dir, 'durable.json')), false);
  } finally {
    console.warn = warn;
    await rm(dir, { recursive: true, force: true });
  }
});

test('a log-cut sidecar with overlapping, nested, duplicate, reversed and out-of-range cuts removes exactly the recorded bytes (round 41)', async () => {
  // The union of matching cuts, each replaced by TORN_BREAK: a sidecar listing them in any order,
  // with duplicates, ranges inside others, reversed or negative ranges, ranges past the end of
  // the log, a wrong hash and entries that are not cuts. A cut that covers b.md and the ack on
  // a.md removes both and keeps a.md; a cut with room to compact keeps the log byte-exact, and
  // one whose compaction fails keeps the sidecar working while new records append after the cuts.
  const dir = await tempDir('cuts-mixed');
  const { warn } = console;
  console.warn = () => {};
  try {
    const store = new Store(dir);
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    const a = await store.put(space, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
    await store.ack(space, a.artifact.id, bob);
    await store.put(space, { name: 'b.md', data: Buffer.from('# b\n') }, alice);
    const log = path.join(dir, 'spaces', space, 'log.jsonl');
    const cutFile = path.join(dir, 'spaces', space, 'log.cut.json');
    await store.close();
    const bytes = await readFile(log);
    const lines = bytes.toString('utf8').split('\n').filter(Boolean);
    const off = [0];
    for (const l of lines) off.push(off[off.length - 1]! + Buffer.byteLength(l) + 1);
    assert.equal(off[3], bytes.length);
    // Records: put a.md [0, off[1]), the ack on a.md [off[1], off[2]), put b.md [off[2], off[3]).
    const from = off[2]!;
    const to = off[3]!;
    const cut = (f: number, t: number, buf = bytes) => ({ from: f, to: t, sha256: sha(buf.subarray(f, t)) });
    const cuts = [
      cut(from + 100, to), // the tail of b.md
      cut(from, from + 200), // its head, overlapping the tail
      cut(from + 50, to - 10), // the middle, overlapping both (the union is all of b.md)
      cut(from, from + 200), // a duplicate
      cut(from + 120, from + 150), // nested inside
      { ...cut(from, to), from: to, to: from }, // reversed
      { ...cut(from, to), from: -1 }, // negative
      { from: from, to: from, sha256: sha(Buffer.alloc(0)) }, // empty
      { ...cut(from, to), to: bytes.length + 100 }, // past the end
      { ...cut(from, to), sha256: 'a'.repeat(64) }, // wrong hash
      null, 7, 'cut', [], { from: '1', to: '2', sha256: 'aa' }, { from, to }, // not cuts
    ];
    await writeFile(cutFile, JSON.stringify({ cuts }) + '\n');

    // Compaction cannot write, so the sidecar stays and a new record appends after the cut bytes.
    const noRoom: DiskIO = { ...NODE_IO, write: async () => Promise.reject(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })) };
    const full = new Store(dir, undefined, noRoom);
    await full.init();
    assert.deepEqual(full.list(space).map((x) => x.name), ['a.md']);
    assert.equal(full.get(space, a.artifact.id).acks?.length, 1, 'the ack on a.md is kept');
    assert.equal(full.seq(space), 2, 'put a.md (1) and its ack (2); the cut put b.md (3) does not count');
    assert.ok(existsSync(cutFile), 'compaction failed, so the sidecar stays');
    const c = await full.put(space, { name: 'c.md', data: Buffer.from('# a\n') }, alice); // same bytes as a.md: no blob write
    assert.equal(c.artifact.seq, 3);
    await full.close();

    // A start with room applies the same cuts again, keeps c.md (appended after them) and compacts.
    const again = new Store(dir);
    await again.init();
    assert.deepEqual(again.list(space).map((x) => x.name).sort(), ['a.md', 'c.md']);
    assert.equal(again.seq(space), 3);
    assert.equal(again.get(space, a.artifact.id).acks?.length, 1);
    assert.equal(existsSync(cutFile), false, 'compacted, so the sidecar is gone');
    const events = (await again.activity(space)).events.map((e) => e.name ?? '').join(' ');
    assert.ok(!events.includes('b.md'), `no event for the cut b.md: ${events}`);
    await again.close();

    // A third start has nothing left to skip and still lists both acknowledged publishes.
    const third = new Store(dir);
    await third.init();
    assert.deepEqual(third.list(space).map((x) => x.name).sort(), ['a.md', 'c.md']);
    assert.equal(third.seq(space), 3);
    await third.close();
  } finally {
    console.warn = warn;
    await rm(dir, { recursive: true, force: true });
  }
});

test('a corrupt or unreadable log-cut sidecar is ignored and removed, and never stops the space loading (round 41)', async () => {
  const dir = await tempDir('cuts-corrupt');
  const { warn } = console;
  console.warn = () => {};
  try {
    const store = new Store(dir);
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    await store.put(space, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
    await store.put(space, { name: 'b.md', data: Buffer.from('# b\n') }, alice);
    const log = path.join(dir, 'spaces', space, 'log.jsonl');
    const cutFile = path.join(dir, 'spaces', space, 'log.cut.json');
    await store.close();
    const base = await readFile(log);
    const cases: [string, string][] = [
      ['invalid JSON', '{ not json'],
      ['empty file', ''],
      ['null', 'null'],
      ['a list', '[1, 2, 3]'],
      ['cuts is not a list', JSON.stringify({ cuts: { from: 0, to: 1, sha256: 'aa' } })],
      ['garbage entries', JSON.stringify({ cuts: [null, 5, 'x', [], { from: '0', to: '1' }, { from: 0, to: 1.5, sha256: 'aa' }] })],
    ];
    for (const [label, text] of cases) {
      await writeFile(log, base);
      await rm(cutFile, { recursive: true, force: true });
      await writeFile(cutFile, text);
      const s = new Store(dir);
      await s.init();
      assert.deepEqual(s.list(space).map((x) => x.name).sort(), ['a.md', 'b.md'], label);
      assert.equal(s.seq(space), 2, label);
      assert.equal(existsSync(cutFile), false, `${label}: ignored, then removed as stale`);
      await s.close();
    }
    // Something that is not a file in the sidecar's place (a folder): unreadable, the log still loads.
    await writeFile(log, base);
    await rm(cutFile, { recursive: true, force: true });
    await mkdir(cutFile);
    const s = new Store(dir);
    await s.init();
    assert.deepEqual(s.list(space).map((x) => x.name).sort(), ['a.md', 'b.md']);
    assert.equal(s.seq(space), 2);
    assert.deepEqual(s.get(space, s.list(space).find((x) => x.name === 'b.md')!.id).acks, []);
    await s.close();
    await rm(cutFile, { recursive: true, force: true });
  } finally {
    console.warn = warn;
    await rm(dir, { recursive: true, force: true });
  }
});

test('fsync on: a failed publish of the same bytes cannot drop the blob of a delete still waiting for its flush (round 3 fault fuzz)', async () => {
  // Found by test/store-faults.test.ts (seed 34): the delete released the blob's reference
  // when it was applied and left the unlink for after its flush, but a failed publish of the
  // same bytes in another space saw no reference and no pin and removed the file. The
  // delete's flush then failed, the space was reloaded with the artifact live, and its
  // content was gone (500 blob_missing).
  const dir = await tempDir('release');
  const { error } = console;
  console.error = () => {};
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    const a = (await store.createSpace('a')).space.id;
    const b = (await store.createSpace('b')).space.id;
    const bytes = Buffer.from('# shared bytes\n');
    const kept = await store.put(a, { name: 'x.md', data: bytes }, alice);

    const held = deferred();
    io.logGate = held.promise;
    const removal = store.remove(a, kept.artifact.id, alice).then(
      () => 'deleted',
      (err: { status?: number; code?: string }) => `${err.status} ${err.code}`,
    );
    // Applied and waiting for its (held) flush.
    await io.until(() => count(io.ops, 'append del') === 1 && count(io.ops, 'sync log') === 2);
    // The same bytes, published elsewhere, fail while the delete waits for its flush.
    const rel = path.relative(dir, blobFile(dir, bytes)).split(path.sep).join('/');
    io.failPaths.add(rel);
    await assert.rejects(store.put(b, { name: 'y.md', data: bytes }, bob));
    io.failPaths.delete(rel);
    // Then the delete's flush fails, so the artifact stays.
    io.failSync = true;
    held.open();
    assert.equal(await removal, '503 storage_failed');
    const back = await store.view(a, () => store.get(a, kept.artifact.id));
    assert.deepEqual(await store.readBlob(back), bytes, 'the artifact the failed delete left in place still has its content');
    await store.close();
  } finally {
    console.error = error;
    await rm(dir, { recursive: true, force: true });
  }
});

test('fsync on: a writer still inside the queue when a flush fails leaves no pending event behind (seq stays durable)', async () => {
  // Found by a gate run under load (2026-12-12): the waiter that sees the failure clears the
  // pending events at once, but a writer still inside the queue (appended, not yet finished)
  // queued its event after that, so `seq` (one below the oldest pending event) kept pointing
  // past the cut-back log until a restart. Here that writer's append is held open on purpose.
  const dir = await tempDir('late');
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    await store.put(space, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
    assert.equal(store.seq(space), 1);

    const flush = deferred();
    io.logGate = flush.promise;
    const late = deferred();
    io.appendGates.set('c.md', late.promise);
    const outcome = (p: Promise<unknown>) => p.then(() => 'saved', (err: { status?: number; code?: string }) => `${err.status} ${err.code}`);
    const b = outcome(store.put(space, { name: 'b.md', data: Buffer.from('# b\n') }, alice));
    const c = outcome(store.put(space, { name: 'c.md', data: Buffer.from('# c\n') }, alice));
    // B appended and waits on the held flush; C is inside the queue, its append held.
    await io.until(() => io.ops.includes('sync log') && io.ops.includes('appending c.md'));
    io.failSync = true;
    flush.open();
    // B hears the failure and starts the recovery, which queues behind C; then C appends and finishes.
    await io.until(() => io.ops.includes('sync log'));
    await settle();
    late.open();
    assert.deepEqual(await Promise.all([b, c]), ['503 storage_failed', '503 storage_failed']);
    io.failSync = false;

    assert.deepEqual(store.list(space, {}).map((a) => a.name), ['a.md']);
    assert.equal(store.seq(space), 1, 'seq is the durable one, not past the cut-back log');
    await store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('fsync on: seq and a new stream\'s hello stay durable while a failed flush is being recovered (review 2026-12-13)', async () => {
  // Found by the 2026-12-13 review. The first waiter to see a failed flush cleared the pending
  // events at once, but the space was swapped for its reloaded state only after the cut-back
  // and the re-read (disk I/O). In between, `seq()` (one below the oldest pending event, or
  // the state's own counter when none is pending) returned the counter of the failed records,
  // so a stream opened then said `hello` with a seq a restart would not replay. A writer still
  // inside the queue (R2-5's case) pushed it further. Here the cut-back is held open.
  const dir = await tempDir('recovering');
  const { error } = console;
  console.error = () => {};
  const stop = new AbortController();
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    const app = createApp(store, { writesPerMinute: 1e9, signal: stop.signal });
    const made = await store.createSpace('s');
    const space = made.space.id;
    await store.put(space, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
    assert.equal(store.seq(space), 1);

    const flush = deferred();
    io.logGate = flush.promise;
    const cut = deferred();
    io.truncateGate = cut.promise;
    const late = deferred();
    io.appendGates.set('c.md', late.promise);
    const outcome = (p: Promise<unknown>) => p.then(() => 'saved', (err: { status?: number; code?: string }) => `${err.status} ${err.code}`);
    const b = outcome(store.put(space, { name: 'b.md', data: Buffer.from('# b\n') }, alice));
    const c = outcome(store.put(space, { name: 'c.md', data: Buffer.from('# c\n') }, alice));
    await io.until(() => io.ops.includes('sync log') && io.ops.includes('appending c.md'));
    assert.equal(store.seq(space), 1, 'b.md is waiting for its flush');
    io.failSync = true;
    flush.open();
    // B hears the failure and queues the recovery behind C; C appends (seq 3) and finishes.
    await settle();
    late.open();
    await io.until(() => io.ops.includes('truncate'));
    // The recovery is now cutting the log back; the space is not reloaded yet.
    assert.equal(store.seq(space), 1, 'seq during the recovery');
    const res = await app.request('/v1/events', { headers: { authorization: `Bearer ${made.token}` } });
    const reader = res.body!.getReader();
    let text = '';
    while (!text.includes('\n\n')) text += new TextDecoder().decode((await reader.read()).value);
    assert.match(text, /event: hello\ndata: \{"seq":1\}/, 'a stream opened during the recovery');
    await reader.cancel();

    cut.open();
    assert.deepEqual(await Promise.all([b, c]), ['503 storage_failed', '503 storage_failed']);
    io.failSync = false;
    assert.equal(store.seq(space), 1);
    assert.deepEqual(store.list(space).map((a) => a.name), ['a.md']);
    stop.abort();
    await store.close();
  } finally {
    stop.abort();
    console.error = error;
    await rm(dir, { recursive: true, force: true });
  }
});

/** Let every already-scheduled callback run (no wall clock involved). */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('fsync on: a read waits for the flush that covers what it would see, and never sees a record a failed flush takes back', async () => {
  const dir = await tempDir('view');
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    const app = createApp(store, { writesPerMinute: 1e9 });
    const made = await store.createSpace('s');
    const space = made.space.id;
    await store.put(space, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
    const names = (): string[] => store.list(space).map((a) => a.name);
    const get = (p: string): Promise<Response> => Promise.resolve(app.request(p, { headers: { authorization: `Bearer ${made.token}` } }));

    // b.md is appended (and applied in memory); its flush is held.
    const held = deferred();
    io.logGate = held.promise;
    // Its flush starts only after the queue step that applied it, so that is the signal.
    let syncs = io.logSyncs;
    const b = store.put(space, { name: 'b.md', data: Buffer.from('# b\n') }, alice);
    await io.until(() => io.logSyncs > syncs);
    assert.deepEqual(names(), ['b.md', 'a.md'], 'memory already has it (the next writer needs it)');
    assert.equal(store.seq(space), 1, 'the sequence a client is told stops at what is flushed');

    let viewed: string[] | undefined;
    const view = store.view(space, names).then((v) => (viewed = v));
    let listed = false;
    const http = get('/v1/artifacts').then(async (r) => {
      listed = true;
      return (await r.json()) as any;
    });
    // A writer that arrives after the readers appends only once their barrier is done.
    // It reuses a.md's bytes, so it has no blob I/O and reaches the space's queue at once.
    const c = store.put(space, { name: 'c.md', data: Buffer.from('# a\n') }, bob);
    await settle();
    assert.equal(viewed, undefined, 'the read waits for the flush');
    assert.equal(listed, false, 'so does GET /v1/artifacts');
    assert.equal(io.timeline.includes('append c.md'), false, 'no append while readers wait');
    held.open();
    await view;
    assert.deepEqual(viewed, ['b.md', 'a.md'], 'the read saw exactly what was flushed');
    const body = await http;
    assert.deepEqual(body.artifacts.map((a: any) => a.name), ['b.md', 'a.md']);
    assert.equal(body.seq, 2);
    await Promise.all([b, c]);
    const t = io.timeline;
    assert.ok(t.indexOf('append c.md') > t.indexOf('synced log'), t.join(', '));

    // A flush that fails: the reader waits, then sees the space as the disk has it.
    const failing = deferred();
    io.logGate = failing.promise;
    const d = store.put(space, { name: 'd.md', data: Buffer.from('# d\n') }, alice).then(
      () => 'saved',
      (err: { code?: string }) => err.code,
    );
    syncs = io.logSyncs;
    await io.until(() => io.logSyncs > syncs);
    assert.equal(store.seq(space), 3);
    const afterFail = store.view(space, names);
    const httpFail = get(`/v1/resolve?name=${encodeURIComponent('d.md')}`);
    io.failSync = true;
    failing.open();
    assert.equal(await d, 'storage_failed');
    assert.deepEqual(await afterFail, ['c.md', 'b.md', 'a.md'], 'never the record the failed flush took back');
    assert.equal((await httpFail).status, 404);
    assert.equal(store.seq(space), 3);
    io.failSync = false;
    await store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('fsync on: the first durable start flushes what a run without fsync wrote, blobs before records; later durable starts skip it', async () => {
  const dir = await tempDir('startup');
  try {
    const plain = new Store(dir);
    await plain.init();
    const space = (await plain.createSpace('s')).space.id;
    const one = Buffer.from('# one\n');
    const two = Buffer.from('# two\n');
    await plain.put(space, { name: 'one.md', data: one }, alice);
    await plain.put(space, { name: 'two.md', data: two }, alice);
    await plain.close();
    assert.equal(existsSync(path.join(dir, 'durable.json')), false);

    const io = new Recorder(dir);
    const durable = new Store(dir, undefined, io, { fsync: true });
    await durable.init();
    const syncs = io.ops.filter((op) => op.startsWith('sync '));
    const at = (op: string): number => {
      const i = syncs.indexOf(op);
      assert.ok(i >= 0, `${op} in ${syncs.join(', ')}`);
      return i;
    };
    const blobs = [one, two].map((d) => at(`sync blobs/${sha(d).slice(0, 2)}/${sha(d)}`));
    const shards = [one, two].map((d) => at(`sync blobs/${sha(d).slice(0, 2)}`));
    assert.ok(Math.max(...blobs) < Math.min(...shards), 'blob bytes before their names');
    assert.ok(Math.max(...shards) < at('sync blobs'));
    assert.ok(at('sync blobs') < at(`sync spaces/${space}/space.json`), 'blobs before the records that point at them');
    assert.ok(at(`sync spaces/${space}/space.json`) < at(`sync spaces/${space}/log.jsonl`));
    assert.ok(at(`sync spaces/${space}/log.jsonl`) < at(`sync spaces/${space}`));
    assert.ok(at(`sync spaces/${space}`) < at('sync spaces'));
    assert.deepEqual(io.ops.slice(-3), ['write durable.json.TMP', 'sync durable.json.TMP', 'sync .'], 'the marker last');
    await durable.close();

    // Every run since was durable: nothing to flush.
    io.ops.length = 0;
    const again = new Store(dir, undefined, io, { fsync: true });
    await again.init();
    // A copy: deepEqual's assertion signature would otherwise narrow `io.ops` to never[] below.
    assert.deepEqual([...io.ops], []);
    await again.close();

    // A run without fsync removes the marker, so the next durable start flushes again.
    await new Store(dir).init();
    assert.equal(existsSync(path.join(dir, 'durable.json')), false);
    const third = new Store(dir, undefined, io, { fsync: true });
    await third.init();
    assert.ok(io.ops.includes(`sync spaces/${space}/log.jsonl`));
    await third.close();

    // A flush that fails refuses the start rather than claim durability.
    await new Store(dir).init();
    io.failPaths.add(`spaces/${space}/log.jsonl`);
    await assert.rejects(new Store(dir, undefined, io, { fsync: true }).init(), /BATON_FSYNC/);
    assert.equal(existsSync(path.join(dir, 'durable.json')), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('fsync on: reusing a blob no live record references flushes it first, once', async () => {
  const dir = await tempDir('orphan');
  try {
    const io = new Recorder(dir);
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    // What a crash between a blob's rename and its flush leaves: a file with no record.
    const data = Buffer.from('# left behind\n');
    const file = blobFile(dir, data);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
    const shard = `blobs/${sha(data).slice(0, 2)}`;

    io.ops.length = 0;
    await store.put(space, { name: 'x.md', data }, alice);
    assert.deepEqual(io.ops, [`sync ${shard}/${sha(data)}`, `sync ${shard}`, 'append put', 'sync log', `sync spaces/${space}`]);
    io.ops.length = 0;
    await store.put(space, { name: 'y.md', data }, alice);
    assert.deepEqual(io.ops, ['append put', 'sync log'], 'a referenced blob is trusted');
    await store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
