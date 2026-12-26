import { stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { bundleDir, listBundleFiles } from './bundle.js';
import { LOCAL_HANDOFF_ID, LOCAL_SPACE, listLocal, localDir } from './local.js';
import { pinKey, pinnedKeys } from './pins.js';
import { humanSize } from './server.js';

/**
 * Clean up old sessions and handoffs: `baton gc`.
 *
 * The local store of a repository is `.git/baton/`: handoffs kept by `baton handoff` with no hub
 * (`.git/baton/handoffs/<id>.json` + `<id>.md`) and imported session bundles kept by `baton
 * import` (`.git/baton/sessions/<hash>.baton.json`). Both are read the way `baton resume --list`,
 * `baton timeline`, `baton ls` and `baton pull` read them (`listLocal` and `listBundleFiles`), so
 * gc removes exactly the records those commands see.
 *
 * A record is a candidate when it is older than the cutoff: its own timestamp (`created_at` for a
 * handoff, the export time `created_at` for a session bundle) is strictly before `now - days`.
 * Recent items — active (waiting) or claimed (picked up) handoffs, and freshly imported sessions —
 * are never candidates. `--days 0` sets the cutoff to this instant: anything already stored is
 * older than now; only a record stamped now or later is kept.
 *
 * Pinned records are never candidates: `baton pin` keeps a handoff or imported session's kind and id
 * in `.git/baton/pins.json` (`pins.ts`), and gc lists those older than the cutoff apart as kept.
 * A pins file that cannot be read is an error, so a damaged file never lets gc remove a record
 * somebody pinned.
 *
 * Dry-run by default. `apply: true` deletes only those local files (both files of a handoff, the
 * one bundle file of a session); the hub, other machines, other files, the pins file and the
 * folder's own config are never touched. The local store is the space `local` (`LOCAL_SPACE`); any
 * other `--space` is refused rather than guessed at.
 */

export type GcKind = 'handoff' | 'session';

/** One candidate for removal, as `--json` lists it. */
export interface GcCandidate {
  kind: GcKind;
  /** The handoff id (`lh_…`) or the session id of the bundle. */
  id: string;
  /** Whole days since the record's timestamp, floored. */
  ageDays: number;
  /** Bytes on disk that removing it frees (a handoff's `.json` and `.md`; a session's bundle file). */
  bytes: number;
}

export interface GcTotals {
  /** Items in all (handoffs + sessions). */
  count: number;
  handoffs: number;
  sessions: number;
  bytes: number;
}

export interface GcReport {
  days: number;
  /** Oldest first. */
  candidates: GcCandidate[];
  totals: GcTotals;
  /** Old enough but kept because they are pinned (same shape as `candidates`, oldest first); absent when none. */
  pinned?: GcCandidate[];
  /** What `--apply` actually removed (same shape as `totals`); absent in a dry run. */
  removed?: GcTotals;
}

export interface GcOptions {
  /** Items older than this many days are candidates. Default {@link GC_DEFAULT_DAYS}. */
  days?: number;
  /** Current time (milliseconds or Date), for tests. Default now. */
  now?: number | Date;
  /** Delete the candidates from the local store. Default false (dry run). */
  apply?: boolean;
  /** The space to clean; only the local store (`local`) exists here. */
  space?: string;
}

export const GC_DEFAULT_DAYS = 30;
export const GC_DAY_MS = 24 * 60 * 60 * 1000;
/** How many of the oldest candidates the text output lists. */
export const GC_OLDEST_SHOWN = 5;

interface Found {
  candidate: GcCandidate;
  createdAt: number;
  /** The files that belong to this record, inside the local store only. */
  files: string[];
}

function plural(n: number, word: string): string {
  return `${n} ${n === 1 ? word : `${word}s`}`;
}

async function fileSize(file: string): Promise<number> {
  try {
    const info = await stat(file);
    return info.isFile() ? info.size : 0;
  } catch {
    return 0;
  }
}

function checkSpace(space: string | undefined): void {
  if (space === undefined) return;
  if (space.trim() !== LOCAL_SPACE) {
    throw new Error(
      `Unknown space "${space}": baton gc only cleans this repository's local store (space "${LOCAL_SPACE}"); it never touches a hub, another space or another machine.`,
    );
  }
}

/**
 * The store's folders, or null when the folder is not inside a git checkout (there is no local
 * store to clean then). A missing git install is still an error.
 */
async function storeDirs(repoDir: string): Promise<{ handoffs: string; sessions: string } | null> {
  try {
    const info = await stat(repoDir);
    if (!info.isDirectory()) return null;
  } catch {
    return null;
  }
  try {
    const handoffs = await localDir(repoDir);
    const sessions = await bundleDir(repoDir);
    return { handoffs, sessions };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/not inside a git checkout|No such file or directory|ENOENT/.test(msg)) return null;
    throw err;
  }
}

function byOldest(a: Found, b: Found): number {
  return (
    a.createdAt - b.createdAt ||
    a.candidate.kind.localeCompare(b.candidate.kind) ||
    a.candidate.id.localeCompare(b.candidate.id)
  );
}

/**
 * Every record in the local store older than the cutoff, oldest first, split into the ones to
 * remove and the pinned ones gc keeps. A damaged pins file throws (see {@link pinnedKeys}).
 */
