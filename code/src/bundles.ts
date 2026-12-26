import { readdir, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { bundleTagsInput } from './bundle.js';
import { verifyBundleFile } from './verify.js';

/**
 * The handoff bundles in this folder and whether they still verify: `baton bundles`.
 *
 * A bundle is a `*.baton.json` file written by `baton export --out FILE.baton.json`. This lists
 * the regular ones at the top of the folder and one level down (skipping `node_modules` and
 * `.git`, so an imported copy in `.git/baton/sessions` is never listed), checks each the same way
 * `baton verify` does (`verifyBundleFile`: format, version, the sha256 checksum recomputed as
 * `bundle.ts` writes it, every field and cap) and shows the newest first with its file, session
 * id, agent, export time, title and whether it is ok or broken.
 *
 * Read-only: nothing is imported and no file is written. The strings come from `verify`'s summary,
 * already masked (`maskSecrets`, home folders become `~`) and capped. Each entry carries the
 * bundle's own tags (`baton tag`), and `{ tags }` narrows the list to bundles that have every
 * named tag.
 */

/** The file name ending of a handoff bundle (what `baton export --out FILE.baton.json` writes). */
export const BUNDLE_SUFFIX = '.baton.json';

/** Folders at the top of the repository that are never searched for bundles. */
export const BUNDLE_SKIP_DIRS = ['node_modules', '.git'] as const;

/** One bundle found in the folder, as `baton bundles` lists it (newest first). */
export interface BundleEntry {
  /** The file, relative to the folder, with `/` separators (`nested/codex.baton.json`). */
  file: string;
  ok: boolean;
  /** Why the file does not verify (the checksum error, or what else `baton verify` reports); absent when ok. */
  error?: string;
  /** The session id as `baton verify` reads it (capped); `unknown` when the file is not a bundle. */
  session: string;
  /** The agent as people read it ("Claude Code"); `unknown` when the file is not a bundle. */
  agent: string;
  /** The bundle's `created_at` (ISO), masked and capped; empty when the file is not a bundle. */
  exportedAt: string;
  /** Made from the files changed, as in `baton verify`; empty when the file is not a bundle. */
  title: string;
  /** Local tags from the bundle's own `tags` (`baton tag`), valid and deduplicated; absent when none. */
  tags?: string[];
}

export interface BundlesReport {
  /** The bundles, newest export first (ties by file name). */
  bundles: BundleEntry[];
  total: number;
  ok: number;
  broken: number;
  /** The tag filter applied (normalized), present only when the list was filtered by tags. */
  tags?: string[];
  /** Bundles found in the folder before the tag filter; present only with a tag filter. */
  found?: number;
}

export interface InspectBundlesOptions {
  /** Keep only bundles that have every one of these tags (trimmed, lowercased as a tag is). */
  tags?: readonly string[];
}

/** The `*.baton.json` regular files directly in `dir` (names only). */
async function bundleNamesIn(dir: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    if (!entry.name.toLowerCase().endsWith(BUNDLE_SUFFIX)) continue;
    const info = await stat(path.join(dir, entry.name)).catch(() => undefined);
    if (info?.isFile()) out.push(entry.name);
  }
  return out;
}

/**
 * The `*.baton.json` regular files at the top of the folder and one level down, skipping
 * `node_modules` and `.git`. Paths are relative to `repoDir` with `/` separators.
 */
export async function findBundleFiles(repoDir: string): Promise<string[]> {
  const root = path.resolve(repoDir);
  const out: string[] = [];
  for (const name of await bundleNamesIn(root)) out.push(name);
  let entries: Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || (BUNDLE_SKIP_DIRS as readonly string[]).includes(entry.name)) continue;
    for (const name of await bundleNamesIn(path.join(root, entry.name))) out.push(`${entry.name}/${name}`);
  }
  return out;
}

/** An ISO time in ms for sorting; NaN (an empty or odd `exported_at`) sorts last. */
function timeOf(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? -Infinity : ms;
}

