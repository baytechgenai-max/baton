import path from 'node:path';
import { BRIEF_LIMITS, sessionSpan } from './brief.js';
import { capForMasking, maskSecrets } from './mask.js';
import { AGENT_LABEL, folderAliases, within } from './session.js';
import type { FileChange, SessionAgent, SessionRecord, StepStatus } from './session.js';

/**
 * Comparing two agent sessions: what one did that the other did not.
 *
 * `baton diff <sessionA> <sessionB>` resolves both the way `baton handoff --from-session` does
 * (newest, an agent's newest, an id or id prefix, or a transcript's path, across every agent Baton
 * reads), then reports the prompts, the files the edit tools changed (path and how), the shell
 * commands run, and the plan or todo list, split into only in A, only in B, shared, and (for files
 * and plan steps) the same name with a different status. Nothing leaves this machine: both sides
 * are already here.
 *
 * Same privacy as the brief: only the fields the brief exposes (prompts, plan, files, commands),
 * never reasoning, tool output or file contents; all text is masked (`maskSecrets`) and capped
 * before it is compared or printed, and the counts of what was masked or cut are reported.
 */

export interface DiffSide {
  agent: SessionAgent;
  /** The agent as people read it ("Claude Code"). */
  label: string;
  /** The session id (`rec.id`), capped. */
  session: string;
  started?: string;
  ended?: string;
  /** Unique prompts, files named inside the repository, unique commands, plan steps. */
  prompts: number;
  files: number;
  commands: number;
  plan: number;
  /** Files the session changed outside the repository: counted, not named. */
  files_outside: number;
}

export interface DiffFile {
  path: string;
  change: FileChange;
}

export interface DiffChangedFile {
  path: string;
  a: FileChange;
  b: FileChange;
}

export interface DiffStep {
  step: string;
  status: StepStatus;
}

export interface DiffChangedStep {
  step: string;
  a: StepStatus;
  b: StepStatus;
}

export interface SessionDiff {
  a: DiffSide;
  b: DiffSide;
  same: boolean;
  /** One line: what differs, in numbers. "no differences" when nothing does. */
  summary: string;
  prompts: { only_a: string[]; only_b: string[]; shared: string[]; a: number; b: number };
  files: { only_a: DiffFile[]; only_b: DiffFile[]; changed: DiffChangedFile[]; shared: DiffFile[]; a: number; b: number };
  commands: { only_a: string[]; only_b: string[]; shared: string[]; a: number; b: number };
  plan: { only_a: DiffStep[]; only_b: DiffStep[]; changed: DiffChangedStep[]; shared: DiffStep[]; a: number; b: number };
  /** Secrets masked in the text above. */
  masked: number;
  /** Something was cut to fit the caps. */
  truncated: boolean;
}

/** Caps on what a diff carries: the brief's own per-item caps, and a bound on each list. */
export const DIFF_LIMITS = {
  prompts: 40,
  files: 60,
  commands: 60,
  steps: 40,
  prompt: BRIEF_LIMITS.prompt,
  step: BRIEF_LIMITS.step,
  command: BRIEF_LIMITS.command,
  id: BRIEF_LIMITS.id,
} as const;
const D = DIFF_LIMITS;

export interface DiffOptions {
  /** Repository root (or the names it goes by) for A: its file paths are written relative to it. */
  aRoot: string | string[];
  /** Repository root (or the names it goes by) for B. */
  bRoot: string | string[];
}

/** How a file changed, as the brief says it. */
const CHANGE_TEXT: Record<FileChange, string> = { edited: 'edited', created: 'created', deleted: 'deleted', command: 'changed by a command' };
const STATUS_TEXT: Record<StepStatus, string> = { completed: 'completed', in_progress: 'in progress', pending: 'pending' };
const STATUS_MARK: Record<StepStatus, string> = { completed: '[x]', in_progress: '[~]', pending: '[ ]' };

/** One line for a list item: no line breaks. */
const oneLine = (text: string): string => text.replace(/\s*\n+\s*/g, ' ').trim();

