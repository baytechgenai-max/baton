import { AGENT_LABEL } from './session.js';
import type { FileChange, SessionAgent, StepStatus } from './session.js';
import type { BriefCommand, BriefStep, SessionBrief } from './brief.js';

/**
 * The readable handoff report: `baton report`.
 *
 * The brief (`SessionBrief`) turned the right way up for a person: the goal, what was done (the
 * completed plan steps and commits), the files changed, the commands that failed or whose
 * outcome was not recorded, and what is left (plan steps still open, questions the agent asked).
 * It carries the same material as the brief and nothing more: no reasoning, tool output or file
 * contents, and every string was already masked and capped by `buildBrief`.
 *
 * Two renderings: Markdown (for a terminal, an editor or a pull request) and one self-contained
 * HTML file (inline CSS, no scripts, no external requests, escaped text, print-friendly) the
 * owner can open in a browser or print.
 */

export interface ReportCounts {
  prompts: number;
  commands: number;
  tool_calls: number;
}

export interface SessionReport {
  v: 1;
  /** "Handoff report: Claude Code session 7a1b2c3d" */
  title: string;
  agent: SessionAgent;
  /** The agent as people read it ("Claude Code"). */
  agent_label: string;
  session: string;
  started?: string;
  ended?: string;
  /** "2026-12-19 09:00 to 09:02 UTC", or "not recorded" when the session has no times. */
  time: string;
  /** The session's first prompt (absent when prompts were left out). */
  goal?: string;
  /** The session's latest prompt, when it is not the first. */
  latest?: string;
  prompts_omitted: boolean;
  /** Plan steps marked completed. */
  done: BriefStep[];
  /** Plan steps still in progress or pending, in order. */
  next_steps: BriefStep[];
  /** Commits the session made itself. */
  commits: string[];
  plan: BriefStep[];
  plan_tool?: string;
  files: { path: string; change: FileChange }[];
  /** Files the session changed outside the repository: counted, not named. */
  files_outside: number;
  /** Uncommitted files not traced to the session (when the caller passed them). */
  files_untraced: string[];
  /** Commands whose most recent run failed. */
  failed: BriefCommand[];
  /** Commands run whose outcome the session's record does not hold. */
  unrecorded: string[];
  /** Open questions the agent asked. */
  questions: string[];
  counts: ReportCounts;
  truncated: boolean;
}

const STATUS_MARK: Record<StepStatus, string> = { completed: '[x]', in_progress: '[~]', pending: '[ ]' };

/** How a file changed, as the brief says it. */
const CHANGE_TEXT: Record<FileChange, string> = { edited: 'edited', created: 'created', deleted: 'deleted', command: 'changed by a command' };
const UNTRACED = 'uncommitted, not traced to the session (changed by hand, earlier, or by a command Baton could not read)';

const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;
const timeOf = (span: string): string => span || 'not recorded';

/** Turn a brief into the report's structured form. Deterministic: the same brief always gives the same report. */
export function buildReport(brief: SessionBrief): SessionReport {
  const label = AGENT_LABEL[brief.agent];
  const short = brief.session.slice(0, 8) || 'unknown';
  return {
    v: 1,
    title: `Handoff report: ${label} session ${short}`,
    agent: brief.agent,
    agent_label: label,
    session: brief.session,
    ...(brief.started !== undefined ? { started: brief.started } : {}),
    ...(brief.ended !== undefined ? { ended: brief.ended } : {}),
    time: timeOf(sessionSpan(brief)),
    ...(brief.goal !== undefined ? { goal: brief.goal } : {}),
    ...(brief.latest !== undefined ? { latest: brief.latest } : {}),
    prompts_omitted: brief.prompts_omitted === true,
    done: brief.plan.filter((s) => s.status === 'completed'),
    next_steps: brief.plan.filter((s) => s.status !== 'completed'),
    commits: brief.commits ?? [],
    plan: brief.plan,
    ...(brief.plan_tool !== undefined ? { plan_tool: brief.plan_tool } : {}),
    files: brief.files,
    files_outside: brief.files_outside,
    files_untraced: brief.files_untraced ?? [],
    failed: brief.failed,
    unrecorded: brief.unrecorded ?? [],
    questions: brief.questions,
    counts: { prompts: brief.prompts, commands: brief.commands, tool_calls: brief.tool_calls },
    truncated: brief.truncated,
  };
}