/**
 * Find and verify the bundles in `repoDir`: every `*.baton.json` at the top and one level down
 * (skipping `node_modules` and `.git`), checked with `verifyBundleFile`, newest export first.
 * Never imports or writes anything. With `{ tags }`, only bundles carrying every one of those tags
 * are listed (a broken bundle's tags are read from its file the same way, since tags sit outside
 * the checksum).
 */
export async function inspectBundles(repoDir: string, opts: InspectBundlesOptions = {}): Promise<BundlesReport> {
  const root = path.resolve(repoDir);
  const filter = opts.tags && opts.tags.length > 0 ? bundleTagsInput(opts.tags) : [];
  const all: BundleEntry[] = [];
  for (const file of await findBundleFiles(root)) {
    const result = await verifyBundleFile(path.join(root, ...file.split('/')));
    const s = result.summary;
    const tags = s?.tags;
    all.push({
      file,
      ok: result.ok,
      ...(result.ok ? {} : { error: result.errors[0] ?? 'The bundle does not verify.' }),
      session: s?.session ?? 'unknown',
      agent: s?.agent_label ?? 'unknown',
      exportedAt: s?.exported_at ?? '',
      title: s?.title ?? '',
      ...(tags && tags.length > 0 ? { tags } : {}),
    });
  }
  const found = all.length;
  const bundles = filter.length > 0 ? all.filter((b) => filter.every((t) => b.tags?.includes(t))) : all;
  bundles.sort((a, b) => {
    const ta = timeOf(a.exportedAt);
    const tb = timeOf(b.exportedAt);
    if (ta !== tb) return tb > ta ? 1 : -1;
    return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
  });
  const ok = bundles.filter((b) => b.ok).length;
  return {
    bundles,
    total: bundles.length,
    ok,
    broken: bundles.length - ok,
    ...(filter.length > 0 ? { tags: filter, found } : {}),
  };
}

const plural = (n: number, word: string): string => `${n} ${n === 1 ? word : `${word}s`}`;

/** "2026-12-23 01:02 UTC" for an ISO time; `—` when empty, else the text as it came. */
function when(iso: string): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** The bundles as a small table (a broken one's error under its row) and a summary line. */
export function renderBundles(report: BundlesReport): string {
  const filter = report.tags && report.tags.length > 0 ? report.tags : undefined;
  if (report.bundles.length === 0) {
    if (!filter) return 'No handoff bundles (*.baton.json) found here.';
    const found = report.found ?? 0;
    return found === 0
      ? `No handoff bundles tagged ${filter.join(', ')}: no bundles (*.baton.json) found here.`
      : `No handoff bundles tagged ${filter.join(', ')} (${plural(found, 'bundle')} in this folder).`;
  }
  // A Tags column appears only when at least one listed bundle has tags, so untagged listings read as before.
  const withTags = report.bundles.some((b) => b.tags && b.tags.length > 0);
  const header = withTags ? ['File', 'Session', 'Agent', 'Exported', 'Title', 'Tags', 'State'] : ['File', 'Session', 'Agent', 'Exported', 'Title', 'State'];
  const rows = report.bundles.map((b) => [
    b.file,
    b.session.slice(0, 8) || 'unknown',
    b.agent,
    when(b.exportedAt),
    b.title || '—',
    ...(withTags ? [b.tags?.join(',') || '—'] : []),
    b.ok ? 'ok' : 'broken',
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (r: string[]): string => r.map((cell, i) => cell.padEnd(widths[i]!)).join('  ').trimEnd();
  const rule = widths.map((w) => '-'.repeat(w)).join('  ');
  const out: string[] = [line(header), rule];
  report.bundles.forEach((b, i) => {
    out.push(line(rows[i]!));
    if (!b.ok) out.push(`  error: ${b.error ?? 'the bundle does not verify'}`);
  });
  out.push('');
  out.push(`Summary: ${plural(report.total, 'bundle')}, ${report.ok} ok, ${report.broken} broken${filter ? ` (tagged ${filter.join(', ')})` : ''}.`);
  return out.join('\n');
}
