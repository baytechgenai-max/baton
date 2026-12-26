import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, lstat, mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { NODE_IO, Store, StoreError } from '../src/store.js';
import type { DiskIO, StoreEvent } from '../src/store.js';

/**
 * QA round 39 (2026-12-26): fault edges found by auditing the store.
 * - Delayed write errors that surface only on close() (NFS and similar) used to be ignored:
 *   the publish was acknowledged as saved. They now fail the write, cut the record back
 *   (or fail the durable flush and pause the space), and are never replayed.
 * - A corrupt space.json (valid JSON of the wrong shape, or an id that is not its directory)
 *   and a log that cannot be read used to stop the whole hub from starting. One bad space is
 *   now skipped, with a warning, and the rest load.
 * - A log line that is valid JSON of the wrong shape used to be half-applied (NaN counters,
 *   an artifact with no name). Such lines are skipped like any other torn record.
 * - An append that reports 0 bytes written used to spin forever; it fails at once.
 * - A blob whose bytes no longer match its content address is reported, not served.
 */

const alice = { user: 'alice', agent: 'claude-code', machine: 'a1' };
const bob = { user: 'bob', agent: 'codex', machine: 'b1' };

async function tempDir(tag: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `baton-harden-${tag}-`));
}

const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const blobFile = (dir: string, data: Buffer): string => path.join(dir, 'blobs', sha(data).slice(0, 2), sha(data));

