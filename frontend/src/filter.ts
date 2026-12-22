/**
 * Who published what: the identity filter (`by`) and the text search, shared
 * by the data adapters and the gallery so every surface narrows the same way.
 */
import type { Artifact, Identity } from './types';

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
