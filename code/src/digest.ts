import { AGENT_LABEL } from './session.js';
import type { SessionAgent } from './session.js';
import { listLocal } from './local.js';
import type { LocalHandoff } from './local.js';
import { capForMasking, maskSecrets } from './mask.js';
import { escapeHtml, htmlPage } from './report.js';
import { readFolderSessions } from './timeline.js';
import type { HandoffState, TimelineInput } from './timeline.js';

/**
 * What happened in this folder over the last N days: `baton digest`.
 *
 * A period digest of the same records the other read-only commands read: the handoffs kept in this
 * repository's local store (`.git/baton/handoffs/`, `listLocal`, as `baton resume --list`, `baton ls`
 * and `baton history` read them) and the folder's agent sessions (`readFolderSessions`, as `baton
 * timeline` and `baton stats` read them, including sessions kept only as bundles in the repository).
 * Nothing new is stored and nothing is written.
 *
 * Over the window (the last N days, default 7): the handoffs published in it with their states
 * (waiting / picked up / sent), which agents were active — how many handoffs each published and
 * picked up, sessions started, and its most recent handoff — the handoffs picked up in the window,
 * and what is still waiting now.
 *
 * Privacy as in the timeline and the brief: names, identities and agent ids are masked
 * (`maskSecrets`, home directories as `~`) and capped; no prompt text, command line or file content
 * is ever read or printed.
 */

export const DIGEST_DEFAULT_DAYS = 7;
export const DIGEST_DAY_MS = 24 * 60 * 60 * 1000;

/** Caps on what a digest line carries. */
export const DIGEST_LIMITS = {
  /** Longest handoff name kept. */
  name: 100,
  /** Longest identity (`user/agent@machine`) or agent id kept. */
  who: 100,
  /** Handoffs published listed in the text (the count covers every one). */
  publishedShown: 20,
  /** Waiting handoffs listed under "Open now" (the count covers every one). */
  openShown: 5,
} as const;

/** One handoff published in the window. */
export interface DigestHandoff {
  id: string;
  name: string;
  version: number;
  state: HandoffState;
  /** Who sent it: `user/agent@machine`, masked. */
  from: string;
  /** Who it is for, when it names someone, masked. */
  to?: string;
  created_at: string;
}

/** The most recent handoff an agent published in the window. */
export interface DigestLatest {
  id: string;
  name: string;
  version: number;
  state: HandoffState;
  created_at: string;
}

/** One agent that was active in the window. */
export interface DigestAgent {
  agent: string;
  /** The agent as people read it ("Claude Code"), else the id itself; masked. */
  label: string;
  /** Handoffs it published in the window. */
  published: number;
  /** Handoffs it picked up in the window (by pickup time). */
  picked_up: number;
  /** Sessions it started in the window. */
  sessions: number;
  /** Its most recent handoff published in the window, or null when it published none. */
  latest: DigestLatest | null;
}

/** A handoff still waiting now. */
export interface DigestOpenItem {
  id: string;
  name: string;
  version: number;
  from: string;
  to?: string;
  created_at: string;
}

export interface DigestReport {
  days: number;
  /** Start of the window (ISO). */
  from: string;
  /** End of the window (ISO). */
  to: string;
  /** Handoffs published in the window, newest first. */
  handoffs: {
    total: number;
    waiting: number;
    picked_up: number;
    sent: number;
    items: DigestHandoff[];
  };
  /** Sessions that started in the window. */
  sessions: { started: number };
  /** Active agents, busiest first. */
  agents: DigestAgent[];
  /** Handoffs picked up during the window (by pickup time). */
  pickedUp: number;
  /** Handoffs still waiting now (any age), newest first; `items` is capped. */
  open: { count: number; items: DigestOpenItem[] };
}

export interface DigestOptions {
  /** Window length in days. Default {@link DIGEST_DEFAULT_DAYS}. */
  days?: number;
  /** Clock for the window (ms or Date); default now. */
  now?: number | Date;
  /** The space to read; only the local store (`local`) exists here. */
  space?: string;
}

const D = DIGEST_LIMITS;
const STATE_TEXT: Record<HandoffState, string> = { waiting: 'waiting', picked_up: 'picked up', sent: 'sent' };
const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;
const when = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/** Masked, collapsed and capped text, as in the brief, the timeline and the status screen. */
function clean(text: string, cap: number): string {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\s+/g, ' ').trim());
  if (m.text.length <= cap && !pre.cut) return m.text;
  return `${m.text.slice(0, cap - 1).trimEnd()}…`;
}

function whoLabel(who: { user: string; agent: string; machine: string }): string {
  return clean(`${who.user}/${who.agent}@${who.machine}`, D.who);
}