function errno(code: string, what: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: injected ${what} failure`), { code });
}

const isDiskFull = (err: unknown): boolean => err instanceof StoreError && err.status === 507 && err.code === 'disk_full';
const isStorageFailed = (err: unknown): boolean => err instanceof StoreError && err.status === 503 && err.code === 'storage_failed';

/**
 * Real disk I/O whose writable handles can fail on close(), after the handle is really closed:
 * what NFS and some network filesystems do with a delayed write error.
 */
class CloseFaults {
  /** Called for every close with the handle's open flags and how many closes of those flags this is. */
  fault: (flags: string, n: number) => NodeJS.ErrnoException | null = () => null;
  private readonly closes = new Map<string, number>();
  reset(): void {
    this.closes.clear();
  }
  io(base: DiskIO = NODE_IO): DiskIO {
    return {
      ...base,
      open: async (file, flags, mode) => {
        const handle = await open(file, flags, mode);
        return new Proxy(handle, {
          get: (target, prop, receiver) => {
            if (prop === 'close') {
              return async (): Promise<void> => {
                await target.close();
                const n = (this.closes.get(flags) ?? 0) + 1;
                this.closes.set(flags, n);
                const err = this.fault(flags, n);
                if (err) throw err;
              };
            }
            const value: unknown = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
          },
        }) as FileHandle;
      },
    };
  }
}

// ------------------------------------------------------ delayed write errors

test('fsync off: a delayed close error on the log append fails the publish and cuts the record back', async () => {
  for (const code of ['ENOSPC', 'EIO'] as const) {
    const dir = await tempDir('close-append');
    try {
      const faults = new CloseFaults();
      const store = new Store(dir, undefined, faults.io());
      await store.init();
      const space = (await store.createSpace('s')).space.id;
      const one = await store.put(space, { name: 'one.md', data: Buffer.from('# one\n') }, alice);
      const log = path.join(dir, 'spaces', space, 'log.jsonl');
      const before = await readFile(log);
      const seq = store.seq(space);
      const events: StoreEvent[] = [];
      store.on('event', (e) => events.push(e));

      faults.reset();
      faults.fault = (flags, n) => (flags === 'a' && n === 1 ? errno(code, 'close') : null);
      await assert.rejects(
        store.put(space, { name: 'two.md', data: Buffer.from('# two\n') }, alice),
        code === 'ENOSPC' ? isDiskFull : (err: unknown) => (err as NodeJS.ErrnoException).code === 'EIO',
      );

      assert.equal(store.seq(space), seq, `${code}: nothing was applied in memory`);
      assert.deepEqual(store.list(space).map((a) => a.name), ['one.md'], `${code}: the publish is not visible`);
      assert.equal(events.length, 0, `${code}: no event for a failed publish`);
      assert.deepEqual(await readFile(log), before, `${code}: the record whose close failed was cut back`);
      assert.equal(existsSync(blobFile(dir, Buffer.from('# two\n'))), false, `${code}: its blob was not kept`);

      faults.fault = () => null;
      await store.put(space, { name: 'three.md', data: Buffer.from('# three\n') }, alice);
      const expected = { seq: store.seq(space), names: store.list(space).map((a) => a.name).sort() };
      await store.close();

      const again = new Store(dir);
      await again.init();
      assert.deepEqual(
        { seq: again.seq(space), names: again.list(space).map((a) => a.name).sort() },
        expected,
        `${code}: replay matches memory`,
      );
      assert.deepEqual(await again.readBlob(again.get(space, one.artifact.id)), Buffer.from('# one\n'));
      await again.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('fsync off: when the cut-back close fails too, the next append stays on its own line and no ghost is replayed', async () => {
  for (const laterAppend of [true, false]) {
    const dir = await tempDir('close-cut');
    try {
      const faults = new CloseFaults();
      const store = new Store(dir, undefined, faults.io());
      await store.init();
      const space = (await store.createSpace('s')).space.id;
      await store.put(space, { name: 'one.md', data: Buffer.from('# one\n') }, alice);

      faults.reset();
      // The append's own close fails ('a' close 1), and so does the close of the cut-back handle (opened 'r+').
      faults.fault = (flags, n) => ((flags === 'a' && n === 1) || flags === 'r+' ? errno('ENOSPC', 'close') : null);
      await assert.rejects(store.put(space, { name: 'ghost.md', data: Buffer.from('# ghost\n') }, alice), isDiskFull);
      faults.fault = () => null;
      if (laterAppend) await store.put(space, { name: 'two.md', data: Buffer.from('# two\n') }, alice);
      const expected = { seq: store.seq(space), names: store.list(space).map((a) => a.name).sort() };
      assert.deepEqual(expected.names, laterAppend ? ['one.md', 'two.md'] : ['one.md']);
      await store.close();

      const again = new Store(dir);
      await again.init();
      assert.deepEqual(
        { seq: again.seq(space), names: again.list(space).map((a) => a.name).sort() },
        expected,
        `later append: ${laterAppend}`,
      );
      await again.put(space, { name: 'three.md', data: Buffer.from('# three\n') }, alice);
      await again.close();
      const third = new Store(dir);
      await third.init();
      assert.deepEqual(third.list(space).map((a) => a.name).sort(), [...expected.names, 'three.md'].sort());
      await third.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('fsync on: a delayed close error on the log flush answers 503 storage_failed, pauses the space, and is not replayed', async () => {
  const dir = await tempDir('close-flush');
  try {
    const faults = new CloseFaults();
    const store = new Store(dir, undefined, faults.io(), { fsync: true });
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    const one = await store.put(space, { name: 'one.md', data: Buffer.from('# one\n') }, alice);
    const log = path.join(dir, 'spaces', space, 'log.jsonl');
    const before = await readFile(log, 'utf8');
    const events: StoreEvent[] = [];
    store.on('event', (e) => events.push(e));

    faults.reset();
    // A durable publish opens the log twice with 'a': for the append (close 1) and for the flush (close 2).
    faults.fault = (flags, n) => (flags === 'a' && n === 2 ? errno('EIO', 'close') : null);
    await assert.rejects(store.put(space, { name: 'two.md', data: Buffer.from('# two\n') }, alice), isStorageFailed);
    faults.fault = () => null;

    assert.equal(events.length, 0, 'no event for a write whose flush did not complete');
    assert.equal(store.seq(space), 1);
    assert.deepEqual((await store.view(space, () => store.list(space))).map((a) => a.name), ['one.md']);
    assert.equal(await readFile(log, 'utf8'), before, 'the unflushed record was cut back');
    assert.equal(existsSync(blobFile(dir, Buffer.from('# two\n'))), false, 'its blob was not kept');
    // The space stays paused until a restart, as after any failed durable flush.
    await assert.rejects(store.ack(space, one.artifact.id, bob), isStorageFailed);
    await store.close();

    const again = new Store(dir, undefined, new CloseFaults().io(), { fsync: true });
    await again.init();
    assert.deepEqual(again.list(space).map((a) => a.name), ['one.md'], 'a restart does not replay the failed write');
    assert.equal(again.seq(space), 1);
    assert.equal(again.get(space, one.artifact.id).acks.length, 0);
    await again.put(space, { name: 'three.md', data: Buffer.from('# three\n') }, alice);
    await again.close();
    const third = new Store(dir);
    await third.init();
    assert.deepEqual(third.list(space).map((a) => a.name).sort(), ['one.md', 'three.md']);
    await third.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Windows cannot flush a directory (NODE_IO.syncPath returns for one there), so this edge is POSIX-only.
test('a delayed close error during a directory flush fails the publish with disk_full and leaves no blob behind', { skip: process.platform === 'win32' }, async () => {
  const dir = await tempDir('close-syncpath');
  try {
    const data = Buffer.from('# a\n');
    const digest = sha(data);
    const shard = path.join(dir, 'blobs', digest.slice(0, 2));
    let failShard = true;
    const io: DiskIO = {
      ...NODE_IO,
      // Like NODE_IO.syncPath, but the handle's close fails after a successful sync.
      syncPath: async (file) => {
        // NODE_IO.syncPath: Windows cannot flush a directory and needs write access to flush a file.
        if (process.platform === 'win32' && (await lstat(file)).isDirectory()) return;
        const handle = await open(file, process.platform === 'win32' ? 'r+' : 'r');
        let failure: unknown;
        try {
          await handle.sync();
        } catch (err) {
          failure = err;
        }
        try {
          await handle.close();
        } catch (err) {
          failure ??= err;
        }
        if (failure) throw failure;
        if (failShard && file === shard) {
          failShard = false;
          throw errno('ENOSPC', 'close');
        }
      },
    };
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    await assert.rejects(store.put(space, { name: 'a.md', data }, alice), isDiskFull);
    assert.equal(existsSync(path.join(shard, digest)), false, 'the renamed blob is removed again');
    assert.equal(store.list(space).length, 0);

    await store.put(space, { name: 'a.md', data }, alice);
    assert.deepEqual(await store.readBlob(store.resolve(space, 'a.md')), data);
    assert.equal((await store.list(space)).length, 1);
    await store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a delayed close error while creating a space removes the half-made space and answers disk_full', async () => {
  const dir = await tempDir('close-space');
  try {
    let fail = true;
    const io: DiskIO = {
      ...NODE_IO,
      syncPath: async (file) => {
        // NODE_IO.syncPath: Windows cannot flush a directory and needs write access to flush a file.
        if (process.platform === 'win32' && (await lstat(file)).isDirectory()) return;
        const handle = await open(file, process.platform === 'win32' ? 'r+' : 'r');
        let failure: unknown;
        try {
          await handle.sync();
        } catch (err) {
          failure = err;
        }
        try {
          await handle.close();
        } catch (err) {
          failure ??= err;
        }
        if (failure) throw failure;
        if (fail && /space\.json\.[a-z0-9]{6}\.tmp$/.test(file)) {
          fail = false;
          throw errno('ENOSPC', 'close');
        }
      },
    };
    const store = new Store(dir, undefined, io, { fsync: true });
    await store.init();
    await assert.rejects(store.createSpace('half'), isDiskFull);
    assert.equal(store.spaceCount(), 0);
    assert.deepEqual(await readdir(path.join(dir, 'spaces')), [], 'the half-made space directory is gone');
    const made = await store.createSpace('whole');
    assert.equal(store.spaceCount(), 1);
    await store.close();
    const again = new Store(dir);
    await again.init();
    assert.equal(again.spaceCount(), 1);
    assert.equal(again.authenticate(made.token)?.role, 'write');
    await again.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an append that reports zero bytes written fails at once instead of spinning', async () => {
  const dir = await tempDir('zero');
  try {
    let stall = false;
    const io: DiskIO = {
      ...NODE_IO,
      append: async (handle, data, offset) => {
        if (stall) {
          await new Promise((resolve) => setImmediate(resolve));
          return 0;
        }
        return NODE_IO.append(handle, data, offset);
      },
    };
    const store = new Store(dir, undefined, io);
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    await store.put(space, { name: 'one.md', data: Buffer.from('# one\n') }, alice);
    stall = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hung = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('append spun on a zero-byte write')), 2000);
      timer.unref?.();
    });
    await assert.rejects(
      Promise.race([store.put(space, { name: 'two.md', data: Buffer.from('# two\n') }, alice), hung]),
      (err: unknown) => (err as NodeJS.ErrnoException).code === 'EIO',
    );
    clearTimeout(timer);
    stall = false;
    assert.deepEqual(store.list(space).map((a) => a.name), ['one.md']);
    assert.equal(existsSync(blobFile(dir, Buffer.from('# two\n'))), false);
    await store.put(space, { name: 'two.md', data: Buffer.from('# two\n') }, alice);
    assert.equal(store.list(space).length, 2);
    await store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------ corrupt files

test('a corrupt or mismatched space.json is skipped at start; the other spaces load and serve', async () => {
  const variants: { name: string; body: (info: Record<string, unknown>) => string }[] = [
    { name: 'null', body: () => 'null' },
    { name: 'list', body: () => '[]' },
    { name: 'missing hashes', body: (info) => JSON.stringify({ id: info.id, name: 'x', created_at: 'now' }) },
    { name: 'bad hash', body: (info) => JSON.stringify({ ...info, write_hash: 'not-hex' }) },
    { name: 'id not its directory', body: (info) => JSON.stringify({ ...info, id: 'zzzzzzzzzz' }) },
    { name: 'wrong field types', body: (info) => JSON.stringify({ ...info, name: 7 }) },
  ];
  for (const variant of variants) {
    const dir = await tempDir('corrupt-space');
    const { warn } = console;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
    try {
      const first = new Store(dir);
      await first.init();
      const good = await first.createSpace('good');
      const bad = await first.createSpace('bad');
      const a = await first.put(good.space.id, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
      await first.put(bad.space.id, { name: 'b.md', data: Buffer.from('# b\n') }, alice);
      await first.close();
      const info = JSON.parse(await readFile(path.join(dir, 'spaces', bad.space.id, 'space.json'), 'utf8')) as Record<string, unknown>;
      await writeFile(path.join(dir, 'spaces', bad.space.id, 'space.json'), variant.body(info));

      const again = new Store(dir);
      await again.init();
      assert.equal(again.spaceCount(), 1, `${variant.name}: the corrupt space is skipped`);
      assert.deepEqual(again.list(good.space.id).map((x) => x.name), ['a.md'], variant.name);
      assert.deepEqual(await again.readBlob(again.get(good.space.id, a.artifact.id)), Buffer.from('# a\n'), variant.name);
      assert.equal(again.authenticate(bad.token), null, `${variant.name}: the skipped space does not authenticate`);
      assert.equal(again.authenticate(good.token)?.role, 'write', variant.name);
      await again.put(good.space.id, { name: 'c.md', data: Buffer.from('# c\n') }, alice);
      assert.ok(
        warnings.some((w) => w.startsWith(`[baton] skipped space ${bad.space.id}`)),
        `${variant.name}: the operator is told (warnings: ${warnings.join(' | ')})`,
      );
      await again.close();

      const third = new Store(dir);
      await third.init();
      assert.deepEqual(third.list(good.space.id).map((x) => x.name).sort(), ['a.md', 'c.md'], variant.name);
      assert.equal(third.spaceCount(), 1, variant.name);
      await third.close();
    } finally {
      console.warn = warn;
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('a space whose log cannot be read is skipped at start; the rest of the hub still starts', async () => {
  const dir = await tempDir('unreadable-log');
  const { warn } = console;
  const warnings: string[] = [];
  console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));
  try {
    const first = new Store(dir);
    await first.init();
    const good = await first.createSpace('good');
    const bad = await first.createSpace('bad');
    const a = await first.put(good.space.id, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
    await first.put(bad.space.id, { name: 'b.md', data: Buffer.from('# b\n') }, alice);
    await first.close();
    const badLog = path.join(dir, 'spaces', bad.space.id, 'log.jsonl');
    await rm(badLog);
    await mkdir(badLog); // readFile on a directory fails with EISDIR

    const again = new Store(dir);
    await again.init();
    assert.equal(again.spaceCount(), 1);
    assert.deepEqual(again.list(good.space.id).map((x) => x.name), ['a.md']);
    assert.deepEqual(await again.readBlob(again.get(good.space.id, a.artifact.id)), Buffer.from('# a\n'));
    assert.equal(again.authenticate(bad.token), null);
    assert.ok(warnings.some((w) => w.startsWith(`[baton] skipped space ${bad.space.id}`)), warnings.join(' | '));
    await again.put(good.space.id, { name: 'c.md', data: Buffer.from('# c\n') }, alice);
    await again.close();
    assert.equal(existsSync(path.join(dir, 'spaces', bad.space.id, 'space.json')), true, 'the skipped space keeps its files');
  } finally {
    console.warn = warn;
    await rm(dir, { recursive: true, force: true });
  }
});

test('malformed log records (valid JSON, wrong shape) are skipped instead of half-applied', async () => {
  const dir = await tempDir('bad-log');
  try {
    const first = new Store(dir);
    await first.init();
    const space = (await first.createSpace('s')).space.id;
    const a = await first.put(space, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
    await first.close();
    const log = path.join(dir, 'spaces', space, 'log.jsonl');
    const real = JSON.parse((await readFile(log, 'utf8')).trim().split('\n')[0]!) as { t: string; a: Record<string, unknown> };
    const base = real.a;
    const now = new Date().toISOString();
    const bad = [
      JSON.stringify({ t: 'put', a: { id: 'bad' } }),
      JSON.stringify({ t: 'put', a: { ...base, id: 'bad2', size: 'huge' } }),
      JSON.stringify({ t: 'put', a: { ...base, id: 'bad3', sha256: 'zz' } }),
      JSON.stringify({ t: 'put', a: { ...base, id: 'bad4', space: 'otherspace' } }),
      JSON.stringify({ t: 'put', a: { ...base, id: 'bad5', tags: 'x' } }),
      JSON.stringify({ t: 'put', a: { ...base, id: 'bad6', author: null } }),
      JSON.stringify({ t: 'put', a: { ...base, id: 'bad7', acks: [{ by: { user: 1 }, at: now }] } }),
      JSON.stringify({ t: 'put', a: { ...base, id: 'bad8', seq: -1, name: 'neg.md' } }),
      JSON.stringify({ t: 'ack', id: a.artifact.id }),
      JSON.stringify({ t: 'ack', id: a.artifact.id, ack: { by: alice } }),
      JSON.stringify({ t: 'del' }),
      JSON.stringify({ t: 'share', id: a.artifact.id }),
      JSON.stringify({ t: 'seq', n: '5' }),
      JSON.stringify({ t: 'names', v: [1, 2] }),
      JSON.stringify({ t: 'names', v: { 'a.md': 'x' } }),
      JSON.stringify({ t: 'unknown', x: 1 }),
      'null',
      '42',
      'not json at all',
      '{broken',
    ];
    await appendFile(log, bad.join('\n') + '\n');

    const again = new Store(dir);
    await again.init();
    assert.equal(again.seq(space), 1, 'the sequence counter is not advanced by a bad record');
    assert.deepEqual(again.list(space, { allVersions: true, limit: 500 }).map((x) => x.name), ['a.md']);
    assert.deepEqual(again.stats(space), { artifacts: 1, versions: 1, bytes: 4, users: 1, agents: 1, machines: 1 });
    assert.equal(again.get(space, a.artifact.id).acks.length, 0);
    for (const id of ['bad', 'bad2', 'bad3', 'bad4', 'bad5', 'bad6', 'bad7', 'bad8']) {
      assert.throws(() => again.get(space, id), /No artifact/, id);
    }
    // New writes land after the corrupt lines and replay cleanly.
    const next = await again.put(space, { name: 'b.md', data: Buffer.from('# b\n') }, alice);
    assert.equal(next.artifact.seq, 2);
    await again.close();

    const third = new Store(dir);
    await third.init();
    assert.deepEqual(third.list(space, { limit: 500 }).map((x) => x.name).sort(), ['a.md', 'b.md']);
    assert.equal(third.seq(space), 2);
    assert.equal(third.stats(space).bytes, 8);
    await third.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a blob whose bytes no longer match its content address is reported, not served', async () => {
  const dir = await tempDir('corrupt-blob');
  try {
    const store = new Store(dir);
    await store.init();
    const made = await store.createSpace('s');
    const data = Buffer.from('# original\n');
    const put = await store.put(made.space.id, { name: 'a.md', data }, alice);
    const file = blobFile(dir, data);
    assert.deepEqual(await store.readBlob(put.artifact), data);

    // Same length, different bytes (a flipped byte or bit rot).
    const edited = Buffer.from(data);
    edited[2] = 0x58;
    await writeFile(file, edited);
    await assert.rejects(
      store.readBlob(put.artifact),
      (err: unknown) => err instanceof StoreError && err.status === 500 && err.code === 'blob_corrupt',
    );
    // A truncated file is caught too.
    await writeFile(file, data.subarray(0, 3));
    await assert.rejects(store.readBlob(put.artifact), { code: 'blob_corrupt' });
    await store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
