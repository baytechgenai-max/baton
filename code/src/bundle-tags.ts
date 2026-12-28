import { randomBytes } from 'node:crypto';
import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BUNDLE_FORMAT, BUNDLE_LIMITS, BUNDLE_TAG_MAX, bundleTagsInput, parseBundle, serializeBundle, shownValue, validateBundleTags } from './bundle.js';
import type { HandoffBundle } from './bundle.js';
import { inspectBundles } from './bundles.js';
import { replaceFile } from './config.js';
import { capForMasking, maskSecrets } from './mask.js';

/**
 * Bundle tags: local labels on a handoff bundle (`*.baton.json`), with `baton tag`, `baton untag`,
 * `baton tags` and `baton bundles --tag`.
 *
 * A bundle already carries export metadata in its own JSON — `format`, `version`, `created_at`,
 * `masked`, `truncated`, `checksum` — and the session record. A tag is stored there too, in an
 * optional top-level `tags` array next to `truncated`, following the hub's artifact tag schema
 * (lowercase, 1-40 chars of a-z, 0-9 and ._:- , at most 20, deduplicated; `bundle.ts` owns the
 * validation). `tags` sits outside the checksum: tagging a bundle never rewrites its record or
 * invalidates its export, and `baton verify`, `baton import`, `baton brief` and `baton report`
 * read a tagged bundle as before. A bundle with no tags has no `tags` field, so untagged bundles
 * are byte for byte what they were.
 *
 * `baton tag <bundle> <tag>...` adds tags (a bundle that already has them all is left as it is);
 * `baton untag <bundle> <tag>...` removes them (a tag the bundle does not have is an error, and
 * nothing is changed). `<bundle>` is the bundle's path, relative to `--repo` (default: this
 * folder), as `baton bundles` lists it. Only a bundle that verifies can be tagged or untagged.
 *
 * `baton tags` lists every tag across the bundles in this folder (the same scan `baton bundles`
 * makes: `*.baton.json` at the top and one level down, skipping `node_modules` and `.git`), with
 * the bundles that carry each, count first; `baton tags <bundle>` shows one bundle's tags.
 * Read-only commands (`bundles --tag`, `tags`) never write; file names shown are masked
 * (`maskSecrets`, home folders become `~`) and capped, as in `baton bundles`.
 */

/** Caps on what the tag commands print. */
export const BUNDLE_TAGS_LIMITS = {
  /** Characters of a bundle path shown. */
  file: 240,
  /** Bundles listed under one tag by `baton tags` before `+N more`. */
  shown: 8,
} as const;
const C = BUNDLE_TAGS_LIMITS;

/** What `baton tag` reports, as `--json` prints it: `{ file, tags, added }`. */
export interface BundleTagResult {
  /** The bundle as given (masked and capped). */
  file: string;
  /** Every tag on the bundle now, in order (its existing tags first, then the new ones). */
  tags: string[];
  /** The tags this call added; empty when the bundle already had them all. */
  added: string[];
}

/** What `baton untag` reports, as `--json` prints it: `{ file, tags, removed }`. */
export interface BundleUntagResult {
  /** The bundle as given (masked and capped). */
  file: string;
  /** Every tag left on the bundle. */
  tags: string[];
  /** The tags this call removed. */
  removed: string[];
}

/** What `baton tags <bundle>` reports, as `--json` prints it: `{ file, tags }`. */
export interface BundleTagList {
  /** The bundle as given (masked and capped). */
  file: string;
  tags: string[];
}

/** One tag across the folder's bundles: how many carry it and which. */
export interface BundleTagCount {
  tag: string;
  count: number;
  /** The bundle files carrying it, newest first (relative to the folder, masked and capped). */
  bundles: string[];
}

/** What `baton tags` (no bundle) reports, as `--json` prints it: `{ tags, total, bundles, tagged }`. */
export interface BundleTagsReport {
  /** Distinct tags, most bundles first (ties by tag). */
  tags: BundleTagCount[];
  /** Distinct tags in all. */
  total: number;
  /** Bundles listed by the same scan as `baton bundles`. */
  bundles: number;
  /** Bundles that carry at least one tag. */
  tagged: number;
}

