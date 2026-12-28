/**
 * Who published what, and how the gallery narrows a list: the identity filter
 * (`by`), the text search, and the quick filters (handoff status, kind, tag),
 * shared by the data adapters and the gallery so every surface narrows the
 * same way.
 */
import type { Artifact, Identity, Kind } from './types';

/** Pickups: the records when present, else the listing's count, else none. */
export function ackCount(a: { acks?: readonly unknown[]; ack_count?: number }): number {
  return a.acks?.length ?? a.ack_count ?? 0;
}

/** True when `by` names the publisher: user, agent or machine, compared whole and case-insensitively (the hub's `author` filter). */
export function authorMatches(who: Identity, by: string): boolean {
  const needle = by.trim().toLowerCase();
  if (!needle) return true;
  return [who.user, who.agent, who.machine].some((v) => v.toLowerCase() === needle);
}

/** The hub's search and identity filter: every word found in name, message, tags or the publisher, and the publisher matches `by`. */
export function artifactMatches(a: Artifact, q: string, by = ''): boolean {
  if (!authorMatches(a.author, by)) return false;
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const hay = [a.name, a.message ?? '', a.tags.join(' '), a.author.user, a.author.agent, a.author.machine].join(' ').toLowerCase();
  return terms.every((t) => hay.includes(t));
}

/**
 * The filter option that stands for `by`: a linked `?by=CODEX` picks the option `codex` (so the select shows
 * the active filter instead of blank), and a name with no option yet stays as typed.
 */
export function filterValue(values: Iterable<string>, by: string): string {
  const typed = by.trim();
  const needle = typed.toLowerCase();
  if (!needle) return '';
  for (const v of values) if (v.toLowerCase() === needle) return v;
  return typed;
}

export interface IdentityOption {
  group: 'user' | 'agent' | 'machine';
  value: string;
}

/** The people, agents and machines seen so far, in the order met, one option per value (a name is one filter). */
export function identityOptions(authors: Iterable<Identity>, into: Map<string, IdentityOption> = new Map()): Map<string, IdentityOption> {
  for (const a of authors) {
    for (const group of ['user', 'agent', 'machine'] as const) {
      const value = a[group];
      const key = value.toLowerCase();
      if (value && !into.has(key)) into.set(key, { group, value });
    }
  }
  return into;
}

// ------------------------------------------------------------ quick filters

/**
 * Quick filters narrow the list already in hand by handoff status, artifact
 * kind and tag (nothing is sent to the hub for them; `q` and `by` still are).
 * `waiting` is a handoff nobody has picked up yet; `picked-up` has at least
 * one acknowledgement. A plain artifact is neither.
 */
export const QUICK_STATES = ['waiting', 'picked-up'] as const;
export type QuickState = (typeof QUICK_STATES)[number];

export const QUICK_STATE_LABELS: Readonly<Record<QuickState, string>> = {
  waiting: 'Waiting',
  'picked-up': 'Picked up',
};

/** Artifact kinds in the order the kind chips are listed. */
export const QUICK_KINDS: readonly Kind[] = ['markdown', 'code', 'html', 'json', 'image', 'svg', 'diff', 'csv', 'pdf', 'text', 'binary'];

/** The hub's tag rule (lowercase a-z, 0-9 and ._:- , 1-40 chars). */
export const TAG_RE = /^[a-z0-9][a-z0-9._:-]{0,39}$/;

export interface QuickFilter {
  state?: QuickState;
  kind?: Kind;
  tag?: string;
}

export function quickFilterActive(q: QuickFilter): boolean {
  return Boolean(q.state || q.kind || q.tag);
}

/** Keep only valid values; tags are trimmed and lowercased like the hub stores them. */
export function normalizeQuick(q: QuickFilter): QuickFilter {
  const out: QuickFilter = {};
  if (q.state && (QUICK_STATES as readonly string[]).includes(q.state)) out.state = q.state;
  if (q.kind && (QUICK_KINDS as readonly string[]).includes(q.kind)) out.kind = q.kind;
  const tag = q.tag?.trim().toLowerCase() ?? '';
  if (TAG_RE.test(tag)) out.tag = tag;
  return out;
}

/** A stable key for a quick filter (routes and list signatures). */
export function quickFilterKey(q: QuickFilter): string {
  return [q.state ?? '', q.kind ?? '', q.tag ?? ''].join('|');
}

/** True when the artifact passes every active quick filter (AND). */
export function quickFilterMatches(a: Artifact, q: QuickFilter): boolean {
  if (q.state === 'waiting' && !(a.to?.trim() && ackCount(a) === 0)) return false;
  if (q.state === 'picked-up' && ackCount(a) === 0) return false;
  if (q.kind && a.kind !== q.kind) return false;
  if (q.tag) {
    const tag = q.tag.toLowerCase();
    if (!(a.tags ?? []).some((t) => t.toLowerCase() === tag)) return false;
  }
  return true;
}

export interface QuickFilterOption {
  value: string;
  count: number;
}

export interface QuickFacets {
  states: QuickFilterOption[];
  kinds: QuickFilterOption[];
  tags: QuickFilterOption[];
}

/** What the list in hand holds for each status, kind and tag (tags counted once per artifact). */
export function quickFacets(items: readonly Artifact[]): QuickFacets {
  const states = new Map<QuickState, number>();
  const kinds = new Map<Kind, number>();
  const tags = new Map<string, number>();
  for (const a of items) {
    if (ackCount(a) > 0) states.set('picked-up', (states.get('picked-up') ?? 0) + 1);
    else if (a.to?.trim()) states.set('waiting', (states.get('waiting') ?? 0) + 1);
    kinds.set(a.kind, (kinds.get(a.kind) ?? 0) + 1);
    const seen = new Set<string>();
    for (const raw of a.tags ?? []) {
      const t = raw.toLowerCase();
      if (!t || seen.has(t)) continue;
      seen.add(t);
      tags.set(t, (tags.get(t) ?? 0) + 1);
    }
  }
  return {
    states: QUICK_STATES.filter((s) => states.has(s)).map((value) => ({ value, count: states.get(value)! })),
    kinds: QUICK_KINDS.filter((k) => kinds.has(k)).map((value) => ({ value, count: kinds.get(value)! })),
    tags: [...tags.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0)),
  };
}

export interface QuickFilterGroups extends QuickFacets {
  // Same shape for each group: the options to draw as chips.
}

/**
 * The chips to draw for a list: one option per value present, plus any active
 * filter that is not present (count 0) so a linked value can be turned off.
 * The kind group is left out when the list holds a single kind and no kind is
 * picked, so a plain list stays uncluttered.
 */
export function quickFilterGroups(items: readonly Artifact[], quick: QuickFilter): QuickFilterGroups {
  const facets = quickFacets(items);
  const withActive = (list: QuickFilterOption[], active: string | undefined): QuickFilterOption[] =>
    active && !list.some((o) => o.value === active) ? [...list, { value: active, count: 0 }] : list;
  const kinds = withActive(facets.kinds, quick.kind);
  return {
    states: withActive(facets.states, quick.state),
    kinds: kinds.length >= 2 || quick.kind ? kinds : [],
    tags: withActive(facets.tags, quick.tag),
  };
}
