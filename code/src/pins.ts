import { randomBytes } from 'node:crypto';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { listBundleFiles, readBundleFile } from './bundle.js';
import type { HandoffBundle } from './bundle.js';
import { replaceFile } from './config.js';
import { LOCAL_HANDOFF_ID, LOCAL_SPACE, listLocal, localDir } from './local.js';
import type { LocalHandoff } from './local.js';
import { capForMasking, maskSecrets } from './mask.js';
import { SESSION_AGENTS } from './session.js';

/**
 * Pin handoffs and imported sessions so `baton gc` keeps them: `baton pin` / `baton unpin`.
 *
 * The local store of a repository is `.git/baton/`: handoffs kept by `baton handoff` with no hub
 * (`.git/baton/handoffs/<id>.json` + `<id>.md`) and imported session bundles kept by `baton
 * import` (`.git/baton/sessions/<hash>.baton.json`). `baton gc` removes the records older than its
 * cutoff; a pinned record is never a candidate for removal, whatever its age.
 *
 * Pins are store metadata of their own, `.git/baton/pins.json` next to the store's `handoffs/` and
 * `sessions/` folders: `{ "v": 1, "pins": [{ "kind": "handoff" | "session", "id", "pinned_at" }] }`.
 * They are kept apart from the records so a session bundle's sha256 checksum is never touched and
 * re-importing a bundle keeps its pin. Like the rest of `.git/baton/`, the file is never committed
 * and is shared by every worktree of the repository. A record is named by its kind and id: a
 * pinned handoff is that version (`lh_…`), a pinned session is that imported bundle's session id.
 *
 * `baton pin <ref...>` resolves each ref against the local store — a handoff id, name or `name@N`;
 * an imported session's `latest`, an agent name, an id or an id prefix (4+ characters); or a
 * `*.baton.json` bundle file already imported here — and adds what is missing. `baton unpin
 * <ref...>` takes its entries out again (an id still clears a pin whose record is gone). Both
 * refuse an unknown ref before writing anything; the only file they write is `.git/baton/pins.json`.
 * Pins protect from `baton gc` only: every other command reads the store as before.
 */

/** Marks the pins metadata file's format. */
export const PINS_VERSION = 1;

/** The pins file's name, inside `.git/baton` next to `handoffs/` and `sessions/`. */
export const PINS_FILE = 'pins.json';

/** Caps on what a pin item prints. */
export const PINS_LIMITS = {
  id: 200,
  name: 200,
  agent: 100,
  ref: 300,
} as const;

export type PinKind = 'handoff' | 'session';

/** One pinned record in `.git/baton/pins.json`. */
export interface PinEntry {
  kind: PinKind;
  /** The handoff id (`lh_…`) or the imported session bundle's session id. */
  id: string;
  /** When the record was pinned (ISO); kept as found when a file omits it. */
  pinned_at?: string;
}

/** What a pin ref resolves to: one record in the local store. */
export interface PinTarget {
  kind: PinKind;
  id: string;
  /** Handoff name, when kind is handoff. */
  name?: string;
  /** Session agent id (for example `claude-code`), when kind is session. */
  agent?: string;
}

/** One ref's outcome, as `--json` lists it. */
export interface PinItem extends PinTarget {
  /** True when this call changed the pins file (false: already pinned, or was not pinned). */
  changed: boolean;
}

/** The pin/unpin report: `--json` prints `{ action, items, total }`. */
export interface PinReport {
  action: 'pin' | 'unpin';
  items: PinItem[];
  /** How many records are pinned after this call. */
  total: number;
}

export interface PinOptions {
  action?: 'pin' | 'unpin';
  /** The space to write; only the local store (`local`) exists here. */
  space?: string;
  /** Clock for `pinned_at` (milliseconds or Date), for tests. Default now. */
  now?: number | Date;
}

const D = PINS_LIMITS;

/** Masked, collapsed and capped text, as in the brief, the board and the digest. */
function clean(text: string, cap: number): string {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\s+/g, ' ').trim());
  if (m.text.length <= cap && !pre.cut) return m.text;
  return `${m.text.slice(0, cap - 1).trimEnd()}…`;
}

function checkSpace(space: string | undefined, action: 'pin' | 'unpin'): void {
  if (space === undefined) return;
  if (space.trim() !== LOCAL_SPACE) {
    throw new Error(
      `Unknown space "${space}": baton ${action} only ${action === 'pin' ? 'pins' : 'unpins'} records in this repository's local store (space "${LOCAL_SPACE}"); it never touches a hub or another space.`,
    );
  }
}

