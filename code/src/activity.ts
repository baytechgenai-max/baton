import type { ActivityAction, ActivityEvent, ActivityResponse } from 'baton-protocol';
import { capForMasking, maskSecrets } from './mask.js';

/**
 * The space's activity as a chronological timeline: `baton activity`.
 *
 * Reads the hub's stored event log for the token's space (`GET /v1/activity`, which replays
 * the space's append-only `log.jsonl`) and lists, oldest first, who published, acknowledged
 * or deleted an artifact and who joined, with when and what:
 *
 *  - `published`: the artifact name and version, and the addressee when the publish named one;
 *  - `acked`: the artifact name and version and the note, when one was left;
 *  - `deleted`: the artifact name and version;
 *  - `joined`: the first time this identity appears in the log (the log has no join record,
 *    so joining is derived from that first activity), with no artifact.
 *
 * Shares and unshares carry no actor or time in the log and are not listed. Read-only: this
 * never writes, publishes or acknowledges anything. Kept apart from `baton timeline`, which
 * lists this folder's agent sessions, and from `baton history`, `baton digest` and
 * `baton board`, which read one artifact's versions or the repository's local store.
 *
 * Privacy as in the brief and the other read-only commands: identities, names, addressees
 * and notes are masked (`maskSecrets`, home folders as `~`) and capped.
 */

export const ACTIVITY_ACTIONS: readonly ActivityAction[] = ['joined', 'published', 'acked', 'deleted'];

/** Caps on what an activity line carries. */
export const ACTIVITY_LIMITS = {
  /** Longest space id kept. */
  id: 80,
  /** Longest space name kept. */
  space: 100,
  /** Longest artifact name kept. */
  name: 100,
  /** Longest identity (`user/agent@machine`) kept. */
  who: 100,
  /** Longest addressee list kept. */
  to: 100,
  /** Longest acknowledgement note kept. */
  note: 200,
  /** Longest timestamp text kept. */
  at: 40,
} as const;

/** One activity entry, masked and capped, as `--json` lists it. */
export interface ActivityItem {
  action: ActivityAction;
  /** When it happened (ISO 8601, as the log recorded it). */
  at: string;
  /** Who did it: `user/agent@machine`, masked. */
  actor: string;
  /** Artifact name, for published, acked and deleted. */
  name?: string;
  /** Artifact version, for published, acked and deleted. */
  version?: number;
  /** Addressee(s) a publish named, masked. */
  to?: string;
  /** Note the acknowledgement carried, masked. */
  note?: string;
}

/** The `--json` report: the space, the events oldest first, and how many there are in all. */
export interface ActivityReport {
  space: { id: string; name: string };
  events: ActivityItem[];
  /** Every event in the space's log; `events` holds the newest `limit` of them when one is given. */
  total: number;
}

export interface ActivityOptions {
  /** Keep only the newest N events (still oldest first). Positive whole number. */
  limit?: number;
}

const L = ACTIVITY_LIMITS;

/** Masked, collapsed and capped text, as in the brief and the other read-only commands. */
function clean(text: string, cap: number): string {
  const pre = capForMasking(text, cap * 32);
  const m = maskSecrets(pre.text.replace(/\s+/g, ' ').trim());
  if (m.text.length <= cap && !pre.cut) return m.text;
  return `${m.text.slice(0, cap - 1).trimEnd()}…`;
}

/** `user/agent@machine`, masked and capped. */
export function activityWho(who: ActivityEvent['actor']): string {
  const label = who && typeof who === 'object' ? `${who.user}/${who.agent}@${who.machine}` : 'unknown/unknown@unknown';
  return clean(label, L.who);
}

