import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseBrief } from './brief.js';
import type { BriefStep } from './brief.js';
import { handoffNote } from './handoff.js';
import { NEXT_STEPS_NOTE, pendingPlanSteps } from './lint.js';
import { LOCAL_SPACE, listLocal, localDir, waiting } from './local.js';
import type { LocalHandoff } from './local.js';
import { capForMasking, maskSecrets } from './mask.js';
import type { HandoffState } from './timeline.js';

/**
 * Every open next step across the handoffs still waiting in this repository: `baton todo`.
 *
 * Reads the same local records `baton resume --list`, `baton ls`, `baton digest`, `baton gc` and
 * `baton lint` read (`.git/baton/handoffs/<id>.json` + `<id>.md`, via `listLocal`) and keeps the
 * handoffs still waiting: not picked up (acknowledged) and not sent to a hub. For each, it
 * collects its next steps from the two places `baton lint` looks for them:
 *
 *  - the session brief's plan: the plan steps not completed (`pendingPlanSteps` in `lint.ts`,
 *    in progress or pending); with `all`, the completed steps are listed too;
 *  - the sender's note: the list under a `Next steps:` line or heading (or `Next:`, `TODO:`,
 *    `To-do:`, `Remaining:`; inline `Next steps: ...` too) — the same lines `NEXT_STEPS_NOTE` in
 *    `lint.ts` recognises. A checkbox (`[x]`, `[X]`, `☑`, `✅`) marks a note step done.
 *
 * Text is one block per handoff (name, id, state, age) with each step as `[ ]` or `[x]`, its text
 * and its source (`plan` or `note`), and a summary line. `--json` is
 * `{ handoffs: [{ id, name, state, ageDays, steps: [{ text, done }] }], total, open }`. With
 * nothing open it prints `No open next steps.` and exits 0. Read-only: nothing is written,
 * imported or picked up. Names, ids and step text are masked (`maskSecrets`, home folders become
 * `~`) and capped, as in the brief and the digest.
 */

export const TODO_DAY_MS = 24 * 60 * 60 * 1000;

/** Caps on the id, name and step text shown by `baton todo`. */
export const TODO_LIMITS = {
  id: 80,
  name: 100,
  step: 300,
} as const;

/** One next step, as `--json` lists it. */
export interface TodoStep {
  text: string;
  done: boolean;
}

/** Where a step came from: the session brief's plan, or the note's next-steps lines. */
export type TodoSource = 'plan' | 'note';

/** A step with its source, for the text output. */
export interface TodoListedStep extends TodoStep {
  source: TodoSource;
}

/** One waiting handoff and its next steps, as `--json` lists it. */
export interface TodoHandoff {
  id: string;
  name: string;
  state: HandoffState;
  /** Whole days since the handoff was created, floored (0 for today or a clock ahead of now). */
  ageDays: number;
  steps: TodoStep[];
}

/** The `--json` report: every listed step (`total`) and how many are not done (`open`). */
export interface TodoReport {
  handoffs: TodoHandoff[];
  total: number;
  open: number;
}

/** A listed handoff with each step's source, for the text output. */
export interface TodoListedHandoff {
  id: string;
  name: string;
  state: HandoffState;
  ageDays: number;
  steps: TodoListedStep[];
}

/** What {@link buildTodo}, {@link runTodo} and {@link renderTodo} carry around. */
export interface TodoResult {
  /** The `--json` shape. */
  report: TodoReport;
  /** The same handoffs, each step with its source, for {@link renderTodo}. */
  handoffs: TodoListedHandoff[];
}

export interface TodoOptions {
  /** Also list completed steps (plan steps completed, note steps ticked). Default false. */
  all?: boolean;
  /** Clock for ages (milliseconds or Date); default now. */
  now?: number | Date;
  /** The space to read; only this repository's local store (`local`) exists here. */
  space?: string;
}

/** One handoff's raw material for {@link buildTodo}: the record and its markdown content. */
export interface TodoInput {
  handoff: LocalHandoff;
  content: string;
}

const T = TODO_LIMITS;
const STATE_TEXT: Record<HandoffState, string> = { waiting: 'waiting', picked_up: 'picked up', sent: 'sent' };

const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;

/** Masked, collapsed and capped text, as in the brief, the digest and lint. */
function clean(text: string, cap: number): string {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\s+/g, ' ').trim());
  if (m.text.length <= cap && !pre.cut) return m.text;
  return `${m.text.slice(0, cap - 1).trimEnd()}…`;
}

/** Waiting, picked up or sent, as `baton timeline` and `baton digest` read a local handoff's state. */
function stateOf(h: LocalHandoff): HandoffState {
  return h.picked_up ? 'picked_up' : h.sent ? 'sent' : 'waiting';
}