/** The key one pin is stored under: its kind and id. */
export function pinKey(kind: PinKind, id: string): string {
  return `${kind}:${id}`;
}

/** The pins file's path: `.git/baton/pins.json`, next to the store's `handoffs/` and `sessions/`. */
export async function pinsPath(repoDir: string): Promise<string> {
  return path.join(path.dirname(await localDir(repoDir)), PINS_FILE);
}

/** The local store's own folders or an error a person can act on (no git checkout, missing folder). */
async function ensureStore(repoDir: string, action: 'pin' | 'unpin'): Promise<void> {
  try {
    const info = await stat(repoDir);
    if (!info.isDirectory()) throw new Error('not a directory');
  } catch {
    throw new Error(`baton ${action} works on this repository's local store (.git/baton), and ${repoDir} is not a folder.`);
  }
  try {
    await localDir(repoDir);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/not inside a git checkout|No such file or directory|ENOENT/.test(msg)) {
      throw new Error(`baton ${action} works on this repository's local store (.git/baton), and ${repoDir} is not inside a git checkout.`);
    }
    throw err;
  }
}

function invalidPins(file: string, why: string): never {
  throw new Error(`Pins file ${file} is not valid: ${why}. Fix or remove it; baton gc keeps pinned records only while this file reads cleanly.`);
}

function parsePins(raw: unknown, file: string): PinEntry[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalidPins(file, 'not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.v !== 'number' || !Number.isInteger(o.v)) invalidPins(file, 'missing "v" version');
  if (o.v !== PINS_VERSION) {
    invalidPins(
      file,
      o.v > PINS_VERSION ? `written by a newer Baton (version ${o.v}); this Baton reads version ${PINS_VERSION}` : `unsupported version ${o.v}`,
    );
  }
  if (!Array.isArray(o.pins)) invalidPins(file, '"pins" must be an array');
  const out: PinEntry[] = [];
  const seen = new Set<string>();
  for (const [i, e] of (o.pins as unknown[]).entries()) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) invalidPins(file, `pin ${i} is not an object`);
    const p = e as Record<string, unknown>;
    if (p.kind !== 'handoff' && p.kind !== 'session') invalidPins(file, `pin ${i} has an unknown kind (expected "handoff" or "session")`);
    if (typeof p.id !== 'string' || !p.id || p.id.length > D.id || /[\s\u0000-\u001f]/.test(p.id)) invalidPins(file, `pin ${i} has an invalid id`);
    if (p.kind === 'handoff' && !LOCAL_HANDOFF_ID.test(p.id)) invalidPins(file, `pin ${i} is not a handoff id`);
    const key = pinKey(p.kind as PinKind, p.id);
    if (seen.has(key)) continue;
    seen.add(key);
    const pinned_at = typeof p.pinned_at === 'string' && Number.isFinite(Date.parse(p.pinned_at)) ? p.pinned_at : undefined;
    out.push({ kind: p.kind as PinKind, id: p.id, ...(pinned_at ? { pinned_at } : {}) });
  }
  return out;
}

/**
 * Every pin in this repository's `.git/baton/pins.json` (no file: none). A file that cannot be
 * read or does not parse is an error rather than "no pins", so a damaged file never lets `baton gc`
 * remove a record somebody pinned.
 */
export async function readPins(repoDir: string): Promise<PinEntry[]> {
  const file = await pinsPath(repoDir);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`Could not read ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    invalidPins(file, `not valid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  return parsePins(raw, file);
}

/** The `kind:id` keys of every pinned record: the set `baton gc` skips. */
export async function pinnedKeys(repoDir: string): Promise<Set<string>> {
  return new Set((await readPins(repoDir)).map((p) => pinKey(p.kind, p.id)));
}

function sortPins(pins: PinEntry[]): PinEntry[] {
  return [...pins].sort(
    (a, b) => (a.pinned_at ?? '').localeCompare(b.pinned_at ?? '') || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id),
  );
}

