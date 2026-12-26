import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseBrief } from './brief.js';
import type { BriefStep, SessionBrief } from './brief.js';
import { recordProblem } from './doctor.js';
import { handoffNote, parseHandoff } from './handoff.js';
import type { CodeState } from './handoff.js';
import { LOCAL_HANDOFF_ID, LOCAL_SPACE, localDir } from './local.js';
import { capForMasking, maskSecrets } from './mask.js';

/**
 * Is this handoff good enough for another agent to pick up? `baton lint`.
 *
 * `baton verify` checks a bundle's format and checksum; lint checks a handoff's *content*: what a
 * receiving agent needs to start. A handoff is the pair `baton handoff` keeps in
 * `.git/baton/handoffs/`: the record `<id>.json` (`LocalHandoff`) and the markdown `<id>.md`
 * written by `renderHandoff` (the note, an optional session brief, the code state, the patches).
 * The parsing and validation are the same helpers the other commands use: `recordProblem` for the
 * record's required fields (as `baton doctor` checks them), `parseHandoff` for the code state,
 * `parseBrief` for the session brief and `handoffNote` for the sender's note.
 *
 * The checks, in order:
 *  - record: the record file is there, is valid JSON and has every required field (error);
 *  - content: the markdown file is there (error);
 *  - summary: a note, goal or latest request that is not empty (error — nothing tells the receiver
 *    what this is about);
 *  - next steps: at least one plan step not completed, or a next-steps line in the note (warning);
 *  - files or code state: the code state (branch, commit, tree) or the files touched (info);
 *  - test state: a mention of tests in the note, plan, questions, commands or commits (warning);
 *  - prompts or context: a session brief with something in it — prompts, plan, files, commands or
 *    questions (info).
 *
 * `ok` for a handoff means no error findings; warnings and info are reported but do not fail it.
 * Text is one block per handoff with its file, id, ok or the finding count, then each finding with
 * a hint; `--json` is `{ ok, handoffs: [{ id, file, ok, findings: [{ severity, code, message,
 * hint }] }] }`. Read-only: nothing is written, imported or picked up. The id and file shown are
 * masked (`maskSecrets`, home folders become `~`) and capped; handoff text (note, prompts, paths)
 * is never printed.
 */

export type LintSeverity = 'error' | 'warning' | 'info';

/** One thing missing from a handoff, as `--json` lists it. */
export interface LintFinding {
  severity: LintSeverity;
  /** Stable short name of the check (`missing-summary`, `missing-next-steps`, ...). */
  code: string;
  /** What is wrong, one line. */
  message: string;
  /** What to add to the handoff to fix it. */
  hint: string;
}

/** One handoff linted: its id, file, whether it is ok (no error findings) and its findings. */
export interface LintHandoff {
  id: string;
  /** The handoff's markdown content file (`.md`), relative to the folder when inside it. */
  file: string;
  /** No error findings (warnings and info do not fail a handoff). */
  ok: boolean;
  findings: LintFinding[];
}

export interface LintReport {
  /** True when every handoff is ok (no errors anywhere). */
  ok: boolean;
  handoffs: LintHandoff[];
}

export interface LintOptions {
  /**
   * Handoff files to lint: the `.md` content or the `.json` record of a handoff (the other half
   * is read from beside it). Relative paths resolve against the repository folder. Omit to lint
   * every local handoff in the repository's store (`.git/baton/handoffs`).
   */
  files?: string[];
  /** The space to lint; only this repository's local store (`local`) exists here. */
  space?: string;
}

/** Caps on the id and file shown in a lint report. */
export const LINT_LIMITS = {
  id: 80,
  file: 240,
} as const;

/** What went wrong reading a handoff record file. */
export type LintRecordError = 'missing' | 'invalid-json' | 'unreadable';

/** One handoff's raw material, for {@link lintHandoff}: what the store or a file argument gave. */
export interface LintSource {
  /** The handoff id (as it will be shown). */
  id: string;
  /** The handoff content file (as it will be shown). */
  file: string;
  /** The handoff markdown, or null when the content file is missing. */
  content: string | null;
  /** The record as parsed JSON (null when missing or unreadable). */
  record: unknown;
  /** Set when the record file is missing or could not be read. */
  recordError?: LintRecordError;
}

const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** One line of file- or record-derived text: whitespace collapsed, masked and capped. */
function clean(text: string, cap: number): string {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\s+/g, ' ').trim());
  if (m.text.length <= cap && !pre.cut) return m.text;
  return `${m.text.slice(0, cap - 1).trimEnd()}…`;
}

