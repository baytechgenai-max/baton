import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJson, shownValue } from './bundle.js';
import { replaceFile } from './config.js';
import { LOCAL_HANDOFF_ID, listLocal, localDir } from './local.js';
import type { LocalHandoff, LocalWho } from './local.js';
import { capForMasking, maskSecrets } from './mask.js';
import { humanSize } from './server.js';

/**
 * One local handoff as one portable file: `baton export-handoff`.
 *
 * A local handoff in this repository's store (`.git/baton/handoffs/`: a record `<id>.json` and its
 * markdown `<id>.md`) is written as one versioned JSON file that can be sent over chat: the record
 * (who sent it, to whom, when, its state, branch and tree), the handoff markdown itself (note,
 * session brief, code state, patches) and a sha256 checksum over both. The bundle format
 * (`bundle.ts`) carries a session record for a brief and has no place for the markdown, so this is
 * its own small format: `format: "baton-handoff-export"`, `version: 1`. `baton import` reads it
 * back and adds the handoff to the receiving repository's local store, where `baton resume`,
 * `baton resume --list`, `baton lint` and `baton digest` work on it as on any handoff.
 *
 * Privacy as in `baton brief` and `baton report`: every string is masked with `maskSecrets` before
 * it is written — secrets as `***`, home folders as `~` — and capped; the count is in `masked`.
 * The content is the stored handoff markdown (which already carries a masked brief if it has one),
 * masked again the same way; nothing else is added (no reasoning, tool output or file contents).
 *
 * Readable documents: `renderHandoffMarkdown` / `renderHandoffHtml` (in `export-readable.ts`) render
 * the SAME export object as a document a person can read — the JSON stays the format and the source
 * of truth — and append the export JSON itself, unchanged, between two marker comments so
 * `parseHandoffExport` reads a `.md` or `.html` back exactly as it reads the `.json`.
 */

/** Marks the file as a Baton handoff export. */
export const HANDOFF_EXPORT_FORMAT = 'baton-handoff-export';

/** The handoff export format this Baton writes and reads. */
export const HANDOFF_EXPORT_VERSION = 1;

/** Caps on what a handoff export carries and what an imported one may hold. */
export const HANDOFF_EXPORT_LIMITS = {
  /** The whole file, bytes. */
  bytes: 2 * 1024 * 1024,
  /** The handoff markdown, characters. */
  content: 1_000_000,
  id: 200,
  name: 200,
  /** One identity field (user, agent or machine). */
  who: 200,
  message: 2000,
  branch: 1000,
  note: 2000,
  hub: 1000,
  tree: 200,
  /** A readable document (.md or .html) on disk, bytes: the 2 MB export JSON plus its rendered text and escaping. */
  readableBytes: 16 * 1024 * 1024,
} as const;

/**
 * Readable documents (`baton export-handoff --md` / `--html`). A document names its kind near the
 * top (`HANDOFF_DOC_MARKER` is an HTML comment in the Markdown, `HANDOFF_DOC_KIND` a meta tag in
 * the HTML) and ends with the export JSON itself between two marker comment lines. The JSON is
 * embedded with its `--` written as `-\u002d` and its `<`, `>` and `&` as `\u003c`, `\u003e` and
 * `\u0026` (all valid JSON that reads back unchanged): the marker lines are complete comments, so
 * what sits between them is page text to an HTML or Markdown renderer, and escaping those
 * characters keeps another person's handoff from forming a tag, a comment or an entity there.
 */
export const HANDOFF_DOC_MARKER = 'baton-handoff-document:v1';
export const HANDOFF_DOC_KIND = 'baton-handoff-document';
export const HANDOFF_DOC_BEGIN = '<!-- baton-handoff-export:begin -->';
export const HANDOFF_DOC_END = '<!-- baton-handoff-export:end -->';

export interface HandoffExport {
  format: typeof HANDOFF_EXPORT_FORMAT;
  version: number;
  /** When the file was exported (ISO). */
  created_at: string;
  /** Secrets and home folders masked while exporting. */
  masked: number;
  /** Something was capped or trimmed to fit the limits. */
  truncated: boolean;
  /** The handoff record from `.git/baton/handoffs/<id>.json`, masked. */
  record: LocalHandoff;
  /** The handoff markdown from `.git/baton/handoffs/<id>.md`, masked. */
  content: string;
  /** sha256 (hex) of the canonical JSON of every other field. */
  checksum: string;
}

