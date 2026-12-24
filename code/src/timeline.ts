import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { BRIEF_LIMITS, parseBrief } from './brief.js';
import type { SessionBrief } from './brief.js';
import { BUNDLE_LIMITS, bundleToRecord, listBundles } from './bundle.js';
import { listLocal, localDir } from './local.js';
import { capForMasking, maskSecrets } from './mask.js';
import { AGENT_LABEL, findSessions, folderAliases, readSession, within } from './session.js';
import type { SessionAgent, SessionRecord } from './session.js';

/**
 * A chronological view of this folder's agent sessions: `baton timeline`.
 *
 * The sessions are the folder's own, found the way `baton handoff --from-session` and
 * `baton search` find them (every agent Baton reads), listed oldest first with their time, agent,
 * session id, title, prompt count, files changed and commands run. Sessions that have a handoff
 * kept in the repository (`.git/baton/handoffs/`, no hub needed) or a bundle kept in it
 * (`.git/baton/sessions/`, from `baton import`) are marked, the handoff with its id.
 *
 * Same privacy as the brief, the diff and the search: only counts are shown, and the title is
 * the agent's own (Claude Code's rename, AI title or summary; Codex's thread name) or one made
 * from the files changed — never a prompt, a command line, tool output or file contents. Any text
 * is masked (`maskSecrets`) and capped before it is printed.
 */

export type HandoffState = 'waiting' | 'picked_up' | 'sent';

/** The handoff kept in the repository for a session. */
export interface TimelineHandoff {
  id: string;
  name: string;
  version: number;
  state: HandoffState;
  created_at: string;
}

export interface TimelineEntry {
  /** When the session ran (start, else end, else when its file was last written), ISO; absent when unknown. */
  time?: string;
  agent: SessionAgent;
  /** The agent as people read it ("Claude Code"). */
  label: string;
  /** The session id (`rec.id`), capped. */
  session: string;
  /** The agent's own title, else one made from the files changed; masked and capped. */
  title: string;
  prompts: number;
  /** Unique files the session changed inside the repository. */
  files: number;
  /** Files it changed outside the repository: counted, not named. */
  files_outside: number;
  commands: number;
  handoff?: TimelineHandoff;
  /** A bundle of this session is kept in the repository (`.git/baton/sessions/`). */
  bundle?: boolean;
}

/** A local handoff (`.git/baton/handoffs/`) and the session its brief came from. */
export interface TimelineHandoffMark extends TimelineHandoff {
  session: string;
  agent: SessionAgent;
}

/** A bundle kept in the repository (`.git/baton/sessions/`). */
export interface TimelineBundleMark {
  session: string;
  agent: SessionAgent;
  created_at: string;
}

export interface TimelineInput {
  record: SessionRecord;
  /** Repository root (or the names it goes by): file paths are counted relative to it. */
  root: string | string[];
  /** Last write of the transcript, used when the record has no start or end time. */
  modified?: number;
}

export interface TimelineOptions {
  /** Only sessions of this agent. */
  agent?: SessionAgent;
  /** Only sessions that ran in the last N days (ending now). */
  days?: number;
  /** Clock for `days` (ms); default now. */
  now?: number;
  /** Local handoffs found in the repository. */
  handoffs?: TimelineHandoffMark[];
  /** Bundles kept in the repository. */
  bundles?: TimelineBundleMark[];
}

/** Caps on what a timeline line carries. */
export const TIMELINE_LIMITS = {
  title: 80,
  name: 100,
  id: BRIEF_LIMITS.id,
} as const;
const T = TIMELINE_LIMITS;
const DAY_MS = 24 * 60 * 60 * 1000;

const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;
const when = (iso?: string): string => (iso ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : 'time unknown');
const STATE_TEXT: Record<HandoffState, string> = { waiting: 'waiting', picked_up: 'picked up', sent: 'sent' };

/** A capped mark's id matches a session id: the same id, or the start of one longer than the cap. */
function sameSession(markId: string, sessionId: string, cap: number): boolean {
  return markId === sessionId || (markId.length === cap && sessionId.startsWith(markId));
}

/**
 * The title made from the files a session changed, for one whose agent gave it none. Paths
 * outside the folder (`../...`, or absolute, as a bundle may carry) count towards the number of
 * files but do not name an area; with none inside, the title says the files changed outside.
 */