/** "2026-12-20 08:05 to 08:06 UTC"; empty when the session has no times. */
function sessionSpan(b: Pick<SessionBrief, 'started' | 'ended'>): string {
  const fmt = (iso?: string): string => (iso ? iso.slice(0, 16).replace('T', ' ') : '');
  if (!b.started) return '';
  const end = b.ended && b.ended.slice(0, 10) === b.started.slice(0, 10) ? b.ended.slice(11, 16) : fmt(b.ended);
  return `${fmt(b.started)}${end ? ` to ${end}` : ''} UTC`;
}

// ---------------------------------------------------------------------------------------------
// Markdown

/** A code span that survives backticks in the text. */
function code(text: string): string {
  const one = text.replace(/\n+/g, ' ');
  let ticks = '`';
  while (one.includes(ticks)) ticks += '`';
  const pad = one.startsWith('`') || one.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${one}${pad}${ticks}`;
}

/** Text as a markdown block quote (so headings or fences in a prompt stay inside it). */
function quote(text: string): string {
  return text
    .split('\n')
    .map((l) => `> ${l}`.trimEnd())
    .join('\n');
}

/** One line of markdown for a list item: no line breaks, no leading markup. */
function inline(text: string): string {
  return text.replace(/\s*\n+\s*/g, ' ').replace(/^([#>*+-]|\d+[.)])\s/, '\\$1 ');
}

const countsLine = (r: SessionReport): string => `${plural(r.counts.prompts, 'prompt')}, ${plural(r.counts.commands, 'command')}, ${plural(r.counts.tool_calls, 'tool call')}`;
const FOOTER =
  'Built from the session brief: prompts, plan, file paths and commands only; reasoning, tool output and file contents are not included. Secrets and home folders are masked.';

/** The report as Markdown: header, goal, what was done, files, commands, next steps. */
export function renderReportMarkdown(r: SessionReport): string {
  const out: string[] = [];
  out.push(`# ${inline(r.title)}`, '');
  out.push(`- **Agent:** ${r.agent_label}`);
  out.push(`- **Session:** ${code(r.session || 'unknown')}`);
  out.push(`- **Time:** ${r.time}`);
  out.push(`- **Counts:** ${countsLine(r)}`);
  out.push('');

  out.push('## Goal', '');
  if (r.goal) out.push(quote(r.goal), '');
  else out.push(r.prompts_omitted ? 'The prompts were left out of this report.' : 'No goal was recorded.', '');
  if (r.latest) out.push('**Latest request:**', '', quote(r.latest), '');

  out.push('## What was done', '');
  if (r.done.length || r.commits.length) {
    if (r.done.length) {
      out.push(r.plan_tool ? `Plan (from ${r.plan_tool}):` : 'Plan:', '', ...r.done.map((s) => `- ${STATUS_MARK[s.status]} ${inline(s.step)}`), '');
    }
    if (r.commits.length) out.push('Commits the session made:', '', ...r.commits.map((c) => `- commit ${code(c)}`), '');
  } else out.push('None recorded.', '');

  out.push('## Files changed', '');
  if (r.files.length || r.files_outside) {
    out.push(...r.files.map((f) => `- ${code(f.path)} (${CHANGE_TEXT[f.change] ?? f.change})`));
    if (r.files_outside) out.push(`- and ${plural(r.files_outside, 'file')} outside the repository (not named)`);
    out.push('');
  } else if (!r.files_untraced.length) out.push('None recorded.', '');
  if (r.files_untraced.length) out.push(`**Also ${UNTRACED}:**`, '', ...r.files_untraced.map((f) => `- ${code(f)}`), '');

  out.push('## Commands', '');
  if (!r.failed.length && !r.unrecorded.length) out.push('No failing or unrecorded commands.', '');
  if (r.failed.length) out.push('Commands whose last run failed:', '', ...r.failed.map((c) => `- ${code(c.command)}${c.exit !== undefined ? ` (exit ${c.exit})` : ''}`), '');
  if (r.unrecorded.length) out.push(`Commands run (outcome not recorded by ${r.agent_label}):`, '', ...r.unrecorded.map((c) => `- ${code(c)}`), '');

  out.push('## Next steps', '');
  if (r.next_steps.length) {
    out.push(r.plan_tool ? `Plan (from ${r.plan_tool}):` : 'Plan:', '', ...r.next_steps.map((s) => `- ${STATUS_MARK[s.status]} ${inline(s.step)}`), '');
  }
  if (r.questions.length) out.push('Open questions the agent asked:', '', ...r.questions.map((q) => `- ${inline(q)}`), '');
  if (!r.next_steps.length && !r.questions.length) out.push('None recorded.', '');

  out.push('---', '', `${FOOTER}${r.truncated ? ' Shortened to fit.' : ''}`);
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------------------------------
// HTML

/** Escape text for HTML element content and attribute values. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const HTML_STYLE = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
html { background: #fff; }
body { margin: 0; padding: 2.5rem 1.25rem 3rem; color: #1b1b1b; background: #fff; font: 16px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
main { max-width: 46rem; margin: 0 auto; }
header { border-bottom: 2px solid #1b1b1b; padding-bottom: 1rem; margin-bottom: 1.5rem; }
h1 { font-size: 1.55rem; line-height: 1.25; margin: 0 0 0.75rem; }
dl.meta { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0.2rem 0.75rem; margin: 0; font-size: 0.92rem; }
dl.meta dt { font-weight: 600; }
dl.meta dd { margin: 0; overflow-wrap: anywhere; }
section { margin: 0 0 1.25rem; }
h2 { font-size: 1.15rem; margin: 1.5rem 0 0.5rem; padding-bottom: 0.2rem; border-bottom: 1px solid #d4d4d4; }
h3 { font-size: 1rem; margin: 1rem 0 0.35rem; }
p { margin: 0.4rem 0 0.75rem; }
ul { margin: 0.25rem 0 0.75rem; padding-left: 1.35rem; }
li { margin: 0.2rem 0; overflow-wrap: anywhere; }
blockquote { margin: 0.5rem 0 1rem; padding: 0.35rem 0 0.35rem 0.9rem; border-left: 3px solid #8a8a8a; white-space: pre-wrap; overflow-wrap: anywhere; }
code { font: 0.92em/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: #f2f2f2; padding: 0.05em 0.3em; border-radius: 3px; overflow-wrap: anywhere; }
.status { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.empty { color: #5a5a5a; font-style: italic; }
table { width: 100%; border-collapse: collapse; margin: 0.35rem 0 0.85rem; font-size: 0.92rem; }
th, td { text-align: left; vertical-align: top; padding: 0.3rem 0.5rem; border-bottom: 1px solid #e2e2e2; overflow-wrap: anywhere; }
th { font-weight: 600; border-bottom: 2px solid #bdbdbd; }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
footer { margin-top: 2rem; padding-top: 0.75rem; border-top: 1px solid #d4d4d4; color: #5a5a5a; font-size: 0.85rem; }
@media print {
  body { padding: 0; font-size: 11pt; }
  main { max-width: none; }
  h2, h3 { break-after: avoid; }
  li, blockquote, tr { break-inside: avoid; }
  code { background: none; padding: 0; }
  table { font-size: 10pt; }
  footer { break-inside: avoid; }
}
`.trim();

function htmlList(items: string[]): string {
  return `<ul>\n${items.map((i) => `      <li>${i}</li>`).join('\n')}\n    </ul>`;
}

/**
 * Wrap page content in Baton's shared HTML shell: doctype, head with inline CSS, main. One
 * self-contained, print-friendly file with no scripts and no external requests. The title is
 * escaped here; the caller escapes its content.
 */
export function htmlPage(title: string, content: string): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>\n${HTML_STYLE}\n</style>`,
    '</head>',
    '<body>',
    '<main>',
    content,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/** One self-contained HTML file: inline CSS, no scripts, no external requests, escaped text, print-friendly. */
export function renderReportHtml(r: SessionReport): string {
  const esc = escapeHtml;
  const section = (heading: string, body: string): string => `<section>\n  <h2>${esc(heading)}</h2>\n  ${body}\n</section>`;
  const empty = (text: string): string => `<p class="empty">${esc(text)}</p>`;

  const goalBody: string[] = [];
  if (r.goal) goalBody.push(`<blockquote>${esc(r.goal)}</blockquote>`);
  else goalBody.push(empty(r.prompts_omitted ? 'The prompts were left out of this report.' : 'No goal was recorded.'));
  if (r.latest) goalBody.push('<h3>Latest request</h3>', `<blockquote>${esc(r.latest)}</blockquote>`);

  const doneBody: string[] = [];
  if (r.done.length) {
    if (r.plan_tool) doneBody.push(`<p>Plan (from ${esc(r.plan_tool)}):</p>`);
    doneBody.push(htmlList(r.done.map((s) => `<span class="status">${esc(STATUS_MARK[s.status])}</span> ${esc(s.step)}`)));
  }
  if (r.commits.length) {
    doneBody.push('<p>Commits the session made:</p>', htmlList(r.commits.map((c) => `commit <code>${esc(c)}</code>`)));
  }
  if (!doneBody.length) doneBody.push(empty('None recorded.'));

  const filesBody: string[] = [];
  if (r.files.length || r.files_outside) {
    const items = r.files.map((f) => `<code>${esc(f.path)}</code> (${esc(CHANGE_TEXT[f.change] ?? f.change)})`);
    if (r.files_outside) items.push(`and ${esc(plural(r.files_outside, 'file'))} outside the repository (not named)`);
    filesBody.push(htmlList(items));
  } else if (!r.files_untraced.length) filesBody.push(empty('None recorded.'));
  if (r.files_untraced.length) {
    filesBody.push(`<p>Also ${esc(UNTRACED)}:</p>`, htmlList(r.files_untraced.map((f) => `<code>${esc(f)}</code>`)));
  }

  const cmdBody: string[] = [];
  if (!r.failed.length && !r.unrecorded.length) cmdBody.push(empty('No failing or unrecorded commands.'));
  if (r.failed.length) {
    cmdBody.push('<h3>Commands whose last run failed</h3>', htmlList(r.failed.map((c) => `<code>${esc(c.command)}</code>${c.exit !== undefined ? ` (exit ${esc(String(c.exit))})` : ''}`)));
  }
  if (r.unrecorded.length) {
    cmdBody.push(`<h3>Commands run (outcome not recorded by ${esc(r.agent_label)})</h3>`, htmlList(r.unrecorded.map((c) => `<code>${esc(c)}</code>`)));
  }

  const nextBody: string[] = [];
  if (r.next_steps.length) {
    if (r.plan_tool) nextBody.push(`<p>Plan (from ${esc(r.plan_tool)}):</p>`);
    nextBody.push(htmlList(r.next_steps.map((s) => `<span class="status">${esc(STATUS_MARK[s.status])}</span> ${esc(s.step)}`)));
  }
  if (r.questions.length) {
    nextBody.push('<h3>Open questions the agent asked</h3>', htmlList(r.questions.map((q) => esc(q))));
  }
  if (!nextBody.length) nextBody.push(empty('None recorded.'));

  const content = [
    '<header>',
    `  <h1>${esc(r.title)}</h1>`,
    '  <dl class="meta">',
    `    <dt>Agent</dt><dd>${esc(r.agent_label)}</dd>`,
    `    <dt>Session</dt><dd><code>${esc(r.session || 'unknown')}</code></dd>`,
    `    <dt>Time</dt><dd>${esc(r.time)}</dd>`,
    `    <dt>Counts</dt><dd>${esc(countsLine(r))}</dd>`,
    '  </dl>',
    '</header>',
    section('Goal', goalBody.join('\n  ')),
    section('What was done', doneBody.join('\n  ')),
    section('Files changed', filesBody.join('\n  ')),
    section('Commands', cmdBody.join('\n  ')),
    section('Next steps', nextBody.join('\n  ')),
    '<footer>',
    `  <p>${esc(FOOTER)}${r.truncated ? ' Shortened to fit.' : ''}</p>`,
    '</footer>',
  ].join('\n');
  return htmlPage(r.title, content);
}
