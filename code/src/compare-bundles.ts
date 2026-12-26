import { readFile, stat } from 'node:fs/promises';
import { BUNDLE_LIMITS, canonicalJson, parseBundle } from './bundle.js';
import type { BundleRecord, HandoffBundle } from './bundle.js';
import { capForMasking, maskSecrets } from './mask.js';
import { AGENT_LABEL } from './session.js';
import type { FileChange, PlanStep, StepStatus } from './session.js';

/**
 * What changed between two exported bundles: `baton compare-bundles`.
 *
 * Both files are read with the same parser `baton import`, `baton verify` and `baton brief
 * --from-bundle` use (`parseBundle`: size, format, version, sha256 checksum, field types, enums
 * and caps), so a broken or tampered bundle is refused with the file's name and what is wrong
 * before anything is compared. Then the two session records are compared field by field:
 *
 *  - session meta: `id`, `agent`, `cwd`, `start`, `end`, `tool_calls`, `plan_tool`;
 *  - prompts: the count, the prompts only in one bundle (added / removed) and an order change;
 *  - files touched: a path added in A or B, or the same path with a different change
 *    (created / edited / deleted / changed by a command);
 *  - plan steps: a step added in A or B, or the same step with a different status;
 *  - commands: a command only in one, or the same command line with a different outcome
 *    (ok, failed, exit code, outcome not recorded);
 *  - questions (the bundle's open notes) and commits: those only in one bundle.
 *
 * Export metadata (`created_at`, `masked`, `truncated`, `checksum`) is not content: two bundles
 * that match on the record are reported as identical even when exported at different times.
 * Read-only: nothing is imported or written. Every string is masked (`maskSecrets`, home folders
 * become `~`) and capped before it is compared or printed, as in `baton diff` and `baton verify`.
 */

/** Caps on what a comparison prints: the brief's own item caps and a bound on file names. */
export const COMPARE_BUNDLES_LIMITS = {
  file: 240,
  id: BUNDLE_LIMITS.id,
  cwd: BUNDLE_LIMITS.cwd,
  plan_tool: BUNDLE_LIMITS.plan_tool,
  prompt: 2000,
  step: 300,
  path: 500,
  command: 400,
  question: 400,
  commit: 200,
} as const;
const C = COMPARE_BUNDLES_LIMITS;

/** One difference between the two session records. `a` is null when the value is only in B, `b` when only in A. */
export interface BundleDifference {
  /**
   * What differs: `id`, `agent`, `cwd`, `start`, `end`, `tool_calls`, `plan_tool`,
   * `prompts.count`, `prompts.only_a`, `prompts.only_b`, `prompts.order`,
   * `files.only_a`, `files.only_b`, `files.changed`,
   * `plan.only_a`, `plan.only_b`, `plan.changed`, `plan.order`,
   * `commands.only_a`, `commands.only_b`, `commands.changed`,
   * `questions.only_a`, `questions.only_b`, `commits.only_a`, `commits.only_b`.
   */
  field: string;
  /** What A holds (masked, capped); null when it is only in B. */
  a: unknown;
  /** What B holds (masked, capped); null when it is only in A. */
  b: unknown;
}

/** The comparison, as `--json` prints it: `{ a, b, same, differences }`. */
export interface BundleComparison {
  /** The file A was read from (as given, masked and capped). */
  a: string;
  /** The file B was read from (as given, masked and capped). */
  b: string;
  /** True when the session records match (export metadata is not compared). */
  same: boolean;
  differences: BundleDifference[];
}

export interface CompareBundlesOptions {
  /** The name to show for A (masked and capped). */
  a?: string;
  /** The name to show for B (masked and capped). */
  b?: string;
}

interface CleanCommand {
  command: string;
  failed: boolean;
  exit?: number;
  unrecorded?: boolean;
}

const CHANGE_TEXT: Record<FileChange, string> = { edited: 'edited', created: 'created', deleted: 'deleted', command: 'changed by a command' };
const STATUS_TEXT: Record<StepStatus, string> = { completed: 'completed', in_progress: 'in progress', pending: 'pending' };
const STATUS_MARK: Record<StepStatus, string> = { completed: '[x]', in_progress: '[~]', pending: '[ ]' };

