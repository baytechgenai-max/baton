import { readFile, stat } from 'node:fs/promises';
import { BUNDLE_FORMAT, BUNDLE_LIMITS, BUNDLE_VERSION, bundleChecksum, parseBundle, validateBundleTags } from './bundle.js';
import type { HandoffBundle } from './bundle.js';
import { sessionSpan } from './brief.js';
import { capForMasking, maskSecrets } from './mask.js';
import { AGENT_LABEL, SESSION_AGENTS } from './session.js';
import type { SessionAgent } from './session.js';
import { filesTitle } from './timeline.js';

/**
 * Check a handoff bundle without importing or writing anything: `baton verify`.
 *
 * A bundle written by `baton export` is a JSON file with a format, a version, a sha256 checksum
 * over its contents and a session record. `verify` reads the file, checks the format and version,
 * recomputes the checksum the same way `bundle.ts` does and reports OK or what is wrong, then
 * prints a short summary of what the bundle holds: the session, agent, title, time, how many
 * files changed, commands and open plan steps (next steps) it recorded, and when it was exported.
 *
 * It never imports the bundle into a repository and never writes a file. Every string in the
 * summary is masked (`maskSecrets`, home folders become `~`) and capped, as in the brief, the
 * report and the timeline; prompts, commands, questions and file paths themselves are only
 * counted, never printed (the title is made from the files changed, as in the timeline).
 */

/** Caps on what a verify summary shows. */
export const VERIFY_LIMITS = {
  title: 80,
  id: BUNDLE_LIMITS.id,
  cwd: BUNDLE_LIMITS.cwd,
  checksum: 128,
} as const;

/** What a verified bundle holds, as `baton verify` reports it. Masked and capped. */
export interface VerifySummary {
  format: string;
  version: number;
  /** The sha256 the file carries. */
  checksum: string;
  /** The sha256 recomputed from the file's contents. */
  computed_checksum: string;
  checksum_ok: boolean;
  /** The session id. */
  session: string;
  agent: string;
  /** The agent as people read it ("Claude Code"). */
  agent_label: string;
  /** Made from the files changed (as the timeline's fallback title); masked and capped. */
  title: string;
  /** "2026-12-19 09:00 to 09:02 UTC", or "not recorded" when the session has no times. */
  time: string;
  started?: string;
  ended?: string;
  files_changed: number;
  commands: number;
  /** Plan steps not marked completed (in progress or pending), as in the report's next steps. */
  next_steps: number;
  questions: number;
  prompts: number;
  /** `created_at` from the bundle, masked and capped. */
  exported_at: string;
  masked: number;
  truncated: boolean;
  /** Local tags put on the bundle with `baton tag` (same array as the bundle's `tags`); absent when there are none. */
  tags?: string[];
  cwd?: string;
}

export interface VerifyResult {
  ok: boolean;
  errors: string[];
  /** What the file holds; null when it is not a bundle of this format and version at all. */
  summary: VerifySummary | null;
}

const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;

function isObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** One line of text from the bundle: whitespace collapsed, masked and capped. */
function clean(text: string, cap: number): string {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\s+/g, ' ').trim());
  if (m.text.length <= cap && !pre.cut) return m.text;
  return `${m.text.slice(0, cap - 1).trimEnd()}…`;
}

const isoOf = (ms: unknown): string | undefined => {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return undefined;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
};

/** The checksum the bundle should carry, computed the way `bundle.ts` does; undefined if the file is not a v1 bundle. */
function expectedChecksum(raw: Record<string, unknown>): string | undefined {
  if (raw.format !== BUNDLE_FORMAT || raw.version !== BUNDLE_VERSION || !isObj(raw.record)) return undefined;
  const body = {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    created_at: raw.created_at,
    masked: raw.masked,
    truncated: raw.truncated,
    record: raw.record,
  } as unknown as Omit<HandoffBundle, 'checksum'>;
  return bundleChecksum(body);
}

/** The bundle's local tags as a summary shows them: valid tags only (empty when the value is bad). */
function summaryTags(value: unknown): string[] {
  if (value === undefined) return [];
  try {
    return validateBundleTags(value);
  } catch {
    return [];
  }
}