export function filesTitle(files: string[], commands: number): string {
  if (files.length > 0) {
    const areas: string[] = [];
    for (const rel of files) {
      if (rel.startsWith('../') || rel.startsWith('/') || /^[A-Za-z]:[\\/]/.test(rel)) continue;
      const at = rel.indexOf('/');
      const area = at > 0 ? rel.slice(0, at) : 'root';
      if (!areas.includes(area)) areas.push(area);
    }
    if (areas.length === 0) return `${plural(files.length, 'file')} changed outside the folder`;
    const more = areas.length > 2 ? ` +${areas.length - 2}` : '';
    return `${plural(files.length, 'file')} changed in ${areas.slice(0, 2).join(', ')}${more}`;
  }
  if (commands > 0) return `no files changed; ${plural(commands, 'command')} run`;
  return 'no files changed';
}

/** Build the timeline from parsed sessions: oldest first, filtered by agent and days, with repo marks. */
export function buildTimeline(inputs: TimelineInput[], opts: TimelineOptions = {}): TimelineEntry[] {
  if (opts.days !== undefined && (!Number.isInteger(opts.days) || opts.days < 1)) {
    throw new Error('--days must be a positive whole number.');
  }
  const now = opts.now ?? Date.now();
  const since = opts.days === undefined ? undefined : now - opts.days * DAY_MS;
  // The newest handoff of a session wins when it has more than one (versions, or a handoff sent on).
  const handoffs = [...(opts.handoffs ?? [])].sort((x, y) => y.created_at.localeCompare(x.created_at) || y.id.localeCompare(x.id));
  const bundles = opts.bundles ?? [];

  const rows: { entry: TimelineEntry; at: number }[] = [];
  for (const input of inputs) {
    const rec = input.record;
    if (opts.agent && rec.agent !== opts.agent) continue;
    const at = rec.start ?? rec.end ?? input.modified ?? 0;
    if (since !== undefined) {
      const end = Math.max(at, rec.end ?? at);
      // A session in the window: it started by now and did not end before the window opened.
      if (at <= 0 || at > now || end < since) continue;
    }

    const roots = folderAliases(input.root);
    const files: string[] = [];
    let outside = 0;
    for (const file of rec.files.keys()) {
      const abs = path.resolve(roots[0]!, file);
      const root = roots.find((r) => within(abs, r));
      const rel = root === undefined ? '' : path.relative(root, abs);
      if (root === undefined || rel === '') {
        outside++;
        continue;
      }
      files.push(rel.split(path.sep).join('/'));
    }
    files.sort();

    const clean = (text: string, cap: number): string => {
      const pre = capForMasking(text, cap * 32);
      const m = maskSecrets(pre.text.replace(/\s+/g, ' ').trim());
      if (m.text.length <= cap && !pre.cut) return m.text;
      return `${m.text.slice(0, cap - 1).trimEnd()}…`;
    };

    const own = rec.title ? clean(rec.title, T.title) : '';
    const title = own || filesTitle(files, rec.commands.length);

    const handoff = handoffs.find((h) => h.agent === rec.agent && sameSession(h.session, rec.id, BRIEF_LIMITS.id));
    const bundle = bundles.some((b) => b.agent === rec.agent && sameSession(b.session, rec.id, BUNDLE_LIMITS.id));

    const entry: TimelineEntry = {
      ...(at > 0 ? { time: new Date(at).toISOString() } : {}),
      agent: rec.agent,
      label: AGENT_LABEL[rec.agent],
      session: rec.id.slice(0, T.id),
      title,
      prompts: rec.prompts.length,
      files: files.length,
      files_outside: outside,
      commands: rec.commands.length,
      ...(handoff
        ? {
            handoff: {
              id: handoff.id,
              name: clean(handoff.name, T.name),
              version: handoff.version,
              state: handoff.state,
              created_at: handoff.created_at,
            },
          }
        : {}),
      ...(bundle ? { bundle: true } : {}),
    };
    rows.push({ entry, at });
  }

  rows.sort((x, y) => x.at - y.at || (x.entry.session < y.entry.session ? -1 : x.entry.session > y.entry.session ? 1 : 0) || (x.entry.agent < y.entry.agent ? -1 : x.entry.agent > y.entry.agent ? 1 : 0));
  return rows.map((r) => r.entry);
}