const L = HANDOFF_EXPORT_LIMITS;

function checksumInput(e: Omit<HandoffExport, 'checksum'>): unknown {
  return { format: e.format, version: e.version, created_at: e.created_at, masked: e.masked, truncated: e.truncated, record: e.record, content: e.content };
}

/** The export's checksum: sha256 hex over its format, version, metadata, record and content. */
export function handoffExportChecksum(e: Omit<HandoffExport, 'checksum'>): string {
  return createHash('sha256').update(canonicalJson(checksumInput(e))).digest('hex');
}

/** Masked, capped text as the brief and the bundle write it (`…` when cut). */
function maskText(text: string, cap: number): { text: string; masked: number; cut: boolean } {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\r\n?/g, '\n').trim());
  if (m.text.length <= cap && !pre.cut) return { text: m.text, masked: m.count, cut: false };
  return { text: `${m.text.slice(0, cap - 1).trimEnd()}…`, masked: m.count, cut: true };
}

/** Mask one handoff (its record and its markdown) and wrap it in a versioned, checksummed file. */
export function makeHandoffExport(handoff: LocalHandoff, content: string, opts: { now?: Date } = {}): HandoffExport {
  let masked = 0;
  let truncated = false;
  const clean = (text: string, cap: number): string => {
    const r = maskText(text, cap);
    masked += r.masked;
    if (r.cut) truncated = true;
    return r.text;
  };
  const who = (w: LocalWho): LocalWho => ({
    user: clean(w.user, L.who),
    agent: clean(w.agent, L.who),
    machine: clean(w.machine, L.who),
  });

  const record: LocalHandoff = {
    v: 1,
    id: clean(handoff.id, L.id),
    name: clean(handoff.name, L.name),
    version: Number.isInteger(handoff.version) && handoff.version >= 1 ? handoff.version : 1,
    from: who(handoff.from),
    ...(handoff.to !== undefined ? { to: clean(handoff.to, L.who) } : {}),
    ...(handoff.message !== undefined ? { message: clean(handoff.message, L.message) } : {}),
    created_at: handoff.created_at,
    tree: clean(handoff.tree, L.tree),
    branch: clean(handoff.branch, L.branch),
    ...(handoff.picked_up
      ? { picked_up: { by: who(handoff.picked_up.by), at: handoff.picked_up.at, note: clean(handoff.picked_up.note, L.note) } }
      : {}),
    ...(handoff.sent
      ? {
          sent: {
            hub: clean(handoff.sent.hub, L.hub),
            id: clean(handoff.sent.id, L.id),
            name: clean(handoff.sent.name, L.name),
            version: Number.isInteger(handoff.sent.version) && handoff.sent.version >= 1 ? handoff.sent.version : 1,
            at: handoff.sent.at,
            by: who(handoff.sent.by),
          },
        }
      : {}),
  };

  // The markdown itself: masked in place (no trimming, so a clean handoff travels byte for byte).
  const pre = capForMasking(content, L.content * 32);
  const m = maskSecrets(pre.text);
  masked += m.count;
  let body = m.text;
  let cut = pre.cut;
  if (body.length > L.content) {
    body = `${body.slice(0, L.content - 1).trimEnd()}…`;
    cut = true;
  }
  if (cut) truncated = true;

  const created_at = (opts.now ?? new Date()).toISOString();
  const finish = (text: string, short: boolean): HandoffExport => {
    const base: Omit<HandoffExport, 'checksum'> = {
      format: HANDOFF_EXPORT_FORMAT,
      version: HANDOFF_EXPORT_VERSION,
      created_at,
      masked,
      truncated: truncated || short,
      record,
      content: text,
    };
    return { ...base, checksum: handoffExportChecksum(base) };
  };
  let out = finish(body, false);

  // Still too big (a content full of characters JSON escapes): trim the markdown until the file fits.
  const size = (): number => Buffer.byteLength(serializeHandoffExport(out), 'utf8');
  for (let guard = 0; size() > L.bytes && out.content.length > 1000 && guard < 40; guard++) {
    const keep = Math.max(1000, Math.floor(out.content.length * 0.75));
    out = finish(`${out.content.slice(0, keep - 1).trimEnd()}…`, true);
  }
  if (size() > L.bytes) {
    throw new Error(`The handoff is too large to export (${size()} bytes; the limit is ${L.bytes} bytes).`);
  }
  return out;
}

