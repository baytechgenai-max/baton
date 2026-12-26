import type { SpaceStats as HubSpaceStats } from 'baton-protocol';
import { HubClient } from './client.js';
import { LOCAL_SPACE, listLocalArtifacts } from './local.js';
import { capForMasking, maskSecrets } from './mask.js';
import { AGENT_LABEL } from './session.js';
import type { SessionAgent } from './session.js';
import { humanSize } from './server.js';

/**
 * The space at a glance: `baton space-stats`.
 *
 * Read-only: the stats of the space you are connected to, or of this repository's handoffs when no
 * hub is set up (or with `--local`). Through a hub it is the same two questions `baton whoami` and
 * `baton ls` ask: `GET /v1/space` for the space's own counts (live artifacts, versions, bytes) and
 * `GET /v1/artifacts?all_versions=1&limit=500` for the publisher, agent, activity and file-type
 * breakdowns. With no hub it reads this repository's local handoffs exactly as `baton ls` and
 * `baton pull` read them (`listLocalArtifacts`): each handoff is an artifact in the hub's shape.
 *
 * What it reports — a bundle here is one artifact in the space (one name, a handoff or a file):
 *  - bundles (live artifact names) and versions, with the total bytes;
 *  - publishers (distinct `user/agent@machine` that published a listed version), and the distinct
 *    users, agents and machines among them;
 *  - first and last activity: the oldest and newest publish among the listed versions;
 *  - the top file types (the extension from the artifact's name, e.g. `md`, or its MIME type when
 *    the name has none, e.g. `text/plain`), top publishers and top agents, each by versions, then
 *    bundles, then bytes, capped at {@link SPACE_STATS_LIMITS.top}.
 *
 * A hub's listing is capped at 500 versions (the hub returns the newest 500); when the space has
 * more, the headline counts are still the hub's own and the breakdowns cover the listed versions,
 * which the text says and `--json` marks `truncated: true`.
 *
 * Privacy: counts, names of file types, identities and times only; secret-looking text and home
 * folders are masked (`maskSecrets`, home folders as `~`) and capped. No message, prompt, note or
 * file content is ever read or printed, and nothing is written, imported or published.
 */

/** Caps on what `baton space-stats` reads and prints. */
export const SPACE_STATS_LIMITS = {
  /** Versions asked of the hub's listing for the breakdowns (the hub caps a listing at 500). */
  listed: 500,
  /** Entries kept in each top list (publishers, agents, file types). */
  top: 10,
  /** Longest space name or hub address kept. */
  space: 100,
  /** Longest publisher identity (`user/agent@machine`) or agent id kept. */
  who: 100,
  /** Longest file-type label kept. */
  type: 60,
} as const;

/** Where the stats were read from: a hub's space, or this repository's local handoffs. */
export type SpaceStatsSource = 'hub' | 'local';

/** One artifact version as the stats read it: the fields a hub listing and the no-hub listing both give. */
export interface SpaceStatsArtifact {
  name: string;
  version: number;
  /** Size in bytes of the stored content. */
  size: number;
  mime: string;
  author: { user: string; agent: string; machine: string };
  created_at: string;
}

/** Exact headline counts: the hub's own (`SpaceStats`) when it gave them. */
export interface SpaceStatsTotals {
  artifacts: number;
  versions: number;
  bytes: number;
}

export interface SpaceStatsInput {
  source: SpaceStatsSource;
  /** The space's name (`local` with no hub). */
  space: string;
  /** The hub's address when read through a hub; null locally. */
  hub?: string | null;
  /** Every listed artifact version. */
  artifacts: readonly SpaceStatsArtifact[];
  /** Exact counts when the hub gave them; computed from `artifacts` when absent. */
  totals?: SpaceStatsTotals;
  /** True when the listing stopped at the cap: the breakdowns cover the listed versions only. */
  truncated?: boolean;
}

/** One publisher's totals among the listed versions. */
export interface SpacePublisherStats {
  /** `user/agent@machine`, masked and capped. */
  who: string;
  /** Distinct artifact names it published. */
  bundles: number;
  versions: number;
  bytes: number;
  /** Its earliest publish among the listed versions (ISO), or null when none has a time. */
  first: string | null;
  /** Its latest publish among the listed versions (ISO), or null when none has a time. */
  last: string | null;
}

