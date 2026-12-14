import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { NODE_IO, Store, StoreError } from '../src/store.js';
import type { DiskIO } from '../src/store.js';

/**
 * Engine loop 2 (2026-12-11): what a crash or a full disk leaves behind.
 * - Temporaries from a crash mid-write are swept at start, and nothing else is.
 * - ENOSPC fails the request with 507 `disk_full` and leaves the log replayable, with no
 *   later record glued onto a partial one.
 * - close() lets started writes land and refuses new ones.
 */

const alice = { user: 'alice', agent: 'claude-code', machine: 'a1' };
const bob = { user: 'bob', agent: 'codex', machine: 'b1' };

async function tempDir(tag: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `baton-disk-${tag}-`));
}

function enospc(): NodeJS.ErrnoException {
  return Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
}

type Op = 'append' | 'write' | 'truncate';

/** Real disk I/O, except the operations `fail` picks: those write half their bytes and then hit ENOSPC. */
class FullDisk implements DiskIO {
  counts: Record<Op, number> = { append: 0, write: 0, truncate: 0 };
  fail: (op: Op, n: number) => boolean = () => false;
  /** How much of a failing append lands: half the record, or all of it but the newline. */
  short: 'half' | 'all-but-newline' = 'half';
  /** The error the next append call throws, after a short write. */
  private next?: NodeJS.ErrnoException;

  async append(handle: FileHandle, data: Buffer, offset: number): Promise<number> {
    if (this.fail('append', ++this.counts.append)) {
      // Like a nearly full disk: a short write lands half the record, then the next write fails.
      const half = this.short === 'half' ? Math.floor((data.length - offset) / 2) : data.length - offset - 1;
      const { bytesWritten } = await handle.write(data, offset, half);
      this.next = enospc();
      return bytesWritten;
    }
    if (this.next) {
      const err = this.next;
      this.next = undefined;
      throw err;
    }
    return NODE_IO.append(handle, data, offset);
  }

  async truncate(handle: FileHandle, size: number): Promise<void> {
    if (this.fail('truncate', ++this.counts.truncate)) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    return NODE_IO.truncate(handle, size);
  }

  async write(file: string, data: string | Buffer): Promise<void> {
    if (this.fail('write', ++this.counts.write)) {
      await writeFile(file, typeof data === 'string' ? data.slice(0, data.length >> 1) : data.subarray(0, data.length >> 1));
      throw enospc();
    }
    return NODE_IO.write(file, data);
  }
}

function blobPath(dir: string, data: Buffer): string {
  const digest = createHash('sha256').update(data).digest('hex');
  return path.join(dir, 'blobs', digest.slice(0, 2), digest);
}

const isDiskFull = (err: unknown): boolean => err instanceof StoreError && err.status === 507 && err.code === 'disk_full';

/** Every file below `dir`, relative, sorted. */
async function tree(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    for (const entry of await readdir(path.join(dir, rel), { withFileTypes: true })) {
      const child = path.join(rel, entry.name);
      if (entry.isDirectory()) await walk(child);
      else out.push(child);
    }
  };
  await walk('');
  return out.sort();
}

// ------------------------------------------------------------- crash leftovers