/** One event as the report lists it: the fields an action does not carry are left out. */
function toItem(e: ActivityEvent): ActivityItem {
  const name = typeof e.name === 'string' && e.name ? clean(e.name, L.name) : undefined;
  const version = typeof e.version === 'number' && Number.isInteger(e.version) ? e.version : undefined;
  const to = typeof e.to === 'string' && e.to ? clean(e.to, L.to) : undefined;
  const note = typeof e.note === 'string' && e.note ? clean(e.note, L.note) : undefined;
  const artifact = e.action === 'published' || e.action === 'acked' || e.action === 'deleted';
  return {
    action: e.action,
    at: clean(typeof e.at === 'string' ? e.at : '', L.at),
    actor: activityWho(e.actor),
    ...(artifact && name ? { name } : {}),
    ...(artifact && name && version !== undefined ? { version } : {}),
    ...(e.action === 'published' && to ? { to } : {}),
    ...(e.action === 'acked' && note ? { note } : {}),
  };
}

function checkLimit(limit: number | undefined): number | undefined {
  if (limit === undefined) return undefined;
  if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive whole number.');
  return limit;
}

/**
 * Mask and cap a space's activity, keeping the newest `limit` events when one is given
 * (they stay oldest first). Pure: no I/O. `total` is every event in the log.
 */
export function buildActivity(res: ActivityResponse, opts: ActivityOptions = {}): ActivityReport {
  const limit = checkLimit(opts.limit);
  const items = res.events.map(toItem);
  const events = limit !== undefined && items.length > limit ? items.slice(items.length - limit) : items;
  return {
    space: { id: clean(typeof res.space?.id === 'string' ? res.space.id : '', L.id), name: clean(typeof res.space?.name === 'string' ? res.space.name : '', L.space) },
    events,
    total: items.length,
  };
}

/** The artifact an event acted on: `name vN`, or `name` when the log gave no version. */
function artifactText(item: ActivityItem): string {
  if (!item.name) return '';
  return item.version !== undefined ? `${item.name} v${item.version}` : item.name;
}

/** What an event acted on, as the text line ends: empty for a join. */
function detailText(item: ActivityItem): string {
  switch (item.action) {
    case 'joined':
      return '';
    case 'published':
      return `${artifactText(item)}${item.to ? ` -> ${item.to}` : ''}`;
    case 'acked':
      return `${artifactText(item)}${item.note ? `  "${item.note}"` : ''}`;
    case 'deleted':
      return artifactText(item);
    default:
      return artifactText(item);
  }
}

/**
 * The activity as text: a header line with the space and event count, then one line per
 * event, oldest first: time, who, action, and the artifact (with addressee or note).
 * A space with nothing in its log prints `No activity in "NAME" yet.`
 */
export function renderActivity(report: ActivityReport): string {
  if (report.total === 0 || report.events.length === 0) return `No activity in "${report.space.name}" yet.`;
  const shown = report.events.length;
  const count = report.total === 1 ? '1 event' : `${report.total} events`;
  const header = shown < report.total ? `Activity in "${report.space.name}" (last ${shown} of ${count}):` : `Activity in "${report.space.name}" (${count}):`;
  const actorWidth = Math.max(...report.events.map((e) => e.actor.length));
  // The action column is as wide as the longest action name, whatever subset is shown, so
  // lines line up the same with or without --limit.
  const actionWidth = Math.max(...ACTIVITY_ACTIONS.map((a) => a.length));
  const lines = report.events.map((e) => {
    const head = `${e.at}  ${e.actor.padEnd(actorWidth)}  ${e.action.padEnd(actionWidth)}`;
    const detail = detailText(e);
    return detail ? `${head}  ${detail}` : head.trimEnd();
  });
  return [header, ...lines].join('\n');
}

/** What {@link runActivity} needs: the hub client's `activity` call. */
export interface ActivitySource {
  activity(): Promise<ActivityResponse>;
}

/** Read the space's activity from the hub's stored log and build the masked report. */
export async function runActivity(client: ActivitySource, opts: ActivityOptions = {}): Promise<ActivityReport> {
  checkLimit(opts.limit);
  return buildActivity(await client.activity(), opts);
}