/** The export as it is written to disk: pretty JSON with a trailing newline. */
export function serializeHandoffExport(exp: HandoffExport): string {
  return JSON.stringify(exp, null, 2) + '\n';
}

function bad(message: string): never {
  throw new Error(`Invalid handoff export: ${message}`);
}

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DOC_BEGIN_LINE = new RegExp(`(?:^|\\r?\\n)${escapeRe(HANDOFF_DOC_BEGIN)}(?=\\r?\\n|$)`, 'g');
const DOC_END_LINE = new RegExp(`\\r?\\n${escapeRe(HANDOFF_DOC_END)}(?=\\r?\\n|$)`);

/**
 * The export JSON embedded in a readable document, with where it sits: between a begin marker line
 * and the end marker line that follows it (the last begin marker wins, so marker text quoted in the
 * handoff content cannot hide the real block). Undefined when the text has no begin marker line.
 * A begin marker with no end marker after it is a cut-off document: that throws.
 */
function embeddedBlock(text: string): { payload: string; start: number; end: number } | undefined {
  let begin = -1;
  for (const m of text.matchAll(DOC_BEGIN_LINE)) begin = m.index! + m[0].length - HANDOFF_DOC_BEGIN.length;
  if (begin < 0) return undefined;
  const start = begin + HANDOFF_DOC_BEGIN.length;
  const rest = text.slice(start);
  const endMatch = DOC_END_LINE.exec(rest);
  if (!endMatch) {
    throw new Error(
      'Not a handoff export: the embedded handoff export block is not complete (its begin marker has no end marker after it; the document was cut off).',
    );
  }
  return { payload: rest.slice(endMatch.index === 0 ? 0 : 0, endMatch.index).replace(/^\r?\n/, ''), start, end: start + endMatch.index };
}

/** The export JSON embedded in a readable document (see `HANDOFF_DOC_BEGIN`), or undefined. */
export function extractHandoffExportPayload(text: string): string | undefined {
  return embeddedBlock(text)?.payload;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function checkString(v: unknown, where: string, max: number, opts: { nonEmpty?: boolean } = {}): string {
  if (typeof v !== 'string') bad(`${where} must be a string.`);
  if (opts.nonEmpty && v.trim() === '') bad(`${where} must not be empty.`);
  if (v.length > max) bad(`${where} is too long (${v.length} characters; the limit is ${max}).`);
  return v;
}

function checkIso(v: unknown, where: string): string {
  const s = checkString(v, where, 64, { nonEmpty: true });
  if (Number.isNaN(Date.parse(s))) bad(`${where} must be an ISO date.`);
  return s;
}

function checkWhole(v: unknown, where: string, min = 0): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) bad(`${where} must be an integer.`);
  if (v < min) bad(`${where} must be at least ${min}.`);
  return v;
}

function checkWho(v: unknown, where: string): LocalWho {
  if (!isObj(v)) bad(`${where} must be an object.`);
  return {
    user: checkString(v.user, `${where}.user`, L.who, { nonEmpty: true }),
    agent: checkString(v.agent, `${where}.agent`, L.who, { nonEmpty: true }),
    machine: checkString(v.machine, `${where}.machine`, L.who, { nonEmpty: true }),
  };
}

