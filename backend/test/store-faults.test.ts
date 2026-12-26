import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { NODE_IO, Store, StoreError } from '../src/store.js';
import type { ArtifactMeta, DiskIO, Limits, StoreEvent } from '../src/store.js';

/**
 * Optimize round 3 (2026-12-12): a seeded fault-injection fuzz test for the store.
 *
 * Each seed plays random batches of publish, ack and delete (version pruning and space
 * creation ride along; compaction runs on restart) across several spaces. Batches of up
 * to four operations run concurrently. Every write seam fails at random: the blob and
 * `space.json` temporaries (`write`, possibly part-way), log appends (possibly part-way,
 * including the boundary of a whole record without its newline), the cut-back
 * (`truncate`), log flushes (`sync`), file and directory flushes (`syncPath`),
 * `rename`, and (review 2026-12-13) `open`, `mkdir` and `unlink`, with EIO or ENOSPC; and
 * (round 39, 2026-12-26) the handle's own `stat` and `close` (a delayed write error that
 * surfaces only on close). Every seed runs with fsync off and on. After every batch,
 * and after every restart (close, plant crash leftovers, replay), the invariants below
 * are checked against a model of what was acknowledged.
 *
 * Flushes do not reach the disk here (a successful `sync` is a no-op and `syncPath` only
 * checks the path exists): the test is about the store's logic, not power loss, and real
 * F_FULLFSYNCs would make it 100× slower.
 *
 * Seeded: the plan is a function of the seed, and each operation's own I/O draws its faults
 * from (seed, operation, call number). Work shared between operations — a group flush, a
 * failed flush's recovery, a read barrier — runs in the async context of whichever operation
 * (or, at restart, the startup step) started it, so the same seed can draw a somewhat
 * different fault schedule on a machine of another speed: seed 5 with fsync on failed on
 * macos-15-intel with a record replayed after restart, passed here on arm64, and reproduced
 * as soon as small random delays were added to the I/O. The invariants must hold for every
 * schedule; the round-40 overlapping-cuts bug has a deterministic test in durability.test.ts.
 *
 *   BATON_FUZZ_SEEDS=500            seeds 1..500 (default: the CI list below)
 *   BATON_FUZZ_SEEDS=17,42          just those
 *   BATON_FUZZ_BATCHES=120          batches per seed (default 40)
 */

const CI_SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);
const SEAMS = ['append', 'truncate', 'write', 'sync', 'syncPath', 'rename', 'open', 'mkdir', 'unlink', 'stat', 'close'] as const;
type Seam = (typeof SEAMS)[number];

function seedList(): number[] {
  const raw = process.env.BATON_FUZZ_SEEDS;
  if (!raw) return CI_SEEDS;
  if (/^\d+$/.test(raw)) return Array.from({ length: Number(raw) }, (_, i) => i + 1);
  return raw.split(',').filter((s) => s.trim() !== '').map((s) => Number(s.trim()));
}
const BATCHES = Number(process.env.BATON_FUZZ_BATCHES ?? 40);