/** Write `.git/baton/pins.json` atomically (sorted, deduplicated; no other file is touched). */
export async function writePins(repoDir: string, pins: PinEntry[]): Promise<void> {
  const file = await pinsPath(repoDir);
  await mkdir(path.dirname(file), { recursive: true });
  const seen = new Set<string>();
  const kept: PinEntry[] = [];
  for (const p of pins) {
    const key = pinKey(p.kind, p.id);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(p);
  }
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify({ v: PINS_VERSION, pins: sortPins(kept) }, null, 2) + '\n');
    await replaceFile(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

/** Pure: which store record `ref` names, or undefined. Handoffs win a tie with a session ref. */
export function matchPinTarget(handoffs: LocalHandoff[], bundles: HandoffBundle[], rawRef: string): PinTarget | undefined {
  const ref = rawRef.trim();
  if (!ref) return undefined;
  // A handoff id, `name@N`, or a name (its newest version; listLocal is newest first).
  const at = /^(.*)@(\d+)$/.exec(ref);
  const name = at ? at[1]! : ref;
  const version = at ? Number(at[2]) : undefined;
  const handoff = handoffs.find((h) => h.id === ref) ?? handoffs.find((h) => h.name === name && (version === undefined || h.version === version));
  if (handoff) return { kind: 'handoff', id: handoff.id, name: handoff.name };

  // An imported session: exact id, `latest`, an agent name, or an id prefix of 4+ characters.
  const session = (b: HandoffBundle): PinTarget => ({ kind: 'session', id: b.record.id, agent: b.record.agent });
  const exact = bundles.find((b) => b.record.id === ref);
  if (exact) return session(exact);
  if (ref === 'latest') return bundles[0] ? session(bundles[0]) : undefined;
  if ((SESSION_AGENTS as readonly string[]).includes(ref)) {
    const byAgent = bundles.find((b) => b.record.agent === ref);
    return byAgent ? session(byAgent) : undefined;
  }
  if (ref.length >= 4) {
    const byPrefix = bundles.find((b) => b.record.id.startsWith(ref));
    if (byPrefix) return session(byPrefix);
  }
  return undefined;
}

/** Pure: a pin entry an unpin ref names even when its record is gone (an id, or a session id prefix of 4+). */
export function matchPinnedEntry(pins: PinEntry[], rawRef: string): PinEntry | undefined {
  const ref = rawRef.trim();
  if (!ref) return undefined;
  return pins.find((p) => p.id === ref) ?? (ref.length >= 4 ? pins.find((p) => p.kind === 'session' && p.id.startsWith(ref)) : undefined);
}

function looksLikePath(ref: string): boolean {
  return /\.baton\.json$/i.test(ref) || ref.includes('/') || ref.includes('\\');
}

/** A `*.baton.json` file given in place of an id: its session record, when that session is imported here. */
async function matchBundleFile(repoDir: string, ref: string, bundles: { bundle: HandoffBundle }[]): Promise<PinTarget | undefined> {
  if (!looksLikePath(ref)) return undefined;
  const tried = [...new Set([path.resolve(ref), path.resolve(repoDir, ref)])];
  for (const file of tried) {
    const info = await stat(file).catch(() => undefined);
    if (!info) continue;
    // A folder (or other non-file) named like a bundle: say so rather than "nothing matches".
    if (!info.isFile()) {
      if (/\.baton\.json$/i.test(ref)) throw new Error(`Handoff bundle is not a file: ${ref}`);
      continue;
    }
    let bundle: HandoffBundle;
    try {
      bundle = await readBundleFile(file);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new Error(why.includes(ref) ? why : `${ref}: ${why}`);
    }
    const id = bundle.record.id;
    if (!bundles.some((b) => b.bundle.record.id === id)) {
      throw new Error(
        `Session ${id} (${bundle.record.agent}) in ${ref} is not imported in this repository: baton gc only removes the local store (.git/baton/sessions). Import it first with \`baton import ${ref}\`, then pin it.`,
      );
    }
    return { kind: 'session', id, agent: bundle.record.agent };
  }
  return undefined;
}

function storeListing(handoffs: LocalHandoff[], bundles: { bundle: HandoffBundle }[]): string {
  if (!handoffs.length && !bundles.length) return ' The local store (.git/baton) is empty.';
  const parts: string[] = [];
  if (handoffs.length) {
    const shown = handoffs.slice(0, 8).map((h) => `${clean(h.name, D.name)} v${h.version} (${clean(h.id, D.id)})`);
    parts.push(`handoffs: ${shown.join(', ')}${handoffs.length > 8 ? ', …' : ''}`);
  }
  if (bundles.length) {
    const shown = bundles.slice(0, 8).map((b) => `${b.bundle.record.id} (${b.bundle.record.agent})`);
    parts.push(`imported sessions: ${shown.join(', ')}${bundles.length > 8 ? ', …' : ''}`);
  }
  return ` The store has ${parts.join('; ')}.`;
}

async function loadStore(repoDir: string): Promise<{ handoffs: LocalHandoff[]; bundles: { file: string; bundle: HandoffBundle }[] }> {
  return { handoffs: await listLocal(repoDir), bundles: await listBundleFiles(repoDir) };
}

function cleanTarget(t: PinTarget): PinTarget {
  return {
    kind: t.kind,
    id: clean(t.id, D.id),
    ...(t.name !== undefined ? { name: clean(t.name, D.name) } : {}),
    ...(t.agent !== undefined ? { agent: clean(t.agent, D.agent) } : {}),
  };
}

/**
 * Pin (default) or unpin the records `refs` name. Resolves every ref before writing anything; an
 * unknown ref is an error naming what the store has. Only `.git/baton/pins.json` is written.
 */
export async function runPin(repoDir: string, refs: string[], opts: PinOptions = {}): Promise<PinReport> {
  const action = opts.action ?? 'pin';
  checkSpace(opts.space, action);
  if (refs.length === 0) {
    throw new Error(
      action === 'pin'
        ? 'Name at least one handoff or imported session to pin: baton pin <bundle> [more...] (a handoff id or name, or an imported session id or id prefix).'
        : 'Name at least one pinned handoff or imported session to unpin: baton unpin <bundle> [more...].',
    );
  }
  await ensureStore(repoDir, action);
  const pins = await readPins(repoDir);
  const { handoffs, bundles } = await loadStore(repoDir);
  const at = new Date(opts.now instanceof Date ? opts.now.getTime() : (opts.now ?? Date.now())).toISOString();

  const resolved: { target: PinTarget }[] = [];
  for (const raw of refs) {
    const ref = raw.trim();
    if (!ref) throw new Error('A pin reference cannot be empty.');
    const target = matchPinTarget(handoffs, bundles.map((b) => b.bundle), ref) ?? (await matchBundleFile(repoDir, ref, bundles));
    if (target) {
      resolved.push({ target });
      continue;
    }
    if (action === 'unpin') {
      const stale = matchPinnedEntry(pins, ref);
      if (stale) {
        resolved.push({ target: { kind: stale.kind, id: stale.id } });
        continue;
      }
    }
    const missingFile = /\.baton\.json$/i.test(ref) ? ` There is no file at ${clean(ref, D.ref)}.` : '';
    throw new Error(`No handoff or imported session matches "${clean(raw, D.ref)}" in this repository.${missingFile}${storeListing(handoffs, bundles)}`);
  }

  let next = [...pins];
  const items: PinItem[] = [];
  for (const { target } of resolved) {
    const key = pinKey(target.kind, target.id);
    if (action === 'pin') {
      const changed = !next.some((p) => pinKey(p.kind, p.id) === key);
      if (changed) next.push({ kind: target.kind, id: target.id, pinned_at: at });
      items.push({ ...cleanTarget(target), changed });
    } else {
      const changed = next.some((p) => pinKey(p.kind, p.id) === key);
      if (changed) next = next.filter((p) => pinKey(p.kind, p.id) !== key);
      items.push({ ...cleanTarget(target), changed });
    }
  }
  if (next.length !== pins.length || items.some((i) => i.changed)) await writePins(repoDir, next);
  return { action, items, total: next.length };
}

function describe(item: PinItem): string {
  if (item.kind === 'handoff') return `handoff ${item.name ?? '(unnamed)'} (${item.id})`;
  return `session ${item.id}${item.agent ? ` (${item.agent})` : ''}`;
}

/** The text output of `baton pin` / `baton unpin`: one line per ref, saying what happened. */
export function renderPin(report: PinReport): string {
  const out: string[] = [];
  for (const item of report.items) {
    const what = describe(item);
    if (report.action === 'pin') {
      out.push(item.changed ? `Pinned ${what}. baton gc will keep it.` : `Already pinned: ${what}.`);
    } else {
      out.push(item.changed ? `Unpinned ${what}. baton gc may now remove it.` : `Not pinned: ${what}.`);
    }
  }
  return out.join('\n');
}
