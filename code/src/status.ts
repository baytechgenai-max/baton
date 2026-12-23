import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { InboxResponse, ListResponse } from 'baton-protocol';
import { listBundles } from './bundle.js';
import { HubClient, HubError } from './client.js';
import type { ArtifactSummary, SpaceOverview } from './client.js';
import { readConfigFile } from './config.js';
import { listLocal, waiting } from './local.js';
import type { LocalHandoff, LocalWho } from './local.js';
import { capForMasking, maskSecrets } from './mask.js';
import { AGENT_LABEL, findSessions, readSession } from './session.js';
import type { SessionAgent, SessionFile } from './session.js';

/**
 * One screen: where am I? `baton status`.
 *
 * Read-only and quick: who you are (user, agent, machine, and the space on the hub), whether a
 * hub is set up and answers, the handoffs waiting for you (on the hub, or in this repository when
 * there is no hub or it cannot be reached), how many handoffs the repository keeps in
 * `.git/baton`, how many bundles were exported into this folder (`*.baton.json` at its top), and
 * the newest session of this folder (agent and time). Nothing is written, imported, published or
 * acknowledged.
 *
 * The hub is asked in one round: the space (`/v1/space`, as `baton whoami` reads it), the inbox
 * (`/v1/inbox`) and the open-handoff listing that `baton inbox` and `baton join` also read
 * (`/v1/artifacts`, so handoffs addressed to one of your other agents count as yours too). The
 * requests are sent together and each is cut off after {@link STATUS_LIMITS.hubTimeoutMs}, so the
 * command never waits more than 2 s on the hub. A hub that does not answer is reported as
 * unreachable and the rest of the screen still prints.
 */

export const STATUS_LIMITS = {
  /** How long one hub request may take before the hub counts as unreachable (ms). */
  hubTimeoutMs: 2000,
  /** Newest waiting handoffs listed by name (the count covers every one). */
  inboxItems: 3,
  /** Sessions read to find the newest one (found newest-written first). */
  sessionsRead: 5,
  /** Longest handoff name kept, as in `baton timeline`. */
  name: 100,
} as const;

/** Who you are: the identity from the config, and the space name on the hub when it answered. */
export interface StatusWhoami {
  user: string;
  agent: string;
  machine: string;
  /** The space name on the hub; null when no hub is set up or it could not be reached. */
  space: string | null;
}

/** The hub from the config: its address (null when no hub is set up) and whether it answered. */
export interface StatusHub {
  address: string | null;
  reachable: boolean;
}

/** One handoff waiting for you: newest first. */
export interface StatusInboxItem {
  name: string;
  version: number;
  /** Who sent it: `user/agent@machine`. */
  from: string;
  created_at: string;
}

/** Handoffs waiting for you: the total count and the newest few. */
export interface StatusInbox {
  count: number;
  items: StatusInboxItem[];
}

/** The newest session of this folder: its agent and when it ran. */
export interface StatusSession {
  agent: SessionAgent;
  /** The agent as people read it ("Claude Code"). */
  label: string;
  /** Start, else end, else the transcript's last write, ISO; null when unknown. */
  time: string | null;
}

export interface StatusReport {
  whoami: StatusWhoami;
  hub: StatusHub;
  inbox: StatusInbox;
  /** Handoffs kept in the repository: `.git/baton/handoffs`. */
  repoHandoffs: number;
  /** Bundles exported into this folder: `*.baton.json` files at its top. */
  bundles: number;
  latestSession: StatusSession | null;
}

/** What the hub answered: whether it answered at all, the space name and the inbox for your identity. */
export interface HubStatus {
  reachable: boolean;
  space: string | null;
  inbox: StatusInbox | null;
}

/** What this folder and this repository hold, all read locally. */
export interface LocalStatus {
  /** Handoffs kept in the repository (waiting, picked up and sent). */
  repoHandoffs: number;
  /** Handoffs waiting in the repository: nobody picked them up or sent them on. */
  repoInbox: StatusInbox;
  /** Bundles exported into this folder (`*.baton.json` at its top). */
  bundles: number;
  latestSession: StatusSession | null;
}