const plural = (n: number, word: string): string => `${n} ${n === 1 ? word : `${word}s`}`;

/** A path as output shows it: masked (`maskSecrets`, home folders become `~`), one line, capped. */
function clean(text: string, cap: number): string {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\s+/g, ' ').trim());
  if (m.text.length <= cap && !pre.cut) return m.text;
  return `${m.text.slice(0, cap - 1).trimEnd()}…`;
}

/** Read and validate a bundle file for tagging; every error names the file. */
async function readForTags(file: string): Promise<HandoffBundle> {
  const info = await stat(file).catch(() => undefined);
  if (!info) throw new Error(`Handoff bundle not found: ${file}`);
  if (!info.isFile()) throw new Error(`Handoff bundle is not a file: ${file}`);
  if (info.size > BUNDLE_LIMITS.bytes) {
    throw new Error(`The handoff bundle is too large (${info.size} bytes; the limit is ${BUNDLE_LIMITS.bytes} bytes): ${file}`);
  }
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    throw new Error(`Could not read handoff bundle ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    return parseBundle(text);
  } catch (err) {
    throw new Error(`${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Write a bundle atomically (temporary file in the same folder, then replace). */
async function writeForTags(file: string, text: string): Promise<void> {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, text);
    await replaceFile(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw new Error(`Could not write handoff bundle ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Put one or more tags on a bundle (`baton tag <bundle> <tag>...`). Tags are validated, trimmed,
 * lowercased and deduplicated; a bundle already carrying every named tag is not rewritten
 * (`added: []`). At most 20 tags per bundle; the bundle must verify first.
 */
export async function tagBundle(repoDir: string, ref: string, rawTags: readonly string[]): Promise<BundleTagResult> {
  const wanted = bundleTagsInput(rawTags);
  if (wanted.length === 0) throw new Error('Give at least one tag: baton tag <bundle> <tag> [<tag>...] [--repo DIR] [--json]');
  const file = path.resolve(repoDir, ref);
  const display = clean(ref, C.file);
  const bundle = await readForTags(file);
  const current = bundle.tags ?? [];
  const added = wanted.filter((t) => !current.includes(t));
  const next = [...current, ...added];
  if (next.length > BUNDLE_TAG_MAX) {
    throw new Error(`At most ${BUNDLE_TAG_MAX} tags per bundle: ${display} already has ${current.length}, so adding ${added.length} would make ${next.length}.`);
  }
  if (added.length > 0) await writeForTags(file, serializeBundle({ ...bundle, tags: next }));
  return { file: display, tags: next, added };
}

/**
 * Take one or more tags off a bundle (`baton untag <bundle> <tag>...`). Every named tag must be
 * on the bundle, or nothing is changed and the error lists its tags. Removing the last tag drops
 * the `tags` field (the bundle file has no `tags` key when it has no tags).
 */
export async function untagBundle(repoDir: string, ref: string, rawTags: readonly string[]): Promise<BundleUntagResult> {
  const wanted = bundleTagsInput(rawTags);
  if (wanted.length === 0) throw new Error('Give at least one tag to remove: baton untag <bundle> <tag> [<tag>...] [--repo DIR] [--json]');
  const file = path.resolve(repoDir, ref);
  const display = clean(ref, C.file);
  const bundle = await readForTags(file);
  const current = bundle.tags ?? [];
  if (current.length === 0) throw new Error(`${display} has no tags.`);
  const missing = wanted.filter((t) => !current.includes(t));
  if (missing.length > 0) {
    throw new Error(`${display} has no tag ${missing.map((t) => `"${t}"`).join(' or ')} (its tags: ${current.join(', ')}).`);
  }
  const remaining = current.filter((t) => !wanted.includes(t));
  const next: HandoffBundle = { ...bundle };
  if (remaining.length > 0) next.tags = remaining;
  else delete next.tags;
  await writeForTags(file, serializeBundle(next));
  return { file: display, tags: remaining, removed: wanted };
}

/** The tags in a bundle's JSON text, read without verifying the record; a non-bundle or bad tags is an error. */
function tagsFromText(text: string, file: string): string[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${file}: Not a handoff bundle: the file is not valid JSON.`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${file}: Not a handoff bundle: the file must hold a JSON object.`);
  const o = raw as Record<string, unknown>;
  if (o.format !== BUNDLE_FORMAT) throw new Error(`${file}: Invalid handoff bundle: format must be "${BUNDLE_FORMAT}" (got ${shownValue(o.format)}). This is not a Baton handoff bundle.`);
  if (o.tags === undefined) return [];
  try {
    return validateBundleTags(o.tags);
  } catch (err) {
    throw new Error(`${file}: Invalid handoff bundle: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * One bundle's tags (`baton tags <bundle>`), read from its own JSON top-level `tags` the same way
 * `baton bundles` reads them, so a broken bundle's tags still show. Read-only.
 */
export async function readBundleTags(repoDir: string, ref: string): Promise<BundleTagList> {
  const file = path.resolve(repoDir, ref);
  const display = clean(ref, C.file);
  const info = await stat(file).catch(() => undefined);
  if (!info) throw new Error(`Handoff bundle not found: ${file}`);
  if (!info.isFile()) throw new Error(`Handoff bundle is not a file: ${file}`);
  if (info.size > BUNDLE_LIMITS.bytes) {
    throw new Error(`The handoff bundle is too large (${info.size} bytes; the limit is ${BUNDLE_LIMITS.bytes} bytes): ${file}`);
  }
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    throw new Error(`Could not read handoff bundle ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { file: display, tags: tagsFromText(text, file) };
}

/**
 * Every tag across the bundles in `repoDir` (`baton tags`): the same files `baton bundles` lists,
 * with the bundles carrying each tag and how many do. A broken bundle's tags are counted when it
 * has a valid `tags` array, since tags sit outside the checksum. Read-only.
 */
export async function collectBundleTags(repoDir: string): Promise<BundleTagsReport> {
  const report = await inspectBundles(repoDir);
  const map = new Map<string, string[]>();
  let tagged = 0;
  for (const b of report.bundles) {
    const tags = b.tags ?? [];
    if (tags.length > 0) tagged++;
    const file = clean(b.file, C.file);
    for (const tag of tags) {
      const list = map.get(tag);
      if (list) list.push(file);
      else map.set(tag, [file]);
    }
  }
  const tags = [...map.entries()]
    .map(([tag, bundles]) => ({ tag, count: bundles.length, bundles }))
    .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  return { tags, total: tags.length, bundles: report.total, tagged };
}

/** `baton tag` text: what was added, or that the bundle already had it. */
export function renderBundleTag(result: BundleTagResult): string {
  return result.added.length > 0 ? `Tagged ${result.file}: ${result.tags.join(', ')}` : `Already tagged ${result.file}: ${result.tags.join(', ')}`;
}

/** `baton untag` text: the tags left on the bundle. */
export function renderBundleUntag(result: BundleUntagResult): string {
  return `Untagged ${result.file}: ${result.tags.length > 0 ? result.tags.join(', ') : 'no tags'}`;
}

/** `baton tags <bundle>` text: the bundle's tags, or that it has none. */
export function renderBundleTagsOne(result: BundleTagList): string {
  return result.tags.length > 0 ? `${result.file}: ${result.tags.join(', ')}` : `No tags on ${result.file}.`;
}

/** `baton tags` text: one line per tag with its bundles, then a summary line. */
export function renderBundleTags(report: BundleTagsReport): string {
  if (report.total === 0) return 'No bundle tags in this folder.';
  const out: string[] = [];
  for (const t of report.tags) {
    const shown = t.bundles.slice(0, C.shown);
    const more = t.count - shown.length;
    out.push(`${t.tag} (${t.count}): ${shown.join(', ')}${more > 0 ? `, +${more} more` : ''}`);
  }
  out.push('');
  const across = report.tagged === report.bundles ? plural(report.tagged, 'bundle') : `${report.tagged} of ${plural(report.bundles, 'bundle')}`;
  out.push(`Summary: ${plural(report.total, 'tag')} across ${across}.`);
  return out.join('\n');
}