function checkRecord(v: unknown): LocalHandoff {
  if (!isObj(v)) bad('record must be an object.');
  if (v.v !== 1) bad('record.v must be 1.');
  const id = checkString(v.id, 'record.id', L.id, { nonEmpty: true });
  if (!LOCAL_HANDOFF_ID.test(id)) bad('record.id must be a local handoff id (lh_<time>_<hex>).');
  const name = checkString(v.name, 'record.name', L.name, { nonEmpty: true });
  const version = checkWhole(v.version, 'record.version', 1);
  const from = checkWho(v.from, 'record.from');
  const to = v.to !== undefined ? checkString(v.to, 'record.to', L.who, { nonEmpty: true }) : undefined;
  const message = v.message !== undefined ? checkString(v.message, 'record.message', L.message) : undefined;
  const created_at = checkIso(v.created_at, 'record.created_at');
  const tree = checkString(v.tree, 'record.tree', L.tree, { nonEmpty: true });
  const branch = checkString(v.branch, 'record.branch', L.branch, { nonEmpty: true });

  let picked_up: LocalHandoff['picked_up'];
  if (v.picked_up !== undefined) {
    if (!isObj(v.picked_up)) bad('record.picked_up must be an object.');
    picked_up = {
      by: checkWho(v.picked_up.by, 'record.picked_up.by'),
      at: checkIso(v.picked_up.at, 'record.picked_up.at'),
      note: checkString(v.picked_up.note, 'record.picked_up.note', L.note),
    };
  }
  let sent: LocalHandoff['sent'];
  if (v.sent !== undefined) {
    if (!isObj(v.sent)) bad('record.sent must be an object.');
    sent = {
      hub: checkString(v.sent.hub, 'record.sent.hub', L.hub, { nonEmpty: true }),
      id: checkString(v.sent.id, 'record.sent.id', L.id, { nonEmpty: true }),
      name: checkString(v.sent.name, 'record.sent.name', L.name, { nonEmpty: true }),
      version: checkWhole(v.sent.version, 'record.sent.version', 1),
      at: checkIso(v.sent.at, 'record.sent.at'),
      by: checkWho(v.sent.by, 'record.sent.by'),
    };
  }

  return {
    v: 1,
    id,
    name,
    version,
    from,
    ...(to !== undefined ? { to } : {}),
    ...(message !== undefined ? { message } : {}),
    created_at,
    tree,
    branch,
    ...(picked_up ? { picked_up } : {}),
    ...(sent ? { sent } : {}),
  };
}

/** Parse and validate a handoff export: size, format, version, checksum, then every field and cap. */
export function parseHandoffExport(text: string): HandoffExport {
  // A readable document (`.md` / `.html` from `baton export-handoff --md` / `--html`) carries the
  // export JSON itself at its end: read that the same way as a `.json` file.
  const block = embeddedBlock(text);
  let json = text;
  let payloadBytes = 0;
  if (block) {
    json = block.payload;
    // A readable document escapes `--`, `<`, `>` and `&` as six-character JSON escapes so the
    // embedded text cannot form markup; measure it as the JSON export it stands for, so a legal
    // export is not refused for the document's escaping.
    payloadBytes = Buffer.byteLength(json.replace(/\\u00(?:2[de6]|3[ce])/gi, 'x'), 'utf8');
    if (payloadBytes > L.bytes) throw new Error(`The handoff export is too large (${payloadBytes} bytes; the limit is ${L.bytes} bytes).`);
  } else {
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > L.bytes) throw new Error(`The handoff export is too large (${bytes} bytes; the limit is ${L.bytes} bytes).`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error(
      block
        ? 'Not a handoff export: the embedded handoff export block is not valid JSON (the document was changed or cut off).'
        : 'Not a handoff export: the file is not valid JSON. It holds no embedded handoff export block (a readable export from `baton export-handoff --md` or `--html` carries one).',
    );
  }
  if (!isObj(raw)) throw new Error('Not a handoff export: the file must hold a JSON object.');
  if (raw.format !== HANDOFF_EXPORT_FORMAT) {
    bad(`format must be "${HANDOFF_EXPORT_FORMAT}" (got ${shownValue(raw.format)}). This is not a Baton handoff export.`);
  }
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version)) bad('version must be an integer.');
  if (raw.version !== HANDOFF_EXPORT_VERSION) {
    throw new Error(
      raw.version > HANDOFF_EXPORT_VERSION
        ? `Unsupported handoff export version ${raw.version}: this Baton reads version ${HANDOFF_EXPORT_VERSION} (the export was made by a newer Baton).`
        : `Unsupported handoff export version ${raw.version}: this Baton reads version ${HANDOFF_EXPORT_VERSION}.`,
    );
  }
  if (typeof raw.checksum !== 'string' || !/^[0-9a-f]{64}$/.test(raw.checksum)) bad('checksum must be a 64-character sha256 hex string.');
  const created_at = checkIso(raw.created_at, 'created_at');
  const masked = checkWhole(raw.masked, 'masked');
  if (typeof raw.truncated !== 'boolean') bad('truncated must be true or false.');
  if (!isObj(raw.record)) bad('record must be an object.');
  const content = checkString(raw.content, 'content', L.content);

  const base: Omit<HandoffExport, 'checksum'> = {
    format: HANDOFF_EXPORT_FORMAT,
    version: HANDOFF_EXPORT_VERSION,
    created_at,
    masked,
    truncated: raw.truncated,
    record: raw.record as unknown as LocalHandoff,
    content,
  };
  let expected: string;
  try {
    expected = handoffExportChecksum(base);
  } catch (err) {
    bad(err instanceof Error ? err.message : String(err));
  }
  if (expected !== raw.checksum) {
    throw new Error(
      `Handoff export checksum does not match: the file was changed or damaged after export (expected ${expected.slice(0, 12)}…, got ${raw.checksum.slice(0, 12)}…).`,
    );
  }
  return { ...base, record: checkRecord(raw.record), checksum: expected };
}