const oneLine = (text: string): string => text.replace(/\s*\n+\s*/g, ' ').trim();
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Mask, cap and trim one string; a pasted megabyte is cut before masking (as in the brief). */
function clean(text: string, cap: number): string {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\r\n?/g, '\n').trim());
  if (m.text.length <= cap && !pre.cut) return m.text;
  return `${m.text.slice(0, cap - 1).trimEnd()}…`;
}

/** A session time as an ISO string (null when not recorded). */
function isoOf(ms: number | undefined): string | null {
  if (ms === undefined) return null;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? String(ms) : d.toISOString();
}

/**
 * Read and validate a bundle file for comparing. Same checks as `baton verify` (`parseBundle`),
 * and every error names the file: missing, unreadable, too large, not JSON, wrong format or
 * version, checksum mismatch, or a bad field.
 */
export async function readCompareFile(file: string): Promise<HandoffBundle> {
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) throw new Error(`Handoff bundle not found: ${file}`);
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

const sameStrings = (x: string[], y: string[]): boolean => x.length === y.length && x.every((v, i) => v === y[i]);
const sameMap = (x: Map<string, unknown>, y: Map<string, unknown>): boolean => x.size === y.size && [...x].every(([k, v]) => y.has(k) && y.get(k) === v);

/** Compare two parsed bundles' session records: masked and capped text, in a fixed order. */
export function compareBundles(a: HandoffBundle, b: HandoffBundle, opts: CompareBundlesOptions = {}): BundleComparison {
  const ar = a.record;
  const br = b.record;
  const differences: BundleDifference[] = [];
  const add = (field: string, av: unknown, bv: unknown): void => {
    differences.push({ field, a: av, b: bv });
  };

  // Session meta.
  const aId = clean(ar.id, C.id);
  const bId = clean(br.id, C.id);
  if (aId !== bId) add('id', aId, bId);
  if (ar.agent !== br.agent) add('agent', ar.agent, br.agent);
  const aCwd = ar.cwd === undefined ? null : clean(ar.cwd, C.cwd);
  const bCwd = br.cwd === undefined ? null : clean(br.cwd, C.cwd);
  if (aCwd !== bCwd) add('cwd', aCwd, bCwd);
  const aStart = isoOf(ar.start);
  const bStart = isoOf(br.start);
  if (aStart !== bStart) add('start', aStart, bStart);
  const aEnd = isoOf(ar.end);
  const bEnd = isoOf(br.end);
  if (aEnd !== bEnd) add('end', aEnd, bEnd);
  if (ar.tool_calls !== br.tool_calls) add('tool_calls', ar.tool_calls, br.tool_calls);
  const aPlanTool = ar.plan_tool === undefined ? null : clean(ar.plan_tool, C.plan_tool);
  const bPlanTool = br.plan_tool === undefined ? null : clean(br.plan_tool, C.plan_tool);
  if (aPlanTool !== bPlanTool) add('plan_tool', aPlanTool, bPlanTool);

  // Prompts: count, the prompts only one side has, and (same prompts) a different order.
  const aPrompts = ar.prompts.map((p) => clean(p, C.prompt));
  const bPrompts = br.prompts.map((p) => clean(p, C.prompt));
  if (!sameStrings(aPrompts, bPrompts)) {
    if (aPrompts.length !== bPrompts.length) add('prompts.count', aPrompts.length, bPrompts.length);
    const aSet = new Set(aPrompts);
    const bSet = new Set(bPrompts);
    const onlyA = [...new Set(aPrompts)].filter((p) => !bSet.has(p));
    const onlyB = [...new Set(bPrompts)].filter((p) => !aSet.has(p));
    for (const p of onlyA) add('prompts.only_a', p, null);
    for (const p of onlyB) add('prompts.only_b', null, p);
    if (onlyA.length === 0 && onlyB.length === 0) add('prompts.order', aPrompts, bPrompts);
  }

  // Files touched: added in one, or the same path with a different change.
  const cleanFiles = (files: BundleRecord['files']): Map<string, FileChange> => {
    const out = new Map<string, FileChange>();
    for (const f of files) {
      const p = clean(f.path, C.path);
      if (p && !out.has(p)) out.set(p, f.change);
    }
    return out;
  };
  const aFiles = cleanFiles(ar.files);
  const bFiles = cleanFiles(br.files);
  for (const [p, ca] of aFiles) {
    const cb = bFiles.get(p);
    if (cb === undefined) add('files.only_a', { path: p, change: ca }, null);
    else if (cb !== ca) add('files.changed', { path: p, change: ca }, { path: p, change: cb });
  }
  for (const [p, cb] of bFiles) if (!aFiles.has(p)) add('files.only_b', null, { path: p, change: cb });

  // Plan steps: added in one, a different status, or (same steps) a different order.
  const cleanPlan = (plan: PlanStep[]): Map<string, StepStatus> => {
    const out = new Map<string, StepStatus>();
    for (const s of plan) {
      const step = clean(s.step, C.step);
      if (step && !out.has(step)) out.set(step, s.status);
    }
    return out;
  };
  const aPlan = cleanPlan(ar.plan);
  const bPlan = cleanPlan(br.plan);
  for (const [step, sa] of aPlan) {
    const sb = bPlan.get(step);
    if (sb === undefined) add('plan.only_a', { step, status: sa }, null);
    else if (sb !== sa) add('plan.changed', { step, status: sa }, { step, status: sb });
  }
  for (const [step, sb] of bPlan) if (!aPlan.has(step)) add('plan.only_b', null, { step, status: sb });
  if (sameMap(aPlan, bPlan)) {
    const seq = (plan: PlanStep[]): { step: string; status: StepStatus }[] => plan.map((s) => ({ step: clean(s.step, C.step), status: s.status }));
    const aSeq = seq(ar.plan);
    const bSeq = seq(br.plan);
    if (canonicalJson(aSeq) !== canonicalJson(bSeq)) add('plan.order', aSeq, bSeq);
  }

  // Commands: the same command line with a different outcome is "changed"; the rest is only in one.
  const cleanCommands = (commands: BundleRecord['commands']): CleanCommand[] =>
    commands.map((c) => ({
      command: clean(c.command, C.command),
      failed: c.failed === true,
      ...(c.exit !== undefined ? { exit: Math.trunc(c.exit) } : {}),
      ...(c.unrecorded === true ? { unrecorded: true } : {}),
    }));
  const countBy = (commands: CleanCommand[]): Map<string, { cmd: CleanCommand; n: number }> => {
    const out = new Map<string, { cmd: CleanCommand; n: number }>();
    for (const c of commands) {
      const key = canonicalJson(c);
      const hit = out.get(key);
      if (hit) hit.n++;
      else out.set(key, { cmd: c, n: 1 });
    }
    return out;
  };
  const aCmdCounts = countBy(cleanCommands(ar.commands));
  const bCmdCounts = countBy(cleanCommands(br.commands));
  const leftA: CleanCommand[] = [];
  const leftB: CleanCommand[] = [];
  for (const [key, v] of aCmdCounts) for (let i = v.n - (bCmdCounts.get(key)?.n ?? 0); i > 0; i--) leftA.push(v.cmd);
  for (const [key, v] of bCmdCounts) for (let i = v.n - (aCmdCounts.get(key)?.n ?? 0); i > 0; i--) leftB.push(v.cmd);
  const pairedB = new Set<number>();
  for (const ca of leftA) {
    const j = leftB.findIndex((cb, i) => !pairedB.has(i) && cb.command === ca.command);
    if (j >= 0) {
      pairedB.add(j);
      add('commands.changed', ca, leftB[j]!);
    } else add('commands.only_a', ca, null);
  }
  leftB.forEach((cb, i) => {
    if (!pairedB.has(i)) add('commands.only_b', null, cb);
  });

  // Questions (the bundle's open notes) and commits: those only one side has.
  const onlyIn = (name: string, aList: string[], bList: string[]): void => {
    const aSet = new Set(aList);
    const bSet = new Set(bList);
    for (const x of new Set(aList)) if (!bSet.has(x)) add(`${name}.only_a`, x, null);
    for (const x of new Set(bList)) if (!aSet.has(x)) add(`${name}.only_b`, null, x);
  };
  onlyIn('questions', ar.questions.map((q) => clean(q, C.question)).filter(Boolean), br.questions.map((q) => clean(q, C.question)).filter(Boolean));
  onlyIn('commits', (ar.commits ?? []).map((x) => clean(x, C.commit)).filter(Boolean), (br.commits ?? []).map((x) => clean(x, C.commit)).filter(Boolean));

  return { a: clean(opts.a ?? '', C.file), b: clean(opts.b ?? '', C.file), same: differences.length === 0, differences };
}

