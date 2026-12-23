import path from 'node:path';
import { AGENT_LABEL, folderAliases, within } from './session.js';
import type { SessionAgent, SessionRecord } from './session.js';

/**
 * Per-agent totals for this folder's sessions: `baton stats`.
 *
 * The sessions are the folder's own, found the way `baton handoff --from-session`, `baton search`
 * and `baton timeline` find them (every agent Baton reads). For each agent: sessions, prompts,
 * files changed inside the repository (files outside it counted apart), commands run, first and
 * last activity, and the average session length. A totals row sums them and the busiest agent is
 * the one with the most prompts.
 *
 * Privacy: counts and times only. No prompt text, no title, no command line, no file path, no
 * tool output and no session id leaves this module.
 */

export interface StatsInput {
  record: SessionRecord;
  /** Repository root (or the names it goes by): file paths are counted relative to it. */
  root: string | string[];
  /** Last write of the transcript, used when the record has no start or end time. */
  modified?: number;
}

export interface StatsOptions {
  /** Only sessions of this agent. */
  agent?: SessionAgent;
  /** Only sessions that ran in the last N days (ending now). */
  days?: number;
  /** Clock for `days` (ms); default now. */
  now?: number;
}

/** One agent's totals for the folder. */
export interface AgentStats {
  agent: SessionAgent;
  /** The agent as people read it ("Claude Code"). */
  label: string;
  sessions: number;
  prompts: number;
  /** Unique files the agent's sessions changed inside the repository. */
  files: number;
  /** Files they changed outside the repository: counted, not named. */
  files_outside: number;
  commands: number;
  /** Earliest activity of its sessions (ISO), or null when none has a time. */
  first: string | null;
  /** Latest activity of its sessions (ISO), or null when none has a time. */
  last: string | null;
  /** Mean length of the sessions that recorded both a start and an end (ms), or null when none did. */
  avg_session_ms: number | null;
}

/** The folder's totals across every listed agent. */
export interface StatsTotals {
  sessions: number;
  prompts: number;
  files: number;
  files_outside: number;
  commands: number;
  first: string | null;
  last: string | null;
  /** Mean length over every session that recorded both a start and an end (ms), or null when none did. */
  avg_session_ms: number | null;
}