/** A line that starts a next-steps block: "Next steps:", "## Next steps", "**TODO:** x", "Remaining:". */
const NEXT_STEPS_LINE =
  /^[ \t]*(?:[-*+][ \t]+|\d+[.)][ \t]+)?(?:#{1,6}[ \t]*)?(?:\*\*)?(?:next[ \t]+steps?|next|to[ \t-]?do|remaining)[ \t]*(?:\*\*)?(?:[ \t]*:[ \t]*(?:\*\*)?[ \t]*(.*)|[ \t]*)$/i;
/** "Next steps: ..." or "TODO: ..." in the middle of a sentence. */
const NEXT_STEPS_INLINE = /(?:^|[^a-z])(?:next[ \t]+steps?|to[ \t-]?do)[ \t]*(?:\*\*)?[ \t]*:(?:\*\*)?[ \t]*(.*)$/i;
/** A list item: "- x", "* x", "+ x", "1. x", "1) x". */
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(.*)$/;
/** A checkbox at the start of an item: "[ ] x", "[x] x", "[~] x", "☐ x", "☑ x". */
const CHECKBOX = /^(?:\[([ xX~-])\][ \t]*|(☐|☑|✅|✓)[ \t]*)(.*)$/u;
const DONE_MARK = /^[xX✓☑✅]$/;
const HEADING = /^#{1,6}[ \t]/;

/** One checkbox-like item: its text and whether it is ticked. */
function checkboxStep(body: string): TodoStep | null {
  const m = CHECKBOX.exec(body.trim());
  if (!m) return null;
  return { text: (m[3] ?? '').trim(), done: DONE_MARK.test(m[1] ?? m[2] ?? '') };
}

/** A list item (or a bare checkbox line) as a step, or null when the line is neither. */
function listItem(raw: string): TodoStep | null {
  const m = LIST_ITEM.exec(raw);
  if (m) {
    const body = m[1]!.trim();
    return checkboxStep(body) ?? { text: body, done: false };
  }
  return checkboxStep(raw);
}

/** The text after a next-steps label on one line (empty when the label stands alone). */
function nextStepsTail(line: string): string | null {
  const head = NEXT_STEPS_LINE.exec(line);
  if (head) return head[1] ?? '';
  const inline = NEXT_STEPS_INLINE.exec(line);
  if (inline) return inline[1] ?? '';
  return null;
}

/** "Next steps: run the linter. Tests: 12 pass." → "run the linter" (the first sentence). */
function inlineStep(rest: string): string {
  const first = rest.trim().split(/(?<=[.!?])\s+(?=[A-Z0-9(])/, 1)[0] ?? '';
  return first.trim().replace(/[.!?]+$/, '').trim();
}

/** The steps listed after a label-only line ("Next steps:" or a heading): list items, or plain lines. */
function blockSteps(lines: string[], start: number): { steps: TodoStep[]; end: number } {
  const steps: TodoStep[] = [];
  let list = false;
  let i = start;
  for (; i < lines.length; i++) {
    const raw = lines[i]!;
    const t = raw.trim();
    if (t === '') {
      // A blank line between list items keeps the list going; anything else ends the block.
      let k = i + 1;
      while (k < lines.length && lines[k]!.trim() === '') k++;
      if (k >= lines.length) {
        i = k;
        break;
      }
      if (listItem(lines[k])) {
        i = k - 1;
        continue;
      }
      i = k - 1;
      break;
    }
    if (HEADING.test(t)) break;
    const item = listItem(raw);
    if (item) {
      steps.push(item);
      list = true;
      continue;
    }
    // Right after the label (no blank line, no list), a single plain line is a step too.
    if (!list && steps.length === 0) {
      steps.push({ text: t, done: false });
      i++;
      break;
    }
    break;
  }
  return { steps, end: i };
}

/**
 * The next steps written in a handoff's note: the items under a `Next steps:` label, heading or
 * inline `Next steps:` sentence — the lines {@link NEXT_STEPS_NOTE} (lint's check) recognises.
 * Pure; ticked items come back with `done: true`. Text is not masked here.
 */
export function noteNextSteps(note: string): TodoStep[] {
  if (!note) return [];
  const lines = note.replace(/\r\n?/g, '\n').split('\n');
  const steps: TodoStep[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    // A heading, label or inline mention lint counts — nothing else starts a next-steps block.
    if (!NEXT_STEPS_NOTE.test(line)) continue;
    const tail = nextStepsTail(line);
    if (tail === null) continue;
    if (tail.trim() !== '') {
      const text = inlineStep(tail);
      if (text) steps.push({ text, done: false });
      continue;
    }
    const block = blockSteps(lines, i + 1);
    steps.push(...block.steps);
    i = block.end - 1;
  }
  return steps;
}

/** The brief's plan steps: the pending ones, or every one with `all`. */
function planSteps(brief: ReturnType<typeof parseBrief>, all: boolean): { step: string; done: boolean }[] {
  if (!brief) return [];
  const steps: BriefStep[] = all ? brief.plan : pendingPlanSteps(brief);
  return steps.map((s) => ({ step: s.step, done: s.status === 'completed' }));
}

const newestFirst = (a: TodoInput, b: TodoInput): number =>
  b.handoff.created_at.localeCompare(a.handoff.created_at) || b.handoff.id.localeCompare(a.handoff.id);

/**
 * Build the todo list from local handoffs and their markdown. Pure: no I/O. Waiting handoffs only
 * (not picked up, not sent), newest first; a handoff with no listed step is left out.
 */
export function buildTodo(inputs: TodoInput[], opts: TodoOptions = {}): TodoResult {
  const all = Boolean(opts.all);
  const now = opts.now instanceof Date ? opts.now.getTime() : (opts.now ?? Date.now());
  const handoffs: TodoListedHandoff[] = [];
  let total = 0;
  let open = 0;

  for (const { handoff: h, content } of [...inputs].sort(newestFirst)) {
    if (!waiting(h)) continue;
    const brief = parseBrief(content);
    const note = handoffNote(content);
    const steps: TodoListedStep[] = [];
    for (const s of planSteps(brief, all)) {
      const text = clean(s.step, T.step);
      if (text) steps.push({ text, done: s.done, source: 'plan' });
    }
    const seen = new Set(steps.map((s) => s.text.toLowerCase()));
    for (const s of noteNextSteps(note)) {
      if (!all && s.done) continue;
      const text = clean(s.text, T.step);
      if (!text || seen.has(text.toLowerCase())) continue;
      seen.add(text.toLowerCase());
      steps.push({ text, done: s.done, source: 'note' });
    }
    if (steps.length === 0) continue;
    const created = Date.parse(h.created_at);
    const ageDays = Number.isFinite(created) ? Math.max(0, Math.floor((now - created) / TODO_DAY_MS)) : 0;
    handoffs.push({ id: clean(h.id, T.id), name: clean(h.name, T.name), state: stateOf(h), ageDays, steps });
    total += steps.length;
    open += steps.filter((s) => !s.done).length;
  }

  const report: TodoReport = {
    handoffs: handoffs.map(({ id, name, state, ageDays, steps }) => ({
      id,
      name,
      state,
      ageDays,
      steps: steps.map(({ text, done }) => ({ text, done })),
    })),
    total,
    open,
  };
  return { report, handoffs };
}

function checkSpace(space: string | undefined): void {
  if (space === undefined) return;
  if (space.trim() !== LOCAL_SPACE) {
    throw new Error(
      `Unknown space "${space}": baton todo only reads this repository's local store (space "${LOCAL_SPACE}"); it never touches a hub, another space or another machine.`,
    );
  }
}

/** The local handoffs of this repository; a folder outside a git checkout has none (as `baton gc` treats it). */
async function localHandoffs(repoDir: string): Promise<LocalHandoff[]> {
  try {
    if (!(await stat(repoDir)).isDirectory()) return [];
  } catch {
    return [];
  }
  try {
    return await listLocal(repoDir);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/not inside a git checkout|No such file or directory|ENOENT/.test(msg)) return [];
    throw err;
  }
}

/**
 * Read the waiting local handoffs and their notes from `.git/baton/handoffs` and build the todo
 * list. Read-only: never writes, imports, publishes or acknowledges anything.
 */
export async function runTodo(repoDir: string, opts: TodoOptions = {}): Promise<TodoResult> {
  checkSpace(opts.space);
  const pending = (await localHandoffs(repoDir)).filter(waiting);
  const inputs: TodoInput[] = [];
  if (pending.length > 0) {
    const dir = await localDir(repoDir);
    for (const handoff of pending) {
      const content = await readFile(path.join(dir, `${handoff.id}.md`), 'utf8').catch(() => '');
      inputs.push({ handoff, content });
    }
  }
  return buildTodo(inputs, opts);
}

function ageText(ageDays: number): string {
  return ageDays === 0 ? 'today' : `${plural(ageDays, 'day')} old`;
}

/**
 * The text output of `baton todo`: one block per handoff (name, id, state, age), each step as
 * `[ ]` or `[x]` with its source, then the summary line.
 */
export function renderTodo(result: TodoResult): string {
  const { report, handoffs } = result;
  if (handoffs.length === 0 || report.total === 0) return 'No open next steps.';
  const blocks = handoffs.map((h) => {
    const lines = [`${h.name} (id ${h.id}) — ${STATE_TEXT[h.state]} — ${ageText(h.ageDays)}`];
    for (const s of h.steps) lines.push(`  ${s.done ? '[x]' : '[ ]'} ${s.text}  (${s.source})`);
    return lines.join('\n');
  });
  const done = report.total - report.open;
  const extra = done > 0 ? ` (${done} done)` : '';
  const summary = `Summary: ${report.open} open ${report.open === 1 ? 'step' : 'steps'} across ${plural(handoffs.length, 'handoff')}${extra}.`;
  return [...blocks, summary].join('\n\n');
}