/** 32-bit mix of several integers (murmur3's finaliser over a running hash). */
function mix(...xs: number[]): number {
  let h = 0x811c9dc5;
  for (const x of xs) {
    h = Math.imul(h ^ (x | 0), 0x01000193);
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d);
    h ^= h >>> 12;
  }
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Seeded PRNG for the plan (mulberry32). */
function rng(seed: number): () => number {
  let a = mix(seed, 0x5eed) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The operation an I/O call belongs to, so its fault draw does not depend on scheduling. */
/** What the store printed (console.warn/error are captured during the run). */
const notes: string[] = [];

const context = new AsyncLocalStorage<{ op: number; calls: number }>();

const injected = (code: string, what: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${code}: injected fault, ${what}`), { code });

class FaultIO implements DiskIO {
  enabled = true;
  readonly counts: Record<Seam, number> = { append: 0, truncate: 0, write: 0, sync: 0, syncPath: 0, rename: 0, open: 0, mkdir: 0, unlink: 0, stat: 0, close: 0 };
  /**
   * Files an injected `unlink` fault left in place (an unused blob, a failed temporary, a
   * swept leftover). Leaking them is the accepted outcome: the store never depends on a
   * removal, and the startup sweep retries temporaries.
   */
  readonly kept = new Set<string>();
  /** Handles whose last append landed part-way; the next append on them fails (the disk is full). */
  private partial = new WeakSet<FileHandle>();
  private loose = 0;
  constructor(
    private readonly seed: number,
    private readonly rate: number,
  ) {}

  private draw(seam: Seam): number {
    const ctx = context.getStore();
    const op = ctx?.op ?? -1;
    const call = ctx ? ctx.calls++ : this.loose++;
    return mix(this.seed, op, call, SEAMS.indexOf(seam)) / 4294967296;
  }
  private hit(seam: Seam): boolean {
    if (!this.enabled) return false;
    const yes = this.draw(seam) < this.rate;
    if (yes) this.counts[seam]++;
    return yes;
  }
  private code(seam: Seam): string {
    return this.draw(seam) < 0.5 ? 'ENOSPC' : 'EIO';
  }

  async append(handle: FileHandle, data: Buffer, offset: number): Promise<number> {
    if (this.partial.has(handle)) {
      this.partial.delete(handle);
      throw injected('ENOSPC', 'append after a short write');
    }
    if (this.hit('append')) {
      const left = data.length - offset;
      const r = this.draw('append');
      // A third of the faults are short writes; one in three of those stops exactly
      // before the record's newline (a whole JSON object, but not a whole record).
      if (r < 0.33 && left > 1) {
        const k = this.draw('append') < 0.33 ? left - 1 : 1 + Math.floor(this.draw('append') * (left - 1));
        const { bytesWritten } = await handle.write(data, offset, k);
        this.partial.add(handle);
        return bytesWritten;
      }
      throw injected(this.code('append'), 'append');
    }
    return NODE_IO.append(handle, data, offset);
  }
  async truncate(handle: FileHandle, size: number): Promise<void> {
    if (this.hit('truncate')) throw injected('EIO', 'truncate');
    return NODE_IO.truncate(handle, size);
  }
  async write(file: string, data: string | Buffer): Promise<void> {
    if (this.hit('write')) {
      const code = this.code('write');
      // A full disk leaves part of the temporary behind; the store must remove it.
      if (code === 'ENOSPC') await writeFile(file, Buffer.from(data).subarray(0, Math.floor(Buffer.byteLength(data) / 2)));
      throw injected(code, 'write');
    }
    return NODE_IO.write(file, data);
  }
  async sync(_handle: FileHandle): Promise<void> {
    if (this.hit('sync')) throw injected('EIO', 'fsync log');
  }
  async syncPath(file: string): Promise<void> {
    if (this.hit('syncPath')) throw injected('EIO', `fsync ${path.basename(file)}`);
    await lstat(file); // keep the real call's ENOENT
  }
  async rename(from: string, to: string): Promise<void> {
    if (this.hit('rename')) throw injected(this.code('rename'), 'rename');
    return rename(from, to);
  }
  async open(file: string, flags: string, mode?: number): Promise<FileHandle> {
    if (this.hit('open')) throw injected(this.code('open'), `open ${path.basename(file)}`);
    const handle = await open(file, flags, mode);
    // A handle's own fstat and close can fail too: a delayed write error surfaces only on close
    // (NFS and similar), after the bytes looked written. The store must not take either for success.
    return new Proxy(handle, {
      get: (target, prop, receiver) => {
        if (prop === 'stat') {
          return async () => {
            if (this.hit('stat')) throw injected(this.code('stat'), 'fstat log');
            return target.stat();
          };
        }
        if (prop === 'close') {
          return async () => {
            await target.close();
            if (this.hit('close')) throw injected(this.code('close'), 'close');
          };
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    }) as FileHandle;
  }
  async mkdir(dir: string): Promise<void> {
    if (this.hit('mkdir')) throw injected(this.code('mkdir'), `mkdir ${path.basename(dir)}`);
    await mkdir(dir, { recursive: true });
  }
  async unlink(file: string): Promise<void> {
    if (this.hit('unlink')) {
      if (existsSync(file)) this.kept.add(file);
      throw injected('EIO', `unlink ${path.basename(file)}`);
    }
    await unlink(file);
    this.kept.delete(file);
  }
}

// ------------------------------------------------------------------ model

interface ModelArt {
  id: string;
  space: string;
  name: string;
  version: number;
  sha: string;
  size: number;
  acks: number;
  /** `prunable`: retention may have deleted it, depending on the order of a concurrent batch. */
  state: 'live' | 'deleted' | 'prunable';
}

type Op =
  | { kind: 'publish'; space: string; name: string; content: number }
  | { kind: 'ack'; space: string; id: string }
  | { kind: 'del'; space: string; id: string }
  | { kind: 'space' };

const NAMES = ['plan.md', 'notes/run.log', 'data.json'];
const CONTENTS = Array.from({ length: 6 }, (_, i) => Buffer.from(`content ${i}\n`.repeat(1 + i * 37)));
const LIMITS: Limits = { maxArtifactBytes: 1 << 20, maxSpaceBytes: 1 << 30, maxSpaces: 100, versionsPerName: 3 };
const who = { user: 'fuzz', agent: 'faults', machine: 'm1' };
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

class Harness {
  store!: Store;
  readonly arts = new Map<string, ModelArt>();
  readonly spaces: string[] = [];
  readonly maxVersion = new Map<string, number>();
  /** Every event ever emitted, in order, across restarts. */
  readonly events: StoreEvent[] = [];
  readonly lastSeq = new Map<string, number>();
  ops = 0;
  restarts = 0;
  readonly trail: string[] = [];
  constructor(
    readonly dir: string,
    readonly io: FaultIO,
    readonly fsync: boolean,
    readonly label: string,
  ) {}

  fail(msg: string): never {
    assert.fail(`${this.label}: ${msg}\nlast steps:\n  ${this.trail.slice(-12).join('\n  ')}\nlast store messages:\n  ${notes.slice(-6).join('\n  ')}`);
  }

  attach(store: Store): void {
    this.store = store;
    store.on('event', (e: StoreEvent) => {
      const last = this.lastSeq.get(e.space) ?? 0;
      if (e.seq <= last) this.fail(`event seq ${e.seq} after ${last} in space ${e.space} (${e.type} ${e.artifact.id})`);
      this.lastSeq.set(e.space, e.seq);
      this.events.push(e);
    });
  }

  async start(): Promise<void> {
    // A start may fail (a durable start refuses a disk it cannot flush). Retry without faults.
    for (let attempt = 0; ; attempt++) {
      const store = new Store(this.dir, LIMITS, this.io, { fsync: this.fsync });
      if (attempt > 0) this.io.enabled = false;
      try {
        await context.run({ op: -1 - this.restarts * 2 - attempt, calls: 0 }, () => store.init({ sweepBefore: Date.now() + 60_000 }));
        this.attach(store);
        return;
      } catch (err) {
        if (attempt > 0) throw err;
        this.trail.push(`start failed: ${(err as Error).message.slice(0, 80)}`);
      } finally {
        this.io.enabled = true;
      }
    }
  }

  async restart(rand: () => number): Promise<Set<string>> {
    this.restarts++;
    await this.store.close();
    this.store.removeAllListeners();
    // A crash mid-write leaves temporaries the store's own names; the sweep must remove them.
    if (rand() < 0.5 && this.spaces.length > 0) {
      const sp = this.spaces[Math.floor(rand() * this.spaces.length)]!;
      await writeFile(path.join(this.dir, 'spaces', sp, 'log.jsonl.zz9zz9.tmp'), '{"t":"put"');
      await writeFile(path.join(this.dir, 'spaces', sp, 'space.json.aa1aa1.tmp'), '{');
      const live = [...this.arts.values()].find((a) => a.state !== 'deleted');
      if (live) await writeFile(path.join(this.dir, 'blobs', live.sha.slice(0, 2), `${live.sha}.qq0qq0.tmp`), 'part');
    }
    this.trail.push(`restart ${this.restarts}`);
    // A failed flush whose cut-back, rewrite and log-cut sidecar all failed (the store says so)
    // leaves records of failed writes in the log, and a restart may replay them: an accepted,
    // reported edge. (When only the cut-back and the rewrite fail, the sidecar keeps them out,
    // and the normal checks below hold; review 2026-12-13.) Rebuild the model of such a space
    // from what the restart replayed, and exempt it from the event checks.
    const ambiguous = new Set<string>();
    for (const note of notes.slice(this.noteMark)) {
      const m = /could not cut back the log of space (\w+)/.exec(note);
      if (m) ambiguous.add(m[1]!);
    }
    this.noteMark = notes.length;
    // Spaces whose replay will skip failed writes a log-cut sidecar names (counted, then checked like any other).
    for (const sp of this.spaces) if (existsSync(path.join(this.dir, 'spaces', sp, 'log.cut.json'))) this.sidecars++;
    await this.start();
    for (const sp of ambiguous) await this.reconcile(sp);
    return ambiguous;
  }

  private noteMark = notes.length;

  ambiguous = 0;
  sidecars = 0;
  readonly exempt = new Set<string>();
  /** Writes reported as failed that a restart brought back after a failed cut-back. */
  readonly resurrected = new Set<string>();

  private async reconcile(sp: string): Promise<void> {
    this.ambiguous++;
    const live = new Map((await this.store.view(sp, () => this.store.list(sp, { allVersions: true, limit: 500 }))).map((a) => [a.id, a]));
    for (const m of this.arts.values()) {
      if (m.space !== sp) continue;
      this.exempt.add(m.id);
      const a = live.get(m.id);
      if (a) {
        m.acks = a.acks.length;
        if (m.state === 'deleted') {
          m.state = 'live';
          this.resurrected.add(m.id);
        }
      } else m.state = 'deleted';
    }
    for (const a of live.values()) {
      if (this.arts.has(a.id)) continue;
      this.exempt.add(a.id);
      this.resurrected.add(a.id);
      this.arts.set(a.id, { id: a.id, space: sp, name: a.name, version: a.version, sha: a.sha256, size: a.size, acks: a.acks.length, state: 'live' });
      const key = `${sp}/${a.name}`;
      this.maxVersion.set(key, Math.max(this.maxVersion.get(key) ?? 0, a.version));
    }
    this.lastSeq.set(sp, this.store.seq(sp));
    this.trail.push(`reconciled space ${sp} after a failed cut-back`);
  }

  plan(rand: () => number): Op[] {
    const n = 1 + Math.floor(rand() * 4);
    const ops: Op[] = [];
    for (let i = 0; i < n; i++) {
      const r = rand();
      const space = this.spaces[Math.floor(rand() * this.spaces.length)]!;
      const targets = [...this.arts.values()].filter((a) => a.space === space && a.state !== 'deleted');
      if (r < 0.04) ops.push({ kind: 'space' });
      else if (r < 0.6 || targets.length === 0) {
        ops.push({ kind: 'publish', space, name: NAMES[Math.floor(rand() * NAMES.length)]!, content: Math.floor(rand() * CONTENTS.length) });
      } else {
        const id = targets[Math.floor(rand() * targets.length)]!.id;
        ops.push({ kind: r < 0.8 ? 'ack' : 'del', space, id });
      }
    }
    return ops;
  }

  async exec(op: Op): Promise<unknown> {
    const s = this.store;
    switch (op.kind) {
      case 'publish':
        return s.put(op.space, { name: op.name, data: CONTENTS[op.content]! }, who);
      case 'ack':
        return s.ack(op.space, op.id, who);
      case 'del':
        return s.remove(op.space, op.id, who);
      case 'space':
        return s.createSpace('fuzz');
    }
  }

  async batch(ops: Op[]): Promise<void> {
    const results = await Promise.allSettled(ops.map((op) => context.run({ op: this.ops++, calls: 0 }, () => this.exec(op))));
    const outcome = (i: number): string => {
      const r = results[i]!;
      if (r.status === 'fulfilled') return 'ok';
      const e: unknown = r.reason;
      if (e instanceof StoreError) return `${e.status} ${e.code}`;
      const err = e as NodeJS.ErrnoException;
      return `error ${err.code ?? err.message}`;
    };
    this.trail.push(ops.map((op, i) => `${op.kind}${'id' in op ? ' ' + op.id : ''}${'name' in op ? ' ' + op.name + '#' + op.content : ''}${'space' in op ? ' @' + op.space : ''} → ${outcome(i)}`).join(' | '));
    // Publishes first; retention counts versions a concurrent delete may not have removed yet.
    // Concurrent publishes are applied in the order the store sequenced them (their seq),
    // and an unchanged one may return a version another publish in the same batch made.
    const touched = new Set<string>();
    const made: { op: Extract<Op, { kind: 'publish' }>; a: ArtifactMeta }[] = [];
    const unchanged: ArtifactMeta[] = [];
    ops.forEach((op, i) => {
      const r = results[i]!;
      if (r.status !== 'fulfilled') return;
      if (op.kind === 'space') this.spaces.push((r.value as { space: { id: string } }).space.id);
      if (op.kind !== 'publish') return;
      const v = r.value as { artifact: ArtifactMeta; unchanged: boolean };
      if (v.unchanged) unchanged.push(v.artifact);
      else made.push({ op, a: v.artifact });
    });
    made.sort((x, y) => x.a.seq - y.a.seq);
    for (const { op, a } of made) {
      const key = `${op.space}/${op.name}`;
      if (a.version <= (this.maxVersion.get(key) ?? 0)) this.fail(`${key} got version ${a.version} after ${this.maxVersion.get(key)}`);
      this.maxVersion.set(key, a.version);
      this.arts.set(a.id, { id: a.id, space: op.space, name: op.name, version: a.version, sha: a.sha256, size: a.size, acks: 0, state: 'live' });
      touched.add(key);
    }
    for (const a of unchanged) {
      if (!this.arts.has(a.id)) this.fail(`an unchanged publish returned ${a.id}, whose publish failed`);
    }
    for (const key of touched) {
      const versions = [...this.arts.values()]
        .filter((a) => `${a.space}/${a.name}` === key && a.state !== 'deleted')
        .sort((x, y) => y.version - x.version);
      for (const a of versions.slice(LIMITS.versionsPerName)) a.state = 'prunable';
    }
    ops.forEach((op, i) => {
      if (results[i]!.status !== 'fulfilled') return;
      if (op.kind === 'ack') this.arts.get(op.id)!.acks++;
      if (op.kind === 'del') this.arts.get(op.id)!.state = 'deleted';
    });
  }

  /** Check every invariant against the model; `afterRestart` adds the replay-only ones. */
  async check(afterRestart: boolean): Promise<void> {
    const store = this.store;
    const internals = store as unknown as { pins: Map<string, number>; dropping: Map<string, unknown>; inflight: Set<unknown>; refs: Map<string, number> };
    if (internals.pins.size || internals.dropping.size || internals.inflight.size) this.fail('pins, drops or writes left over after the batch settled');

    // Events: what was announced is what the model holds.
    const published = new Map<string, number>();
    const acked = new Map<string, number>();
    const deleted = new Set<string>();
    for (const e of this.events) {
      const id = e.artifact.id;
      if (e.type === 'published') published.set(id, (published.get(id) ?? 0) + 1);
      if (e.type === 'acked') acked.set(id, (acked.get(id) ?? 0) + 1);
      if (e.type === 'deleted') {
        if (deleted.has(id)) this.fail(`two deleted events for ${id}`);
        deleted.add(id);
      }
    }
    for (const [id, n] of published) {
      if (n !== 1) this.fail(`${n} published events for ${id}`);
      if (!this.arts.has(id) && !this.exempt.has(id)) this.fail(`a published event announced ${id}, whose publish failed`);
    }
    for (const a of this.arts.values()) {
      if (this.exempt.has(a.id)) {
        if (deleted.has(a.id) && a.state === 'prunable') a.state = 'deleted';
        continue;
      }
      if (!published.has(a.id)) this.fail(`no published event for acknowledged ${a.id}`);
      if ((acked.get(a.id) ?? 0) !== a.acks) this.fail(`${a.id}: ${acked.get(a.id) ?? 0} acked events, ${a.acks} acknowledged acks`);
      if (deleted.has(a.id)) {
        if (a.state === 'live') this.fail(`a deleted event announced ${a.id}, which was never deleted`);
        a.state = 'deleted';
      } else if (a.state === 'deleted') this.fail(`no deleted event for ${a.id}`);
    }

    // Each space: contents, counters, seq.
    const refs = new Map<string, number>();
    /** Digests some live artifact needs that is not a write a failed cut-back may have brought back. */
    const needed = new Set<string>();
    for (const sp of this.spaces) {
      const live = await store.view(sp, () => store.list(sp, { allVersions: true, limit: 500 }));
      for (const a of live) {
        const m = this.arts.get(a.id);
        if (!m) this.fail(`${a.id} (${a.name} v${a.version}) is visible, but its publish failed`);
        if (m.state === 'deleted') this.fail(`${a.id} is visible after its delete was acknowledged`);
        if (a.acks.length !== m.acks) this.fail(`${a.id} has ${a.acks.length} acks, ${m.acks} were acknowledged`);
        refs.set(a.sha256, (refs.get(a.sha256) ?? 0) + 1);
        if (!this.resurrected.has(a.id)) needed.add(a.sha256);
      }
      const ids = new Set(live.map((a) => a.id));
      for (const m of this.arts.values()) {
        if (m.space !== sp) continue;
        if (m.state === 'live' && !ids.has(m.id)) this.fail(`acknowledged ${m.id} (${m.name} v${m.version}) is gone`);
        if (m.state === 'prunable' && !ids.has(m.id)) this.fail(`${m.id} was pruned without a deleted event`);
      }
      const stats = store.stats(sp);
      const names = new Set(live.map((a) => a.name));
      const bytes = live.reduce((n, a) => n + a.size, 0);
      if (stats.artifacts !== names.size || stats.versions !== live.length || stats.bytes !== bytes) {
        this.fail(`space ${sp} counters ${JSON.stringify(stats)} vs ${names.size} names, ${live.length} versions, ${bytes} bytes`);
      }
      const seq = store.seq(sp);
      const announced = this.lastSeq.get(sp) ?? 0;
      if (seq !== announced) this.fail(`space ${sp} seq ${seq}, last announced ${announced}${afterRestart ? ' (after restart)' : ''}`);
    }

    // Blob reference counts and files.
    for (const [digest, n] of internals.refs) {
      if (n < 0) this.fail(`negative refcount for ${digest.slice(0, 8)}`);
      if (n !== (refs.get(digest) ?? 0)) this.fail(`refcount ${n} for ${digest.slice(0, 8)}, ${refs.get(digest) ?? 0} live references`);
    }
    for (const [digest, n] of refs) {
      if ((internals.refs.get(digest) ?? 0) !== n) this.fail(`refcount missing for ${digest.slice(0, 8)}`);
    }
    const files = await walk(this.dir);
    // A temporary or an unused blob whose removal hit an injected fault may stay behind (a leak, not an error).
    const kept = (f: string): boolean => this.io.kept.has(path.join(this.dir, f));
    const temps = files.filter((f) => f.endsWith('.tmp') && !kept(f));
    if (temps.length > 0) this.fail(`temporary files left: ${temps.join(', ')}`);
    const blobs = new Set(files.filter((f) => f.startsWith('blobs/') && !f.endsWith('.tmp')).map((f) => path.basename(f)));
    for (const digest of refs.keys()) {
      // A write that failed, then came back because its cut-back failed too, may have lost
      // its blob (reads answer blob_missing): part of that reported edge.
      if (!blobs.has(digest) && needed.has(digest)) this.fail(`blob ${digest.slice(0, 8)} is referenced but missing`);
    }
    for (const digest of blobs) {
      // Likewise a delete that failed but came back keeps its blob file (nothing deletes
      // unreferenced blobs at start: a space whose space.json is unreadable still owns its blobs).
      const leftByEdge = [...this.arts.values()].some((m) => m.sha === digest && this.exempt.has(m.id));
      const leaked = kept(`blobs/${digest.slice(0, 2)}/${digest}`);
      if (!refs.has(digest) && !leftByEdge && !leaked) this.fail(`orphaned blob ${digest.slice(0, 8)}`);
      if (afterRestart && sha(await readFile(path.join(this.dir, 'blobs', digest.slice(0, 2), digest))) !== digest) this.fail(`blob ${digest.slice(0, 8)} is corrupt`);
    }
    const dirs = (await readdir(path.join(this.dir, 'spaces'))).sort();
    if (dirs.join() !== [...this.spaces].sort().join()) this.fail(`space directories ${dirs.join()} vs created ${this.spaces.join()}`);
  }
}

async function walk(root: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(path.join(root, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await walk(root, p)));
    else out.push(p);
  }
  return out;
}

async function runSeed(seed: number, fsync: boolean): Promise<Record<string, number>> {
  const dir = await mkdtemp(path.join(os.tmpdir(), `baton-faults-${seed}-`));
  const rand = rng(seed * 2 + (fsync ? 1 : 0));
  // Each seed has its own fault rate, from rare to hostile.
  const rate = 0.02 + rand() * 0.13;
  const io = new FaultIO(seed * 2 + (fsync ? 1 : 0), rate);
  const h = new Harness(dir, io, fsync, `seed ${seed} fsync ${fsync ? 'on' : 'off'} (rate ${rate.toFixed(3)}, dir ${dir})`);
  try {
    await h.start();
    io.enabled = false;
    for (let i = 0; i < 3; i++) await h.batch([{ kind: 'space' }]);
    io.enabled = true;
    await h.check(false);
    for (let b = 0; b < BATCHES; b++) {
      await h.batch(h.plan(rand));
      await h.check(false);
      if (rand() < 0.1 || b === BATCHES - 1) {
        const before = new Map(h.spaces.map((sp) => [sp, h.store.seq(sp)]));
        const ambiguous = await h.restart(rand);
        for (const [sp, seq] of before) if (!ambiguous.has(sp) && h.store.seq(sp) !== seq) h.fail(`space ${sp} seq ${seq} before restart, ${h.store.seq(sp)} after`);
        await h.check(true);
      }
    }
    await h.store.close();
    return { ...io.counts, ambiguous: h.ambiguous, sidecars: h.sidecars };
  } finally {
    if (existsSync(dir) && !process.env.BATON_FUZZ_KEEP) await rm(dir, { recursive: true, force: true });
  }
}

test(`store fault-injection fuzz: seeds ${process.env.BATON_FUZZ_SEEDS ?? `1-${CI_SEEDS.length}`}, fsync off and on`, { timeout: 600_000 }, async () => {
  // The store reports skipped compactions and failed flushes on the console; keep the run readable.
  const { warn, error } = console;
  console.warn = (...args: unknown[]) => void notes.push(args.join(' '));
  console.error = (...args: unknown[]) => void notes.push(args.join(' '));
  const total: Record<string, number> = {};
  let runs = 0;
  try {
    for (const seed of seedList()) {
      for (const fsync of [false, true]) {
        const counts = await runSeed(seed, fsync);
        for (const [k, v] of Object.entries(counts)) total[k] = (total[k] ?? 0) + v;
        runs++;
      }
    }
  } finally {
    console.warn = warn;
    console.error = error;
  }
  // Every seam was exercised (a guard against a fault switch that silently stopped firing).
  for (const seam of SEAMS) assert.ok((total[seam] ?? 0) > 0, `no ${seam} fault was injected in ${runs} runs`);
  if (process.env.BATON_FUZZ_SEEDS) console.log(`fault fuzz: ${runs} runs, injected ${JSON.stringify(total)}`);
});