/** One agent's totals among the listed versions. */
export interface SpaceAgentStats {
  /** The agent id, masked and capped. */
  agent: string;
  /** The agent as people read it ("Claude Code"), else the masked id. */
  label: string;
  bundles: number;
  versions: number;
  bytes: number;
}

/** One file type's totals among the listed versions. */
export interface SpaceFileTypeStats {
  /** Extension from the artifact's name (e.g. `md`), else its MIME type (e.g. `text/plain`). */
  type: string;
  bundles: number;
  versions: number;
  bytes: number;
}

/** The stats as `--json` prints them, in this key order. */
export interface SpaceStatsReport {
  source: SpaceStatsSource;
  /** The space's name, masked and capped (`local` with no hub). */
  space: string;
  /** The hub's address, masked and capped; null locally. */
  hub: string | null;
  /** Live artifacts: the bundle count, one per name. */
  artifacts: number;
  /** Live versions across all names. */
  versions: number;
  bytes: number;
  /** Distinct publishers (`user/agent@machine`) among the listed versions. */
  publishers: number;
  /** Distinct users, agents and machines among those publishers. */
  users: number;
  agents: number;
  machines: number;
  /** The oldest and newest publish among the listed versions (ISO), or null when none has a time. */
  first_activity: string | null;
  last_activity: string | null;
  top_publishers: SpacePublisherStats[];
  top_agents: SpaceAgentStats[];
  top_file_types: SpaceFileTypeStats[];
  /** True when the listing stopped at the cap and more versions exist than were listed. */
  truncated: boolean;
  /** Versions the breakdowns cover (the number listed). */
  listed: number;
}

/** The `--space` flag, if any. */
export interface SpaceStatsOptions {
  /** The space named with `--space`: `local` (this repository) when local, or the token's space name or id on a hub. */
  space?: string;
}

const L = SPACE_STATS_LIMITS;

/** Masked, collapsed and capped text, as in the brief, the timeline, the digest and the board. */
function clean(text: string, cap: number): string {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\s+/g, ' ').trim());
  if (m.text.length <= cap && !pre.cut) return m.text;
  return `${m.text.slice(0, cap - 1).trimEnd()}…`;
}

/** Any `scheme://user:password@` in a hub address loses the credentials before it is shown. */
function redact(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1***@');
}

/**
 * The file type of an artifact: the extension of its name (lowercased, e.g. `md`, `json`, `png`;
 * at most 12 letters or digits after the last dot, and not a leading dot), else its MIME type
 * without parameters (e.g. `text/plain`, `text/markdown`), else `unknown`. Pure.
 */
export function spaceFileType(name: string, mime: string | undefined): string {
  const base = name.slice(name.lastIndexOf('/') + 1).toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot > 0) {
    const ext = base.slice(dot + 1);
    if (/^[a-z0-9]{1,12}$/.test(ext)) return ext;
  }
  const m = (mime ?? '').split(';')[0]!.trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(m)) return clean(m, L.type);
  return 'unknown';
}

interface Group {
  bundles: Set<string>;
  versions: number;
  bytes: number;
  first: string | null;
  firstMs: number;
  last: string | null;
  lastMs: number;
}

function newGroup(): Group {
  return { bundles: new Set(), versions: 0, bytes: 0, first: null, firstMs: Infinity, last: null, lastMs: -Infinity };
}

function addTo(g: Group, a: SpaceStatsArtifact): void {
  g.bundles.add(a.name);
  g.versions++;
  g.bytes += a.size;
  const ms = Date.parse(a.created_at);
  if (!Number.isFinite(ms)) return;
  if (ms < g.firstMs) {
    g.firstMs = ms;
    g.first = a.created_at;
  }
  if (ms > g.lastMs) {
    g.lastMs = ms;
    g.last = a.created_at;
  }
}

/** Biggest first: versions, then bundles, then bytes, then the name. */
function compareGroups(a: Group, aName: string, b: Group, bName: string): number {
  return b.versions - a.versions || b.bundles.size - a.bundles.size || b.bytes - a.bytes || (aName < bName ? -1 : aName > bName ? 1 : 0);
}

function agentLabel(agent: string): string {
  return (AGENT_LABEL as Record<string, string | undefined>)[agent as SessionAgent] ?? clean(agent, L.who);
}

