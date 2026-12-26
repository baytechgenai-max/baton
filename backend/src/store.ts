import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Ack, ActivityEvent, ActivityResponse, ArtifactEventType, ArtifactRecord, Identity, Kind, Member, Role, SpaceInfo, SpaceStats } from 'baton-protocol';
import { FlushGroup } from './flush-group.js';

/**
 * Baton storage engine.
 *
 * Zero native dependencies on purpose: content-addressed blobs on disk plus one
 * append-only JSONL log per space, replayed into memory at startup. That keeps
 * installs instant and makes a hub trivially backup-able (copy the directory).
 */

// Wire types live in baton-protocol (types only); the store keeps exactly the record it serves.
export type { Ack, Identity, Kind, Member, Role, SpaceInfo } from 'baton-protocol';

/** The stored record of one artifact version (the protocol's `ArtifactRecord`). */
export type ArtifactMeta = ArtifactRecord;

interface SpaceFile extends SpaceInfo {
  write_hash: string;
  read_hash: string;
}

interface SpaceState {
  info: SpaceFile;
  seq: number;
  bytes: number;
  artifacts: Map<string, ArtifactMeta>;
  byName: Map<string, ArtifactMeta[]>;
  presence: Map<string, { who: Identity; at: string }>;
  /** Everyone who published or acknowledged, maintained as the log is applied. */
  roster: Map<string, Member>;
  liveVersions: number;
  liveNames: number;
  /** Names that have carried a handoff (`to`), so the inbox never scans the whole space. */
  handoffs: Set<string>;
  /** Highest version number ever assigned per name, so numbers never repeat after deletes or compaction. */
  lastVersion: Map<string, number>;
  /**
   * The log may end in a partial record (a crash, or a failed write that could not be cut
   * back off). The next append then starts with {@link TORN_BREAK}, so the partial record
   * stays a line of its own that replay skips, instead of swallowing the next good record.
   */
  tornTail: boolean;
  /**
   * Bytes of an append that was reported as failed and could not be cut off (and may also
   * have missed the `log.cut.json` sidecar if that write failed). Kept in memory so a failed
   * flush's reload, which reads the log back, skips them too. A restart relies on the sidecar.
   */
  pendingCuts: LogCut[];
  /** With fsync on: group commit for this space's log, created by the first append in this process. */
  commit?: LogCommit;
}

/**
 * Durable mode's per-space log state. Records are appended under the space's queue but
 * flushed after it is released, so concurrent writers share one flush ({@link FlushGroup}).
 * A record is applied in memory when it is appended (the next writer's checks need it),
 * but its event and its reply wait until a flush covers it.
 */
interface LogCommit {
  group: FlushGroup;
  /** Ticket of the last record appended. */
  ticket: number;
  /** Byte offset just past the last whole record appended. */
  end: number;
  /** Events of records appended but not yet flushed, in append order. */
  events: { ticket: number; event: StoreEvent }[];
  /** Set once a failed flush has been handled: the log cut back and memory reloaded from it. */
  recovery?: Promise<void>;
  /** A read barrier in progress ({@link Store.view}), shared by every reader waiting on it. */
  barrier?: Promise<void>;
}

/**
 * Durable mode's marker in the data directory: everything in it has been flushed, and
 * every run since has had fsync on. A run with fsync off removes it, so the next durable
 * start flushes what that run may have left in the page cache (see {@link Store.init}).
 */
export const DURABLE_MARKER = 'durable.json';

/**
 * Ends a torn record before the next append. Not just a newline: a short write can land a
 * whole JSON object without its newline, and the stray `#` keeps that line from parsing,
 * so a write that was reported as failed never comes back on replay.
 */
const TORN_BREAK = '#\n';
const TORN_BREAK_BUFFER = Buffer.from(TORN_BREAK);

/** Bound on {@link Store.view}'s barrier rounds; one round is enough unless the scheduler is hostile. */
const VIEW_ROUNDS = 4;

/** Run `fn` over `items` with at most `width` running at once. */
async function eachLimited<T>(items: T[], width: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
}

export interface Limits {
  maxArtifactBytes: number;
  maxSpaceBytes: number;
  maxSpaces: number;
  /** Live versions kept per name; older ones are pruned on publish. 0 or Infinity keeps everything. */
  versionsPerName: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxArtifactBytes: 25 * 1024 * 1024,
  maxSpaceBytes: 1024 * 1024 * 1024,
  maxSpaces: 10000,
  versionsPerName: 100,
};

/** Acknowledgements kept per artifact version; bounds growth from a late or hostile crowd. */
export const MAX_ACKS = 50;

export interface PutInput {
  name: string;
  data: Buffer;
  mime?: string;
  tags?: unknown;
  message?: unknown;
  to?: unknown;
  parent?: unknown;
}

export interface ListFilter {
  name?: string;
  prefix?: string;
  tag?: string;
  q?: string;
  author?: string;
  to?: string;
  kind?: string;
  allVersions?: boolean;
  sinceSeq?: number;
  beforeSeq?: number;
  limit?: number;
}

/** Emitted on every mutation. The HTTP layer turns it into the protocol's `ArtifactEvent`. */
export interface StoreEvent {
  type: ArtifactEventType;
  space: string;
  seq: number;
  artifact: ArtifactMeta;
}

type LogRecord =
  | { t: 'put'; a: ArtifactMeta }
  | { t: 'ack'; id: string; ack: Ack }
  | { t: 'del'; id: string; by: Identity; at: string }
  | { t: 'share'; id: string; share: string }
  | { t: 'unshare'; id: string }
  /** Written only by compaction, so the sequence counter never goes backwards across a rewrite. */
  | { t: 'seq'; n: number }
  /** Written only by compaction: the highest version number each name has ever had. */
  | { t: 'names'; v: Record<string, number> };

function logIdentity(who: unknown): Identity | undefined {
  if (!who || typeof who !== 'object') return undefined;
  const w = who as Partial<Identity>;
  if (typeof w.user !== 'string' || typeof w.agent !== 'string' || typeof w.machine !== 'string') return undefined;
  return { user: w.user, agent: w.agent, machine: w.machine };
}

/**
 * A space's activity from the text of its stored log (`log.jsonl`), oldest first: who
 * published, acknowledged, deleted an artifact, and who joined, with when and what.
 *
 * - one `published` per `put` record, at its `created_at` by its author, with the
 *   addressee when the publish named one;
 * - one `acked` per `ack` record, plus any acknowledgement a compacted `put` record
 *   carries inside it (the same acknowledgement is never listed twice);
 * - one `deleted` per `del` record, at its time by whoever deleted it;
 * - one `joined` per identity, at the earliest moment it appears in the log. The log
 *   has no join record, so joining is derived from first activity.
 *
 * `share`, `unshare`, `seq` and `names` records carry no actor or time and are skipped,
 * as are lines that are not whole records (a torn tail, a `#` break, junk). Pure: no I/O.
 */
export function activityFromLog(raw: string): ActivityEvent[] {
  // Whole records end with a newline; anything after the last one is a torn write.
  const end = raw.lastIndexOf('\n') + 1;
  const metas = new Map<string, { name: string; version: number }>();
  const drafts: ActivityEvent[] = [];
  const seenAcks = new Set<string>();
  const addAck = (id: string, by: Identity, at: string, note: string | undefined): void => {
    const key = [id, by.user, by.agent, by.machine, at].join('\0');
    if (seenAcks.has(key)) return;
    seenAcks.add(key);
    const meta = metas.get(id);
    drafts.push({
      action: 'acked',
      at,
      actor: by,
      ...(meta ? { name: meta.name, version: meta.version } : {}),
      ...(note ? { note } : {}),
    });
  };
  for (const line of raw.slice(0, end).split('\n')) {
    if (!line || line.startsWith('#')) continue;
    let rec: LogRecord;
    try {
      rec = JSON.parse(line) as LogRecord;
    } catch {
      continue;
    }
    if (!rec || typeof rec !== 'object') continue;
    if (rec.t === 'put') {
      const a = rec.a as Partial<ArtifactMeta> | undefined;
      const author = logIdentity(a?.author);
      if (!a || typeof a.id !== 'string' || typeof a.name !== 'string' || !Number.isInteger(a.version) || typeof a.created_at !== 'string' || !author) continue;
      metas.set(a.id, { name: a.name, version: a.version! });
      drafts.push({
        action: 'published',
        at: a.created_at,
        actor: author,
        name: a.name,
        version: a.version,
        ...(typeof a.to === 'string' && a.to ? { to: a.to } : {}),
      });
      for (const ack of Array.isArray(a.acks) ? a.acks : []) {
        const by = logIdentity(ack?.by);
        if (by && typeof ack.at === 'string') addAck(a.id, by, ack.at, typeof ack.note === 'string' ? ack.note : undefined);
      }
    } else if (rec.t === 'ack') {
      const by = logIdentity(rec.ack?.by);
      if (typeof rec.id === 'string' && by && typeof rec.ack.at === 'string') addAck(rec.id, by, rec.ack.at, typeof rec.ack.note === 'string' ? rec.ack.note : undefined);
    } else if (rec.t === 'del') {
      const by = logIdentity(rec.by);
      if (typeof rec.id === 'string' && by && typeof rec.at === 'string') {
        const meta = metas.get(rec.id);
        drafts.push({ action: 'deleted', at: rec.at, actor: by, ...(meta ? { name: meta.name, version: meta.version } : {}) });
      }
    }
  }
  // Who joined, and when: each identity's earliest appearance in the log.
  const first = new Map<string, { at: string; actor: Identity }>();
  for (const e of drafts) {
    const key = memberKey(e.actor);
    const cur = first.get(key);
    if (!cur || e.at < cur.at) first.set(key, { at: e.at, actor: e.actor });
  }
  const joined: ActivityEvent[] = [...first.values()].map(({ at, actor }) => ({ action: 'joined' as const, at, actor }));
  // Chronological by time; at the same moment a join comes before the action that first
  // showed the identity, then log order.
  const rank = (action: ActivityEvent['action']): number => (action === 'joined' ? 0 : 1);
  return [...joined, ...drafts]
    .map((e, i) => ({ e, i }))
    .sort((x, y) => (x.e.at < y.e.at ? -1 : x.e.at > y.e.at ? 1 : 0) || rank(x.e.action) - rank(y.e.action) || x.i - y.i)
    .map((x) => x.e);
}

/**
 * The store's low-level writes. Production uses {@link NODE_IO}; tests substitute
 * implementations that fail part-way (a full disk) to prove nothing is corrupted.
 */