/** Read and validate a handoff export file, rejecting missing, oversized, malformed or tampered files. */
export async function readHandoffExportFile(file: string): Promise<HandoffExport> {
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) throw new Error(`Handoff export not found: ${file}`);
  if (info.size > L.readableBytes) {
    throw new Error(`The handoff export is too large (${info.size} bytes; the limit is ${L.bytes} bytes, or ${L.readableBytes} bytes for a readable document): ${file}`);
  }
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    throw new Error(`Could not read handoff export ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  // A plain JSON export holds to 2 MB; a readable document only holds its embedded payload to it.
  if (info.size > L.bytes && !text.includes(`\n${HANDOFF_DOC_BEGIN}`)) {
    throw new Error(`The handoff export is too large (${info.size} bytes; the limit is ${L.bytes} bytes): ${file}`);
  }
  return parseHandoffExport(text);
}

const newestFirst = (a: LocalHandoff, b: LocalHandoff): number => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id);

/** Masked, single-line name for an error message. */
function shown(text: string, cap = L.name): string {
  const m = maskSecrets(capForMasking(text, cap * 32).text.replace(/\s+/g, ' ').trim());
  return m.text.length <= cap ? m.text : `${m.text.slice(0, cap - 1).trimEnd()}…`;
}

/**
 * Pick the local handoff to export: the named one (an id, a name — its newest version — or
 * `name@N` / `version`), or the newest handoff in the store when no name is given. An unknown
 * name lists what the store has (each name's newest version, masked).
 */
export function pickExportHandoff(handoffs: LocalHandoff[], ref?: string, version?: number): LocalHandoff {
  const sorted = [...handoffs].sort(newestFirst);
  if (sorted.length === 0) {
    if (ref === undefined) {
      throw new Error('No handoff in this repository\'s store yet. Hand one off first with `baton handoff -m "..."` (or `--from-session`).');
    }
    throw new Error(`No handoff "${ref}" in this repository's store: it is empty.`);
  }
  if (ref === undefined) return sorted[0]!;
  const at = /^(.*)@(\d+)$/.exec(ref);
  const name = at ? at[1]! : ref;
  const v = at ? Number(at[2]) : version;
  const hit = sorted.find((h) => h.id === ref) ?? sorted.find((h) => h.name === name && (v === undefined || h.version === v));
  if (hit) return hit;
  // What exists: the newest version of each name, newest first.
  const seen = new Set<string>();
  const names: LocalHandoff[] = [];
  for (const h of sorted) {
    if (seen.has(h.name)) continue;
    seen.add(h.name);
    names.push(h);
  }
  const listed = names.slice(0, 12).map((h) => `${shown(h.name)} v${h.version} (${h.id})`);
  const more = names.length > 12 ? `, ... and ${names.length - 12} more` : '';
  throw new Error(`No handoff "${ref}" in this repository's store. It has: ${listed.join(', ')}${more}.`);
}

export interface ExportHandoffOptions {
  /** A handoff id, a name (its newest version), `name@N`; none = the newest handoff. */
  ref?: string;
  /** The version to export when `ref` names a handoff with several. */
  version?: number;
  /** Clock for the export's `created_at`; default now. */
  now?: Date;
}

/** Read one handoff from this repository's store and build its export. Read-only. */
export async function runExportHandoff(repoDir: string, opts: ExportHandoffOptions = {}): Promise<HandoffExport> {
  const all = await listLocal(repoDir);
  const handoff = pickExportHandoff(all, opts.ref, opts.version);
  const dir = await localDir(repoDir);
  const contentFile = path.join(dir, `${handoff.id}.md`);
  let content: string;
  try {
    content = await readFile(contentFile, 'utf8');
  } catch {
    throw new Error(`Handoff ${handoff.name} v${handoff.version} (${handoff.id}) has no content file in this repository's store: ${contentFile}`);
  }
  return makeHandoffExport(handoff, content, opts.now ? { now: opts.now } : {});
}