/** The agent as people read it; an unknown id is shown masked as it is. */
function agentLabel(agent: string): string {
  const known = AGENT_LABEL[agent as SessionAgent];
  return known ?? clean(agent, D.who);
}

/** Waiting, picked up or sent, as `baton timeline` reads a local handoff's state. */
function stateOf(h: LocalHandoff): HandoffState {
  return h.picked_up ? 'picked_up' : h.sent ? 'sent' : 'waiting';
}

function checkSpace(space: string | undefined): void {
  if (space === undefined) return;
  if (space.trim() !== 'local') {
    throw new Error(
      `Unknown space "${space}": baton digest only reads this repository's local store (space "local"); it never reads a hub or another space.`,
    );
  }
}

const newestFirst = (a: LocalHandoff, b: LocalHandoff): number =>
  b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id);

interface Acc {
  published: number;
  picked_up: number;
  sessions: number;
  latest: DigestLatest | null;
}

/**
 * Build the digest from parsed sessions and the repository's local handoffs. Pure: no I/O.
 * The window is `[now - days, now]`; a handoff is in it by `created_at`, a pickup by `picked_up.at`,
 * a session by when it started (`start`, else `end`, else the transcript's last write).
 */
export function buildDigest(inputs: TimelineInput[], handoffs: LocalHandoff[], opts: DigestOptions = {}): DigestReport {
  const days = opts.days ?? DIGEST_DEFAULT_DAYS;
  if (!Number.isInteger(days) || days < 1) throw new Error('--days must be a positive whole number.');
  const now = opts.now instanceof Date ? opts.now.getTime() : (opts.now ?? Date.now());
  const since = now - days * DIGEST_DAY_MS;
  const inWindow = (t: number): boolean => Number.isFinite(t) && t >= since && t <= now;

  const sorted = [...handoffs].sort(newestFirst);
  const published = sorted.filter((h) => inWindow(Date.parse(h.created_at)));

  const accs = new Map<string, Acc>();
  const acc = (agent: string): Acc => {
    let a = accs.get(agent);
    if (!a) {
      a = { published: 0, picked_up: 0, sessions: 0, latest: null };
      accs.set(agent, a);
    }
    return a;
  };

  const items: DigestHandoff[] = [];
  const counts: Record<HandoffState, number> = { waiting: 0, picked_up: 0, sent: 0 };
  for (const h of published) {
    const state = stateOf(h);
    counts[state]++;
    const name = clean(h.name, D.name);
    const from = whoLabel(h.from);
    const to = h.to ? clean(h.to, D.who) : undefined;
    items.push({ id: h.id, name, version: h.version, state, from, ...(to ? { to } : {}), created_at: h.created_at });
    const a = acc(h.from.agent);
    a.published++;
    // `published` is newest first, so the first handoff seen for an agent is its most recent.
    if (!a.latest) a.latest = { id: h.id, name, version: h.version, state, created_at: h.created_at };
  }

  let pickedUp = 0;
  for (const h of sorted) {
    if (!h.picked_up) continue;
    if (!inWindow(Date.parse(h.picked_up.at))) continue;
    pickedUp++;
    acc(h.picked_up.by.agent).picked_up++;
  }

  let started = 0;
  for (const input of inputs) {
    const rec = input.record;
    const at = rec.start ?? rec.end ?? input.modified ?? 0;
    if (!inWindow(at)) continue;
    started++;
    acc(rec.agent).sessions++;
  }

  const agents: DigestAgent[] = [...accs.entries()]
    .filter(([, a]) => a.published + a.picked_up + a.sessions > 0)
    .sort(
      ([xa, a], [ya, b]) =>
        b.published + b.picked_up + b.sessions - (a.published + a.picked_up + a.sessions) ||
        b.published - a.published ||
        b.picked_up - a.picked_up ||
        b.sessions - a.sessions ||
        (xa < ya ? -1 : xa > ya ? 1 : 0),
    )
    .map(([agent, a]) => ({
      agent,
      label: agentLabel(agent),
      published: a.published,
      picked_up: a.picked_up,
      sessions: a.sessions,
      latest: a.latest,
    }));

  // Waiting now: any age, but not a record stamped in the future (a clock skew or a test fixture).
  const waitingNow = sorted.filter((h) => stateOf(h) === 'waiting' && !(Date.parse(h.created_at) > now));
  const open: DigestOpenItem[] = waitingNow.slice(0, D.openShown).map((h) => {
    const to = h.to ? clean(h.to, D.who) : undefined;
    return { id: h.id, name: clean(h.name, D.name), version: h.version, from: whoLabel(h.from), ...(to ? { to } : {}), created_at: h.created_at };
  });

  return {
    days,
    from: new Date(since).toISOString(),
    to: new Date(now).toISOString(),
    handoffs: { total: items.length, waiting: counts.waiting, picked_up: counts.picked_up, sent: counts.sent, items },
    sessions: { started },
    agents,
    pickedUp,
    open: { count: waitingNow.length, items: open },
  };
}