/** One line per session: time, agent, short session id, title, counts, then any handoff or bundle mark. */
function lineOf(e: TimelineEntry): string {
  const outside = e.files_outside ? ` (+${e.files_outside} outside)` : '';
  const counts = `${plural(e.prompts, 'prompt')}, ${plural(e.files, 'file')}${outside}, ${plural(e.commands, 'command')}`;
  const marks = [
    ...(e.handoff ? [`handoff ${e.handoff.id} (${STATE_TEXT[e.handoff.state]})`] : []),
    ...(e.bundle ? ['bundle'] : []),
  ];
  return `${when(e.time)}  ${e.label}  ${e.session.slice(0, 8) || 'unknown'}  ${e.title}  ${counts}${marks.length ? `  ${marks.join('; ')}` : ''}`;
}

/** The timeline as text: one line per session, oldest first; a plain sentence when there is none. */
export function renderTimeline(entries: TimelineEntry[], opts: { agent?: SessionAgent; days?: number } = {}): string {
  if (entries.length === 0) {
    const who = opts.agent ? `${AGENT_LABEL[opts.agent]} ` : '';
    if (opts.days !== undefined) return `No ${who}sessions in the last ${plural(opts.days, 'day')}.`;
    return `No ${who}sessions found here.`;
  }
  return entries.map(lineOf).join('\n');
}

/** What the repository keeps in `.git/baton/`: local handoffs (with the session each came from) and bundles. */
export async function readRepoMarks(repoDir: string): Promise<{ handoffs: TimelineHandoffMark[]; bundles: TimelineBundleMark[] }> {
  const handoffs: TimelineHandoffMark[] = [];
  const local = await listLocal(repoDir);
  if (local.length > 0) {
    const dir = await localDir(repoDir);
    for (const h of local) {
      let brief: SessionBrief | null = null;
      try {
        brief = parseBrief(await readFile(path.join(dir, `${h.id}.md`), 'utf8'));
      } catch {
        // A record without its markdown: nothing to match a session to.
      }
      if (!brief || !brief.session) continue;
      handoffs.push({
        id: h.id,
        name: h.name,
        version: h.version,
        state: h.picked_up ? 'picked_up' : h.sent ? 'sent' : 'waiting',
        created_at: h.created_at,
        session: brief.session,
        agent: brief.agent,
      });
    }
  }
  const bundles: TimelineBundleMark[] = (await listBundles(repoDir)).map((b) => ({
    session: b.record.id,
    agent: b.record.agent,
    created_at: b.created_at,
  }));
  return { handoffs, bundles };
}

/**
 * This folder's sessions for `baton timeline`, `baton stats` and `baton digest`: every agent Baton
 * reads (found as `handoff --from-session` finds them), plus sessions kept only as bundles in the
 * repository (`baton import`), and the handoffs and bundles the repository marks.
 */
export async function readFolderSessions(
  repo: string,
  agent: SessionAgent | undefined,
): Promise<{ inputs: TimelineInput[]; marks: { handoffs: TimelineHandoffMark[]; bundles: TimelineBundleMark[] } }> {
  const sessions = await findSessions(repo);
  for (const [name, why] of Object.entries(sessions.unreadableBy ?? {})) if (agent === undefined || name === agent) console.error(`warning: ${why}`);
  if (agent === undefined && sessions.unreadable) console.error(`warning: ${sessions.unreadable}`);
  const inputs: TimelineInput[] = [];
  const have = new Set<string>();
  for (const s of sessions) {
    if (agent && s.agent !== agent) continue;
    try {
      const record = await readSession(s);
      inputs.push({ record, root: [s.cwd ?? repo, repo], modified: s.modified });
      have.add(`${record.agent}\0${record.id}`);
    } catch (err) {
      console.error(`warning: could not read ${AGENT_LABEL[s.agent]} session ${s.id.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // Outside a git checkout there are no handoffs or bundles to mark: the sessions still list.
  const marks = await readRepoMarks(repo).catch(() => ({ handoffs: [], bundles: [] }));
  // Sessions kept in the repository as bundles (baton import) whose agent store has none here.
  if (marks.bundles.length > 0) {
    for (const bundle of await listBundles(repo).catch(() => [])) {
      const key = `${bundle.record.agent}\0${bundle.record.id}`;
      if (have.has(key)) continue;
      have.add(key);
      inputs.push({ record: bundleToRecord(bundle, { root: repo }), root: repo, modified: Date.parse(bundle.created_at) || undefined });
    }
  }
  return { inputs, marks };
}