function stateOf(h: LocalHandoff): string {
  return h.picked_up ? 'picked up' : h.sent ? 'sent' : 'waiting';
}

const when = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/** `baton resume <name>` as typed: quoted when the name has spaces. */
function resumeArg(name: string): string {
  return /\s/.test(name) ? JSON.stringify(name) : name;
}

/** The summary `baton export-handoff --out|--md|--html FILE` prints: what was written and how to import it. */
export function renderExportHandoff(exp: HandoffExport, opts: { file: string; bytes: number; format?: 'json' | 'md' | 'html' }): string {
  const h = exp.record;
  const contentBytes = Buffer.byteLength(exp.content, 'utf8');
  const to = h.to ? `; to ${h.to}` : '';
  const format = opts.format ?? 'json';
  const what =
    format === 'json'
      ? `${HANDOFF_EXPORT_FORMAT} v${exp.version}`
      : `${format === 'html' ? 'HTML' : 'Markdown'}, ${HANDOFF_EXPORT_FORMAT} v${exp.version} embedded`;
  const next =
    format === 'json'
      ? 'send the file over chat; on the other machine, in the same repository:'
      : format === 'html'
        ? 'open it in a browser, or print it from there; it still imports:'
        : 'read it as it is; it still imports:';
  return [
    `Exported handoff ${h.name} v${h.version} (${h.id}) to ${opts.file} (${humanSize(opts.bytes)}, ${what}, checksum ${exp.checksum.slice(0, 12)}…):`,
    `  state: ${stateOf(h)}${h.picked_up ? ` by ${h.picked_up.by.user}/${h.picked_up.by.agent}@${h.picked_up.by.machine}` : h.sent ? ` to ${h.sent.hub}` : ''}; from ${h.from.user}/${h.from.agent}@${h.from.machine}${to}; created ${when(h.created_at)}`,
    `  content: ${humanSize(contentBytes)} of markdown; ${exp.masked} secret(s) masked${exp.truncated ? '; shortened to fit' : ''} (secrets as ***, home folders as ~, as in baton brief and baton report)`,
    `  ${next}  baton import ${path.basename(opts.file)}   then   baton resume ${resumeArg(h.name)}`,
  ].join('\n');
}

async function writeAtomic(file: string, text: string): Promise<void> {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, text);
    await replaceFile(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

/**
 * Add a validated handoff export to this repository's local handoff store
 * (`.git/baton/handoffs/`): `<id>.json` and `<id>.md`, written atomically. Returns `already` when
 * both files already hold exactly this export. Both temporaries are written and complete before
 * either is renamed into place; when the record cannot be renamed, the content file is put back
 * (removed if it was new, its old bytes restored if it was there), so a failed import leaves the
 * store as it was: no half-written handoff and no temporary.
 */
export async function importHandoffExport(
  repoDir: string,
  exp: HandoffExport,
): Promise<{ dir: string; file: string; contentFile: string; already: boolean }> {
  const dir = await localDir(repoDir);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${exp.record.id}.json`);
  const contentFile = path.join(dir, `${exp.record.id}.md`);
  const json = JSON.stringify(exp.record, null, 2) + '\n';
  const existingJson = await readFile(file, 'utf8').catch(() => undefined);
  const existingMd = await readFile(contentFile, 'utf8').catch(() => undefined);
  if (existingJson === json && existingMd === exp.content) return { dir, file, contentFile, already: true };
  const tmpContent = `${contentFile}.${randomBytes(4).toString('hex')}.tmp`;
  const tmpFile = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(tmpContent, exp.content);
    await writeFile(tmpFile, json);
  } catch (err) {
    await unlink(tmpContent).catch(() => {});
    await unlink(tmpFile).catch(() => {});
    throw err;
  }
  try {
    await replaceFile(tmpContent, contentFile);
  } catch (err) {
    await unlink(tmpContent).catch(() => {});
    await unlink(tmpFile).catch(() => {});
    throw err;
  }
  try {
    await replaceFile(tmpFile, file);
  } catch (err) {
    await unlink(tmpFile).catch(() => {});
    if (existingMd === undefined) await unlink(contentFile).catch(() => {});
    else await writeAtomic(contentFile, existingMd).catch(() => {});
    throw err;
  }
  return { dir, file, contentFile, already: false };
}