export interface StatusParts {
  whoami: StatusWhoami;
  hub: StatusHub;
  inbox: StatusInbox;
  repoHandoffs: number;
  bundles: number;
  latestSession: StatusSession | null;
}

export interface RenderStatusOptions {
  /** Where the inbox came from: the hub, or the repository. Default: the hub when it is reachable. */
  inboxFrom?: 'hub' | 'repository';
  /** Prepend the "No Baton config yet" hint (text only; the JSON shape never changes). */
  noConfig?: boolean;
}

/** The flags and environment variables that name a hub or an identity (as `loadConfig` reads them). */
export interface ConfigFlags {
  hub?: string;
  token?: string;
  user?: string;
  agent?: string;
  machine?: string;
  pin?: string;
}

const LABEL_CAP = 100;

/** Masked, collapsed and capped text, as in the brief and the timeline. */
function clean(text: string, cap: number): string {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\s+/g, ' ').trim());
  if (m.text.length <= cap && !pre.cut) return m.text;
  return `${m.text.slice(0, cap - 1).trimEnd()}…`;
}

function localLabel(who: LocalWho): string {
  return `${who.user}/${who.agent}@${who.machine}`;
}

/** An identity as people read it (`user/agent@machine`), as `whoLabel` in `server.ts` prints it. */
function whoLabel(who: { user: string; agent: string; machine: string }): string {
  return `${who.user}/${who.agent}@${who.machine}`;
}

function inboxFromHub(inbox: InboxResponse, listed: ListResponse | null, who: { user: string; agent: string; machine: string }): StatusInbox {
  const byId = new Map<string, ArtifactSummary>((Array.isArray(inbox.artifacts) ? inbox.artifacts : []).map((a) => [a.id, a] as const));
  // Handoffs addressed to one of your other agents (`bob/codex`, `bob@laptop`) are yours too, as `baton inbox` and `baton join` read them.
  const u = who.user.toLowerCase();
  const forMyAgents = (to: string | undefined): boolean =>
    (to ?? '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .some((t) => t.startsWith(`${u}/`) || t.startsWith(`${u}@`));
  for (const a of Array.isArray(listed?.artifacts) ? listed!.artifacts : []) {
    if (a.ack_count === 0 && a.author.user.toLowerCase() !== u && forMyAgents(a.to)) byId.set(a.id, a);
  }
  const all = [...byId.values()].sort((x, y) => (x.created_at < y.created_at ? 1 : x.created_at > y.created_at ? -1 : 0));
  const count = Math.max(all.length, typeof inbox.total === 'number' && Number.isFinite(inbox.total) ? inbox.total : 0);
  return {
    count,
    items: all.slice(0, STATUS_LIMITS.inboxItems).map((a) => ({
      name: clean(a.name, STATUS_LIMITS.name),
      version: a.version,
      from: whoLabel(a.author),
      created_at: a.created_at,
    })),
  };
}

function inboxFromLocal(local: LocalHandoff[]): StatusInbox {
  const open = local.filter(waiting); // listLocal is newest first
  return {
    count: open.length,
    items: open.slice(0, STATUS_LIMITS.inboxItems).map((h) => ({
      name: clean(h.name, STATUS_LIMITS.name),
      version: h.version,
      from: localLabel(h.from),
      created_at: h.created_at,
    })),
  };
}

/**
 * Ask the hub, quickly: the space (as `baton whoami` reads it) and the handoffs waiting for you
 * (as `baton inbox` and `baton join` read them: the inbox plus open handoffs addressed to one of
 * your other agents), the requests sent together, each cut off after `timeoutMs`. Never throws: a
 * hub that does not answer is reported as unreachable, and a hub that refuses this token as
 * reachable with no space and no inbox.
 */
export async function hubStatus(c: HubClient, timeoutMs: number = STATUS_LIMITS.hubTimeoutMs): Promise<HubStatus> {
  // Without a token the space and inbox cannot be read; one unauthenticated probe says whether a hub answers.
  if (!c.cfg.token) {
    try {
      await c.request<unknown>('GET', '/v1/hub', { auth: false, timeoutMs });
      return { reachable: true, space: null, inbox: null };
    } catch (err) {
      return { reachable: err instanceof HubError && err.status > 0, space: null, inbox: null };
    }
  }
  const [space, inbox, listed] = await Promise.allSettled([
    c.request<SpaceOverview>('GET', '/v1/space', { timeoutMs }),
    c.request<InboxResponse>('GET', '/v1/inbox', { query: { limit: 100 }, timeoutMs }),
    c.request<ListResponse>('GET', '/v1/artifacts', { query: { limit: 500 }, timeoutMs }),
  ]);
  // A hub that answered with an error status (401, 403, ...) is reachable; one that timed out or refused the connection is not.
  const answered = (r: PromiseSettledResult<unknown>): boolean => r.status === 'fulfilled' || (r.reason instanceof HubError && r.reason.status > 0);
  return {
    reachable: answered(space) || answered(inbox) || answered(listed),
    space: space.status === 'fulfilled' ? space.value.space.name : null,
    inbox: inbox.status === 'fulfilled' ? inboxFromHub(inbox.value, listed.status === 'fulfilled' ? listed.value : null, c.identity) : null,
  };
}

/**
 * Bundles exported into this folder: regular files named `*.baton.json` at the top of it (what
 * `baton export ... --out FILE.baton.json` writes). Imported bundles live in `.git/baton/sessions`
 * and are not counted here.
 */
export async function countExportedBundles(repoDir: string): Promise<number> {
  let names: string[];
  try {
    names = await readdir(repoDir);
  } catch {
    return 0;
  }
  let count = 0;
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.baton.json')) continue;
    const info = await stat(path.join(repoDir, name)).catch(() => undefined);
    if (info?.isFile()) count++;
  }
  return count;
}