export interface DiskIO {
  /**
   * One write(2) to a file opened for appending: write `data` from `offset` on and return
   * how many bytes landed, which may be fewer than asked (a nearly full disk).
   */
  append(handle: FileHandle, data: Buffer, offset: number): Promise<number>;
  /** Cut an open file back to `size` bytes (undoing a partial append). */
  truncate(handle: FileHandle, size: number): Promise<void>;
  /** Write a whole new file (always a temporary that is renamed into place afterwards). */
  write(file: string, data: string | Buffer): Promise<void>;
  /**
   * Flush an open file's data to stable storage. Used only with {@link StoreOptions.fsync}.
   * Optional so older test doubles still type-check; {@link NODE_IO}'s is used when absent.
   */
  sync?(handle: FileHandle): Promise<void>;
  /** Flush a file or directory by path (a renamed temporary, a new directory entry). Same rules as `sync`. */
  syncPath?(file: string): Promise<void>;
  /** Rename a written temporary over its target. Optional like `sync`; `fs.rename` when absent. */
  rename?(from: string, to: string): Promise<void>;
  /** Open a file (the log, for appending, flushing or cutting back). Optional; `fs.open` when absent. */
  open?(file: string, flags: string, mode?: number): Promise<FileHandle>;
  /** Create a directory and its parents (a space, a blob shard). Optional; `fs.mkdir` when absent. */
  mkdir?(dir: string): Promise<void>;
  /** Remove a file (an unused blob, a failed temporary, a swept leftover). Optional; `fs.unlink` when absent. */
  unlink?(file: string): Promise<void>;
}

/** Store behaviour switches (not limits). */
export interface StoreOptions {
  /**
   * Flush every write to stable storage before it is acknowledged: blob and `space.json`
   * temporaries before their rename, the directory entry after it, and each log record
   * before the publish, ack, delete or share returns. Survives power loss and kernel
   * crashes, at a throughput cost (see key_decisions/2026-12-11-007-fsync-durability.md).
   * Default off: writes survive a process crash, not a power cut.
   */
  fsync?: boolean;
}

export const NODE_IO: DiskIO = {
  append: async (handle, data, offset) => (await handle.write(data, offset, data.length - offset)).bytesWritten,
  truncate: (handle, size) => handle.truncate(size),
  write: (file, data) => writeFile(file, data, { mode: 0o600 }),
  // On macOS libuv turns both into F_FULLFSYNC (a drive cache flush), so they cost more there than on Linux.
  sync: (handle) => handle.datasync(),
  syncPath: async (file) => {
    let flags = 'r';
    if (process.platform === 'win32') {
      // Windows cannot open a directory for flushing (NTFS journals the rename itself), and
      // FlushFileBuffers needs write access, so a file is opened read-write there.
      if ((await lstat(file)).isDirectory()) return;
      flags = 'r+';
    }
    const handle = await open(file, flags);
    let failure: unknown;
    let failed = false;
    try {
      await handle.sync();
    } catch (err) {
      failure = err;
      failed = true;
    }
    try {
      // A delayed write error can surface only on close (NFS and similar): it means the flush
      // did not reach stable storage, so it is a failed flush, not a detail to ignore.
      await handle.close();
    } catch (err) {
      if (!failed) {
        failure = err;
        failed = true;
      }
    }
    if (failed) throw failure;
  },
};

export class StoreError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'StoreError';
  }
}

// ---------------------------------------------------------------- helpers

/** Out of space (ENOSPC) or over a filesystem quota (EDQUOT). */
const DISK_FULL_CODES = new Set(['ENOSPC', 'EDQUOT']);

/** A full disk is an operator problem the caller should hear about plainly, not an internal error. */
function diskError(err: unknown): unknown {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code && DISK_FULL_CODES.has(code)) {
    return new StoreError(507, 'disk_full', 'The hub is out of disk space, so nothing was saved. Free space on the hub, then retry.');
  }
  return err;
}

/** Durable mode: a log flush failed, so the write is not acknowledged and the space stops taking writes. */
function storageFailed(): StoreError {
  return new StoreError(
    503,
    'storage_failed',
    'The hub could not confirm that this write reached its disk, so it was not saved. Writes to this space are paused until the hub restarts; the operator should check the disk.',
  );
}

/**
 * Every temporary file the store writes is `<target>.<6 random [a-z0-9]>.tmp`, next to
 * its target: blobs in their shard directory, `log.jsonl` (compaction) and `space.json`
 * in the space directory. The startup sweep removes only names that match exactly.
 */
function tempName(target: string): string {
  return `${target}.${randomId(6)}.tmp`;
}
const SHARD_RE = /^[a-f0-9]{2}$/;
const BLOB_TMP_RE = /^[a-f0-9]{64}\.[a-z0-9]{6}\.tmp$/;
const SPACE_TMP_RE = /^(?:log\.jsonl|space\.json|log\.cut\.json)\.[a-z0-9]{6}\.tmp$/;

/**
 * A space's log-cut sidecar, `log.cut.json`: `{ "cuts": [LogCut, ...] }`.
 *
 * After a failed durable flush the log is cut back to its last flushed byte. If `ftruncate`
 * fails and so does rewriting the log as that prefix, the store writes this sidecar instead,
 * before the failed writers hear 503: the bytes past the prefix belong to writes reported as
 * failed, and replay must not bring them back. Replay skips a cut only while the log still
 * holds exactly those bytes there (their hash matches), so a stale sidecar (the log was cut
 * or compacted after all) is ignored. The startup compaction then drops the bytes, and the
 * sidecar is removed (review 2026-12-13; decision 007's failed-flush steps).
 */
export const LOG_CUTS = 'log.cut.json';

/** One range of a space's log that belongs to writes reported as failed. */
export interface LogCut {
  from: number;
  to: number;
  sha256: string;
}

/** The cuts a space's sidecar lists (none if it is missing or unreadable). */
async function readLogCuts(dir: string): Promise<LogCut[]> {
  try {
    const parsed = JSON.parse(await readFile(path.join(dir, LOG_CUTS), 'utf8')) as { cuts?: unknown };
    if (!Array.isArray(parsed.cuts)) return [];
    return parsed.cuts.filter(
      (c): c is LogCut =>
        typeof c === 'object' && c !== null && Number.isSafeInteger(c.from) && Number.isSafeInteger(c.to) && typeof c.sha256 === 'string',
    );
  } catch {
    return [];
  }
}

/**
 * The log's text without the cuts whose bytes it still holds; `applied` counts the ranges
 * removed (a cut that matches but lies wholly inside an earlier one adds none). A cut whose
 * range is reversed or empty, reaches past the log or does not match the bytes there is
 * ignored. Cuts can overlap: a failed flush's cut starts at the last durable byte, which can
 * be before a record an earlier failed append left behind and named in a cut of its own. The
 * bytes removed are therefore the union of every matching range, never just the first cut
 * that covers each byte (round 40: skipping the wider cut left its tail — a failed record
 * behind a TORN_BREAK — to be replayed after a restart).
 *
 * A cut can also start mid-line: a short-written record that was reported failed stays in
 * the log without its newline, and the next append's TORN_BREAK is where a failed append's
 * (or a failed flush's) cut begins. Deleting the range outright would glue that unterminated
 * line to the next record, and replay would drop both as one unparseable line (round 40: an
 * acknowledged publish vanished after restart). Each range is therefore replaced by a
 * {@link TORN_BREAK} — a line no record parses, as the `#` break itself did before.
 */
function withoutCuts(log: Buffer, cuts: LogCut[]): { text: string; applied: number } {
  const valid = cuts
    .filter((c) => c.from >= 0 && c.from < c.to && c.to <= log.length && sha256(log.subarray(c.from, c.to)) === c.sha256)
    // Same start: the wider cut first, so its range is taken whole.
    .sort((x, y) => x.from - y.from || y.to - x.to);
  const parts: Buffer[] = [];
  let at = 0;
  let applied = 0;
  for (const c of valid) {
    if (c.to <= at) continue; // already inside a range an earlier cut took out
    if (c.from > at) parts.push(log.subarray(at, c.from));
    // The removed range becomes a line no record parses: the bytes before it may be a
    // short-written record that never got its newline (see the doc comment).
    parts.push(TORN_BREAK_BUFFER);
    at = c.to;
    applied++;
  }
  parts.push(log.subarray(at));
  return { text: Buffer.concat(parts).toString('utf8'), applied };
}

const HEX64_RE = /^[a-f0-9]{64}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIdentity(value: unknown): value is Identity {
  return isObject(value) && typeof value.user === 'string' && typeof value.agent === 'string' && typeof value.machine === 'string';
}

function isAck(value: unknown): value is Ack {
  return isObject(value) && isIdentity(value.by) && typeof value.at === 'string' && (value.note === undefined || typeof value.note === 'string');
}

/** A stored `space.json` with the directory's own id and every field the routes read. */
function isSpaceFile(value: unknown, dirId: string): value is SpaceFile {
  if (!isObject(value)) return false;
  return (
    value.id === dirId &&
    typeof value.name === 'string' &&
    typeof value.created_at === 'string' &&
    typeof value.read_hash === 'string' &&
    HEX64_RE.test(value.read_hash) &&
    typeof value.write_hash === 'string' &&
    HEX64_RE.test(value.write_hash)
  );
}

/** One artifact record as the store writes it (a `put` line, or a compacted one). */
function isArtifactRecord(value: unknown, spaceId: string): value is ArtifactMeta {
  if (!isObject(value)) return false;
  if (typeof value.id !== 'string' || value.id === '' || value.space !== spaceId) return false;
  if (typeof value.name !== 'string' || value.name === '') return false;
  if (!Number.isSafeInteger(value.seq) || (value.seq as number) < 0) return false;
  if (!Number.isSafeInteger(value.version) || (value.version as number) < 1) return false;
  if (typeof value.kind !== 'string' || typeof value.mime !== 'string' || typeof value.text !== 'boolean') return false;
  if (!Number.isSafeInteger(value.size) || (value.size as number) < 0) return false;
  if (typeof value.sha256 !== 'string' || !HEX64_RE.test(value.sha256)) return false;
  if (!Array.isArray(value.tags) || !value.tags.every((t) => typeof t === 'string')) return false;
  if (value.message !== undefined && typeof value.message !== 'string') return false;
  if (value.to !== undefined && typeof value.to !== 'string') return false;
  if (value.parent !== undefined && typeof value.parent !== 'string') return false;
  if (value.preview !== undefined && typeof value.preview !== 'string') return false;
  if (!isIdentity(value.author) || typeof value.created_at !== 'string') return false;
  if (value.deleted !== undefined && typeof value.deleted !== 'boolean') return false;
  if (value.share !== undefined && typeof value.share !== 'string') return false;
  if (value.acks !== undefined && (!Array.isArray(value.acks) || !value.acks.every(isAck))) return false;
  return true;
}