/** A "Next steps:" line or heading in the sender's note, or "Next steps:" anywhere in it. */
export const NEXT_STEPS_NOTE = /(?:^|\n)[ \t]*(?:#{1,6}[ \t]*)?(?:\*\*)?(?:next[ \t]+steps?|next|to[ \t-]?do|remaining)[ \t]*(?:\*\*)?[ \t]*(?::|\n|$)|(?:^|[^a-z])(?:next[ \t]+steps?|to[ \t-]?do)[ \t]*(?:\*\*)?[ \t]*:/i;

/** A mention of tests in text the handoff carries. */
const TEST_MENTION = /\b(?:test(?:s|ing|ed)?|jest|vitest|mocha|pytest|unittest|rspec|phpunit|test[ _-]suite|test[ _-]results?)\b/i;

/** Plan steps not marked completed (in progress or pending), as the report's next steps. */
export function pendingPlanSteps(brief: SessionBrief | null): BriefStep[] {
  return (brief?.plan ?? []).filter((s) => s.status !== 'completed');
}

/** Plan steps not marked completed (in progress or pending), as the report's next steps. */
export function pendingSteps(brief: SessionBrief | null): number {
  return pendingPlanSteps(brief).length;
}

/** The code state is recorded when the marker parses and names the branch, commit and tree. */
function hasCodeState(state: CodeState | undefined): boolean {
  if (!state) return false;
  return (
    typeof state.branch === 'string' &&
    state.branch.trim() !== '' &&
    typeof state.head === 'string' &&
    /^[0-9a-f]{7,64}$/.test(state.head) &&
    typeof state.tree === 'string' &&
    /^[0-9a-f]{7,64}$/.test(state.tree)
  );
}

function filesTouched(brief: SessionBrief | null, state: CodeState | undefined): boolean {
  return (
    (brief?.files.length ?? 0) + (brief?.files_outside ?? 0) + (brief?.files_untraced?.length ?? 0) + (state?.files.length ?? 0) > 0
  );
}

/** Text a handoff carries that may state what the tests did (the note, brief, plan, commands, questions, commits). */
function testText(note: string, brief: SessionBrief | null): string {
  return [
    note,
    brief?.goal ?? '',
    brief?.latest ?? '',
    ...(brief?.plan ?? []).map((s) => s.step),
    ...(brief?.questions ?? []),
    ...(brief?.failed ?? []).map((c) => c.command),
    ...(brief?.unrecorded ?? []),
    ...(brief?.commits ?? []),
  ].join('\n');
}

/** A session brief with anything in it: prompts, goal, latest request, plan, files, commands, questions or commits. */
function hasContext(brief: SessionBrief | null): boolean {
  if (!brief) return false;
  return (
    brief.prompts > 0 ||
    Boolean(brief.goal) ||
    Boolean(brief.latest) ||
    brief.questions.length > 0 ||
    brief.plan.length > 0 ||
    brief.files.length > 0 ||
    brief.files_outside > 0 ||
    brief.failed.length > 0 ||
    (brief.unrecorded?.length ?? 0) > 0 ||
    (brief.commits?.length ?? 0) > 0
  );
}

const FINDING = {
  missingRecord: (): LintFinding => ({
    severity: 'error',
    code: 'missing-record',
    message: 'No handoff record (.json) was found beside the content.',
    hint: 'Keep the record <id>.json and the content <id>.md together in .git/baton/handoffs (baton handoff writes both), or pass the record file.',
  }),
  invalidRecord: (problem: string): LintFinding => ({
    severity: 'error',
    code: 'invalid-record',
    message: `The handoff record is invalid: ${problem}.`,
    hint: 'Fix the record field or write a new handoff with `baton handoff`; `baton doctor` lists damaged .git/baton handoff files.',
  }),
  missingContent: (): LintFinding => ({
    severity: 'error',
    code: 'missing-content',
    message: 'No handoff content (.md) was found beside the record.',
    hint: 'Pass the handoff\'s .md content file, or keep the record and content together (baton handoff writes both).',
  }),
  missingSummary: (): LintFinding => ({
    severity: 'error',
    code: 'missing-summary',
    message: 'The handoff has no summary or goal.',
    hint: 'Write what was done and where it stopped in the handoff note (baton handoff -m "..." or [note-file]), or include the session\'s goal with --prompts.',
  }),
  missingNextSteps: (): LintFinding => ({
    severity: 'warning',
    code: 'missing-next-steps',
    message: 'No next steps were recorded.',
    hint: 'Leave at least one plan step pending or in progress, or list them in the note under "Next steps:".',
  }),
  missingFiles: (): LintFinding => ({
    severity: 'info',
    code: 'missing-files',
    message: 'No files touched or code state (branch, commit, dirty state) were recorded.',
    hint: 'Hand off from the repository with `baton handoff` so the code state is recorded, or include the session\'s files changed (the brief lists them).',
  }),
  missingTestState: (): LintFinding => ({
    severity: 'warning',
    code: 'missing-test-state',
    message: 'No test state or note about tests was recorded.',
    hint: 'Say whether tests ran and passed in the note (e.g. "Tests: npm test — 42 pass, 0 fail"), or a plan step, a failed command or a commit can mention them.',
  }),
  missingContext: (): LintFinding => ({
    severity: 'info',
    code: 'missing-context',
    message: 'No prompts or session context were recorded.',
    hint: 'Hand off with --from-session so the brief carries the session (plan, files, prompts; add --prompts for the goal and latest request), or add context to the note.',
  }),
} as const;

/** The checks for one handoff: its record, its content and the pieces a receiver needs. Pure. */
export function lintHandoff(src: LintSource): LintHandoff {
  const findings: LintFinding[] = [];

  // 1. The record: present, JSON, every required field (the same check `baton doctor` makes).
  if (src.recordError === 'missing') findings.push(FINDING.missingRecord());
  else if (src.recordError === 'invalid-json') findings.push(FINDING.invalidRecord('the file is not valid JSON'));
  else if (src.recordError === 'unreadable') findings.push(FINDING.invalidRecord('the file could not be read'));
  else {
    const problem = recordProblem(src.record, src.id);
    if (problem) findings.push(FINDING.invalidRecord(problem));
  }

  // 2. The content and what a receiving agent needs from it.
  if (src.content === null) {
    findings.push(FINDING.missingContent());
  } else {
    const md = src.content;
    const note = handoffNote(md);
    const captured = parseHandoff(md);
    const brief = parseBrief(md);

    const hasSummary = note.trim() !== '' || Boolean(brief?.goal?.trim()) || Boolean(brief?.latest?.trim());
    if (!hasSummary) findings.push(FINDING.missingSummary());

    const hasNextSteps = pendingSteps(brief) > 0 || NEXT_STEPS_NOTE.test(note);
    if (!hasNextSteps) findings.push(FINDING.missingNextSteps());

    if (!hasCodeState(captured?.state) && !filesTouched(brief, captured?.state)) findings.push(FINDING.missingFiles());

    if (!TEST_MENTION.test(testText(note, brief))) findings.push(FINDING.missingTestState());

    if (!hasContext(brief)) findings.push(FINDING.missingContext());
  }

  return {
    id: clean(src.id, LINT_LIMITS.id),
    file: clean(src.file, LINT_LIMITS.file),
    ok: !findings.some((f) => f.severity === 'error'),
    findings,
  };
}

interface ReadRecord {
  value: unknown;
  error?: LintRecordError;
}

async function readRecordFile(file: string): Promise<ReadRecord> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    return { value: null, error: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { value: null, error: 'invalid-json' };
  }
}

