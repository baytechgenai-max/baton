import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { capForMasking, maskSecrets } from './mask.js';
import { replaceFile } from './config.js';
import { localDir } from './local.js';
import { AGENT_LABEL, SESSION_AGENTS } from './session.js';
import type { CommandRun, FileChange, PlanStep, SessionAgent, SessionRecord, StepStatus } from './session.js';

/**
 * Portable handoff bundles: one versioned JSON file that carries everything a session brief is
 * built from, so a handoff can move to a machine that has neither the original agent's session
 * store nor a hub.
 *
 * What travels is the allow-list the brief builder uses (decision 015): the session's id, agent,
 * folder, start and end, prompts, plan, files changed (paths only), commands (command line and
 * outcome only), open questions and counts. Never reasoning, tool outputs or file contents.
 * Every string is masked (`maskSecrets`, home folders become `~`) and capped before it is
 * written, and the bundle is checked again on import (format, version, sha256 checksum, field
 * types and caps) before anything is built from it.
 */

/** Marks the file as a Baton handoff bundle. */
export const BUNDLE_FORMAT = 'baton-handoff-bundle';

/** The bundle format this Baton writes and reads. */
export const BUNDLE_VERSION = 1;

/** Shape of one bundle tag, the same rule artifact tags follow on the hub: a-z, 0-9 and ._:- , 1-40 chars. */
export const BUNDLE_TAG_RE = /^[a-z0-9][a-z0-9._:-]{0,39}$/;

/** Most tags one bundle may carry (the hub's per-artifact limit too). */
export const BUNDLE_TAG_MAX = 20;

/** What a bundle tag may be, for messages: the hub's artifact tag rule. */
export const BUNDLE_TAG_RULE = 'Tags are 1-40 chars of a-z, 0-9 and ._:- (e.g. "plan", "pr:142").';

/** Caps on what a bundle carries and what an imported one may hold. */
export const BUNDLE_LIMITS = {
  /** The whole file, bytes. */
  bytes: 2 * 1024 * 1024,
  id: 200,
  cwd: 1024,
  prompts: 100,
  prompt: 8000,
  plan: 200,
  step: 2000,
  plan_tool: 200,
  files: 1000,
  path: 2000,
  commands: 2000,
  command: 2000,
  questions: 100,
  question: 2000,
  commits: 100,
  commit: 1000,
} as const;

const L = BUNDLE_LIMITS;
const CHANGES: readonly FileChange[] = ['edited', 'created', 'deleted', 'command'];
const STATUSES: readonly StepStatus[] = ['pending', 'in_progress', 'completed'];

/** The session record as it travels in a bundle: plain JSON, file paths relative to `cwd`. */
export interface BundleRecord {
  id: string;
  agent: SessionAgent;
  cwd?: string;
  start?: number;
  end?: number;
  prompts: string[];
  plan: PlanStep[];
  plan_tool?: string;
  files: { path: string; change: FileChange }[];
  commands: { command: string; failed: boolean; exit?: number; unrecorded?: boolean }[];
  questions: string[];
  tool_calls: number;
  commits?: string[];
}

export interface HandoffBundle {
  format: typeof BUNDLE_FORMAT;
  version: number;
  created_at: string;
  /** Secrets and home folders masked while exporting. */
  masked: number;
  /** Something was capped or trimmed to fit the limits. */
  truncated: boolean;
  /**
   * Local labels put on the bundle with `baton tag` (lowercase; at most 20); absent when there are
   * none. Not covered by the checksum: tagging a bundle never invalidates its export.
   */
  tags?: string[];
  record: BundleRecord;
  /** sha256 (hex) of the canonical JSON of format, version, created_at, masked, truncated and record (not tags). */
  checksum: string;
}

export interface BundleSummary {
  format: string;
  version: number;
  checksum: string;
  created_at: string;
  masked: number;
  truncated: boolean;
  id: string;
  agent: SessionAgent;
  agent_label: string;
  cwd?: string;
  started?: string;
  ended?: string;
  prompts: number;
  plan: number;
  files: number;
  commands: number;
  questions: number;
  tool_calls: number;
}