function agentText(v: unknown): string {
  const id = typeof v === 'string' ? v : String(v);
  const label = (AGENT_LABEL as Record<string, string>)[id];
  return label ? `${label} (${id})` : id;
}

const noneText = (v: unknown): string => (v === null || v === undefined ? '(none)' : typeof v === 'string' ? oneLine(v) : JSON.stringify(v));

function outcomeText(c: CleanCommand): string {
  const state = c.unrecorded ? 'outcome not recorded' : c.failed ? 'failed' : 'ok';
  return c.exit !== undefined ? `${state}, exit ${c.exit}` : state;
}

const commandText = (c: CleanCommand): string => `${oneLine(c.command)} (${outcomeText(c)})`;

/** One difference as a readable line: `-` only in A, `+` only in B, `~` changed. */
function describeDifference(d: BundleDifference): string {
  const a = d.a as Record<string, unknown>;
  const b = d.b as Record<string, unknown>;
  switch (d.field) {
    case 'agent':
      return `A: ${agentText(d.a)}  B: ${agentText(d.b)}`;
    case 'id':
    case 'cwd':
    case 'start':
    case 'end':
    case 'tool_calls':
    case 'plan_tool':
      return `A: ${noneText(d.a)}  B: ${noneText(d.b)}`;
    case 'prompts.count':
      return `A: ${String(d.a)}  B: ${String(d.b)}`;
    case 'prompts.only_a':
      return `- ${oneLine(String(d.a))}`;
    case 'prompts.only_b':
      return `+ ${oneLine(String(d.b))}`;
    case 'prompts.order':
      return 'same prompts in a different order';
    case 'files.only_a':
      return `- ${oneLine(String(a!.path))} (${CHANGE_TEXT[a!.change as FileChange]})`;
    case 'files.only_b':
      return `+ ${oneLine(String(b!.path))} (${CHANGE_TEXT[b!.change as FileChange]})`;
    case 'files.changed':
      return `~ ${oneLine(String(a!.path))}: ${CHANGE_TEXT[a!.change as FileChange]} in A, ${CHANGE_TEXT[b!.change as FileChange]} in B`;
    case 'plan.only_a':
      return `- ${STATUS_MARK[a!.status as StepStatus]} ${oneLine(String(a!.step))}`;
    case 'plan.only_b':
      return `+ ${STATUS_MARK[b!.status as StepStatus]} ${oneLine(String(b!.step))}`;
    case 'plan.changed':
      return `~ ${oneLine(String(a!.step))}: ${STATUS_TEXT[a!.status as StepStatus]} in A, ${STATUS_TEXT[b!.status as StepStatus]} in B`;
    case 'plan.order':
      return 'same steps in a different order';
    case 'commands.only_a':
      return `- ${commandText(a as unknown as CleanCommand)}`;
    case 'commands.only_b':
      return `+ ${commandText(b as unknown as CleanCommand)}`;
    case 'commands.changed':
      return `~ ${oneLine(String(a!.command))}: ${outcomeText(a as unknown as CleanCommand)} in A, ${outcomeText(b as unknown as CleanCommand)} in B`;
    case 'questions.only_a':
    case 'commits.only_a':
      return `- ${oneLine(String(d.a))}`;
    case 'questions.only_b':
    case 'commits.only_b':
      return `+ ${oneLine(String(d.b))}`;
    default:
      return `A: ${JSON.stringify(d.a)}  B: ${JSON.stringify(d.b)}`;
  }
}

/** The comparison as text: a heading, each difference with its field, then a summary line. */
export function renderCompareBundles(c: BundleComparison): string {
  const head = `baton compare-bundles: ${c.a || 'A'} vs ${c.b || 'B'}`;
  if (c.same) {
    return [
      head,
      '',
      'No differences: identical content in the session record (export metadata such as exported at, masked count, truncated and checksum is not compared).',
    ].join('\n');
  }
  const width = Math.max(...c.differences.map((d) => d.field.length));
  const out = [head, '', `Differences in the session record (${c.differences.length}; - only in A, + only in B, ~ changed):`];
  for (const d of c.differences) out.push(`  ${d.field.padEnd(width)}  ${describeDifference(d)}`);
  out.push('', `Summary: ${plural(c.differences.length, 'difference')}.`);
  return out.join('\n');
}
