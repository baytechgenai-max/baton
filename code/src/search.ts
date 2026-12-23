import path from 'node:path';
import { BRIEF_LIMITS } from './brief.js';
import { capForMasking, maskSecrets } from './mask.js';
import { AGENT_LABEL, SESSION_AGENTS, folderAliases, within } from './session.js';
import type { SessionAgent, SessionRecord } from './session.js';

/**
 * Searching this machine's agent sessions: `baton search <query>`.
 *
 * The sessions of a folder are found the way `baton handoff --from-session` finds them
 * (`findSessions` across every agent Baton reads), and only the fields a brief exposes are
 * searched: prompts, file paths the session changed inside the repository, and shell command
 * lines. Never reasoning, tool output or file contents.
 *
 * Same privacy as the brief and `baton diff`: every string is masked (`maskSecrets`) and capped
 * before it is matched or printed, so a secret or a home directory cannot be found through the
 * search, and a snippet never shows one. Results are ranked by how many times the query appears
 * in the item, then by the newest session.
 */

export type SearchKind = 'prompt' | 'file' | 'command';

export interface SearchHit {
  /** The session id (`rec.id`), capped. */
  session: string;
  agent: SessionAgent;
  /** The agent as people read it ("Claude Code"). */
  label: string;
  /** When the session ran (start, else end, else when its file was last written), ISO. */
  time?: string;
  kind: SearchKind;
  snippet: string;
  /** How many times the query appears in the matched item (case-insensitive). */
  matches: number;
}

export interface SearchResult {
  query: string;
  /** Matching items found before `limit`. */
  total: number;
  /** Sessions searched (after the agent filter). */
  sessions: number;
  results: SearchHit[];
  /** Secrets and home directories masked in the text searched. */
  masked: number;
  /** Something was cut to fit the caps. */
  truncated: boolean;
  /** The agent filter, when one was given. */
  agent?: SessionAgent;
}

export interface SearchSession {
  record: SessionRecord;
  /** Repository root (or the names it goes by): file paths are written relative to it. */
  root: string | string[];
  /** Last write of the transcript, used when the record has no start or end time. */
  modified?: number;
}

export interface SearchOptions {
  /** Only sessions of this agent. */
  agent?: SessionAgent;
  /** Most results to return (default 20). */
  limit?: number;
}

/** Caps on what a search carries: the brief's own per-item caps, the snippet length and the default limit. */
export const SEARCH_LIMITS = {
  limit: 20,
  snippet: 160,
  prompt: BRIEF_LIMITS.prompt,
  file: BRIEF_LIMITS.step,
  command: BRIEF_LIMITS.command,
  id: BRIEF_LIMITS.id,
} as const;
const S = SEARCH_LIMITS;

const KIND_ORDER: Record<SearchKind, number> = { prompt: 0, file: 1, command: 2 };