/**
 * Whether a parsed log line is a record `apply` can take whole. A corrupt line (bad JSON, or
 * valid JSON of the wrong shape) is skipped on replay instead of half-applying itself (a
 * missing `size` turned `bytes` into NaN; a missing `name` listed an artifact without one).
 */
function isLogRecord(rec: unknown, spaceId: string): rec is LogRecord {
  if (!isObject(rec)) return false;
  switch (rec.t) {
    case 'put':
      return isArtifactRecord(rec.a, spaceId);
    case 'ack':
      return typeof rec.id === 'string' && isAck(rec.ack);
    case 'del':
      return typeof rec.id === 'string' && isIdentity(rec.by) && typeof rec.at === 'string';
    case 'share':
      return typeof rec.id === 'string' && typeof rec.share === 'string' && rec.share !== '';
    case 'unshare':
      return typeof rec.id === 'string';
    case 'seq':
      return Number.isSafeInteger(rec.n) && (rec.n as number) >= 0;
    case 'names':
      return isObject(rec.v) && Object.values(rec.v).every((n) => Number.isSafeInteger(n) && (n as number) >= 0);
    default:
      return false;
  }
}

/**
 * A leftover temporary must be this much older than the current process before the sweep
 * removes it, so a second process pointed at the same directory by mistake never loses a
 * file it is about to rename. Writes take milliseconds; a minute is a wide margin.
 */
export const SWEEP_GRACE_MS = 60_000;

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** Short, non-secret identifier. Secrets use hex from randomBytes directly. */
export function randomId(len: number): string {
  let out = '';
  for (const b of randomBytes(len)) out += ALPHABET[b % ALPHABET.length];
  return out;
}

export function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Strip control characters, trim and cap a free-form label. */
export function cleanLabel(value: unknown, max: number, fallback = '', multiline = false): string {
  if (typeof value !== 'string') return fallback;
  let out = '';
  for (const ch of value) {
    const c = ch.codePointAt(0) ?? 0;
    const keep = multiline && (c === 10 || c === 9);
    if ((c < 32 || c === 127) && !keep) continue;
    out += ch;
    if (out.length >= max) break;
  }
  out = out.trim();
  return out || fallback;
}

const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9._/ @+()-]*$/;

export function validateName(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new StoreError(400, 'bad_name', 'Artifact name is required, e.g. "plans/auth-refactor.md".');
  }
  if (value.length > 200 || value !== value.trim() || !NAME_RE.test(value)) {
    throw new StoreError(
      400,
      'bad_name',
      'Artifact names are 1-200 chars of letters, digits, space and ._/@+()- and must start with a letter, digit or underscore.',
    );
  }
  if (value.endsWith('/') || value.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new StoreError(400, 'bad_name', 'Artifact names cannot contain empty, "." or ".." path segments.');
  }
  return value;
}

const TAG_RE = /^[a-z0-9][a-z0-9._:-]{0,39}$/;

export function validateTags(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new StoreError(400, 'bad_tags', 'tags must be an array of strings.');
  const out: string[] = [];
  for (const raw of value) {
    const tag = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!TAG_RE.test(tag)) {
      throw new StoreError(400, 'bad_tags', 'Tags are 1-40 chars of a-z, 0-9 and ._:- (e.g. "plan", "pr:142").');
    }
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > 20) throw new StoreError(400, 'bad_tags', 'At most 20 tags per artifact.');
  return out;
}

const EXT_MIME: Record<string, string> = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  log: 'text/plain',
  html: 'text/html',
  htm: 'text/html',
  json: 'application/json',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  diff: 'text/x-diff',
  patch: 'text/x-diff',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  xml: 'application/xml',
  zip: 'application/zip',
};

const CODE_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cc',
  'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'sql', 'css', 'scss', 'less', 'toml', 'yaml', 'yml',
  'xml', 'lua', 'r', 'scala', 'dart', 'vue', 'svelte', 'tf', 'proto', 'graphql', 'gql', 'ini', 'conf', 'ex',
  'exs', 'erl', 'hs', 'clj', 'zig', 'nim', 'pl', 'm', 'mm', 'gradle', 'cmake', 'dockerfile', 'makefile',
]);

const MIME_RE = /^[a-z0-9][a-z0-9.+-]*[/][a-z0-9][a-z0-9.+-]*$/;

export function extOf(name: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1).toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return base === 'dockerfile' || base === 'makefile' ? base : '';
  return base.slice(dot + 1);
}

export function looksText(data: Buffer): boolean {
  if (data.subarray(0, 8192).includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

export function pickMime(name: string, declared: unknown, text: boolean): string {
  if (typeof declared === 'string') {
    const base = declared.split(';')[0]!.trim().toLowerCase();
    if (MIME_RE.test(base) && base.length <= 100) return base;
  }
  return EXT_MIME[extOf(name)] ?? (text ? 'text/plain' : 'application/octet-stream');
}

export function detectKind(name: string, mime: string, text: boolean): Kind {
  const ext = extOf(name);
  if (!text) {
    if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
    if (mime.startsWith('image/') && mime !== 'image/svg+xml') return 'image';
    return 'binary';
  }
  if (ext === 'md' || ext === 'markdown' || mime === 'text/markdown') return 'markdown';
  if (ext === 'html' || ext === 'htm' || mime === 'text/html') return 'html';
  if (ext === 'svg' || mime === 'image/svg+xml') return 'svg';
  if (ext === 'json' || mime === 'application/json') return 'json';
  if (ext === 'csv' || ext === 'tsv' || mime === 'text/csv') return 'csv';
  if (ext === 'diff' || ext === 'patch' || mime === 'text/x-diff') return 'diff';
  if (CODE_EXT.has(ext)) return 'code';
  return 'text';
}

const BROADCAST = new Set(['*', 'all', 'everyone', 'anyone']);

function addressees(to: string | undefined): string[] {
  if (!to) return [];
  return to
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isBroadcast(to: string | undefined): boolean {
  return addressees(to).some((t) => BROADCAST.has(t));
}

/** Does a handoff's `to` field address this identity? */
export function addressedTo(to: string | undefined, who: Identity): boolean {
  const targets = addressees(to);
  if (targets.length === 0) return false;
  const u = who.user.toLowerCase();
  const a = who.agent.toLowerCase();
  const m = who.machine.toLowerCase();
  const mine = new Set([u, a, m, `${u}/${a}`, `${u}@${m}`, `${a}@${m}`, `${u}/${a}@${m}`]);
  return targets.some((t) => BROADCAST.has(t) || mine.has(t));
}

function sameIdentity(x: Identity, y: Identity): boolean {
  return x.user === y.user && x.agent === y.agent && x.machine === y.machine;
}

function memberKey(who: Identity): string {
  return `${who.user}/${who.agent}@${who.machine}`;
}

function lastLive(versions: ArtifactMeta[] | undefined): ArtifactMeta | undefined {
  if (!versions) return undefined;
  for (let i = versions.length - 1; i >= 0; i--) {
    if (!versions[i]!.deleted) return versions[i];
  }
  return undefined;
}

function rosterSee(state: SpaceState, who: Identity, at: string, published: number): void {
  const key = memberKey(who);
  const cur = state.roster.get(key);
  if (!cur) state.roster.set(key, { who, last_seen: at, published });
  else {
    if (at > cur.last_seen) cur.last_seen = at;
    cur.published += published;
  }
}

/** Lowercased search text per artifact, built once: none of these fields change after publish. */
const haystacks = new WeakMap<ArtifactMeta, string>();

function haystack(a: ArtifactMeta): string {
  let hay = haystacks.get(a);
  if (hay === undefined) {
    hay = [a.name, a.message ?? '', a.tags.join(' '), a.preview ?? '', a.author.user, a.author.agent, a.author.machine]
      .join(' ')
      .toLowerCase();
    haystacks.set(a, hay);
  }
  return hay;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Number.isFinite(n) ? Math.floor(n) : lo));
}

/** Error codes Windows returns while another handle (antivirus, indexer, a reader) briefly holds a file. */
const TRANSIENT_FS_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

/**
 * Atomically move `from` over `to`. POSIX rename replaces the target even while it is
 * open; on Windows the same call fails with EPERM/EACCES/EBUSY while another process
 * (antivirus, the indexer, a reader) holds the target or it is pending deletion. There,
 * retry those codes with backoff for about 2 s before giving up. Elsewhere they are real
 * permission errors and fail at once. `move`, `platform` and `sleep` are injectable for tests.
 */
export async function replaceFile(
  from: string,
  to: string,
  move: (from: string, to: string) => Promise<void> = rename,
  platform: NodeJS.Platform = process.platform,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await move(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (platform !== 'win32' || attempt >= 8 || !TRANSIENT_FS_CODES.has(code)) throw err;
      await sleep(10 * 2 ** Math.min(attempt, 6));
    }
  }
}

function newState(info: SpaceFile): SpaceState {
  return {
    info,
    seq: 0,
    bytes: 0,
    tornTail: false,
    pendingCuts: [],
    artifacts: new Map(),
    byName: new Map(),
    presence: new Map(),
    roster: new Map(),
    liveVersions: 0,
    liveNames: 0,
    handoffs: new Set(),
    lastVersion: new Map(),
  };
}

function publicSpace(info: SpaceFile): SpaceInfo {
  return { id: info.id, name: info.name, created_at: info.created_at };
}

const TOKEN_RE = /^b([tr])_([a-z0-9]{10})_([a-f0-9]{48})$/;

// ------------------------------------------------------------------ store

export class Store extends EventEmitter {
  private spaces = new Map<string, SpaceState>();
  private shares = new Map<string, { space: string; id: string }>();
  private refs = new Map<string, number>();
  private queues = new Map<string, Promise<unknown>>();
  /** Digests a publish is in the middle of using. Blobs are shared across spaces but write queues are per space. */
  private pins = new Map<string, number>();
  /** Blob removals in flight, so a publish of the same bytes waits instead of racing the unlink. */
  private dropping = new Map<string, Promise<void>>();
  /** Blob shard directories known to exist, so a publish skips the mkdir syscall. */
  private shards = new Set<string>();
  /** Mutations that have started, so {@link close} can wait for them to reach the disk. */
  private inflight = new Set<Promise<unknown>>();
  private closing = false;
  private readonly fsync: boolean;
  /**
   * Durable mode: blobs this process is writing, until their bytes and their name are
   * flushed. A publish of the same bytes waits on it instead of trusting `existsSync`
   * (the file can be renamed into place before its directory entry is flushed).
   */
  private blobFlushes = new Map<string, Promise<void>>();
  /** Durable mode: one group flush per directory (blob shards, `blobs/`, `spaces/`). */
  private dirFlushes = new Map<string, FlushGroup>();
  /**
   * Durable mode: blobs that existed on disk without a live reference (left by a crash
   * between a rename and its flush) and that this process has since flushed for reuse.
   */
  private flushedOrphans = new Set<string>();