/**
 * The newest session of this folder: the agents' sessions found the way `baton timeline` finds
 * them (newest-written first; the first {@link STATUS_LIMITS.sessionsRead} are read for their
 * own start and end) plus sessions kept only as bundles in the repository (`.git/baton/sessions`).
 * The newest by session time (start, else end, else last write / bundle export time) wins.
 */
export async function newestSession(repoDir: string): Promise<StatusSession | null> {
  const candidates: { agent: SessionAgent; id: string; at: number }[] = [];
  let sessions: SessionFile[] = [];
  try {
    sessions = await findSessions(repoDir);
  } catch {
    sessions = [];
  }
  const top = [...sessions].sort((a, b) => b.modified - a.modified).slice(0, STATUS_LIMITS.sessionsRead);
  for (const s of top) {
    try {
      const rec = await readSession(s);
      const at = rec.start ?? rec.end ?? s.modified;
      if (at > 0) candidates.push({ agent: rec.agent, id: rec.id, at });
    } catch {
      // Unreadable: it cannot be shown; an older session still can.
    }
  }
  for (const b of await listBundles(repoDir).catch(() => [])) {
    const r = b.record;
    const at = r.start ?? r.end ?? (Date.parse(b.created_at) || 0);
    if (at > 0) candidates.push({ agent: r.agent, id: r.id, at });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.at - a.at || (a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const best = candidates[0]!;
  return { agent: best.agent, label: AGENT_LABEL[best.agent], time: new Date(best.at).toISOString() };
}

/** Everything `baton status` reads from this folder and its repository. Never writes. */
export async function localStatus(repoDir: string): Promise<LocalStatus> {
  // Outside a git checkout there are no repository handoffs: the rest still reports.
  const local = await listLocal(repoDir).catch(() => [] as LocalHandoff[]);
  const [bundles, latestSession] = await Promise.all([countExportedBundles(repoDir), newestSession(repoDir)]);
  return { repoHandoffs: local.length, repoInbox: inboxFromLocal(local), bundles, latestSession };
}

/**
 * Whether there is any Baton configuration at all: a flag or `BATON_*` variable naming a hub or an
 * identity, or a config file with any of them. When there is none, `baton status` adds a one-line
 * hint on how to set one up (text only).
 */
export async function hasBatonConfig(flags: ConfigFlags = {}, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (flags.hub || flags.token || flags.user || flags.agent || flags.machine || flags.pin) return true;
  if (env.BATON_HUB || env.BATON_TOKEN || env.BATON_USER || env.BATON_AGENT || env.BATON_MACHINE || env.BATON_PIN) return true;
  const file = await readConfigFile();
  return Boolean(file.hub || file.token || file.user || file.agent || file.machine || file.pin);
}

/** Assemble the report in the order the JSON prints its keys. */
export function buildStatus(parts: StatusParts): StatusReport {
  const name = (s: string | null): string | null => (s === null ? null : clean(s, LABEL_CAP));
  return {
    whoami: {
      user: clean(parts.whoami.user, LABEL_CAP),
      agent: clean(parts.whoami.agent, LABEL_CAP),
      machine: clean(parts.whoami.machine, LABEL_CAP),
      space: name(parts.whoami.space),
    },
    hub: { address: parts.hub.address === null ? null : clean(parts.hub.address, LABEL_CAP), reachable: parts.hub.reachable },
    inbox: {
      count: parts.inbox.count,
      items: parts.inbox.items.slice(0, STATUS_LIMITS.inboxItems).map((i) => ({
        name: clean(i.name, STATUS_LIMITS.name),
        version: i.version,
        from: clean(i.from, LABEL_CAP),
        created_at: i.created_at,
      })),
    },
    repoHandoffs: parts.repoHandoffs,
    bundles: parts.bundles,
    latestSession: parts.latestSession ? { agent: parts.latestSession.agent, label: parts.latestSession.label, time: parts.latestSession.time } : null,
  };
}

const when = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
const plural = (n: number, word: string): string => `${n} ${n === 1 ? word : `${word}s`}`;

/** The report as short labelled lines, one per fact; a hint first when there is no config at all. */
export function renderStatus(report: StatusReport, opts: RenderStatusOptions = {}): string {
  const { whoami, hub, inbox, repoHandoffs, bundles, latestSession } = report;
  const from = opts.inboxFrom ?? (hub.reachable ? 'hub' : 'repository');
  const lines: string[] = [];
  if (opts.noConfig) lines.push('No Baton config yet: run `baton up --local` for this machine, or `baton join <invite-url>` for a shared space.');
  lines.push(`You: ${whoami.user}/${whoami.agent}@${whoami.machine}`);
  lines.push(`Space: ${whoami.space ?? (hub.address === null ? 'none' : 'unknown')}`);
  lines.push(`Hub: ${hub.address === null ? 'no hub' : `${hub.address} (${hub.reachable ? 'reachable' : 'unreachable'})`}`);
  const names = inbox.items.map((i) => i.name);
  const more = inbox.count > names.length ? `, +${inbox.count - names.length} more` : '';
  const listed = names.length > 0 ? ` (${names.join(', ')}${more})` : '';
  lines.push(`Waiting for you: ${plural(inbox.count, 'handoff')}${from === 'repository' && inbox.count > 0 ? ' in this repository' : ''}${listed}`);
  lines.push(`Repository handoffs: ${repoHandoffs} (in .git/baton)`);
  lines.push(`Bundles: ${bundles} exported in this folder`);
  lines.push(`Latest session: ${latestSession ? `${latestSession.label}, ${latestSession.time ? when(latestSession.time) : 'time unknown'}` : 'none'}`);
  return lines.join('\n');
}