function emptySide(rec: SessionRecord): DiffSide {
  return { agent: rec.agent, label: AGENT_LABEL[rec.agent], session: rec.id.slice(0, D.id), prompts: 0, files: 0, commands: 0, plan: 0, files_outside: 0 };
}

/** Build a diff from two parsed sessions: masked and capped text, repository-relative file paths. */
export function buildDiff(a: SessionRecord, b: SessionRecord, opts: DiffOptions): SessionDiff {
  let masked = 0;
  let truncated = false;
  const clean = (text: string, cap: number): string => {
    const pre = capForMasking(text, cap * 32);
    const m = maskSecrets(pre.text.replace(/\r\n?/g, '\n').trim());
    masked += m.count;
    if (m.text.length <= cap && !pre.cut) return m.text;
    truncated = true;
    return `${m.text.slice(0, cap - 1).trimEnd()}…`;
  };
  const capList = <T,>(xs: T[], limit: number): T[] => {
    if (xs.length > limit) truncated = true;
    return xs.slice(0, limit);
  };
  const unique = (xs: string[]): string[] => [...new Set(xs)];

  /** Prompts in order, masked, capped, each once. */
  const promptsOf = (rec: SessionRecord): string[] =>
    capList(unique(rec.prompts.map((p) => clean(p, D.prompt)).filter(Boolean)), D.prompts);

  /** Files relative to the session's repository, masked; files outside it are counted only. */
  const filesOf = (rec: SessionRecord, root: string | string[]): { files: Map<string, FileChange>; outside: number } => {
    const roots = folderAliases(root);
    const files = new Map<string, FileChange>();
    let outside = 0;
    for (const [file, change] of rec.files) {
      const abs = path.resolve(roots[0]!, file);
      const at = roots.find((r) => within(abs, r));
      const rel = at === undefined ? '' : path.relative(at, abs);
      if (at === undefined || rel === '') {
        outside++;
        continue;
      }
      const key = clean(rel.split(path.sep).join('/'), D.step);
      if (!key) continue;
      if (!files.has(key)) files.set(key, change);
    }
    if (files.size > D.files) truncated = true;
    return { files, outside };
  };

  /** Shell commands, in order, masked and capped, each once. */
  const commandsOf = (rec: SessionRecord): string[] => capList(unique(rec.commands.map((c) => clean(c.command, D.command)).filter(Boolean)), D.commands);

  /** Plan steps by their text, in order, masked and capped. */
  const planOf = (rec: SessionRecord): Map<string, StepStatus> => {
    const steps = new Map<string, StepStatus>();
    for (const s of rec.plan) {
      const step = clean(s.step, D.step);
      if (step && !steps.has(step)) steps.set(step, s.status);
    }
    if (steps.size > D.steps) truncated = true;
    return new Map([...steps].slice(0, D.steps));
  };

  const ap = promptsOf(a);
  const bp = promptsOf(b);
  const af = filesOf(a, opts.aRoot);
  const bf = filesOf(b, opts.bRoot);
  const ac = commandsOf(a);
  const bc = commandsOf(b);
  const apl = planOf(a);
  const bpl = planOf(b);

  const inOnly = <T,>(first: T[], second: Set<unknown>): T[] => first.filter((x) => !second.has(x));
  const shared = <T,>(first: T[], second: Set<unknown>): T[] => first.filter((x) => second.has(x));

  const apSet = new Set(ap);
  const bpSet = new Set(bp);
  const acSet = new Set(ac);
  const bcSet = new Set(bc);

  const onlyAFiles: DiffFile[] = [];
  const onlyBFiles: DiffFile[] = [];
  const sharedFiles: DiffFile[] = [];
  const changedFiles: DiffChangedFile[] = [];
  for (const [p, change] of af.files) {
    const other = bf.files.get(p);
    if (other === undefined) onlyAFiles.push({ path: p, change });
    else if (other !== change) changedFiles.push({ path: p, a: change, b: other });
    else sharedFiles.push({ path: p, change });
  }
  for (const [p, change] of bf.files) if (!af.files.has(p)) onlyBFiles.push({ path: p, change });

  const onlyASteps: DiffStep[] = [];
  const onlyBSteps: DiffStep[] = [];
  const sharedSteps: DiffStep[] = [];
  const changedSteps: DiffChangedStep[] = [];
  for (const [step, status] of apl) {
    const other = bpl.get(step);
    if (other === undefined) onlyASteps.push({ step, status });
    else if (other !== status) changedSteps.push({ step, a: status, b: other });
    else sharedSteps.push({ step, status });
  }
  for (const [step, status] of bpl) if (!apl.has(step)) onlyBSteps.push({ step, status });

  const side = (rec: SessionRecord, prompts: number, files: number, commands: number, plan: number, outside: number): DiffSide => ({
    ...emptySide(rec),
    prompts,
    files,
    commands,
    plan,
    files_outside: outside,
    ...(rec.start !== undefined ? { started: new Date(rec.start).toISOString() } : {}),
    ...(rec.end !== undefined ? { ended: new Date(rec.end).toISOString() } : {}),
  });

  const aSide = side(a, ap.length, af.files.size, ac.length, apl.size, af.outside);
  const bSide = side(b, bp.length, bf.files.size, bc.length, bpl.size, bf.outside);

  const diff: SessionDiff = {
    a: aSide,
    b: bSide,
    same: false,
    summary: '',
    prompts: { only_a: inOnly(ap, bpSet), only_b: inOnly(bp, apSet), shared: shared(ap, bpSet), a: ap.length, b: bp.length },
    files: {
      only_a: capList(onlyAFiles, D.files),
      only_b: capList(onlyBFiles, D.files),
      changed: capList(changedFiles, D.files),
      shared: capList(sharedFiles, D.files),
      a: af.files.size,
      b: bf.files.size,
    },
    commands: { only_a: inOnly(ac, bcSet), only_b: inOnly(bc, acSet), shared: shared(ac, bcSet), a: ac.length, b: bc.length },
    plan: {
      only_a: capList(onlyASteps, D.steps),
      only_b: capList(onlyBSteps, D.steps),
      changed: capList(changedSteps, D.steps),
      shared: capList(sharedSteps, D.steps),
      a: apl.size,
      b: bpl.size,
    },
    masked,
    truncated,
  };
  diff.same = !diff.prompts.only_a.length && !diff.prompts.only_b.length
    && !diff.files.only_a.length && !diff.files.only_b.length && !diff.files.changed.length
    && !diff.commands.only_a.length && !diff.commands.only_b.length
    && !diff.plan.only_a.length && !diff.plan.only_b.length && !diff.plan.changed.length;
  diff.summary = summaryOf(diff);
  return diff;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The one-line summary: how much is shared and how much is on one side. */
function summaryOf(d: SessionDiff): string {
  if (d.same) return 'no differences';
  const parts = [
    `prompts ${plural(d.prompts.shared.length, 'shared')}, ${d.prompts.only_a.length} only in A, ${d.prompts.only_b.length} only in B`,
    `files ${plural(d.files.shared.length, 'shared')}, ${d.files.only_a.length} only in A, ${d.files.only_b.length} only in B, ${d.files.changed.length} with a different status`,
    `commands ${plural(d.commands.shared.length, 'shared')}, ${d.commands.only_a.length} only in A, ${d.commands.only_b.length} only in B`,
    `plan ${plural(d.plan.shared.length, 'shared')}, ${d.plan.only_a.length} only in A, ${d.plan.only_b.length} only in B, ${d.plan.changed.length} with a different status`,
  ];
  return parts.join('; ');
}

/** What both sessions did the same way, for a session that appears on both sides. */
function sideLine(s: DiffSide): string {
  const span = sessionSpan(s);
  const outside = s.files_outside ? `, ${s.files_outside} outside the repository` : '';
  return `${plural(s.prompts, 'prompt')}, ${plural(s.files, 'file')}${outside}, ${plural(s.commands, 'command')}, ${plural(s.plan, 'plan step')}${span ? `; ${span}` : ''}`;
}

/** The diff as text: a heading per side, one section for each kind, then the summary line. */
export function renderDiff(d: SessionDiff): string {
  const head = [
    `baton diff: ${d.a.label} ${d.a.session.slice(0, 8) || 'unknown'} vs ${d.b.label} ${d.b.session.slice(0, 8) || 'unknown'}`,
    `  A: ${sideLine(d.a)}`,
    `  B: ${sideLine(d.b)}`,
  ];
  const note: string[] = [];
  if (d.masked > 0) note.push(`Secrets masked: ${d.masked}.`);
  if (d.truncated) note.push('Shortened to fit.');
  if (note.length) head.push(`  ${note.join(' ')}`);
  if (d.same) return [...head, '', 'No differences.', '', `Summary: ${d.summary}`].join('\n');

  const out = [...head, ''];
  out.push(`Prompts (${d.prompts.a} in A, ${d.prompts.b} in B; ${d.prompts.shared.length} shared)`);
  if (d.prompts.only_a.length) out.push('  Only in A:', ...d.prompts.only_a.map((p) => `    - ${oneLine(p)}`));
  if (d.prompts.only_b.length) out.push('  Only in B:', ...d.prompts.only_b.map((p) => `    - ${oneLine(p)}`));
  if (d.prompts.shared.length) out.push('  Shared:', ...d.prompts.shared.map((p) => `    - ${oneLine(p)}`));
  out.push('');

  out.push(`Files (${d.files.a} in A, ${d.files.b} in B; ${d.files.shared.length} shared)`);
  if (d.files.only_a.length) out.push('  Only in A:', ...d.files.only_a.map((f) => `    - ${f.path} (${CHANGE_TEXT[f.change]})`));
  if (d.files.only_b.length) out.push('  Only in B:', ...d.files.only_b.map((f) => `    - ${f.path} (${CHANGE_TEXT[f.change]})`));
  if (d.files.changed.length) out.push('  Status changed:', ...d.files.changed.map((f) => `    - ${f.path}: ${CHANGE_TEXT[f.a]} in A, ${CHANGE_TEXT[f.b]} in B`));
  if (d.files.shared.length) out.push('  Shared:', ...d.files.shared.map((f) => `    - ${f.path} (${CHANGE_TEXT[f.change]})`));
  out.push('');

  out.push(`Commands (${d.commands.a} in A, ${d.commands.b} in B; ${d.commands.shared.length} shared)`);
  if (d.commands.only_a.length) out.push('  Only in A:', ...d.commands.only_a.map((c) => `    - ${oneLine(c)}`));
  if (d.commands.only_b.length) out.push('  Only in B:', ...d.commands.only_b.map((c) => `    - ${oneLine(c)}`));
  if (d.commands.shared.length) out.push('  Shared:', ...d.commands.shared.map((c) => `    - ${oneLine(c)}`));
  out.push('');

  out.push(`Plan (${d.plan.a} steps in A, ${d.plan.b} in B; ${d.plan.shared.length} shared)`);
  if (d.plan.only_a.length) out.push('  Only in A:', ...d.plan.only_a.map((s) => `    - ${STATUS_MARK[s.status]} ${oneLine(s.step)}`));
  if (d.plan.only_b.length) out.push('  Only in B:', ...d.plan.only_b.map((s) => `    - ${STATUS_MARK[s.status]} ${oneLine(s.step)}`));
  if (d.plan.changed.length) out.push('  Status changed:', ...d.plan.changed.map((s) => `    - ${oneLine(s.step)}: ${STATUS_TEXT[s.a]} in A, ${STATUS_TEXT[s.b]} in B`));
  if (d.plan.shared.length) out.push('  Shared:', ...d.plan.shared.map((s) => `    - ${STATUS_MARK[s.status]} ${oneLine(s.step)}`));
  out.push('');

  out.push(`Summary: ${d.summary}`);
  return out.join('\n');
}