/** Deepest nesting canonicalJson goes into: a checksummed file is a record a few levels deep; a hostile one nested 50,000 deep is refused, not run off the stack. */
export const CANONICAL_JSON_MAX_DEPTH = 128;

/** JSON with object keys sorted at every level, so a checksum does not depend on key order. */
export function canonicalJson(value: unknown, depth = 0): string {
  if (depth > CANONICAL_JSON_MAX_DEPTH) throw new Error(`the value is nested too deeply to checksum (more than ${CANONICAL_JSON_MAX_DEPTH} levels).`);
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v, depth + 1)).join(',')}]`;
  const o = value as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k], depth + 1)}`).join(',')}}`;
}

/**
 * A value as a parse error names it: its JSON when that is short, else its type. A hostile file may
 * put anything (a megabyte string, an array nested far too deep for JSON.stringify) where a format
 * name belongs; naming its type keeps the error a sentence and never overflows the stack.
 */
export function shownValue(value: unknown, max = 80): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    // Far too deep (or cyclic): named by type below.
  }
  if (json === undefined) return Array.isArray(value) ? 'an array' : value === undefined ? 'undefined' : typeof value;
  return json.length <= max ? json : `${json.slice(0, max - 1)}…`;
}

function checksumInput(b: Omit<HandoffBundle, 'checksum'>): unknown {
  return { format: b.format, version: b.version, created_at: b.created_at, masked: b.masked, truncated: b.truncated, record: b.record };
}

/** The bundle's checksum: sha256 hex over its format, version, metadata and record. */
export function bundleChecksum(b: Omit<HandoffBundle, 'checksum'>): string {
  return createHash('sha256').update(canonicalJson(checksumInput(b))).digest('hex');
}

function maskText(text: string, cap: number): { text: string; masked: number; cut: boolean } {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\r\n?/g, '\n').trim());
  if (m.text.length <= cap && !pre.cut) return { text: m.text, masked: m.count, cut: false };
  return { text: `${m.text.slice(0, cap - 1).trimEnd()}…`, masked: m.count, cut: true };
}

function maskPath(text: string, cap: number): { text: string; masked: number; cut: boolean } {
  const m = maskSecrets(text);
  if (m.text.length <= cap) return { text: m.text, masked: m.count, cut: false };
  return { text: m.text.slice(0, cap), masked: m.count, cut: true };
}

/** Expand a leading `~` (as masking writes home folders) to this machine's home folder. */
export function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** Build a bundle from a session record: masked, capped, with relative file paths and a checksum. */
export function makeBundle(rec: SessionRecord, opts: { cwd?: string; now?: Date } = {}): HandoffBundle {
  let masked = 0;
  let truncated = false;
  const clean = (text: string, cap: number): string => {
    const r = maskText(text, cap);
    masked += r.masked;
    if (r.cut) truncated = true;
    return r.text;
  };

  let id = rec.id || 'unknown';
  if (id.length > L.id) {
    id = id.slice(0, L.id);
    truncated = true;
  }

  let cwd: string | undefined;
  if (rec.cwd) {
    const r = maskPath(rec.cwd, L.cwd);
    masked += r.masked;
    if (r.cut) truncated = true;
    cwd = r.text;
  }
  const base = path.resolve(rec.cwd ?? opts.cwd ?? process.cwd());

  let prompts = rec.prompts;
  if (prompts.length > L.prompts) {
    // The brief uses the first prompt (the goal) and the latest: keep both ends.
    prompts = [prompts[0]!, ...prompts.slice(-(L.prompts - 1))];
    truncated = true;
  }
  const outPrompts = prompts.map((p) => clean(p, L.prompt));

  let plan = rec.plan;
  if (plan.length > L.plan) {
    plan = plan.slice(0, L.plan);
    truncated = true;
  }
  const outPlan: PlanStep[] = plan.map((s) => ({ step: clean(s.step, L.step), status: STATUSES.includes(s.status) ? s.status : 'pending' }));
  const planTool = rec.planTool ? clean(rec.planTool, L.plan_tool) : undefined;

  const files: { path: string; change: FileChange }[] = [];
  for (const [file, change] of rec.files) {
    if (files.length >= L.files) {
      truncated = true;
      break;
    }
    let rel = path.relative(base, path.resolve(base, file));
    if (!rel) rel = '.';
    rel = rel.split(path.sep).join('/');
    const r = maskPath(rel, L.path);
    masked += r.masked;
    if (r.cut) truncated = true;
    files.push({ path: r.text, change: CHANGES.includes(change) ? change : 'edited' });
  }

  let rawCommands = rec.commands;
  if (rawCommands.length > L.commands) {
    rawCommands = rawCommands.slice(-L.commands);
    truncated = true;
  }
  const commands: BundleRecord['commands'] = rawCommands.map((c: CommandRun) => ({
    command: clean(c.command, L.command),
    failed: c.failed === true,
    ...(typeof c.exit === 'number' && Number.isFinite(c.exit) ? { exit: Math.trunc(c.exit) } : {}),
    ...(c.unrecorded === true ? { unrecorded: true } : {}),
  }));

  let rawQuestions = rec.questions;
  if (rawQuestions.length > L.questions) {
    rawQuestions = rawQuestions.slice(-L.questions);
    truncated = true;
  }
  const questions = rawQuestions.map((q) => clean(q, L.question));

  let rawCommits = rec.commits ?? [];
  if (rawCommits.length > L.commits) {
    rawCommits = rawCommits.slice(-L.commits);
    truncated = true;
  }
  const commits = rawCommits.length ? rawCommits.map((c) => clean(c, L.commit)) : undefined;

  const record: BundleRecord = {
    id,
    agent: rec.agent,
    ...(cwd !== undefined ? { cwd } : {}),
    ...(typeof rec.start === 'number' && Number.isFinite(rec.start) ? { start: Math.trunc(rec.start) } : {}),
    ...(typeof rec.end === 'number' && Number.isFinite(rec.end) ? { end: Math.trunc(rec.end) } : {}),
    prompts: outPrompts,
    plan: outPlan,
    ...(planTool ? { plan_tool: planTool } : {}),
    files,
    commands,
    questions,
    tool_calls: typeof rec.toolCalls === 'number' && Number.isFinite(rec.toolCalls) ? Math.max(0, Math.floor(rec.toolCalls)) : 0,
    ...(commits ? { commits } : {}),
  };

  const created_at = (opts.now ?? new Date()).toISOString();
  const finish = (cut: boolean): HandoffBundle => {
    const body: Omit<HandoffBundle, 'checksum'> = { format: BUNDLE_FORMAT, version: BUNDLE_VERSION, created_at, masked, truncated: cut, record };
    return { ...body, checksum: bundleChecksum(body) };
  };
  let bundle = finish(truncated);

  // Still too big: drop the least useful entries until the file fits (the brief only needs the
  // latest commands, the first files and plan steps, the first and latest prompts).
  const size = (): number => Buffer.byteLength(serializeBundle(bundle), 'utf8');
  for (let guard = 0; size() > L.bytes && guard < 60; guard++) {
    if (record.commands.length > 200) record.commands = record.commands.slice(-Math.max(200, Math.floor(record.commands.length / 2)));
    else if (record.files.length > 100) record.files = record.files.slice(0, Math.floor(record.files.length / 2));
    else if (record.prompts.length > 4) record.prompts = [record.prompts[0]!, ...record.prompts.slice(-3)];
    else if (record.plan.length > 10) record.plan = record.plan.slice(0, Math.floor(record.plan.length / 2));
    else if (record.questions.length > 5) record.questions = record.questions.slice(-5);
    else if ((record.commits?.length ?? 0) > 5) record.commits = record.commits!.slice(-5);
    else break;
    bundle = finish(true);
  }
  if (size() > L.bytes) {
    throw new Error(`The session is too large to export as a handoff bundle (${size()} bytes; the limit is ${L.bytes} bytes).`);
  }
  return bundle;
}

/**
 * Trim and lowercase one bundle tag and check its shape (the hub's artifact tag rule); undefined
 * when `raw` is not a string or does not fit.
 */
export function parseBundleTag(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const tag = raw.trim().toLowerCase();
  return BUNDLE_TAG_RE.test(tag) ? tag : undefined;
}

/** A bad tag value as an error may show it: secrets masked (home folders become `~`), capped at 60. */
function shownTag(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : String(raw);
  const pre = capForMasking(text, 60 * 32);
  const m = maskSecrets(pre.text.replace(/\s+/g, ' ').trim());
  return m.text.length <= 60 && !pre.cut ? m.text : `${m.text.slice(0, 59).trimEnd()}…`;
}

/**
 * Validate a tags value from a bundle file: an array of strings in the tag shape, trimmed,
 * lowercased and deduplicated, at most 20. Throws a plain Error (parseBundle adds its prefix).
 */
export function validateBundleTags(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('tags must be an array of strings.');
  const out: string[] = [];
  for (const [i, raw] of value.entries()) {
    const tag = parseBundleTag(raw);
    if (tag === undefined) throw new Error(`tags[${i}] is not a valid tag: ${BUNDLE_TAG_RULE}`);
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > BUNDLE_TAG_MAX) throw new Error(`tags has too many entries (${out.length}; the limit is ${BUNDLE_TAG_MAX}).`);
  return out;
}

/** checkTags: validateBundleTags with parseBundle's "Invalid handoff bundle: ..." error. */
function checkTags(value: unknown): string[] {
  try {
    return validateBundleTags(value);
  } catch (err) {
    return bad(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Tags given by a person (CLI arguments and `--tag` flags): trimmed, lowercased, validated in
 * the tag shape, deduplicated, at most 20. Throws a plain error naming the bad value.
 */
export function bundleTagsInput(raws: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of raws) {
    const tag = parseBundleTag(raw);
    if (tag === undefined) throw new Error(`"${shownTag(raw)}" is not a valid tag. ${BUNDLE_TAG_RULE}`);
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > BUNDLE_TAG_MAX) throw new Error(`At most ${BUNDLE_TAG_MAX} tags per bundle.`);
  return out;
}

/** The bundle as it is written to disk: pretty JSON with a trailing newline and a fixed key order. */
export function serializeBundle(bundle: HandoffBundle): string {
  const ordered: HandoffBundle = {
    format: bundle.format,
    version: bundle.version,
    created_at: bundle.created_at,
    masked: bundle.masked,
    truncated: bundle.truncated,
    ...(bundle.tags && bundle.tags.length ? { tags: bundle.tags } : {}),
    record: bundle.record,
    checksum: bundle.checksum,
  };
  return JSON.stringify(ordered, null, 2) + '\n';
}

function bad(message: string): never {
  throw new Error(`Invalid handoff bundle: ${message}`);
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

function checkStringArray(v: unknown, where: string, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(v)) bad(`${where} must be an array.`);
  if (v.length > maxItems) bad(`${where} has too many entries (${v.length}; the limit is ${maxItems}).`);
  return v.map((x, i) => checkString(x, `${where}[${i}]`, maxChars));
}

function checkNumber(v: unknown, where: string, opts: { integer?: boolean } = {}): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) bad(`${where} must be a finite number.`);
  if (opts.integer && !Number.isInteger(v)) bad(`${where} must be an integer.`);
  return v;
}

/** Parse and validate a bundle's text: format, version, checksum, then every field and cap. */
export function parseBundle(text: string): HandoffBundle {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > L.bytes) throw new Error(`The handoff bundle is too large (${bytes} bytes; the limit is ${L.bytes} bytes).`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('Not a handoff bundle: the file is not valid JSON.');
  }
  if (!isObj(raw)) throw new Error('Not a handoff bundle: the file must hold a JSON object.');
  if (raw.format !== BUNDLE_FORMAT) bad(`format must be "${BUNDLE_FORMAT}" (got ${shownValue(raw.format)}). This is not a Baton handoff bundle.`);
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version)) bad('version must be an integer.');
  if (raw.version !== BUNDLE_VERSION) {
    throw new Error(
      raw.version > BUNDLE_VERSION
        ? `Unsupported handoff bundle version ${raw.version}: this Baton reads version ${BUNDLE_VERSION} (the bundle was made by a newer Baton).`
        : `Unsupported handoff bundle version ${raw.version}: this Baton reads version ${BUNDLE_VERSION}.`,
    );
  }
  if (typeof raw.checksum !== 'string' || !/^[0-9a-f]{64}$/.test(raw.checksum)) bad('checksum must be a 64-character sha256 hex string.');
  const created_at = checkString(raw.created_at, 'created_at', 64, { nonEmpty: true });
  if (Number.isNaN(Date.parse(created_at))) bad('created_at must be an ISO date.');
  const masked = checkNumber(raw.masked, 'masked', { integer: true });
  if (masked < 0) bad('masked must not be negative.');
  if (typeof raw.truncated !== 'boolean') bad('truncated must be true or false.');
  if (!isObj(raw.record)) bad('record must be an object.');

  const body: Omit<HandoffBundle, 'checksum'> = {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    created_at,
    masked,
    truncated: raw.truncated,
    record: raw.record as unknown as BundleRecord,
  };
  let expected: string;
  try {
    expected = bundleChecksum(body);
  } catch (err) {
    bad(err instanceof Error ? err.message : String(err));
  }
  if (expected !== raw.checksum) {
    throw new Error(`Handoff bundle checksum does not match: the file was changed or damaged after export (expected ${expected.slice(0, 12)}…, got ${raw.checksum.slice(0, 12)}…).`);
  }

  const r = raw.record;
  if (typeof r.agent !== 'string' || !(SESSION_AGENTS as readonly string[]).includes(r.agent)) bad(`record.agent must be one of: ${SESSION_AGENTS.join(', ')}.`);
  const record: BundleRecord = {
    id: checkString(r.id, 'record.id', L.id, { nonEmpty: true }),
    agent: r.agent as SessionAgent,
    ...(r.cwd !== undefined ? { cwd: checkString(r.cwd, 'record.cwd', L.cwd, { nonEmpty: true }) } : {}),
    ...(r.start !== undefined ? { start: checkNumber(r.start, 'record.start') } : {}),
    ...(r.end !== undefined ? { end: checkNumber(r.end, 'record.end') } : {}),
    prompts: checkStringArray(r.prompts, 'record.prompts', L.prompts, L.prompt),
    plan: checkPlan(r.plan),
    ...(r.plan_tool !== undefined ? { plan_tool: checkString(r.plan_tool, 'record.plan_tool', L.plan_tool) } : {}),
    files: checkFiles(r.files),
    commands: checkCommands(r.commands),
    questions: checkStringArray(r.questions, 'record.questions', L.questions, L.question),
    tool_calls: checkNumber(r.tool_calls, 'record.tool_calls', { integer: true }),
    ...(r.commits !== undefined ? { commits: checkStringArray(r.commits, 'record.commits', L.commits, L.commit) } : {}),
  };
  if (record.tool_calls < 0) bad('record.tool_calls must not be negative.');
  const tags = raw.tags === undefined ? [] : checkTags(raw.tags);
  return {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    created_at,
    masked,
    truncated: raw.truncated,
    ...(tags.length ? { tags } : {}),
    record,
    checksum: expected,
  };
}

function checkPlan(v: unknown): PlanStep[] {
  if (!Array.isArray(v)) bad('record.plan must be an array.');
  if (v.length > L.plan) bad(`record.plan has too many steps (${v.length}; the limit is ${L.plan}).`);
  return v.map((s, i) => {
    if (!isObj(s)) bad(`record.plan[${i}] must be an object.`);
    const step = checkString(s.step, `record.plan[${i}].step`, L.step);
    if (typeof s.status !== 'string' || !(STATUSES as readonly string[]).includes(s.status)) bad(`record.plan[${i}].status must be pending, in_progress or completed.`);
    return { step, status: s.status as StepStatus };
  });
}

function checkFiles(v: unknown): { path: string; change: FileChange }[] {
  if (!Array.isArray(v)) bad('record.files must be an array.');
  if (v.length > L.files) bad(`record.files has too many entries (${v.length}; the limit is ${L.files}).`);
  return v.map((f, i) => {
    if (!isObj(f)) bad(`record.files[${i}] must be an object.`);
    const p = checkString(f.path, `record.files[${i}].path`, L.path, { nonEmpty: true });
    if (typeof f.change !== 'string' || !(CHANGES as readonly string[]).includes(f.change)) bad(`record.files[${i}].change must be edited, created, deleted or command.`);
    return { path: p, change: f.change as FileChange };
  });
}

function checkCommands(v: unknown): BundleRecord['commands'] {
  if (!Array.isArray(v)) bad('record.commands must be an array.');
  if (v.length > L.commands) bad(`record.commands has too many entries (${v.length}; the limit is ${L.commands}).`);
  return v.map((c, i) => {
    if (!isObj(c)) bad(`record.commands[${i}] must be an object.`);
    const command = checkString(c.command, `record.commands[${i}].command`, L.command);
    if (typeof c.failed !== 'boolean') bad(`record.commands[${i}].failed must be true or false.`);
    if (c.unrecorded !== undefined && typeof c.unrecorded !== 'boolean') bad(`record.commands[${i}].unrecorded must be true or false.`);
    return {
      command,
      failed: c.failed,
      ...(c.exit !== undefined ? { exit: checkNumber(c.exit, `record.commands[${i}].exit`) } : {}),
      ...(c.unrecorded === true ? { unrecorded: true } : {}),
    };
  });
}

/** Read and validate a bundle file, rejecting missing, oversized, malformed or tampered files. */
export async function readBundleFile(file: string): Promise<HandoffBundle> {
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) throw new Error(`Handoff bundle not found: ${file}`);
  if (info.size > L.bytes) throw new Error(`The handoff bundle is too large (${info.size} bytes; the limit is ${L.bytes} bytes): ${file}`);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    throw new Error(`Could not read handoff bundle ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return parseBundle(text);
}