/** Describe what a bundle-shaped object holds, defensively: any field may be missing or the wrong type. */
function buildSummary(raw: Record<string, unknown>, computed: string): VerifySummary {
  const r = isObj(raw.record) ? raw.record : {};
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const files = arr(r.files);
  const commands = arr(r.commands);
  const plan = arr(r.plan);
  const agent = str(r.agent);
  const known = (SESSION_AGENTS as readonly string[]).includes(agent);
  const agentLabel = known ? AGENT_LABEL[agent as SessionAgent] : clean(agent || 'unknown', 40);
  const paths = files.map((f) => (isObj(f) && typeof f.path === 'string' ? f.path : '')).filter(Boolean);
  const started = isoOf(r.start);
  const ended = isoOf(r.end);
  const span = sessionSpan({ started, ended });
  const checksum = clean(str(raw.checksum), VERIFY_LIMITS.checksum);
  const cwd = typeof r.cwd === 'string' ? clean(r.cwd, VERIFY_LIMITS.cwd) : undefined;
  const tags = summaryTags(raw.tags);
  return {
    format: str(raw.format),
    version: num(raw.version),
    checksum,
    computed_checksum: computed,
    checksum_ok: checksum === computed,
    session: clean(str(r.id) || 'unknown', VERIFY_LIMITS.id),
    agent: known ? agent : agentLabel,
    agent_label: agentLabel,
    title: clean(filesTitle(paths, commands.length), VERIFY_LIMITS.title),
    time: span || 'not recorded',
    ...(started !== undefined ? { started } : {}),
    ...(ended !== undefined ? { ended } : {}),
    files_changed: files.length,
    commands: commands.length,
    next_steps: plan.filter((s) => isObj(s) && s.status !== 'completed').length,
    questions: arr(r.questions).length,
    prompts: arr(r.prompts).length,
    exported_at: clean(str(raw.created_at), 64),
    masked: num(raw.masked),
    truncated: raw.truncated === true,
    ...(tags.length ? { tags } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
  };
}

/** Check a bundle's text: format, version, checksum (recomputed as bundle.ts does) and every field. */
export function verifyBundleText(text: string): VerifyResult {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > BUNDLE_LIMITS.bytes) {
    return { ok: false, errors: [`The handoff bundle is too large (${bytes} bytes; the limit is ${BUNDLE_LIMITS.bytes} bytes).`], summary: null };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, errors: ['Not a handoff bundle: the file is not valid JSON.'], summary: null };
  }
  if (!isObj(raw)) return { ok: false, errors: ['Not a handoff bundle: the file must hold a JSON object.'], summary: null };

  const computed = expectedChecksum(raw);
  try {
    // parseBundle is the same check `import`, `brief --from-bundle` and `report` make: format,
    // version, checksum (bundleChecksum over the canonical JSON), field types, enums and caps.
    const bundle = parseBundle(text);
    const summary = buildSummary(bundle as unknown as Record<string, unknown>, bundle.checksum);
    return { ok: true, errors: [], summary };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, errors: [message], summary: computed === undefined ? null : buildSummary(raw, computed) };
  }
}

/** Read and verify a bundle file. Nothing is imported and nothing is written. */
export async function verifyBundleFile(file: string): Promise<VerifyResult> {
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return { ok: false, errors: [`Handoff bundle not found: ${file}`], summary: null };
  if (info.size > BUNDLE_LIMITS.bytes) {
    return { ok: false, errors: [`The handoff bundle is too large (${info.size} bytes; the limit is ${BUNDLE_LIMITS.bytes} bytes): ${file}`], summary: null };
  }
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    return { ok: false, errors: [`Could not read handoff bundle ${file}: ${err instanceof Error ? err.message : String(err)}`], summary: null };
  }
  return verifyBundleText(text);
}

/** "2026-12-23 01:02:03 UTC" for an ISO time, else the text as it came (masked). */
function when(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso || 'unknown';
  return `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

/** The OK text for a verified bundle: the check result and what the bundle holds. */
export function renderVerify(summary: VerifySummary, opts: { file?: string } = {}): string {
  const where = opts.file ? `: ${opts.file}` : '';
  const notes = [summary.masked > 0 ? `${plural(summary.masked, 'secret')} masked` : '', summary.truncated ? 'shortened to fit' : ''].filter(Boolean);
  return [
    `OK: valid Baton handoff bundle${where} (format "${summary.format}" v${summary.version}, checksum ${summary.checksum}).`,
    `  session id: ${summary.session}`,
    `  agent: ${summary.agent_label}`,
    `  title: ${summary.title}`,
    `  time: ${summary.time}`,
    `  files changed: ${summary.files_changed}`,
    `  commands: ${summary.commands}`,
    `  next steps: ${summary.next_steps}`,
    ...(summary.tags && summary.tags.length ? [`  tags: ${summary.tags.join(', ')}`] : []),
    `  exported at: ${when(summary.exported_at)}${notes.length ? `; ${notes.join('; ')}` : ''}`,
  ].join('\n');
}