export interface FolderStats {
  /** One row per agent, busiest first (most prompts, then sessions, files, commands, agent id). */
  agents: AgentStats[];
  totals: StatsTotals;
  /** The agent with the most prompts (the first row), or null when there are no sessions. */
  busiest: SessionAgent | null;
  /** The `--days` window, when one was given. */
  days?: number;
  /** The `--agent` filter, when one was given. */
  agent?: SessionAgent;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;
const when = (iso: string | null): string => (iso ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : '—');

interface Acc {
  sessions: number;
  prompts: number;
  files: number;
  files_outside: number;
  commands: number;
  firstAt: number | null;
  lastAt: number | null;
  lengthSum: number;
  lengthCount: number;
}

const emptyAcc = (): Acc => ({ sessions: 0, prompts: 0, files: 0, files_outside: 0, commands: 0, firstAt: null, lastAt: null, lengthSum: 0, lengthCount: 0 });

const avgOf = (a: Pick<Acc, 'lengthSum' | 'lengthCount'>): number | null => (a.lengthCount > 0 ? Math.round(a.lengthSum / a.lengthCount) : null);

/** Build the per-agent totals from parsed sessions, filtered by agent and days. */
export function buildStats(inputs: StatsInput[], opts: StatsOptions = {}): FolderStats {
  if (opts.days !== undefined && (!Number.isInteger(opts.days) || opts.days < 1)) {
    throw new Error('--days must be a positive whole number.');
  }
  const now = opts.now ?? Date.now();
  const since = opts.days === undefined ? undefined : now - opts.days * DAY_MS;

  const byAgent = new Map<SessionAgent, Acc>();
  for (const input of inputs) {
    const rec = input.record;
    if (opts.agent && rec.agent !== opts.agent) continue;
    // The same window as `baton timeline`: the session's interval must start by now and not end
    // before the window opened, so a session that straddles the boundary counts.
    const at = rec.start ?? rec.end ?? input.modified ?? 0;
    if (since !== undefined) {
      const end = Math.max(at, rec.end ?? at);
      if (at <= 0 || at > now || end < since) continue;
    }
    const lastAt = Math.max(at, rec.end ?? at);

    // The same file split as `baton timeline`: files inside the repository (by their path relative
    // to it) are counted; anything else is counted apart and never named.
    const roots = folderAliases(input.root);
    const inside = new Set<string>();
    let outside = 0;
    for (const file of rec.files.keys()) {
      const abs = path.resolve(roots[0]!, file);
      const root = roots.find((r) => within(abs, r));
      const rel = root === undefined ? '' : path.relative(root, abs);
      if (root === undefined || rel === '') {
        outside++;
        continue;
      }
      inside.add(rel.split(path.sep).join('/'));
    }

    let acc = byAgent.get(rec.agent);
    if (!acc) {
      acc = emptyAcc();
      byAgent.set(rec.agent, acc);
    }
    acc.sessions++;
    acc.prompts += rec.prompts.length;
    acc.files += inside.size;
    acc.files_outside += outside;
    acc.commands += rec.commands.length;
    if (at > 0) {
      acc.firstAt = acc.firstAt === null ? at : Math.min(acc.firstAt, at);
      acc.lastAt = acc.lastAt === null ? lastAt : Math.max(acc.lastAt, lastAt);
    }
    // A session length is known only when the session recorded both a start and an end.
    if (rec.start !== undefined && rec.end !== undefined && rec.end >= rec.start) {
      acc.lengthSum += rec.end - rec.start;
      acc.lengthCount++;
    }
  }

  const total = emptyAcc();
  const ordered = [...byAgent.entries()].sort(
    ([xa, a], [ya, b]) =>
      b.prompts - a.prompts ||
      b.sessions - a.sessions ||
      b.files - a.files ||
      b.commands - a.commands ||
      (xa < ya ? -1 : xa > ya ? 1 : 0),
  );
  const agents: AgentStats[] = ordered.map(([agent, a]) => {
    total.sessions += a.sessions;
    total.prompts += a.prompts;
    total.files += a.files;
    total.files_outside += a.files_outside;
    total.commands += a.commands;
    if (a.firstAt !== null) total.firstAt = total.firstAt === null ? a.firstAt : Math.min(total.firstAt, a.firstAt);
    if (a.lastAt !== null) total.lastAt = total.lastAt === null ? a.lastAt : Math.max(total.lastAt, a.lastAt);
    total.lengthSum += a.lengthSum;
    total.lengthCount += a.lengthCount;
    return {
      agent,
      label: AGENT_LABEL[agent],
      sessions: a.sessions,
      prompts: a.prompts,
      files: a.files,
      files_outside: a.files_outside,
      commands: a.commands,
      first: a.firstAt === null ? null : new Date(a.firstAt).toISOString(),
      last: a.lastAt === null ? null : new Date(a.lastAt).toISOString(),
      avg_session_ms: avgOf(a),
    };
  });

  return {
    agents,
    totals: {
      sessions: total.sessions,
      prompts: total.prompts,
      files: total.files,
      files_outside: total.files_outside,
      commands: total.commands,
      first: total.firstAt === null ? null : new Date(total.firstAt).toISOString(),
      last: total.lastAt === null ? null : new Date(total.lastAt).toISOString(),
      avg_session_ms: avgOf(total),
    },
    busiest: agents[0]?.agent ?? null,
    ...(opts.days !== undefined ? { days: opts.days } : {}),
    ...(opts.agent ? { agent: opts.agent } : {}),
  };
}

/** A length of time in ms as a short cell: `45s`, `2m 5s`, `1h 12m`, `2d 3h`; `—` when unknown. */
export function formatDuration(ms: number | null): string {
  if (ms === null) return '—';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r ? `${m}m ${r}s` : `${m}m`;
  }
  if (s < 86400) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return h ? `${d}d ${h}h` : `${d}d`;
}

/** The stats as an aligned table with a totals row and the busiest agent; a sentence when there is none. */
export function renderStats(stats: FolderStats): string {
  if (stats.agents.length === 0) {
    const who = stats.agent ? `${AGENT_LABEL[stats.agent]} ` : '';
    if (stats.days !== undefined) return `No ${who}sessions in the last ${plural(stats.days, 'day')}.`;
    return `No ${who}sessions found here.`;
  }
  const t = stats.totals;
  const header = ['Agent', 'Sessions', 'Prompts', 'Files', 'Outside', 'Commands', 'First', 'Last', 'Avg session'];
  const row = (label: string, s: Omit<AgentStats, 'agent' | 'label'>): string[] => [
    label,
    String(s.sessions),
    String(s.prompts),
    String(s.files),
    String(s.files_outside),
    String(s.commands),
    when(s.first),
    when(s.last),
    formatDuration(s.avg_session_ms),
  ];
  const rows = stats.agents.map((a) => row(a.label, a));
  const totalRow = row('Total', t);
  // Agent and times read left-aligned; the counts and the average are right-aligned.
  const right = new Set([1, 2, 3, 4, 5, 8]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length), totalRow[i]!.length));
  const line = (r: string[]): string =>
    r
      .map((c, i) => (right.has(i) ? c.padStart(widths[i]!) : c.padEnd(widths[i]!)))
      .join('  ')
      .trimEnd();
  const rule = widths.map((w) => '-'.repeat(w)).join('  ');
  const busiest = stats.agents[0]!;
  return [
    line(header),
    rule,
    ...rows.map(line),
    rule,
    line(totalRow),
    `Busiest agent: ${busiest.label} (${plural(busiest.prompts, 'prompt')} in ${plural(busiest.sessions, 'session')}).`,
  ].join('\n');
}