/**
 * Build the stats from the listed artifact versions. Pure: no I/O.
 *
 * `artifacts`, `versions` and `bytes` come from `input.totals` when given (the hub's own counts),
 * else from the listing. Everything else is the listing: distinct publishers by the raw
 * `user/agent@machine` (masked only for display), users/agents/machines, the oldest and newest
 * publish, and the top publishers, agents and file types — each by versions, then bundles, then
 * bytes, ties by name — capped at {@link SPACE_STATS_LIMITS.top}.
 */
export function buildSpaceStats(input: SpaceStatsInput): SpaceStatsReport {
  const pub = new Map<string, Group>();
  const ag = new Map<string, Group>();
  const ft = new Map<string, Group>();
  const users = new Set<string>();
  const agents = new Set<string>();
  const machines = new Set<string>();
  const names = new Set<string>();
  let listedBytes = 0;
  let first: string | null = null;
  let firstMs = Infinity;
  let last: string | null = null;
  let lastMs = -Infinity;

  for (const a of input.artifacts) {
    names.add(a.name);
    listedBytes += a.size;
    const ms = Date.parse(a.created_at);
    if (Number.isFinite(ms)) {
      if (ms < firstMs) {
        firstMs = ms;
        first = a.created_at;
      }
      if (ms > lastMs) {
        lastMs = ms;
        last = a.created_at;
      }
    }
    const { user, agent, machine } = a.author;
    users.add(user);
    agents.add(agent);
    machines.add(machine);

    const whoKey = `${user}/${agent}@${machine}`;
    let p = pub.get(whoKey);
    if (!p) {
      p = newGroup();
      pub.set(whoKey, p);
    }
    addTo(p, a);

    let g = ag.get(agent);
    if (!g) {
      g = newGroup();
      ag.set(agent, g);
    }
    addTo(g, a);

    const type = spaceFileType(a.name, a.mime);
    let f = ft.get(type);
    if (!f) {
      f = newGroup();
      ft.set(type, f);
    }
    addTo(f, a);
  }

  const topPublishers = [...pub.entries()]
    .sort(([an, a], [bn, b]) => compareGroups(a, an, b, bn))
    .slice(0, L.top)
    .map(([who, g]) => ({
      who: clean(who, L.who),
      bundles: g.bundles.size,
      versions: g.versions,
      bytes: g.bytes,
      first: g.first,
      last: g.last,
    }));
  const topAgents = [...ag.entries()]
    .sort(([an, a], [bn, b]) => compareGroups(a, an, b, bn))
    .slice(0, L.top)
    .map(([agent, g]) => ({
      agent: clean(agent, L.who),
      label: agentLabel(agent),
      bundles: g.bundles.size,
      versions: g.versions,
      bytes: g.bytes,
    }));
  const topFileTypes = [...ft.entries()]
    .sort(([an, a], [bn, b]) => compareGroups(a, an, b, bn))
    .slice(0, L.top)
    .map(([type, g]) => ({ type, bundles: g.bundles.size, versions: g.versions, bytes: g.bytes }));

  const totals = input.totals;
  return {
    source: input.source,
    space: clean(input.space, L.space),
    hub: input.hub ? clean(redact(input.hub), L.space) : null,
    artifacts: totals?.artifacts ?? names.size,
    versions: totals?.versions ?? input.artifacts.length,
    bytes: totals?.bytes ?? listedBytes,
    publishers: pub.size,
    users: users.size,
    agents: agents.size,
    machines: machines.size,
    first_activity: first,
    last_activity: last,
    top_publishers: topPublishers,
    top_agents: topAgents,
    top_file_types: topFileTypes,
    truncated: Boolean(input.truncated),
    listed: input.artifacts.length,
  };
}

/**
 * The stats of this repository's local handoffs (the space `local`): with no hub set up or with
 * `--local`, the handoffs `baton ls` and `baton pull` read in this repository's store
 * (`.git/baton/handoffs/`), as artifacts in the hub's shape (`listLocalArtifacts`). `--space`
 * may be omitted or name `local`; anything else is refused rather than guessed at.
 */