/** The local handoffs of this repository; a folder outside a git checkout has none (as `baton gc` treats it). */
async function localHandoffs(repoDir: string): Promise<LocalHandoff[]> {
  try {
    return await listLocal(repoDir);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/not inside a git checkout|No such file or directory|ENOENT/.test(msg)) return [];
    throw err;
  }
}

/**
 * Read this folder's local store and sessions and build the digest for the last `days` days.
 * Read-only: never writes, imports, publishes or acknowledges anything.
 */
export async function runDigest(repoDir: string, opts: DigestOptions = {}): Promise<DigestReport> {
  const days = opts.days ?? DIGEST_DEFAULT_DAYS;
  if (!Number.isInteger(days) || days < 1) throw new Error('--days must be a positive whole number.');
  checkSpace(opts.space);
  const now = opts.now instanceof Date ? opts.now.getTime() : (opts.now ?? Date.now());
  const handoffs = await localHandoffs(repoDir);
  const { inputs } = await readFolderSessions(repoDir, undefined);
  return buildDigest(inputs, handoffs, { days, now });
}

function handoffLine(h: DigestHandoff): string {
  const to = h.to ? ` to ${h.to}` : '';
  return `${h.name} v${h.version} — ${STATE_TEXT[h.state]} — from ${h.from}${to} — ${when(h.created_at)} (${h.id})`;
}

function openLine(o: DigestOpenItem): string {
  const to = o.to ? ` to ${o.to}` : '';
  return `${o.name} v${o.version} — from ${o.from}${to} — ${when(o.created_at)} (${o.id})`;
}

/**
 * The digest as text, also written as a Markdown file by `--md FILE` (headings and lists). A
 * period with nothing published, picked up or started prints one sentence instead.
 */