/** Turn a validated bundle back into a session record, with file paths resolved under `root`. */
export function bundleToRecord(bundle: HandoffBundle, opts: { root?: string } = {}): SessionRecord {
  const r = bundle.record;
  // With a local repository given, the session is taken to have run there: relative file paths
  // resolve under it, and its folder is this machine's (the bundle's cwd may name another home).
  const cwd = r.cwd !== undefined ? (opts.root ? path.resolve(opts.root) : expandHome(r.cwd)) : undefined;
  const base = path.resolve(opts.root ?? cwd ?? process.cwd());
  const files = new Map<string, FileChange>();
  for (const f of r.files) files.set(path.resolve(base, f.path.split('/').join(path.sep)), f.change);
  return {
    agent: r.agent,
    id: r.id,
    ...(cwd !== undefined ? { cwd } : {}),
    ...(r.start !== undefined ? { start: r.start } : {}),
    ...(r.end !== undefined ? { end: r.end } : {}),
    prompts: [...r.prompts],
    plan: r.plan.map((s) => ({ ...s })),
    ...(r.plan_tool ? { planTool: r.plan_tool } : {}),
    files,
    commands: r.commands.map((c) => ({ command: c.command, failed: c.failed, ...(c.exit !== undefined ? { exit: c.exit } : {}), ...(c.unrecorded ? { unrecorded: true } : {}) })),
    questions: [...r.questions],
    toolCalls: r.tool_calls,
    ...(r.commits?.length ? { commits: [...r.commits] } : {}),
  };
}