async function findRecords(repoDir: string, days: number, now: number): Promise<{ found: Found[]; kept: Found[] }> {
  const dirs = await storeDirs(repoDir);
  if (!dirs) return { found: [], kept: [] };
  const pinned = await pinnedKeys(repoDir);
  const cutoffMs = days * GC_DAY_MS;
  const found: Found[] = [];
  const kept: Found[] = [];

  for (const h of await listLocal(repoDir)) {
    // listLocal only returns valid records whose id matches LOCAL_HANDOFF_ID (no path separators).
    if (!LOCAL_HANDOFF_ID.test(h.id)) continue;
    const created = Date.parse(h.created_at);
    if (!Number.isFinite(created)) continue;
    const ageMs = now - created;
    if (!(ageMs > cutoffMs)) continue;
    const files = [path.join(dirs.handoffs, `${h.id}.json`), path.join(dirs.handoffs, `${h.id}.md`)];
    let bytes = 0;
    for (const file of files) bytes += await fileSize(file);
    const item: Found = { candidate: { kind: 'handoff', id: h.id, ageDays: Math.floor(ageMs / GC_DAY_MS), bytes }, createdAt: created, files };
    (pinned.has(pinKey('handoff', h.id)) ? kept : found).push(item);
  }

  for (const { file, bundle } of await listBundleFiles(repoDir)) {
    // listBundleFiles only returns files that parse as bundles, inside .git/baton/sessions.
    const created = Date.parse(bundle.created_at);
    if (!Number.isFinite(created)) continue;
    const ageMs = now - created;
    if (!(ageMs > cutoffMs)) continue;
    const bytes = await fileSize(file);
    const item: Found = {
      candidate: { kind: 'session', id: bundle.record.id, ageDays: Math.floor(ageMs / GC_DAY_MS), bytes },
      createdAt: created,
      files: [file],
    };
    (pinned.has(pinKey('session', bundle.record.id)) ? kept : found).push(item);
  }

  return { found: found.sort(byOldest), kept: kept.sort(byOldest) };
}

function totalsOf(candidates: GcCandidate[]): GcTotals {
  const totals: GcTotals = { count: candidates.length, handoffs: 0, sessions: 0, bytes: 0 };
  for (const c of candidates) {
    if (c.kind === 'handoff') totals.handoffs++;
    else totals.sessions++;
    totals.bytes += c.bytes;
  }
  return totals;
}

async function removeFound(found: Found[]): Promise<GcTotals> {
  const totals: GcTotals = { count: 0, handoffs: 0, sessions: 0, bytes: 0 };
  for (const f of found) {
    let unlinked = 0;
    let bytes = 0;
    for (const file of f.files) {
      const size = await fileSize(file);
      try {
        await unlink(file);
        unlinked++;
        bytes += size;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') continue;
        throw new Error(`Could not remove ${file}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (unlinked === 0) continue;
    totals.count++;
    if (f.candidate.kind === 'handoff') totals.handoffs++;
    else totals.sessions++;
    totals.bytes += bytes;
  }
  return totals;
}

/**
 * Find the old, unpinned handoffs and sessions of this repository's local store; with `apply`,
 * delete them. Pinned records are reported apart and never removed. Never touches the hub, the
 * pins file or anything outside `.git/baton/handoffs` and `.git/baton/sessions`.
 */
export async function runGc(repoDir: string, opts: GcOptions = {}): Promise<GcReport> {
  const days = opts.days ?? GC_DEFAULT_DAYS;
  if (!Number.isInteger(days) || days < 0) throw new Error('--days must be a whole number of days, 0 or more.');
  checkSpace(opts.space);
  const now = opts.now instanceof Date ? opts.now.getTime() : (opts.now ?? Date.now());
  const { found, kept } = await findRecords(repoDir, days, now);
  const candidates = found.map((f) => f.candidate);
  const report: GcReport = { days, candidates, totals: totalsOf(candidates) };
  if (kept.length) report.pinned = kept.map((f) => f.candidate);
  if (opts.apply) report.removed = await removeFound(found);
  return report;
}

/**
 * The text output of `baton gc`: counts by kind, total bytes, the oldest five with age, and any
 * pinned records the cutoff would have removed but are kept.
 */
export function renderGc(report: GcReport): string {
  const { days, totals, candidates } = report;
  const pinned = report.pinned ?? [];
  const applied = report.removed !== undefined;
  const counts = report.removed ?? totals;
  if (counts.count === 0) {
    if (pinned.length) {
      return `Nothing to remove: ${plural(pinned.length, 'pinned item')} older than ${plural(days, 'day')} ${pinned.length === 1 ? 'is' : 'are'} kept (run baton unpin to let gc remove them).`;
    }
    return `Nothing to remove: no handoffs or sessions older than ${plural(days, 'day')} in this repository's local store.`;
  }
  const verb = applied ? 'Removed' : 'Would remove';
  const out = [
    `${verb} ${plural(counts.count, 'item')} older than ${plural(days, 'day')}: ${plural(counts.handoffs, 'handoff')}, ${plural(counts.sessions, 'session')}, ${humanSize(counts.bytes)} total.`,
  ];
  for (const c of candidates.slice(0, GC_OLDEST_SHOWN)) {
    out.push(`  ${c.kind.padEnd(7)}  ${c.id}  ${plural(c.ageDays, 'day')}  ${humanSize(c.bytes)}`);
  }
  if (candidates.length > GC_OLDEST_SHOWN) out.push(`  ... and ${candidates.length - GC_OLDEST_SHOWN} more`);
  if (pinned.length) {
    out.push(`Kept ${plural(pinned.length, 'pinned item')} older than ${plural(days, 'day')} (run baton unpin to let gc remove them):`);
    for (const c of pinned.slice(0, GC_OLDEST_SHOWN)) {
      out.push(`  ${c.kind.padEnd(7)}  ${c.id}  ${plural(c.ageDays, 'day')}  ${humanSize(c.bytes)}`);
    }
    if (pinned.length > GC_OLDEST_SHOWN) out.push(`  ... and ${pinned.length - GC_OLDEST_SHOWN} more`);
  }
  if (!applied) out.push('Run again with --apply to remove them (this repository only; the hub and other machines are not touched).');
  return out.join('\n');
}