export async function runLocalSpaceStats(repoDir: string, opts: SpaceStatsOptions = {}): Promise<SpaceStatsReport> {
  const space = opts.space?.trim();
  if (space !== undefined && space !== LOCAL_SPACE) {
    throw new Error(
      `Unknown space "${opts.space}": baton space-stats reads this repository's local store (space "${LOCAL_SPACE}") when no hub is set up or with --local; a hub's space is read through the hub.`,
    );
  }
  const listed = await listLocalArtifacts(repoDir, { all_versions: true, limit: L.listed });
  return buildSpaceStats({
    source: 'local',
    space: LOCAL_SPACE,
    hub: null,
    artifacts: listed.artifacts,
    truncated: listed.seq > listed.artifacts.length,
  });
}

/**
 * The stats of the hub's space, read in one round: the space's own counts (`GET /v1/space`, as
 * `baton whoami` asks) and the newest {@link SPACE_STATS_LIMITS.listed} versions
 * (`GET /v1/artifacts?all_versions=1&limit=500`, as `baton ls --all-versions` lists them), sent
 * together. `--space` may name the token's space (its name or id) or be omitted; `local` is this
 * repository's handoffs, read with `--local`, not a hub space, and any other name is an error.
 */
export async function runHubSpaceStats(client: HubClient, opts: SpaceStatsOptions = {}): Promise<SpaceStatsReport> {
  const want = opts.space?.trim();
  if (want === LOCAL_SPACE) {
    throw new Error('Space "local" is this repository\'s handoffs, not a hub space. Pass --local to read them while a hub is set up.');
  }
  const [overview, listed] = await Promise.all([
    client.space(),
    client.list({ all_versions: true, limit: L.listed }),
  ]);
  if (want !== undefined && want !== overview.space.name && want !== overview.space.id) {
    throw new Error(`Unknown space "${opts.space}": this token reads space "${overview.space.name}" (${overview.space.id}) on ${overview.hub}.`);
  }
  const totals: HubSpaceStats = overview.stats;
  return buildSpaceStats({
    source: 'hub',
    space: overview.space.name,
    hub: overview.hub,
    artifacts: listed.artifacts,
    totals: { artifacts: totals.artifacts, versions: totals.versions, bytes: totals.bytes },
    truncated: totals.versions > listed.artifacts.length,
  });
}

const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;
const when = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
const countLine = (g: { bundles: number; versions: number; bytes: number }): string =>
  `${plural(g.bundles, 'bundle')}, ${plural(g.versions, 'version')}, ${humanSize(g.bytes)}`;

/** The stats as text: the space line, the totals, then the top file types, publishers and agents. */
export function renderSpaceStats(report: SpaceStatsReport): string {
  const R = report;
  const head =
    R.source === 'hub'
      ? `Space "${R.space}"${R.hub ? ` on ${R.hub}` : ''} (hub)`
      : 'Local space (this repository\'s handoffs, .git/baton/handoffs)';
  if (R.artifacts === 0 && R.versions === 0) return `${head}\n  ${R.source === 'hub' ? 'No artifacts yet.' : 'No handoffs yet.'}`;
  const out: string[] = [
    head,
    `  Bundles      ${R.artifacts} (${plural(R.versions, 'version')}, ${humanSize(R.bytes)})`,
    `  Publishers   ${R.publishers} (${plural(R.users, 'user')}, ${plural(R.agents, 'agent')}, ${plural(R.machines, 'machine')})`,
    `  Activity     ${R.first_activity && R.last_activity ? `${when(R.first_activity)} → ${when(R.last_activity)}` : 'unknown'}`,
  ];
  if (R.truncated) out.push(`  Note         breakdowns cover the newest ${R.listed} of ${plural(R.versions, 'version')}`);
  const section = (title: string, rows: { name: string; line: string }[]): void => {
    if (rows.length === 0) return;
    const width = Math.max(...rows.map((r) => r.name.length));
    out.push(`  ${title}`);
    for (const r of rows) out.push(`    ${r.name.length >= width ? `${r.name}  ` : r.name.padEnd(width + 2)}${r.line}`);
  };
  section('Top file types', R.top_file_types.map((f) => ({ name: f.type, line: countLine(f) })));
  section('Top publishers', R.top_publishers.map((p) => ({ name: p.who, line: countLine(p) })));
  section('Top agents', R.top_agents.map((a) => ({ name: a.label, line: countLine(a) })));
  return out.join('\n');
}