/** The agent named by `--agent`: an agent id (`claude-code`, `codex`, ...) or its label ("Claude Code"), case-insensitively. */
export function searchAgent(name: string): SessionAgent {
  const w = name.trim().toLowerCase();
  const id = SESSION_AGENTS.find((a) => a === w);
  if (id) return id;
  const byLabel = SESSION_AGENTS.find((a) => AGENT_LABEL[a].toLowerCase() === w);
  if (byLabel) return byLabel;
  throw new Error(`Unknown agent "${name}". Use one of: ${SESSION_AGENTS.join(', ')} (or an agent's label, like "Claude Code").`);
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A one-line excerpt around the first match, at most `cap` characters, with … where text was cut. */
function snippetOf(text: string, index: number, length: number, cap: number): string {
  const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
  const full = flat(text);
  if (full.length <= cap) return full;
  const match = flat(text.slice(index, index + length));
  if (match.length >= cap - 1) return `${match.slice(0, cap - 1)}…`;
  const left = flat(text.slice(0, index));
  const right = flat(text.slice(index + length));
  const room = cap - match.length;
  const budget = Math.max(0, room - (left.length > 0 ? 1 : 0) - (right.length > 0 ? 1 : 0));
  const takeL = Math.min(left.length, Math.floor(budget / 2));
  const takeR = Math.min(right.length, budget - takeL);
  return `${takeL < left.length ? '…' : ''}${left.slice(left.length - takeL)}${match}${right.slice(0, takeR)}${takeR < right.length ? '…' : ''}`;
}

interface Candidate {
  hit: SearchHit;
  /** Session time (ms) for ranking; 0 when the record has none. */
  at: number;
  /** Original order, the last tie-break. */
  seq: number;
}

/** Search the given sessions for `query`; only prompts, repository-relative file paths and commands are read. */
export function searchSessions(inputs: SearchSession[], rawQuery: string, opts: SearchOptions = {}): SearchResult {
  const query = rawQuery.trim();
  if (!query) throw new Error('What to search for: baton search <query> [--agent A] [--repo DIR] [--limit N] [--json]');
  const limit = opts.limit ?? S.limit;
  if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive whole number.');
  const re = new RegExp(escapeRegExp(query), 'giu');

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

  let sessions = 0;
  let seq = 0;
  const candidates: Candidate[] = [];

  for (const input of inputs) {
    const rec = input.record;
    if (opts.agent && rec.agent !== opts.agent) continue;
    sessions++;
    const at = rec.start ?? rec.end ?? input.modified ?? 0;
    const time = at > 0 ? new Date(at).toISOString() : undefined;
    const session = rec.id.slice(0, S.id);
    const label = AGENT_LABEL[rec.agent];

    const add = (kind: SearchKind, text: string): void => {
      re.lastIndex = 0;
      const first = re.exec(text);
      if (!first) return;
      let matches = 1;
      for (let m = re.exec(text); m; m = re.exec(text)) matches++;
      candidates.push({
        hit: {
          session,
          agent: rec.agent,
          label,
          ...(time !== undefined ? { time } : {}),
          kind,
          snippet: snippetOf(text, first.index, first[0].length, S.snippet),
          matches,
        },
        at,
        seq: seq++,
      });
    };

    // Prompts, oldest first, masked and capped, each once.
    const seenPrompts = new Set<string>();
    for (const p of rec.prompts) {
      const text = clean(p, S.prompt);
      if (!text || seenPrompts.has(text)) continue;
      seenPrompts.add(text);
      add('prompt', text);
    }

    // Files the session changed inside the repository, relative to it (outside files are not named, as in the brief).
    const roots = folderAliases(input.root);
    const seenFiles = new Set<string>();
    for (const file of rec.files.keys()) {
      const abs = path.resolve(roots[0]!, file);
      const root = roots.find((r) => within(abs, r));
      const rel = root === undefined ? '' : path.relative(root, abs);
      if (root === undefined || rel === '') continue;
      const text = clean(rel.split(path.sep).join('/'), S.file);
      if (!text || seenFiles.has(text)) continue;
      seenFiles.add(text);
      add('file', text);
    }

    // Shell command lines, in order, masked and capped, each once.
    const seenCommands = new Set<string>();
    for (const c of rec.commands) {
      const text = clean(c.command, S.command);
      if (!text || seenCommands.has(text)) continue;
      seenCommands.add(text);
      add('command', text);
    }
  }

  candidates.sort(
    (x, y) =>
      y.hit.matches - x.hit.matches ||
      y.at - x.at ||
      (x.hit.session < y.hit.session ? -1 : x.hit.session > y.hit.session ? 1 : 0) ||
      KIND_ORDER[x.hit.kind] - KIND_ORDER[y.hit.kind] ||
      x.seq - y.seq,
  );

  return {
    query,
    total: candidates.length,
    sessions,
    results: candidates.slice(0, limit).map((c) => c.hit),
    masked,
    truncated,
    ...(opts.agent ? { agent: opts.agent } : {}),
  };
}

const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;
const when = (iso?: string): string => (iso ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : 'time unknown');

/** The search as text: a heading, then each result as its session, agent, time, kind and match count with its snippet. */
export function renderSearch(r: SearchResult): string {
  if (r.results.length === 0) {
    if (r.sessions === 0) return r.agent ? `No ${AGENT_LABEL[r.agent]} sessions found here.` : 'No sessions found here.';
    return `No matches for ${JSON.stringify(r.query)} in ${plural(r.sessions, 'session')}.`;
  }
  const count = r.total === r.results.length ? plural(r.total, 'result') : `${r.results.length} of ${plural(r.total, 'result')}`;
  const out = [`baton search: ${JSON.stringify(r.query)} (${count} in ${plural(r.sessions, 'session')})`];
  const note = [r.masked > 0 ? `Secrets masked: ${r.masked}.` : '', r.truncated ? 'Shortened to fit.' : ''].filter(Boolean);
  if (note.length) out.push(`  ${note.join(' ')}`);
  for (const h of r.results) {
    out.push(`  ${h.session.slice(0, 8) || 'unknown'}  ${h.label}  ${when(h.time)}  ${h.kind}  (${plural(h.matches, 'match', 'matches')})`);
    out.push(`    ${h.snippet}`);
  }
  return out.join('\n');
}