  constructor(
    readonly dir: string,
    readonly limits: Limits = DEFAULT_LIMITS,
    private readonly io: DiskIO = NODE_IO,
    options: StoreOptions = {},
  ) {
    super();
    this.setMaxListeners(0);
    this.fsync = options.fsync === true;
  }

  /** Whether writes are flushed to stable storage before they are acknowledged. */
  get durable(): boolean {
    return this.fsync;
  }

  private syncHandle(handle: FileHandle): Promise<void> {
    return this.io.sync ? this.io.sync(handle) : NODE_IO.sync!(handle);
  }

  private syncPath(file: string): Promise<void> {
    return this.io.syncPath ? this.io.syncPath(file) : NODE_IO.syncPath!(file);
  }

  private openFile(file: string, flags: string, mode?: number): Promise<FileHandle> {
    return this.io.open ? this.io.open(file, flags, mode) : open(file, flags, mode);
  }

  private async makeDir(dir: string): Promise<void> {
    if (this.io.mkdir) await this.io.mkdir(dir);
    else await mkdir(dir, { recursive: true });
  }

  private removeFile(file: string): Promise<void> {
    return this.io.unlink ? this.io.unlink(file) : unlink(file);
  }

  /**
   * Load every space. `sweepBefore` is the cutoff (epoch ms) for removing temporaries left
   * by a crash mid-write; by default anything older than this process minus {@link SWEEP_GRACE_MS}.
   *
   * Durable mode also makes sure what is already on disk is on stable storage before
   * anything new is acknowledged on top of it (see {@link flushExisting}).
   */
  async init(opts: { sweepBefore?: number } = {}): Promise<void> {
    await this.makeDir(path.join(this.dir, 'blobs'));
    await this.makeDir(path.join(this.dir, 'spaces'));
    const cutoff = opts.sweepBefore ?? performance.timeOrigin - SWEEP_GRACE_MS;
    const sweeping = this.sweepBlobTemporaries(cutoff);
    let swept = 0;
    const compactable: SpaceState[] = [];
    /** Spaces whose replay skipped bytes a log-cut sidecar names. */
    const cut = new Set<SpaceState>();
    const entries = await readdir(path.join(this.dir, 'spaces'), { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(this.dir, 'spaces', entry.name);
      swept += await sweepDir(dir, SPACE_TMP_RE, cutoff, (f) => this.removeFile(f));
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readFile(path.join(dir, 'space.json'), 'utf8'));
      } catch (err) {
        // A space directory whose space.json never landed (a crash during creation) is just skipped.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn(`[baton] skipped space ${entry.name}: unreadable space.json (${(err as Error).message})`);
        }
        continue;
      }
      if (!isSpaceFile(parsed, entry.name)) {
        // E.g. null, a list, missing hashes, or an id that is not this directory's: taking it
        // would crash startup or write the log into a directory that does not exist.
        console.warn(`[baton] skipped space ${entry.name}: space.json is not a valid space record`);
        continue;
      }
      const info = parsed;
      const state = newState(info);
      this.spaces.set(info.id, state);
      const logPath = path.join(dir, 'log.jsonl');
      if (!existsSync(logPath)) continue;
      let records: number;
      try {
        if (existsSync(path.join(dir, LOG_CUTS))) {
          const log = await readFile(logPath);
          const { text, applied } = withoutCuts(log, await readLogCuts(dir));
          records = this.replay(state, text);
          if (applied > 0) {
            // The next append goes after the skipped bytes, which may end in a torn record.
            state.tornTail = log.length > 0 && log[log.length - 1] !== 0x0a;
            // Compaction rewrites the log without the skipped bytes; then the sidecar can go.
            cut.add(state);
            compactable.push(state);
            continue;
          }
          // Stale: the log no longer holds what it names.
          await this.removeFile(path.join(dir, LOG_CUTS)).catch(() => {});
        } else records = this.replay(state, await readFile(logPath, 'utf8'));
      } catch (err) {
        // A log that cannot be read (a directory in its place, a permission error) must not
        // stop the hub from serving its other spaces; leave the space's files untouched.
        for (const a of state.artifacts.values()) {
          if (!a.deleted) this.refs.set(a.sha256, (this.refs.get(a.sha256) ?? 1) - 1);
          if (a.share) this.shares.delete(a.share);
        }
        this.spaces.delete(info.id);
        console.warn(`[baton] skipped space ${entry.name}: could not read its log (${(err as Error).message})`);
        continue;
      }
      // Deletes, re-publishes and shares leave records behind forever; compact when they pile up.
      const live = [...state.artifacts.values()].filter((a) => !a.deleted).length;
      if (records > live + Math.max(40, live)) compactable.push(state);
    }
    // The sweep also learns the shard directories, which the durable flush below needs.
    swept += await sweeping;
    if (this.fsync) await this.flushExisting();
    else await this.forgetDurable();
    for (const state of compactable) {
      try {
        await this.compact(state);
      } catch (err) {
        // Compaction only saves space and replay time. The original log is untouched, so
        // keep starting (a full disk must not stop the hub from serving what it has). A
        // log-cut sidecar stays, and keeps working, until a later start compacts.
        console.warn(`[baton] skipped compacting space ${state.info.id}: ${(err as Error).message}`);
        continue;
      }
      if (cut.has(state)) {
        // If this fails the sidecar is stale (the bytes it names are gone) and is ignored.
        await this.removeFile(path.join(this.dir, 'spaces', state.info.id, LOG_CUTS)).catch(() => {});
      }
    }
    if (swept > 0) console.warn(`[baton] removed ${swept} temporary file(s) left by an earlier crash`);
  }

  /**
   * Durable mode, at startup. A run with fsync off may have left records, blobs, a log-cut
   * sidecar and directory entries in the OS page cache, and a power cut would still lose them
   * after this run starts acknowledging writes on top. Unless {@link DURABLE_MARKER} says every
   * run since the last such flush was durable, flush everything once, in the same order a write
   * uses: referenced blobs, then their directories, then each space's files (the log-cut sidecar
   * included: its cuts are what keeps failed writes from replaying) and directory, then `spaces/`.
   * A flush that fails refuses the start: claiming durability over a disk that cannot confirm it
   * would be wrong.
   */
  private async flushExisting(): Promise<void> {
    const marker = path.join(this.dir, DURABLE_MARKER);
    if (existsSync(marker)) return;
    const started = performance.now();
    const digests = [...this.refs].filter(([, n]) => n > 0).map(([digest]) => digest);
    let flushed = 0;
    const flush = async (file: string): Promise<void> => {
      try {
        await this.syncPath(file);
        flushed++;
      } catch (err) {
        // A missing blob is reported when it is read; it is not a flush failure.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    };
    try {
      await eachLimited(digests, 8, (digest) => flush(this.blobPath(digest)));
      await eachLimited([...this.shards], 8, flush);
      await flush(path.join(this.dir, 'blobs'));
      for (const state of this.spaces.values()) {
        const dir = path.join(this.dir, 'spaces', state.info.id);
        await flush(path.join(dir, 'space.json'));
        await flush(path.join(dir, 'log.jsonl'));
        // Only a sidecar still on disk (a cut that matched, whose compaction has not run yet or failed).
        if (existsSync(path.join(dir, LOG_CUTS))) await flush(path.join(dir, LOG_CUTS));
        await flush(dir);
      }
      await flush(path.join(this.dir, 'spaces'));
    } catch (err) {
      throw new Error(
        `fsync is on, but flushing the data an earlier run wrote without it failed (${(err as Error).message}). ` +
          'Check the disk, or start without BATON_FSYNC.',
      );
    }
    if (digests.length > 0 || this.spaces.size > 0) {
      console.warn(`[baton] fsync: flushed ${flushed} existing file(s) and directories in ${Math.round(performance.now() - started)} ms`);
    }
    try {
      // The marker only saves the next durable start this flush; failing to write it is not fatal.
      await this.writeAtomic(marker, JSON.stringify({ fsync: true, flushed_at: new Date().toISOString() }) + '\n');
    } catch (err) {
      console.warn(`[baton] could not write ${DURABLE_MARKER} (${(err as Error).message}); the next durable start flushes again`);
    }
  }

  /** fsync off: this run's writes may sit in the page cache, so the next durable start must flush them. */
  private async forgetDurable(): Promise<void> {
    try {
      await this.removeFile(path.join(this.dir, DURABLE_MARKER));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(`[baton] could not remove ${DURABLE_MARKER} (${(err as Error).message}); remove it before starting with fsync on`);
      }
    }
  }

  /** Apply a space's log text to a fresh state; returns how many records were applied. */
  private replay(state: SpaceState, raw: string): number {
    let records = 0;
    // Every record ends with a newline, so text after the last one is a torn write, even
    // when it parses: a short write can land a whole JSON object without its newline, for
    // a write that was reported as failed.
    const end = raw.lastIndexOf('\n') + 1;
    for (const line of raw.slice(0, end).split('\n')) {
      if (!line) continue;
      try {
        const rec: unknown = JSON.parse(line);
        if (!isLogRecord(rec, state.info.id)) continue;
        this.apply(state, rec);
        records++;
      } catch {
        // A torn write from a crash, or a corrupt record: skip it rather than refuse to start.
      }
    }
    // Make sure the next append starts on its own line after a torn write. Nothing is
    // written here, so a hub on a full disk still starts and serves reads.
    state.tornTail = end < raw.length;
    return records;
  }

  /**
   * Stop accepting mutations (they fail with 503 `shutting_down`) and wait until every
   * mutation already started has reached the disk. Reads keep working.
   */
  async close(): Promise<void> {
    this.closing = true;
    while (this.inflight.size > 0) await Promise.allSettled([...this.inflight]);
  }

  /** Run a mutation unless the store is closing, and track it so {@link close} can wait for it. */
  private mutate<T>(fn: () => Promise<T>): Promise<T> {
    if (this.closing) {
      return Promise.reject(new StoreError(503, 'shutting_down', 'This hub is shutting down. Retry in a moment.'));
    }
    const job = fn();
    this.inflight.add(job);
    const done = (): void => {
      this.inflight.delete(job);
    };
    job.then(done, done);
    return job;
  }

  /** Remove blob temporaries older than `cutoff`, and learn which shard directories exist. */
  private async sweepBlobTemporaries(cutoff: number): Promise<number> {
    const root = path.join(this.dir, 'blobs');
    const shards = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory() && SHARD_RE.test(d.name));
    const counts = await Promise.all(
      shards.map(async (d) => {
        const shard = path.join(root, d.name);
        this.shards.add(shard);
        return sweepDir(shard, BLOB_TMP_RE, cutoff, (f) => this.removeFile(f));
      }),
    );
    return counts.reduce((x, y) => x + y, 0);
  }

  // ------------------------------------------------------------- spaces

  createSpace(nameInput: unknown): Promise<{ space: SpaceInfo; token: string; read_token: string }> {
    return this.mutate(() => this.createSpaceNow(nameInput));
  }

  private async createSpaceNow(nameInput: unknown): Promise<{ space: SpaceInfo; token: string; read_token: string }> {
    if (this.spaces.size >= this.limits.maxSpaces) {
      throw new StoreError(507, 'too_many_spaces', 'This hub has reached its space limit.');
    }
    const name = cleanLabel(nameInput, 80, 'untitled space');
    let id = randomId(10);
    // Also skip ids whose directory exists on disk (an unreadable space is not loaded, but it is not ours to reuse).
    while (this.spaces.has(id) || existsSync(path.join(this.dir, 'spaces', id))) id = randomId(10);
    const token = `bt_${id}_${randomBytes(24).toString('hex')}`;
    const readToken = `br_${id}_${randomBytes(24).toString('hex')}`;
    const info: SpaceFile = {
      id,
      name,
      created_at: new Date().toISOString(),
      write_hash: sha256(token),
      read_hash: sha256(readToken),
    };
    const dir = path.join(this.dir, 'spaces', id);
    try {
      await this.makeDir(dir);
      if (this.fsync) await this.flushDir(path.dirname(dir));
      // Atomic, so a crash or a full disk never leaves a half-written space.json (which would
      // silently drop the space on the next start while its owner still holds the token).
      await this.writeAtomic(path.join(dir, 'space.json'), JSON.stringify(info, null, 2));
    } catch (err) {
      // The directory is brand new (the id was checked above), so nothing else lives in it.
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      throw diskError(err);
    }
    this.spaces.set(id, newState(info));
    return { space: publicSpace(info), token, read_token: readToken };
  }

  /** Resolve a bearer token to its space and role. Only token hashes are stored. */
  authenticate(token: string): { space: SpaceInfo; role: Role } | null {
    const m = TOKEN_RE.exec(token);
    if (!m) return null;
    const state = this.spaces.get(m[2]!);
    if (!state) return null;
    const role: Role = m[1] === 't' ? 'write' : 'read';
    const expected = role === 'write' ? state.info.write_hash : state.info.read_hash;
    if (!safeEqual(sha256(token), expected)) return null;
    return { space: publicSpace(state.info), role };
  }

  spaceCount(): number {
    return this.spaces.size;
  }

  /**
   * The space's sequence number as a client may rely on it. In durable mode that is the
   * last one on stable storage: every record announces an event, and events wait for
   * their flush, so it is one below the oldest event still waiting. A stream's `hello`
   * and a listing's `seq` therefore never point past what a restart would replay.
   */
  seq(spaceId: string): number {
    const state = this.mustSpace(spaceId);
    const pending = state.commit?.events[0];
    return pending ? pending.event.seq - 1 : state.seq;
  }

  /**
   * Run a read against state that is on stable storage, and return what it returns.
   *
   * With fsync off this just calls `read`. In durable mode a record is applied in memory
   * when it is appended (the next writer's checks need it) and flushed a moment later, so
   * a plain read could see a record that a failed flush then takes back. Here, if any
   * record of the space is still waiting for its flush, the reader joins a barrier that
   * takes the space's write queue (so nothing new is appended meanwhile) until a flush
   * covers everything appended so far. `read` then runs synchronously after the check,
   * so it sees only flushed records. Concurrent readers share one barrier. After a failed
   * flush, the read waits for the space to be reloaded from what the disk holds.
   *
   * The cost is paid only by reads that overlap a flush: up to one flush of waiting, and
   * writers queued behind the barrier start their own flush instead of joining the running one.
   */
  async view<T>(spaceId: string, read: () => T): Promise<T> {
    for (let round = 0; this.fsync && round < VIEW_ROUNDS; round++) {
      const commit = this.spaces.get(spaceId)?.commit;
      if (!commit) break;
      if (commit.group.failed !== null) {
        await (commit.recovery ??= this.recoverSpace(spaceId, commit));
        break;
      }
      if (commit.group.durableTicket >= commit.ticket) break;
      await this.barrier(spaceId, commit);
    }
    return read();
  }

  /** {@link view}'s shared barrier: hold the space's queue until everything appended is flushed. */
  private barrier(spaceId: string, commit: LogCommit): Promise<void> {
    if (!commit.barrier) {
      commit.barrier = this.enqueue(spaceId, () => commit.group.wait(commit.ticket))
        // A failed flush is the next round's business (it reloads the space).
        .catch(() => {})
        .then(() => {
          commit.barrier = undefined;
        });
    }
    return commit.barrier;
  }

  /** The space a share token belongs to, if it is live (for {@link view} on the public routes). */
  shareSpace(share: string): string | undefined {
    return this.shares.get(share)?.space;
  }

  /** Record that an identity talked to the hub (in-memory presence only). */
  touch(spaceId: string, who: Identity): void {
    const state = this.spaces.get(spaceId);
    if (!state) return;
    if (state.presence.size > 2000) state.presence.clear();
    state.presence.set(memberKey(who), { who, at: new Date().toISOString() });
  }

  members(spaceId: string): Member[] {
    const state = this.mustSpace(spaceId);
    const out = new Map<string, Member>();
    const see = (who: Identity, at: string, published: number): void => {
      const key = memberKey(who);
      const cur = out.get(key);
      if (!cur) out.set(key, { who, last_seen: at, published });
      else {
        if (at > cur.last_seen) cur.last_seen = at;
        cur.published += published;
      }
    };
    // The roster is kept up to date as records are applied, so this is O(members), not O(artifacts).
    for (const m of state.roster.values()) see(m.who, m.last_seen, m.published);
    for (const p of state.presence.values()) see(p.who, p.at, 0);
    return [...out.values()].sort((x, y) => (x.last_seen < y.last_seen ? 1 : -1));
  }

  stats(spaceId: string): SpaceStats {
    const state = this.mustSpace(spaceId);
    const members = this.members(spaceId);
    return {
      artifacts: state.liveNames,
      versions: state.liveVersions,
      bytes: state.bytes,
      users: new Set(members.map((m) => m.who.user)).size,
      agents: new Set(members.map((m) => m.who.agent)).size,
      machines: new Set(members.map((m) => m.who.machine)).size,
    };
  }

  // ---------------------------------------------------------- artifacts

  put(spaceId: string, input: PutInput, author: Identity): Promise<{ artifact: ArtifactMeta; unchanged: boolean }> {
    return this.mutate(() => this.putNow(spaceId, input, author));
  }

  private async putNow(spaceId: string, input: PutInput, author: Identity): Promise<{ artifact: ArtifactMeta; unchanged: boolean }> {
    const state = this.mustSpace(spaceId);
    const name = validateName(input.name);
    const data = input.data;
    if (data.length === 0) throw new StoreError(400, 'empty', 'Artifact content is empty.');
    if (data.length > this.limits.maxArtifactBytes) {
      throw new StoreError(413, 'too_large', `Artifact exceeds the ${this.limits.maxArtifactBytes} byte limit of this hub.`);
    }
    const tags = validateTags(input.tags);
    const message = cleanLabel(input.message, 2000, '', true) || undefined;
    const rawTo = cleanLabel(input.to, 200);
    const to = rawTo || undefined;
    // An explicit empty "to" is how a publish says "no handoff this time".
    const dropTo = input.to !== undefined && rawTo === '';
    const parent = cleanLabel(input.parent, 40) || undefined;
    const digest = sha256(data);
    const text = looksText(data);
    const mime = pickMime(name, input.mime, text);
    const kind = detectKind(name, mime, text);
    // Fast refusals before any disk I/O; the queued step below re-checks authoritatively.
    // Skipped when the bytes match the latest version, which may be an idempotent retry.
    if (lastLive(state.byName.get(name))?.sha256 !== digest) {
      if (state.bytes + data.length > this.limits.maxSpaceBytes) {
        throw new StoreError(507, 'quota', 'This space is full. Delete old artifacts or raise the hub quota.');
      }
      if (parent && !state.artifacts.has(parent)) {
        throw new StoreError(400, 'bad_parent', `Parent artifact ${parent} does not exist in this space.`);
      }
    }

    // The blob is content-addressed and independent of this space's ordering, so write it
    // before joining the space's queue: concurrent publishes then overlap their blob I/O and
    // the queue only serialises the log append. The pin (taken synchronously inside pinBlob)
    // keeps a delete in any space from removing the bytes until this publish settles
    // (in durable mode, until its record is flushed).
    await this.pinBlob(digest, data);
    try {
      return await this.commitWrite(state, async (later) => {
        const versions = state.byName.get(name) ?? [];
        const latest = lastLive(versions);
        // A handoff stays open across new versions until someone acknowledges it, so a
        // typo-fix version does not silently cancel it. Addressing it again replaces that.
        // A new version keeps the previous addressee unless the publish names another one:
        // an update must not silently cancel a handoff nobody has picked up yet (and for a
        // broadcast, "nobody" includes the recipients who have not acknowledged it).
        const carried = latest?.to || undefined;
        const effectiveTo = dropTo ? undefined : (to ?? carried);
        if (
          latest &&
          latest.sha256 === digest &&
          (latest.to ?? '') === (effectiveTo ?? '') &&
          (latest.message ?? '') === (message ?? '') &&
          (latest.parent ?? '') === (parent ?? '') &&
          latest.mime === mime &&
          latest.tags.join(',') === tags.join(',') &&
          // An addressed publish that was already acknowledged is a new handoff, not a retry.
          (!effectiveTo || latest.acks.length === 0)
        ) {
          // Idempotent re-publish (agent retries are common): no new version.
          return { artifact: latest, unchanged: true };
        }
        if (state.bytes + data.length > this.limits.maxSpaceBytes) {
          throw new StoreError(507, 'quota', 'This space is full. Delete old artifacts or raise the hub quota.');
        }
        if (parent && !state.artifacts.has(parent)) {
          throw new StoreError(400, 'bad_parent', `Parent artifact ${parent} does not exist in this space.`);
        }
        const artifact: ArtifactMeta = {
          id: `art_${randomId(12)}`,
          space: spaceId,
          seq: state.seq + 1,
          name,
          version: (state.lastVersion.get(name) ?? 0) + 1,
          kind,
          mime,
          text,
          size: data.length,
          sha256: digest,
          tags,
          message,
          to: effectiveTo,
          parent,
          preview: text ? data.subarray(0, 1200).toString('utf8').slice(0, 400) : undefined,
          author,
          created_at: new Date().toISOString(),
          acks: [],
        };
        const rec: LogRecord = { t: 'put', a: artifact };
        await this.append(state, rec);
        this.apply(state, rec);
        // The version is stored from here on: announce it (with its own sequence number;
        // in durable mode the event waits for the flush), then prune. Retention is best
        // effort; a failed prune must not report a stored publish as failed, and the next
        // publish of this name prunes again.
        this.announce('published', state, artifact);
        await this.pruneVersions(state, name, later).catch((err: unknown) => {
          console.warn(`[baton] version retention for "${name}" deferred: ${(err as Error).message}`);
        });
        return { artifact, unchanged: false };
      });
    } finally {
      // Once applied, the reference count protects the blob; after an unchanged retry the
      // latest version holds it; if the publish failed, this removes the unreferenced bytes.
      await this.unpinBlob(digest);
    }
  }

  get(spaceId: string, id: string): ArtifactMeta {
    const a = this.mustSpace(spaceId).artifacts.get(id);
    if (!a || a.deleted) throw new StoreError(404, 'not_found', `No artifact ${id} in this space.`);
    return a;
  }

  /** Look up by name; latest live version unless a version number is given. */
  resolve(spaceId: string, name: string, version?: number): ArtifactMeta {
    const versions = this.mustSpace(spaceId).byName.get(name);
    const a = version === undefined ? lastLive(versions) : versions?.find((v) => v.version === version && !v.deleted);
    if (!a) {
      const which = version === undefined ? '' : ` (version ${version})`;
      throw new StoreError(404, 'not_found', `No artifact named "${name}"${which} in this space.`);
    }
    return a;
  }

  history(spaceId: string, name: string): ArtifactMeta[] {
    const versions = this.mustSpace(spaceId).byName.get(name) ?? [];
    return versions.filter((a) => !a.deleted).reverse();
  }

  /**
   * The space's activity from its stored log (`log.jsonl`), oldest first: who published,
   * acknowledged or deleted an artifact and who joined (first seen in the log), with when.
   * Read-only. In durable mode this waits out pending flushes first, like the other reads.
   */
  async activity(spaceId: string): Promise<ActivityResponse> {
    const state = this.mustSpace(spaceId);
    await this.view(spaceId, () => undefined);
    const dir = path.join(this.dir, 'spaces', spaceId);
    let raw = '';
    try {
      let log = await readFile(path.join(dir, 'log.jsonl'));
      if (existsSync(path.join(dir, LOG_CUTS))) log = Buffer.from(withoutCuts(log, await readLogCuts(dir)).text);
      raw = log.toString('utf8');
    } catch (err) {
      // A space with no log yet has no activity; any other read error is real.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    const events = activityFromLog(raw);
    return { space: publicSpace(state.info), events, total: events.length };
  }

  list(spaceId: string, f: ListFilter = {}): ArtifactMeta[] {
    const state = this.mustSpace(spaceId);
    const terms = (f.q ?? '').toLowerCase().split(' ').filter(Boolean);
    const author = f.author?.toLowerCase();
    const to = f.to?.toLowerCase();
    const tag = f.tag?.toLowerCase();
    const out: ArtifactMeta[] = [];
    const consider = (a: ArtifactMeta): void => {
      if (a.deleted) return;
      if (f.sinceSeq !== undefined && a.seq <= f.sinceSeq) return;
      if (f.beforeSeq !== undefined && a.seq >= f.beforeSeq) return;
      if (f.name && a.name !== f.name) return;
      if (f.prefix && !a.name.startsWith(f.prefix)) return;
      if (f.kind && a.kind !== f.kind) return;
      if (tag && !a.tags.includes(tag)) return;
      if (author) {
        const who = a.author;
        if (who.user.toLowerCase() !== author && who.agent.toLowerCase() !== author && who.machine.toLowerCase() !== author) return;
      }
      if (to && !addressees(a.to).includes(to)) return;
      if (terms.length > 0) {
        const hay = haystack(a);
        if (!terms.every((t) => hay.includes(t))) return;
      }
      out.push(a);
    };
    for (const versions of state.byName.values()) {
      if (f.allVersions) versions.forEach(consider);
      else {
        const latest = lastLive(versions);
        if (latest) consider(latest);
      }
    }
    out.sort((x, y) => y.seq - x.seq);
    return out.slice(0, clamp(f.limit ?? 50, 1, 500));
  }

  /** Open handoffs addressed to `who`: not their own, not yet acknowledged. */
  inbox(spaceId: string, who: Identity): ArtifactMeta[] {
    const state = this.mustSpace(spaceId);
    const out: ArtifactMeta[] = [];
    for (const name of state.handoffs) {
      const a = lastLive(state.byName.get(name));
      if (!a || !addressedTo(a.to, who) || sameIdentity(a.author, who)) continue;
      const closed = isBroadcast(a.to)
        ? a.acks.some((k) => k.by.user === who.user && k.by.agent === who.agent)
        : a.acks.length > 0;
      if (!closed) out.push(a);
    }
    return out.sort((x, y) => y.seq - x.seq);
  }

  async readBlob(a: ArtifactMeta): Promise<Buffer> {
    let data: Buffer;
    try {
      data = await readFile(this.blobPath(a.sha256));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        // Should be impossible with reference counting and pins; say so plainly if it happens.
        throw new StoreError(500, 'blob_missing', `The stored content for ${a.name} v${a.version} is missing on this hub. Delete that version and publish it again.`);
      }
      throw err;
    }
    // Content-addressed: the bytes must still hash to the name they are stored under. Bit rot,
    // a half-written file or an edited blob is reported, never served as the artifact.
    if (data.length !== a.size || sha256(data) !== a.sha256) {
      throw new StoreError(500, 'blob_corrupt', `The stored content for ${a.name} v${a.version} is damaged on this hub. Delete that version and publish it again.`);
    }
    return data;
  }

  async ack(spaceId: string, id: string, by: Identity, noteInput?: unknown): Promise<ArtifactMeta> {
    const state = this.mustSpace(spaceId);
    return this.mutate(() => this.commitWrite(state, async () => {
      const a = this.get(spaceId, id);
      if (a.acks.length >= MAX_ACKS) {
        throw new StoreError(409, 'too_many_acks', `This artifact has ${MAX_ACKS} acknowledgements, the limit. Publish a new version to hand it off again.`);
      }
      const ack: Ack = { by, note: cleanLabel(noteInput, 1000, '', true) || undefined, at: new Date().toISOString() };
      const rec: LogRecord = { t: 'ack', id, ack };
      await this.append(state, rec);
      this.apply(state, rec);
      this.announce('acked', state, a);
      return a;
    }));
  }

  async remove(spaceId: string, id: string, by: Identity): Promise<ArtifactMeta> {
    const state = this.mustSpace(spaceId);
    return this.mutate(() => this.commitWrite(state, async (later) => {
      const a = this.get(spaceId, id);
      const rec: LogRecord = { t: 'del', id, by, at: new Date().toISOString() };
      await this.append(state, rec);
      this.apply(state, rec);
      await this.release(a.sha256, later);
      this.announce('deleted', state, a);
      return a;
    }));
  }

  /** Create (or return) a public, read-only share token for one artifact version. */
  async share(spaceId: string, id: string): Promise<{ artifact: ArtifactMeta; share: string }> {
    const state = this.mustSpace(spaceId);
    return this.mutate(() => this.commitWrite(state, async () => {
      const a = this.get(spaceId, id);
      if (a.share) return { artifact: a, share: a.share };
      const rec: LogRecord = { t: 'share', id, share: randomBytes(16).toString('hex') };
      await this.append(state, rec);
      this.apply(state, rec);
      this.announce('shared', state, a);
      return { artifact: a, share: rec.share };
    }));
  }

  async unshare(spaceId: string, id: string): Promise<ArtifactMeta> {
    const state = this.mustSpace(spaceId);
    return this.mutate(() => this.commitWrite(state, async () => {
      const a = this.get(spaceId, id);
      if (!a.share) return a;
      const rec: LogRecord = { t: 'unshare', id };
      await this.append(state, rec);
      this.apply(state, rec);
      this.announce('unshared', state, a);
      return a;
    }));
  }

  getShared(share: string): ArtifactMeta {
    const ref = this.shares.get(share);
    const a = ref ? this.spaces.get(ref.space)?.artifacts.get(ref.id) : undefined;
    if (!a || a.deleted) throw new StoreError(404, 'not_found', 'This share link does not exist or was revoked.');
    return a;
  }

  // ----------------------------------------------------------- internals

  private mustSpace(spaceId: string): SpaceState {
    const state = this.spaces.get(spaceId);
    if (!state) throw new StoreError(404, 'no_space', 'Space not found.');
    return state;
  }

  private blobPath(digest: string): string {
    return path.join(this.dir, 'blobs', digest.slice(0, 2), digest);
  }

  /** Reserve a blob for a publish in progress and make sure its bytes are on disk. */
  private async pinBlob(digest: string, data: Buffer): Promise<void> {
    // Pin first (synchronously), so no delete in any space can decide the blob is unused from here on.
    this.pins.set(digest, (this.pins.get(digest) ?? 0) + 1);
    try {
      let removal = this.dropping.get(digest);
      while (removal) {
        await removal;
        removal = this.dropping.get(digest);
      }
      await this.writeBlob(digest, data);
    } catch (err) {
      await this.unpinBlob(digest);
      throw err;
    }
  }

  private async unpinBlob(digest: string): Promise<void> {
    const left = (this.pins.get(digest) ?? 1) - 1;
    if (left > 0) this.pins.set(digest, left);
    else this.pins.delete(digest);
    await this.dropBlobIfUnused(digest);
  }

  /** Remove a blob only when no live artifact in any space references it and no publish has it pinned. */
  private async dropBlobIfUnused(digest: string): Promise<void> {
    // The check and the registration below run in one synchronous step, so a pin cannot slip in between.
    if ((this.refs.get(digest) ?? 0) > 0 || this.pins.has(digest) || this.dropping.has(digest)) return;
    this.refs.delete(digest);
    this.flushedOrphans.delete(digest);
    const job = this.removeFile(this.blobPath(digest))
      .catch(() => {})
      .then(() => {
        this.dropping.delete(digest);
      });
    this.dropping.set(digest, job);
    await job;
  }

  /**
   * Make sure a blob's bytes are on disk under their content address. In durable mode,
   * also make sure they are flushed (data, then name) before this resolves, including
   * when another publish of the same bytes is the one writing them.
   */
  private writeBlob(digest: string, data: Buffer): Promise<void> {
    if (!this.fsync) return this.writeBlobNow(digest, data);
    const pending = this.blobFlushes.get(digest);
    if (pending) {
      // Another publish is writing these bytes. Its rename may already be visible while
      // its directory flush is still running, so wait for the flush, not the file. If
      // that publish failed, the file may exist without being flushed: flush it here.
      return pending.catch(() => this.writeBlobNow(digest, data, false, true));
    }
    const job = this.writeBlobNow(digest, data);
    this.blobFlushes.set(digest, job);
    const clear = (): void => {
      if (this.blobFlushes.get(digest) === job) this.blobFlushes.delete(digest);
    };
    job.then(clear, clear);
    return job;
  }

  private async writeBlobNow(digest: string, data: Buffer, retried = false, flushExisting = false): Promise<void> {
    const file = this.blobPath(digest);
    const shard = path.dirname(file);
    if (existsSync(file)) {
      // In durable mode a blob that a live record references was flushed before that record
      // was written (or by the startup flush), and one a publish is still flushing is in
      // `blobFlushes`. Anything else (a publish that failed, or a crash between a rename and
      // its flush) may exist without being on stable storage: flush it once before reuse.
      if (flushExisting || (this.fsync && (this.refs.get(digest) ?? 0) <= 0 && !this.flushedOrphans.has(digest))) {
        await this.flushBlob(file, shard);
        this.flushedOrphans.add(digest);
      }
      return;
    }
    if (!this.shards.has(shard)) {
      await this.makeDir(shard).catch((err: unknown) => Promise.reject(diskError(err)));
      if (this.fsync) await this.flushDir(path.dirname(shard)).catch((err: unknown) => Promise.reject(diskError(err)));
      this.shards.add(shard);
    }
    try {
      // The directory flush is done below, so its failure is not mistaken for a lost race.
      await this.writeAtomic(file, data, false);
    } catch (err) {
      // Content-addressed: if another writer put the same bytes in place first, that is success.
      if (existsSync(file)) {
        if (this.fsync) await this.flushBlob(file, shard);
        return;
      }
      // The shard was removed underneath the cache (an operator cleaned up): recreate it once.
      this.shards.delete(shard);
      if (!retried && (err as NodeJS.ErrnoException).code === 'ENOENT') return this.writeBlobNow(digest, data, true, flushExisting);
      throw diskError(err);
    }
    // Concurrent publishes into the same shard share this directory flush.
    if (this.fsync) await this.flushDir(shard).catch((err: unknown) => Promise.reject(diskError(err)));
  }

  /** Durable mode: flush a blob that is already in place (its data, then its name). */
  private async flushBlob(file: string, shard: string): Promise<void> {
    try {
      await this.syncPath(file);
      await this.flushDir(shard);
    } catch (err) {
      throw diskError(err);
    }
  }

  /**
   * Durable mode: flush a directory's entries. Callers whose rename or mkdir has landed
   * share one flush; the call resolves once a flush that started after it has finished.
   */
  private flushDir(dir: string): Promise<void> {
    let group = this.dirFlushes.get(dir);
    if (!group) {
      group = new FlushGroup(() => this.syncPath(dir));
      this.dirFlushes.set(dir, group);
    }
    return group.wait(group.mark());
  }

  /** Write a temporary next to `file` and rename it into place; the temporary never outlives a failure. */
  private async writeAtomic(file: string, data: string | Buffer, syncDir = true): Promise<void> {
    const tmp = tempName(file);
    try {
      await this.io.write(tmp, data);
      // Durable mode: the bytes reach the disk before the name points at them, and the
      // rename itself (the directory entry) is flushed before the caller hears success.
      if (this.fsync) await this.syncPath(tmp);
      await replaceFile(tmp, file, this.io.rename ? (from, to) => this.io.rename!(from, to) : rename);
    } catch (err) {
      await this.removeFile(tmp).catch(() => {});
      throw err;
    }
    if (this.fsync && syncDir) await this.syncPath(path.dirname(file));
  }

  /**
   * Append one record to a space's log. A write can fail part-way (a full disk); the
   * partial record is then cut off again, so the log is byte-for-byte what it was. Should
   * the cut fail too, the next append starts on a new line (see `tornTail`). Either way
   * the caller gets an error and nothing is applied in memory.
   *
   * Durable mode: the record is not flushed here. It gets a ticket from the space's
   * {@link FlushGroup}, and {@link commitWrite} waits for a flush covering it after the
   * space's queue is released, so the next writer can append in the meantime.
   */
  private async append(state: SpaceState, rec: LogRecord): Promise<void> {
    const file = path.join(this.dir, 'spaces', state.info.id, 'log.jsonl');
    const line = Buffer.from((state.tornTail ? TORN_BREAK : '') + JSON.stringify(rec) + '\n');
    let handle: FileHandle;
    try {
      handle = await this.openFile(file, 'a', 0o600);
    } catch (err) {
      throw diskError(err);
    }
    let written = 0;
    let closed = false;
    let start = 0;
    try {
      // Durable mode needs where this record starts, so a failed flush can cut the log back
      // to its last flushed byte; elsewhere it is only where the cut-back stops (one fstat).
      start = (await handle.stat()).size;
      while (written < line.length) {
        const n = await this.io.append(handle, line, written);
        // A write that reports no progress would spin here forever; the disk has given up.
        if (!(n > 0)) throw Object.assign(new Error('EIO: i/o error, the log write made no progress'), { code: 'EIO' });
        written += n;
      }
      // A delayed write error (NFS and similar) can surface only when the handle closes: the
      // record did not reach the disk, so treat it as a failed append (cut it back below).
      await handle.close();
      closed = true;
      state.tornTail = false;
      if (this.fsync) {
        const commit = (state.commit ??= this.newCommit(file, start));
        commit.end = start + line.length;
        commit.ticket = commit.group.mark();
      }
    } catch (err) {
      if (!closed) await handle.close().catch(() => {});
      // A failed write(2) writes nothing, so exactly `written` bytes of this record landed.
      // Only this queue appends to the log, so they are the last bytes of the file.
      if (written > 0) {
        try {
          // Cut back through a second handle opened for writing: Windows refuses to truncate
          // through a handle opened only for appending (on POSIX either works).
          const cut = await this.openFile(file, 'r+');
          let cutClosed = false;
          try {
            // Back to where this record started: the `written` bytes that landed are undone.
            await this.io.truncate(cut, start);
            // The cut is only known to have landed once its close succeeds too.
            await cut.close();
            cutClosed = true;
          } finally {
            if (!cutClosed) await cut.close().catch(() => {});
          }
        } catch {
          state.tornTail = true;
          // A partial line stays unreadable behind {@link TORN_BREAK}. Only a whole record that
          // landed (a delayed write error on close) would be replayed on restart: name its
          // bytes in the sidecar first, as a failed durable flush does. (If the cut actually
          // landed, the sidecar is stale and ignored on replay.) The in-memory copy covers a
          // reload later in this run even if the sidecar write fails.
          if (written === line.length) {
            const cut: LogCut = { from: start, to: start + written, sha256: sha256(line) };
            state.pendingCuts.push(cut);
            try {
              await this.addCut(path.dirname(file), cut);
            } catch {
              console.warn(
                `[baton] could not cut back the log of space ${state.info.id}; a restart may replay writes that were reported as failed`,
              );
            }
          }
        }
      }
      throw diskError(err);
    }
  }

  private newCommit(file: string, durableEnd: number): LogCommit {
    let entrySynced = false;
    const flush = async (): Promise<void> => {
      // Any descriptor flushes the file's data, whichever one wrote it.
      const handle = await this.openFile(file, 'a', 0o600);
      try {
        await this.syncHandle(handle);
        // A delayed write error can surface only on close: the flush did not reach the disk.
        await handle.close();
      } catch (err) {
        await handle.close().catch(() => {});
        throw err;
      }
      if (!entrySynced) {
        // The log file's own name in its space directory, once per process.
        await this.syncPath(path.dirname(file));
        entrySynced = true;
      }
    };
    const commit: LogCommit = {
      // Sticky: after a failed flush nothing more is acknowledged for this space.
      group: new FlushGroup(flush, { sticky: true, at: () => commit.end, initialAt: durableEnd }),
      ticket: 0,
      end: durableEnd,
      events: [],
    };
    return commit;
  }

  /**
   * Run a mutation under the space's queue. With fsync off that is all. In durable mode
   * the queue is released as soon as the records are appended, and this then waits for
   * one flush that covers them (shared with every writer that appended meanwhile), emits
   * their events in order, and only then resolves, so no reply or event ever goes out for
   * a record that is not on stable storage. Blobs the mutation released are removed
   * after the flush, so a power cut cannot keep a record whose blob is already gone.
   */
  private async commitWrite<T>(state: SpaceState, job: (later: string[]) => Promise<T>): Promise<T> {
    const later: string[] = [];
    try {
      return await this.commitQueued(state, job, later);
    } finally {
      // Durable mode: release the pins {@link release} took, now that the flush settled
      // (removing blobs nothing references any more; after a failed flush the reload has
      // restored the references, so nothing is removed).
      for (const digest of later) await this.unpinBlob(digest);
    }
  }

  private async commitQueued<T>(state: SpaceState, job: (later: string[]) => Promise<T>, later: string[]): Promise<T> {
    let ticket = 0;
    const value = await this.enqueue(state.info.id, async () => {
      if (state.commit && state.commit.group.failed !== null) throw storageFailed();
      const result = await job(later);
      // Also covers a write that appended nothing (an idempotent re-publish, a second
      // share): what it returns may be a record that is still waiting for its flush.
      ticket = state.commit?.ticket ?? 0;
      return result;
    });
    const commit = state.commit;
    if (commit && ticket > 0) {
      try {
        await commit.group.wait(ticket);
      } catch {
        await (commit.recovery ??= this.recoverSpace(state.info.id, commit));
        throw storageFailed();
      }
      this.flushEvents(commit);
    }
    return value;
  }

  /** Durable mode: emit, in append order, the events of every record a completed flush covers. */
  private flushEvents(commit: LogCommit): void {
    const durable = commit.group.durableTicket;
    let n = 0;
    while (n < commit.events.length && commit.events[n]!.ticket <= durable) n++;
    if (n === 0) return;
    for (const { event } of commit.events.splice(0, n)) this.emit('event', event);
  }

  /**
   * A log flush failed. Every writer waiting on it already gets an error; make what the
   * hub serves match that: drop their events, cut the log back to its last flushed byte,
   * and reload the space from the file. The group stays failed, so the space takes no
   * more writes until the hub restarts (and replays whatever the disk really holds).
   */
  /**
   * Record in the space's {@link LOG_CUTS} sidecar that bytes `from` to the end of `log` (the
   * log as it is now) belong to writes reported as failed. Earlier cuts are kept. Atomic, and
   * flushed in durable mode, like every other write.
   */
  private async addLogCut(dir: string, from: number, log: Buffer): Promise<void> {
    if (log.length <= from) return; // nothing past the flushed prefix
    await this.addCut(dir, { from, to: log.length, sha256: sha256(log.subarray(from)) });
  }

  /** Add one cut to the sidecar, keeping the earlier ones. */
  private async addCut(dir: string, cut: LogCut): Promise<void> {
    const cuts = await readLogCuts(dir);
    cuts.push(cut);
    await this.writeAtomic(path.join(dir, LOG_CUTS), JSON.stringify({ cuts }) + '\n');
  }

  private recoverSpace(spaceId: string, commit: LogCommit): Promise<void> {
    // Announce what a completed flush did cover. The rest stay pending (a sticky group never
    // covers them now) until the reloaded state replaces the old one below: while they are
    // pending, `seq()` still answers the durable sequence (one below the oldest of them),
    // through the cut-back's disk I/O and for a writer still inside the queue (review 2026-12-13).
    this.flushEvents(commit);
    // After the writer already inside the queue (if any) has finished.
    return this.enqueue(spaceId, async () => {
      const old = this.spaces.get(spaceId);
      if (!old) {
        commit.events.length = 0;
        return;
      }
      const file = path.join(this.dir, 'spaces', spaceId, 'log.jsonl');
      const durable = commit.group.durableMark;
      try {
        const handle = await this.openFile(file, 'r+');
        let cutClosed = false;
        try {
          await this.io.truncate(handle, durable);
          // A delayed write error on close means the cut may not have landed: try the rewrite below.
          await handle.close();
          cutClosed = true;
        } finally {
          if (!cutClosed) await handle.close().catch(() => {});
        }
      } catch (err) {
        let bytes: Buffer | undefined;
        try {
          // Second chance: rewrite the file as its durable prefix (a different syscall path).
          bytes = await readFile(file);
          await this.writeAtomic(file, bytes.subarray(0, durable));
        } catch {
          try {
            // Third chance, before the writers hear 503: a small sidecar naming the bytes of
            // the failed writes, which replay skips while they are still there (see {@link LogCut}).
            bytes ??= await readFile(file);
            await this.addLogCut(path.dirname(file), durable, bytes);
          } catch {
            console.warn(
              `[baton] could not cut back the log of space ${spaceId} after a failed flush (${(err as Error).message}); ` +
                'a restart may replay writes that were reported as failed',
            );
          }
        }
      }
      let raw = '';
      try {
        // Only the flushed prefix, whether or not the cut-back worked: what lies past it
        // belongs to writes that were just told they failed. Cuts an earlier run recorded
        // inside that prefix still apply.
        const prefix = (await readFile(file)).subarray(0, durable);
        // Cuts an earlier run recorded inside that prefix still apply, and so do cuts this run
        // could not write to the sidecar (and whose bytes the prefix may now include).
        const cuts = [...(await readLogCuts(path.dirname(file))), ...old.pendingCuts];
        raw = withoutCuts(prefix, cuts).text;
      } catch {
        // Unreadable now: serve an empty space until the restart that the failure requires anyway.
      }
      // Forget what the old state contributed to the hub-wide maps, then replay the file.
      for (const a of old.artifacts.values()) {
        if (!a.deleted) this.refs.set(a.sha256, (this.refs.get(a.sha256) ?? 1) - 1);
        if (a.share) this.shares.delete(a.share);
      }
      const fresh = newState(old.info);
      fresh.presence = old.presence;
      fresh.commit = commit;
      this.replay(fresh, raw);
      // Same synchronous step as the swap: from here `seq()` reads the reloaded counter.
      commit.events.length = 0;
      this.spaces.set(spaceId, fresh);
      console.error(`[baton] a log flush failed for space ${spaceId}; writes to it are refused until the hub restarts`);
      for (const a of old.artifacts.values()) {
        if ((this.refs.get(a.sha256) ?? 0) <= 0) await this.dropBlobIfUnused(a.sha256);
      }
    });
  }

  /**
   * A blob no longer referenced by this write: remove it now, or in durable mode once the
   * record is flushed. Until then it stays pinned, so no other write (a failed publish of
   * the same bytes in any space) removes it in the meantime: if the flush fails, the
   * reload brings the reference back and the bytes must still be there.
   */
  private async release(digest: string, later: string[]): Promise<void> {
    if (this.fsync) {
      this.pins.set(digest, (this.pins.get(digest) ?? 0) + 1);
      later.push(digest);
    } else await this.dropBlobIfUnused(digest);
  }

  /**
   * Keep only the newest `versionsPerName` live versions of a name, deleting the
   * oldest ones (and their bytes) so a name published to repeatedly cannot grow
   * without bound. Version numbers keep counting up regardless.
   */
  private async pruneVersions(state: SpaceState, name: string, later: string[]): Promise<void> {
    const limit = this.limits.versionsPerName;
    if (!Number.isFinite(limit) || limit <= 0) return;
    const live = (state.byName.get(name) ?? []).filter((v) => !v.deleted);
    const excess = live.length - Math.floor(limit);
    if (excess <= 0) return;
    const retention: Identity = { user: 'baton', agent: 'hub', machine: 'retention' };
    for (const old of live.slice(0, excess)) {
      const rec: LogRecord = { t: 'del', id: old.id, by: retention, at: new Date().toISOString() };
      await this.append(state, rec);
      this.apply(state, rec);
      await this.release(old.sha256, later);
      this.announce('deleted', state, old);
    }
  }

  /**
   * Rewrite a space's log as one record per live version (acknowledgements and the
   * share token travel inside the record) plus the sequence counter. Deleted
   * versions and superseded logs stop consuming disk and replay time. Writes a new
   * file and renames it over the old one, so a crash mid-rewrite leaves the original.
   */
  private async compact(state: SpaceState): Promise<void> {
    const file = path.join(this.dir, 'spaces', state.info.id, 'log.jsonl');
    const lines: string[] = [
      JSON.stringify({ t: 'seq', n: state.seq } satisfies LogRecord),
      JSON.stringify({ t: 'names', v: Object.fromEntries(state.lastVersion) } satisfies LogRecord),
    ];
    for (const a of state.artifacts.values()) {
      if (!a.deleted) lines.push(JSON.stringify({ t: 'put', a } satisfies LogRecord));
    }
    // On failure the original log is untouched and the partial rewrite is removed.
    await this.writeAtomic(file, lines.join('\n') + '\n');
    state.tornTail = false;
  }

  /** Serialise mutations per space so versions and the log stay consistent. */
  private enqueue<T>(spaceId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(spaceId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.queues.set(
      spaceId,
      next.catch(() => {}),
    );
    return next;
  }

  private apply(state: SpaceState, rec: LogRecord): void {
    switch (rec.t) {
      case 'put': {
        const a = rec.a;
        a.acks = a.acks ?? [];
        // A put record carries the sequence it was assigned, so replaying one (including
        // a compacted one) must not advance the counter again.
        state.seq = Math.max(state.seq, a.seq);
        state.artifacts.set(a.id, a);
        // A compacted record carries its acknowledgements and share token.
        for (const k of a.acks) rosterSee(state, k.by, k.at, 0);
        if (a.share) this.shares.set(a.share, { space: state.info.id, id: a.id });
        const list = state.byName.get(a.name);
        if (!lastLive(list)) state.liveNames++;
        state.liveVersions++;
        if (list) list.push(a);
        else state.byName.set(a.name, [a]);
        state.bytes += a.size;
        rosterSee(state, a.author, a.created_at, 1);
        if (a.to) state.handoffs.add(a.name);
        state.lastVersion.set(a.name, Math.max(state.lastVersion.get(a.name) ?? 0, a.version));
        this.refs.set(a.sha256, (this.refs.get(a.sha256) ?? 0) + 1);
        return;
      }
      case 'ack': {
        state.seq++;
        state.artifacts.get(rec.id)?.acks.push(rec.ack);
        rosterSee(state, rec.ack.by, rec.ack.at, 0);
        return;
      }
      case 'del': {
        state.seq++;
        const a = state.artifacts.get(rec.id);
        if (!a || a.deleted) return;
        a.deleted = true;
        state.bytes -= a.size;
        state.liveVersions--;
        if (!lastLive(state.byName.get(a.name))) state.liveNames--;
        const author = state.roster.get(memberKey(a.author));
        if (author) author.published--;
        this.refs.set(a.sha256, (this.refs.get(a.sha256) ?? 1) - 1);
        if (a.share) {
          this.shares.delete(a.share);
          delete a.share;
        }
        return;
      }
      case 'share': {
        state.seq++;
        const a = state.artifacts.get(rec.id);
        if (!a || a.deleted) return;
        a.share = rec.share;
        this.shares.set(rec.share, { space: state.info.id, id: a.id });
        return;
      }
      case 'unshare': {
        state.seq++;
        const a = state.artifacts.get(rec.id);
        if (!a?.share) return;
        this.shares.delete(a.share);
        delete a.share;
        return;
      }
      case 'seq': {
        state.seq = Math.max(state.seq, rec.n);
        return;
      }
      case 'names': {
        for (const [name, n] of Object.entries(rec.v)) {
          state.lastVersion.set(name, Math.max(state.lastVersion.get(name) ?? 0, n));
        }
        return;
      }
    }
  }

  /**
   * Announce a mutation that was just applied. The event is built now (its sequence
   * number is the space's current one); with fsync off it goes out at once, in durable
   * mode when the flush covering its record completes ({@link flushEvents}).
   */
  private announce(type: StoreEvent['type'], state: SpaceState, artifact: ArtifactMeta): void {
    const event: StoreEvent = { type, space: state.info.id, seq: state.seq, artifact };
    if (state.commit) state.commit.events.push({ ticket: state.commit.ticket, event });
    else this.emit('event', event);
  }
}

/** Remove regular files in `dir` whose names match `pattern` and were last written before `cutoff`. */
async function sweepDir(dir: string, pattern: RegExp, cutoff: number, remove: (file: string) => Promise<void>): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!pattern.test(name)) continue;
    const file = path.join(dir, name);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.mtimeMs >= cutoff) continue;
      await remove(file);
      removed++;
    } catch {
      // Gone already, or not ours to touch: leave it.
    }
  }
  return removed;
}