/** The path shown in a report: relative to the folder with `/` separators when inside it, else as is. */
function shownPath(base: string, file: string): string {
  const rel = path.relative(base, file).split(path.sep).join('/');
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : file;
}

function checkSpace(space: string | undefined): void {
  if (space === undefined) return;
  if (space.trim() !== LOCAL_SPACE) {
    throw new Error(
      `Unknown space "${space}": baton lint only reads this repository's local store (space "${LOCAL_SPACE}"); it never touches a hub, another space or another machine.`,
    );
  }
}

/** Read one handoff (its content and record) and lint it. `id` is fixed for store handoffs; else derived. */
async function inspectHandoff(opts: { contentPath: string; recordPath: string; shownFile: string; id?: string }): Promise<LintHandoff> {
  const rec = await readRecordFile(opts.recordPath);
  const stem = path.basename(opts.recordPath).replace(/\.json$/i, '');
  const id =
    opts.id ??
    (LOCAL_HANDOFF_ID.test(stem) ? stem : isRecord(rec.value) && typeof rec.value.id === 'string' && rec.value.id !== '' ? rec.value.id : stem);
  let content: string | null;
  try {
    content = await readFile(opts.contentPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') content = null;
    else throw new Error(`Could not read handoff file ${opts.shownFile}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return lintHandoff({ id, file: opts.shownFile, content, record: rec.value, ...(rec.error ? { recordError: rec.error } : {}) });
}

/**
 * The local store's handoff folder and the ids it holds (`<id>.json` and/or `<id>.md`), or null
 * when the folder is not inside a git checkout (there is no local store then). A missing git
 * install is still an error.
 */
async function storeHandoffs(repoDir: string): Promise<{ dir: string; ids: string[] } | null> {
  try {
    const info = await stat(repoDir);
    if (!info.isDirectory()) return null;
  } catch {
    return null;
  }
  let dir: string;
  try {
    dir = await localDir(repoDir);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/not inside a git checkout|No such file or directory|ENOENT/.test(msg)) return null;
    throw err;
  }
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { dir, ids: [] };
  }
  const ids = new Set<string>();
  for (const name of names) {
    const m = /^(.+)\.(json|md)$/.exec(name);
    if (m && LOCAL_HANDOFF_ID.test(m[1]!)) ids.add(m[1]!);
  }
  return { dir, ids: [...ids] };
}

/**
 * Lint handoff files, or every local handoff in this repository's store (`.git/baton/handoffs`)
 * when no file is named. Read-only: nothing is written, imported or picked up.
 */
export async function runLint(repoDir: string, opts: LintOptions = {}): Promise<LintReport> {
  checkSpace(opts.space);
  const base = path.resolve(repoDir);
  const files = (opts.files ?? []).map((f) => f.trim()).filter(Boolean);
  const handoffs: LintHandoff[] = [];

  if (files.length > 0) {
    for (const raw of files) {
      const resolved = path.resolve(base, raw);
      const info = await stat(resolved).catch(() => undefined);
      if (!info?.isFile()) throw new Error(`Handoff file not found: ${raw}`);
      if (resolved.toLowerCase().endsWith('.baton.json')) {
        throw new Error(`${raw} is a handoff bundle, not a handoff: check it with \`baton verify ${raw}\`; \`baton lint\` checks a handoff's content.`);
      }
      const lower = resolved.toLowerCase();
      const stem = lower.endsWith('.md') ? resolved.slice(0, -3) : lower.endsWith('.json') ? resolved.slice(0, -5) : resolved;
      const contentPath = `${stem}.md`;
      const recordPath = `${stem}.json`;
      handoffs.push(await inspectHandoff({ contentPath, recordPath, shownFile: shownPath(base, contentPath) }));
    }
  } else {
    const store = await storeHandoffs(base);
    if (store) {
      const entries: { id: string; recordPath: string; contentPath: string; created: string }[] = [];
      for (const id of store.ids) {
        const recordPath = path.join(store.dir, `${id}.json`);
        const contentPath = path.join(store.dir, `${id}.md`);
        const rec = await readRecordFile(recordPath);
        const created =
          isRecord(rec.value) && typeof rec.value.created_at === 'string' && Number.isFinite(Date.parse(rec.value.created_at))
            ? rec.value.created_at
            : '';
        entries.push({ id, recordPath, contentPath, created });
      }
      // Newest first, as `baton resume --list` lists them (ties by id).
      entries.sort((a, b) => b.created.localeCompare(a.created) || b.id.localeCompare(a.id));
      for (const e of entries) {
        handoffs.push(await inspectHandoff({ contentPath: e.contentPath, recordPath: e.recordPath, shownFile: shownPath(base, e.contentPath), id: e.id }));
      }
    }
  }

  return { ok: handoffs.every((h) => h.ok), handoffs };
}