test('startup sweeps temporaries a crash left mid-write, and touches nothing else', async () => {
  const dir = await tempDir('sweep');
  try {
    const store = new Store(dir);
    await store.init();
    const space = (await store.createSpace('s')).space.id;
    const a = await store.put(space, { name: 'notes/a.md', data: Buffer.from('# a\n'), to: 'bob' }, alice);
    const b = await store.put(space, { name: 'bin/b.dat', data: Buffer.from([0, 1, 2, 3, 255]) }, alice);
    await store.ack(space, a.artifact.id, bob, 'on it');
    await store.close();

    const shard = path.join(dir, 'blobs', a.artifact.sha256.slice(0, 2));
    const spaceDir = path.join(dir, 'spaces', space);
    const hour = (Date.now() - 3600_000) / 1000;
    const plant = async (file: string, old: boolean, body = 'partial'): Promise<string> => {
      await writeFile(file, body);
      if (old) await utimes(file, hour, hour);
      return file;
    };
    // Exactly the store's own temporary names, written long before this process started.
    const orphans = [
      await plant(path.join(shard, `${a.artifact.sha256}.k3j9x2.tmp`), true),
      await plant(path.join(spaceDir, 'log.jsonl.a1b2c3.tmp'), true),
      await plant(path.join(spaceDir, 'space.json.zz99aa.tmp'), true),
    ];
    // Look-alikes and fresh files that must survive.
    const keep = [
      await plant(path.join(shard, `${a.artifact.sha256}.k3j9x2.tmp.bak`), true),
      await plant(path.join(shard, `${a.artifact.sha256}.TOOLONG7.tmp`), true),
      await plant(path.join(shard, 'notes.tmp'), true),
      await plant(path.join(spaceDir, 'log.jsonl.tmp'), true),
      await plant(path.join(spaceDir, 'other.jsonl.a1b2c3.tmp'), true),
      await plant(path.join(dir, 'log.jsonl.a1b2c3.tmp'), true), // outside the space directories
      await plant(path.join(spaceDir, 'log.jsonl.fresh1.tmp'), false), // written after the cutoff
    ];
    // A directory and a symlink that match the pattern are not regular files: left alone.
    const dirLike = path.join(spaceDir, 'log.jsonl.dddddd.tmp');
    await mkdir(dirLike);
    await utimes(dirLike, hour, hour);
    const target = await plant(path.join(dir, 'precious.txt'), true, 'not ours');
    const link = path.join(spaceDir, 'space.json.lnk001.tmp');
    await symlink(target, link);

    const before = await tree(dir);
    const realLog = await readFile(path.join(spaceDir, 'log.jsonl'));

    // Pin the cutoff to "now" so the fresh file is just after it regardless of how long this process has run.
    const again = new Store(dir);
    await again.init({ sweepBefore: Date.now() - 60_000 });

    for (const file of orphans) assert.equal(existsSync(file), false, `${path.basename(file)} is swept`);
    for (const file of keep) assert.equal(existsSync(file), true, `${path.relative(dir, file)} is kept`);
    assert.equal(existsSync(dirLike), true);
    assert.equal(existsSync(link), true);
    assert.equal(await readFile(target, 'utf8'), 'not ours');
    const removed = orphans.map((f) => path.relative(dir, f));
    assert.deepEqual(await tree(dir), before.filter((f) => !removed.includes(f)), 'exactly the orphans are gone');

    // Real data is untouched and still served byte for byte.
    assert.deepEqual(await readFile(path.join(spaceDir, 'log.jsonl')), realLog);
    assert.deepEqual(await again.readBlob(again.get(space, a.artifact.id)), Buffer.from('# a\n'));
    assert.deepEqual(await again.readBlob(again.get(space, b.artifact.id)), Buffer.from([0, 1, 2, 3, 255]));
    assert.equal(again.get(space, a.artifact.id).acks.length, 1);
    assert.deepEqual(again.inbox(space, bob), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('by default the sweep spares temporaries newer than this process (minus a grace minute)', async () => {
  const dir = await tempDir('grace');
  try {
    const store = new Store(dir);
    await store.init();
    const space = (await store.createSpace('g')).space.id;
    const recent = path.join(dir, 'spaces', space, 'log.jsonl.recent.tmp');
    await writeFile(recent, 'another process may be about to rename this');
    const again = new Store(dir);
    await again.init();
    assert.equal(existsSync(recent), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------- full disk

test('ENOSPC part-way through a log append: the request fails cleanly and the next good record survives replay', async () => {
  for (const truncateFails of [false, true]) {
    const dir = await tempDir('append');
    try {
      const disk = new FullDisk();
      const store = new Store(dir, undefined, disk);
      await store.init();
      const space = (await store.createSpace('a')).space.id;
      const first = await store.put(space, { name: 'one.md', data: Buffer.from('# one\n') }, alice);
      const log = path.join(dir, 'spaces', space, 'log.jsonl');
      const logBefore = await readFile(log);
      const seq = store.seq(space);

      // The next append writes half a record, then the disk is full.
      const failAt = disk.counts.append + 1;
      disk.fail = (op, n) => (op === 'append' && n === failAt) || (truncateFails && op === 'truncate');
      const two = Buffer.from('# two\n');
      await assert.rejects(store.put(space, { name: 'two.md', data: two }, alice), isDiskFull);
      assert.equal(store.seq(space), seq, 'nothing was applied in memory');
      assert.equal(existsSync(blobPath(dir, two)), false, 'the refused publish leaves no blob');
      const after = await readFile(log);
      if (truncateFails) assert.ok(after.length > logBefore.length, 'the partial record could not be cut off');
      else assert.deepEqual(after, logBefore, 'the partial record was cut off: the log is byte-for-byte as before');

      // Space freed: later writes succeed and must all survive a restart.
      disk.fail = () => false;
      const three = await store.put(space, { name: 'three.md', data: Buffer.from('# three\n') }, alice);
      const acked = await store.ack(space, first.artifact.id, bob, 'got it');
      const expected = { seq: store.seq(space), stats: store.stats(space), names: store.list(space).map((a) => a.name).sort() };
      assert.deepEqual(expected.names, ['one.md', 'three.md'], 'the failed publish is not visible');

      const again = new Store(dir);
      await again.init();
      assert.deepEqual(
        { seq: again.seq(space), stats: again.stats(space), names: again.list(space).map((a) => a.name).sort() },
        expected,
        `replay matches memory (truncate ${truncateFails ? 'failed' : 'worked'})`,
      );
      assert.equal(again.get(space, acked.id).acks.length, 1, 'the acknowledgement after the failure survived');
      assert.equal(again.resolve(space, 'three.md').id, three.artifact.id);
      const bad = (await readFile(log, 'utf8')).split('\n').filter((line) => {
        if (!line) return false;
        try {
          JSON.parse(line);
          return false;
        } catch {
          return true;
        }
      });
      assert.equal(bad.length, truncateFails ? 1 : 0, truncateFails ? 'one partial line, on a line of its own' : 'the partial record was cut off');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('a short write that lands a whole record without its newline is never replayed (round 3 fault fuzz)', async () => {
  // Found by test/store-faults.test.ts: the cut-back failed, the torn bytes were a complete
  // JSON object, and the next append's leading newline turned them into a valid line, so a
  // publish that had answered 507 appeared after a restart. Without a later append, the
  // unterminated last line was replayed too.
  for (const laterAppend of [true, false]) {
    const dir = await tempDir('torn-json');
    try {
      const disk = new FullDisk();
      disk.short = 'all-but-newline';
      const store = new Store(dir, undefined, disk);
      await store.init();
      const space = (await store.createSpace('t')).space.id;
      await store.put(space, { name: 'one.md', data: Buffer.from('# one\n') }, alice);
      const failAt = disk.counts.append + 1;
      disk.fail = (op, n) => (op === 'append' && n === failAt) || op === 'truncate';
      await assert.rejects(store.put(space, { name: 'ghost.md', data: Buffer.from('# ghost\n') }, alice), isDiskFull);
      disk.fail = () => false;
      if (laterAppend) await store.put(space, { name: 'two.md', data: Buffer.from('# two\n') }, alice);
      const expected = { seq: store.seq(space), names: store.list(space).map((a) => a.name).sort() };
      assert.deepEqual(expected.names, laterAppend ? ['one.md', 'two.md'] : ['one.md']);
      await store.close();

      const again = new Store(dir);
      await again.init();
      assert.deepEqual({ seq: again.seq(space), names: again.list(space).map((a) => a.name).sort() }, expected, `the failed publish stays failed (later append: ${laterAppend})`);
      // And appends after the restart still land on lines of their own.
      await again.put(space, { name: 'three.md', data: Buffer.from('# three\n') }, alice);
      await again.close();
      const third = new Store(dir);
      await third.init();
      assert.deepEqual(third.list(space).map((a) => a.name).sort(), [...expected.names, 'three.md'].sort());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('ENOSPC writing a blob or a new space answers 507 disk_full over HTTP and leaves no temporaries', async () => {
  const dir = await tempDir('http');
  try {
    const disk = new FullDisk();
    const store = new Store(dir, undefined, disk);
    await store.init();
    const app = createApp(store, { writesPerMinute: 1e9 });
    const post = (p: string, body: unknown, token?: string) =>
      app.request(p, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      });

    const made = (await (await post('/v1/spaces', { name: 'ok' })).json()) as any;
    const spacesBefore = await readdir(path.join(dir, 'spaces'));

    disk.fail = (op) => op === 'write';
    const noSpace = await post('/v1/spaces', { name: 'no room' });
    assert.equal(noSpace.status, 507);
    assert.equal(((await noSpace.json()) as any).error.code, 'disk_full');
    assert.deepEqual(await readdir(path.join(dir, 'spaces')), spacesBefore, 'no half-made space directory');
    assert.equal(store.spaceCount(), 1);

    const big = await post('/v1/artifacts', { name: 'big.txt', content: 'x'.repeat(5000) }, made.token);
    assert.equal(big.status, 507);
    assert.equal(((await big.json()) as any).error.code, 'disk_full');
    assert.deepEqual((await tree(path.join(dir, 'blobs'))).filter((f) => f.endsWith('.tmp')), [], 'the partial temporary is removed');
    assert.equal(existsSync(blobPath(dir, Buffer.from('x'.repeat(5000)))), false);
    assert.equal(store.list(made.space.id).length, 0);

    disk.fail = () => false;
    assert.equal((await post('/v1/artifacts', { name: 'big.txt', content: 'x'.repeat(5000) }, made.token)).status, 201);
    assert.equal((await post('/v1/spaces', { name: 'room again' })).status, 201);
    const again = new Store(dir);
    await again.init();
    assert.equal(again.spaceCount(), 2, 'no ghost space from the failed attempt');
    assert.equal(again.list(made.space.id)[0]!.name, 'big.txt');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a full disk when a publish creates its blob shard directory answers 507 disk_full, like every other full-disk write (review 2026-12-13)', async () => {
  // Found by the 2026-12-13 review: the shard's mkdir was the one disk write of a publish
  // whose error was not mapped, so ENOSPC there answered 500 `internal`.
  for (const fsync of [false, true]) {
    const dir = await tempDir('shard');
    try {
      let full = true;
      const disk: DiskIO = {
        ...NODE_IO,
        mkdir: async (d) => {
          if (full && path.basename(path.dirname(d)) === 'blobs') throw Object.assign(new Error(`ENOSPC: no space left on device, mkdir '${d}'`), { code: 'ENOSPC' });
          await mkdir(d, { recursive: true });
        },
      };
      const store = new Store(dir, undefined, disk, { fsync });
      await store.init();
      const app = createApp(store, { writesPerMinute: 1e9 });
      const made = await store.createSpace('s');
      const res = await app.request('/v1/artifacts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${made.token}` },
        body: JSON.stringify({ name: 'a.md', content: '# a\n' }),
      });
      assert.equal(res.status, 507, `fsync ${fsync}`);
      assert.equal(((await res.json()) as any).error.code, 'disk_full');
      full = false;
      await store.put(made.space.id, { name: 'a.md', data: Buffer.from('# a\n') }, alice);
      assert.equal(store.list(made.space.id).length, 1, 'the next publish creates the shard');
      await store.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test('a hub on a full disk still starts: compaction is skipped and the original log kept', async () => {
  const dir = await tempDir('compact');
  try {
    const store = new Store(dir);
    await store.init();
    const space = (await store.createSpace('c')).space.id;
    const a = await store.put(space, { name: 'kept.md', data: Buffer.from('# kept\n') }, alice);
    // Enough records over the live count to trigger compaction on the next start.
    for (let i = 0; i < 30; i++) {
      await store.share(space, a.artifact.id);
      await store.unshare(space, a.artifact.id);
    }
    const log = path.join(dir, 'spaces', space, 'log.jsonl');
    const before = await readFile(log);

    const disk = new FullDisk();
    disk.fail = (op) => op === 'write';
    const full = new Store(dir, undefined, disk);
    await full.init();
    assert.ok(disk.counts.write >= 1, 'compaction was attempted');
    assert.deepEqual(await readFile(log), before, 'the original log is untouched');
    assert.deepEqual((await readdir(path.dirname(log))).sort(), ['log.jsonl', 'space.json']);
    assert.deepEqual(await full.readBlob(full.resolve(space, 'kept.md')), Buffer.from('# kept\n'));

    // With space again, the next start compacts as usual.
    const roomy = new Store(dir);
    await roomy.init();
    assert.ok((await readFile(log)).length < before.length);
    assert.equal(roomy.seq(space), full.seq(space));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a publish whose version pruning hits a full disk is still reported as published', async () => {
  const dir = await tempDir('prune');
  try {
    const disk = new FullDisk();
    const store = new Store(dir, { maxArtifactBytes: 1 << 20, maxSpaceBytes: 1 << 30, maxSpaces: 10, versionsPerName: 2 }, disk);
    await store.init();
    const space = (await store.createSpace('p')).space.id;
    const events: { type: string; seq: number; id: string }[] = [];
    store.on('event', (e) => events.push({ type: e.type, seq: e.seq, id: e.artifact.id }));
    await store.put(space, { name: 'n.md', data: Buffer.from('1') }, alice);
    await store.put(space, { name: 'n.md', data: Buffer.from('2') }, alice);

    // The publish record lands; the retention record after it does not.
    const failAt = disk.counts.append + 2;
    disk.fail = (op, n) => op === 'append' && n === failAt;
    const v3 = await store.put(space, { name: 'n.md', data: Buffer.from('3') }, alice);
    assert.equal(v3.unchanged, false);
    assert.equal(v3.artifact.version, 3);
    const published = events.find((e) => e.id === v3.artifact.id)!;
    assert.equal(published.type, 'published');
    assert.equal(published.seq, v3.artifact.seq, 'the event carries the publish\'s own sequence number');
    assert.equal(store.history(space, 'n.md').length, 3, 'pruning was deferred');

    disk.fail = () => false;
    await store.put(space, { name: 'n.md', data: Buffer.from('4') }, alice);
    assert.deepEqual(store.history(space, 'n.md').map((a) => a.version), [4, 3], 'the next publish catches up');
    const again = new Store(dir);
    await again.init();
    assert.deepEqual(again.history(space, 'n.md').map((a) => a.version), [4, 3]);
    assert.deepEqual(again.stats(space), store.stats(space));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('close() waits for started writes and then refuses new ones', async () => {
  const dir = await tempDir('close');
  try {
    const store = new Store(dir);
    await store.init();
    const space = (await store.createSpace('c')).space.id;
    const settled: boolean[] = [];
    const writes = Array.from({ length: 40 }, (_, i) =>
      store.put(space, { name: `f${i}.txt`, data: Buffer.from(`file ${i}\n`) }, alice).finally(() => {
        settled[i] = true;
      }),
    );
    await store.close();
    assert.equal(settled.filter(Boolean).length, 40, 'every started publish finished before close() resolved');
    await Promise.all(writes);
    await assert.rejects(
      store.put(space, { name: 'late.txt', data: Buffer.from('late') }, alice),
      (err: unknown) => err instanceof StoreError && err.status === 503 && err.code === 'shutting_down',
    );
    await assert.rejects(store.createSpace('late'), (err: unknown) => err instanceof StoreError && err.code === 'shutting_down');
    assert.equal(store.list(space, { limit: 500 }).length, 40, 'reads keep working');
    const again = new Store(dir);
    await again.init();
    assert.equal(again.list(space, { limit: 500 }).length, 40);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