/** A short, JSON-friendly description of a bundle for CLI output. */
export function bundleSummary(bundle: HandoffBundle): BundleSummary {
  const r = bundle.record;
  return {
    format: bundle.format,
    version: bundle.version,
    checksum: bundle.checksum,
    created_at: bundle.created_at,
    masked: bundle.masked,
    truncated: bundle.truncated,
    id: r.id,
    agent: r.agent,
    agent_label: AGENT_LABEL[r.agent],
    ...(r.cwd !== undefined ? { cwd: r.cwd } : {}),
    ...(r.start !== undefined ? { started: new Date(r.start).toISOString() } : {}),
    ...(r.end !== undefined ? { ended: new Date(r.end).toISOString() } : {}),
    prompts: r.prompts.length,
    plan: r.plan.length,
    files: r.files.length,
    commands: r.commands.length,
    questions: r.questions.length,
    tool_calls: r.tool_calls,
  };
}

/** Where imported bundles are kept for a repository: `.git/baton/sessions/` (never committed). */
export async function bundleDir(repoDir: string): Promise<string> {
  return path.join(path.dirname(await localDir(repoDir)), 'sessions');
}

function bundleFile(dir: string, id: string): string {
  return path.join(dir, `${createHash('sha256').update(id).digest('hex').slice(0, 24)}.baton.json`);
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

/** Register a validated bundle as a local session of this repository (`.git/baton/sessions/`). */
export async function importBundle(repoDir: string, bundle: HandoffBundle): Promise<{ file: string; already: boolean }> {
  const dir = await bundleDir(repoDir);
  await mkdir(dir, { recursive: true });
  const file = bundleFile(dir, bundle.record.id);
  const existing = await readFile(file, 'utf8').catch(() => undefined);
  if (existing !== undefined) {
    try {
      if (parseBundle(existing).checksum === bundle.checksum) return { file, already: true };
    } catch {
      // damaged or older file: replace it
    }
  }
  await writeAtomic(file, serializeBundle(bundle));
  return { file, already: false };
}

/**
 * Imported bundles kept for this repository (`.git/baton/sessions/*.baton.json`) with their files,
 * newest first. Damaged files are skipped.
 */
export async function listBundleFiles(repoDir: string): Promise<{ file: string; bundle: HandoffBundle }[]> {
  const dir = await bundleDir(repoDir);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: { file: string; bundle: HandoffBundle }[] = [];
  for (const n of names) {
    if (!n.endsWith('.baton.json')) continue;
    const file = path.join(dir, n);
    try {
      out.push({ file, bundle: parseBundle(await readFile(file, 'utf8')) });
    } catch {
      // Half-written or not ours: skip it.
    }
  }
  return out.sort((a, b) => b.bundle.created_at.localeCompare(a.bundle.created_at) || b.bundle.record.id.localeCompare(a.bundle.record.id));
}

/** Imported bundles kept for this repository, newest first. Damaged files are skipped. */
export async function listBundles(repoDir: string): Promise<HandoffBundle[]> {
  return (await listBundleFiles(repoDir)).map((e) => e.bundle);
}

/**
 * Pick an imported bundle: `latest` = the newest; an agent id = that agent's newest; an id or an
 * id prefix of at least 4 characters.
 */
export function pickBundle(bundles: HandoffBundle[], wanted: string | undefined): HandoffBundle {
  const w = (wanted ?? 'latest').trim();
  if (bundles.length === 0) throw new Error('No imported session bundles in this repository. Import one with `baton import <file.baton.json>`.');
  let hit: HandoffBundle | undefined;
  if (w === 'latest') hit = bundles[0];
  else if ((SESSION_AGENTS as readonly string[]).includes(w)) hit = bundles.find((b) => b.record.agent === w);
  else if (w.length >= 4) hit = bundles.find((b) => b.record.id === w) ?? bundles.find((b) => b.record.id.startsWith(w));
  if (hit) return hit;
  const list = bundles
    .slice(0, 8)
    .map((b) => `${b.record.id.slice(0, 8)} (${AGENT_LABEL[b.record.agent]}, ${b.created_at.slice(0, 16).replace('T', ' ')} UTC)`)
    .join(', ');
  throw new Error(`No imported session matches "${w}". Imported sessions: ${list}.`);
}