export function renderDigest(report: DigestReport): string {
  const { days, handoffs: h, sessions, agents, pickedUp, open } = report;
  if (h.total === 0 && sessions.started === 0 && pickedUp === 0) {
    return `Nothing happened in the last ${plural(days, 'day')}.`;
  }
  const out: string[] = [
    `# Baton digest: last ${plural(days, 'day')}`,
    '',
    `${when(report.from)} to ${when(report.to)}`,
    '',
    `- Handoffs published: ${h.total} (${h.waiting} waiting, ${h.picked_up} picked up, ${h.sent} sent)`,
    `- Sessions started: ${sessions.started}`,
    `- Picked up: ${pickedUp}`,
    `- Open now: ${open.count} waiting`,
    '',
    '## Handoffs published',
    '',
  ];
  if (h.total === 0) out.push('No handoffs published.');
  for (const item of h.items.slice(0, D.publishedShown)) out.push(`- ${handoffLine(item)}`);
  if (h.total > D.publishedShown) out.push(`- ... and ${h.total - D.publishedShown} more`);

  out.push('', '## Agents active', '');
  for (const a of agents) {
    const counts = [`published ${a.published}`, `picked up ${a.picked_up}`, `${plural(a.sessions, 'session')} started`].join(', ');
    const latest = a.latest ? `latest handoff ${a.latest.name} v${a.latest.version} (${STATE_TEXT[a.latest.state]}), ${when(a.latest.created_at)}` : 'no handoff published';
    out.push(`- ${a.label}: ${counts}; ${latest}`);
  }

  out.push('', '## Open now', '');
  if (open.count === 0) out.push('No handoffs waiting.');
  else {
    for (const o of open.items) out.push(`- ${openLine(o)}`);
    if (open.count > open.items.length) out.push(`- ... and ${open.count - open.items.length} more`);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------------------------
// HTML

export interface DigestHtmlOptions {
  /** The folder the digest is for, shown (masked) in the title and header. */
  folder?: string;
}

const DIGEST_HTML_FOOTER =
  'Built from this repository\'s local handoffs and this folder\'s sessions. Read-only; secrets and home folders are masked.';

/**
 * The digest as one self-contained, print-friendly HTML page (inline CSS, no scripts, no external
 * requests, every text field escaped), using the same shell as `baton report --html`. Every string
 * comes from the report, which already masked and capped it; `folder` is masked here too.
 */
export function renderDigestHtml(report: DigestReport, opts: DigestHtmlOptions = {}): string {
  const esc = escapeHtml;
  const { days, handoffs: h, sessions, agents, pickedUp, open } = report;
  const heading = `Baton digest: last ${plural(days, 'day')}`;
  const folder = opts.folder ? clean(opts.folder, D.who) : '';
  const title = folder ? `${heading} — ${folder}` : heading;
  const period = `${when(report.from)} to ${when(report.to)}`;
  const quiet = h.total === 0 && sessions.started === 0 && pickedUp === 0;
  const empty = (text: string): string => `<p class="empty">${esc(text)}</p>`;
  const section = (name: string, body: string): string => `<section>\n  <h2>${esc(name)}</h2>\n  ${body}\n</section>`;

  const meta = [
    ...(folder ? [`    <dt>Folder</dt><dd>${esc(folder)}</dd>`] : []),
    `    <dt>Period</dt><dd>${esc(period)}</dd>`,
  ];
  const header = ['<header>', `  <h1>${esc(heading)}</h1>`, '  <dl class="meta">', ...meta, '  </dl>', '</header>'].join('\n');

  const summary = [
    '<ul>',
    `      <li>Handoffs published: ${esc(`${h.total} (${h.waiting} waiting, ${h.picked_up} picked up, ${h.sent} sent)`)}</li>`,
    `      <li>Sessions started: ${esc(String(sessions.started))}</li>`,
    `      <li>Picked up: ${esc(String(pickedUp))}</li>`,
    `      <li>Open now: ${esc(`${open.count} waiting`)}</li>`,
    '    </ul>',
    ...(quiet ? [empty(`Nothing happened in the last ${plural(days, 'day')}.`)] : []),
  ].join('\n');

  const publishedBody: string[] = [];
  if (h.total === 0) publishedBody.push(empty('No handoffs published.'));
  else {
    const rows = h.items.slice(0, D.publishedShown).map(
      (item) =>
        `      <tr><td>${esc(item.name)} v${esc(String(item.version))}<br><code>${esc(item.id)}</code></td>` +
        `<td><span class="status">${esc(STATE_TEXT[item.state])}</span></td>` +
        `<td>${esc(item.from)}</td>` +
        `<td>${item.to ? esc(item.to) : '—'}</td>` +
        `<td>${esc(when(item.created_at))}</td></tr>`,
    );
    publishedBody.push(
      '<table>',
      '      <thead><tr><th>Handoff</th><th>State</th><th>From</th><th>To</th><th>Published</th></tr></thead>',
      '      <tbody>',
      ...rows,
      '      </tbody>',
      '    </table>',
    );
    if (h.total > D.publishedShown) publishedBody.push(empty(`... and ${h.total - D.publishedShown} more`));
  }

  const agentsBody: string[] = [];
  if (!agents.length) agentsBody.push(empty('No agents active.'));
  else {
    const rows = agents.map(
      (a) =>
        `      <tr><td>${esc(a.label)}</td>` +
        `<td class="num">${esc(String(a.published))}</td>` +
        `<td class="num">${esc(String(a.picked_up))}</td>` +
        `<td class="num">${esc(String(a.sessions))}</td>` +
        `<td>${a.latest ? `${esc(a.latest.name)} v${esc(String(a.latest.version))} (${esc(STATE_TEXT[a.latest.state])}), ${esc(when(a.latest.created_at))}` : 'no handoff published'}</td></tr>`,
    );
    agentsBody.push(
      '<table>',
      '      <thead><tr><th>Agent</th><th class="num">Published</th><th class="num">Picked up</th><th class="num">Sessions started</th><th>Latest handoff</th></tr></thead>',
      '      <tbody>',
      ...rows,
      '      </tbody>',
      '    </table>',
    );
  }

  const openBody: string[] = [];
  if (open.count === 0) openBody.push(empty('No handoffs waiting.'));
  else {
    const items = open.items.map(
      (o) =>
        `${esc(o.name)} v${esc(String(o.version))} — from ${esc(o.from)}${o.to ? ` to ${esc(o.to)}` : ''} — ${esc(when(o.created_at))} (<code>${esc(o.id)}</code>)`,
    );
    if (open.count > open.items.length) items.push(`... and ${open.count - open.items.length} more`);
    openBody.push(`<ul>\n${items.map((i) => `      <li>${i}</li>`).join('\n')}\n    </ul>`);
  }

  const content = [
    header,
    section('Summary', summary),
    section('Handoffs published', publishedBody.join('\n  ')),
    section('Agents active', agentsBody.join('\n  ')),
    section('Open now', openBody.join('\n  ')),
    '<footer>',
    `  <p>${esc(DIGEST_HTML_FOOTER)}</p>`,
    '</footer>',
  ].join('\n');
  return htmlPage(title, content);
}