function countFindings(findings: LintFinding[]): { error: number; warning: number; info: number } {
  const out = { error: 0, warning: 0, info: 0 };
  for (const f of findings) out[f.severity]++;
  return out;
}

function countsText(c: { error: number; warning: number; info: number }): string {
  return [c.error ? plural(c.error, 'error') : '', c.warning ? plural(c.warning, 'warning') : '', c.info ? plural(c.info, 'info') : '']
    .filter(Boolean)
    .join(', ');
}

/** The text output of `baton lint`: one block per handoff with ok or the finding count, each finding with its hint. */
export function renderLint(report: LintReport): string {
  if (report.handoffs.length === 0) return 'No handoffs to lint.';
  const blocks = report.handoffs.map((h) => {
    const c = countFindings(h.findings);
    const n = h.findings.length;
    const status = h.ok
      ? `ok — ${plural(n, 'finding')}${c.warning + c.info ? ` (${countsText(c)})` : ''}`
      : `${plural(n, 'finding')} (${countsText(c)})`;
    const lines = [`${h.file} (id ${h.id}): ${status}`];
    for (const f of h.findings) {
      lines.push(`  ${f.severity.padEnd(7)}  ${f.code}  ${f.message}`);
      lines.push(`${' '.repeat(11)}hint: ${f.hint}`);
    }
    return lines.join('\n');
  });
  const total = countFindings(report.handoffs.flatMap((h) => h.findings));
  const bad = report.handoffs.filter((h) => !h.ok).length;
  const any = total.error + total.warning + total.info;
  const summary = `Summary: ${plural(report.handoffs.length, 'handoff')}, ${report.handoffs.length - bad} ok, ${bad} with errors${any ? ` (${countsText(total)})` : ''}.`;
  return [...blocks, summary].join('\n\n');
}
