/**
 * Gallery route: the selection, compare, tab and search state that a link can
 * carry, e.g. `/?artifact=art_x&compare=3` or `/?view=inbox`.
 *
 * Same rules as the display config in `config.ts`: a valid URL value wins,
 * an invalid one is dropped rather than breaking the page, and the defaults
 * (nothing selected, the "All" tab, no search) are never written to the URL.
 * Unlike display preferences, a route is not persisted to storage: it
 * describes what one link points at, not how a viewer likes to see things.
 *
 * Tokens never appear here. A deep link opens only for someone who already
 * holds access to the space.
 */
import { QUICK_KINDS, QUICK_STATES, TAG_RE, type QuickState } from '../filter';
import type { Kind } from '../types';
import { DEFAULT_UI, uiQuery, type UiConfig } from './config';

export type RouteView = 'all' | 'inbox';

export interface GalleryRoute {
  /** Selected artifact id (any version, not only the latest). */
  artifact?: string;
  /** Compare the selected artifact with this version of the same name. */
  compare?: number;
  /** Omitted means "all". */
  view?: RouteView;
  /** Search text; omitted means none. */
  q?: string;
  /** Publisher filter (user, agent or machine name); omitted means everyone. */
  by?: string;
  /** Quick filter: handoff status (a handoff waiting for pickup, or picked up). */
  state?: QuickState;
  /** Quick filter: artifact kind. */
  kind?: Kind;
  /** Quick filter: one tag (lowercase, as the hub stores it). */
  tag?: string;
}

export const ROUTE_KEYS = ['view', 'q', 'by', 'state', 'kind', 'tag', 'artifact', 'compare'] as const;

const ARTIFACT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_Q = 200;
const MAX_BY = 64;
const MAX_VERSION = 1_000_000;

export function isArtifactId(value: unknown): value is string {
  return typeof value === 'string' && ARTIFACT_ID.test(value);
}

function parseVersion(raw: string | null): number | undefined {
  if (!raw || !/^[1-9][0-9]{0,6}$/.test(raw)) return undefined;
  const n = Number(raw);
  return n <= MAX_VERSION ? n : undefined;
}

/** Read a route from a query string; anything invalid is dropped. */
export function parseRoute(search: string): GalleryRoute {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return {};
  }
  const route: GalleryRoute = {};
  const view = params.get('view');
  if (view === 'inbox') route.view = 'inbox';
  const q = params.get('q')?.trim();
  if (q) route.q = q.slice(0, MAX_Q);
  const by = params.get('by')?.trim();
  if (by) route.by = by.slice(0, MAX_BY);
  const state = params.get('state');
  if (state && (QUICK_STATES as readonly string[]).includes(state)) route.state = state as QuickState;
  const kind = params.get('kind');
  if (kind && (QUICK_KINDS as readonly string[]).includes(kind)) route.kind = kind as Kind;
  const tag = params.get('tag')?.trim().toLowerCase();
  if (tag && TAG_RE.test(tag)) route.tag = tag;
  const artifact = params.get('artifact');
  if (isArtifactId(artifact)) {
    route.artifact = artifact;
    // A compare without a selection means nothing; drop it.
    const compare = parseVersion(params.get('compare'));
    if (compare !== undefined) route.compare = compare;
  }
  return route;
}

/** Query parameters for a route, defaults omitted, in a stable order. */
export function routeQuery(route: GalleryRoute): string {
  const params = new URLSearchParams();
  if (route.view === 'inbox') params.set('view', 'inbox');
  if (route.q) params.set('q', route.q.slice(0, MAX_Q));
  if (route.by) params.set('by', route.by.slice(0, MAX_BY));
  if (route.state && (QUICK_STATES as readonly string[]).includes(route.state)) params.set('state', route.state);
  if (route.kind && (QUICK_KINDS as readonly string[]).includes(route.kind)) params.set('kind', route.kind);
  if (route.tag && TAG_RE.test(route.tag)) params.set('tag', route.tag);
  if (route.artifact && isArtifactId(route.artifact)) {
    params.set('artifact', route.artifact);
    if (route.compare && Number.isInteger(route.compare) && route.compare > 0) params.set('compare', String(route.compare));
  }
  return params.toString();
}

/** The full shareable query: display choices first, then the route. */
export function galleryQuery(ui: UiConfig = DEFAULT_UI, route: GalleryRoute = {}): string {
  return [uiQuery(ui), routeQuery(route)].filter(Boolean).join('&');
}

/**
 * Replace the route part of an existing query and keep everything else as it
 * is. Selecting an artifact must not copy the viewer's stored display
 * preferences into a link they are about to share; only choices already in
 * the URL (or made in the View menu) stay there.
 */
export function withRoute(search: string, route: GalleryRoute): string {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    params = new URLSearchParams();
  }
  for (const key of ROUTE_KEYS) params.delete(key);
  return [params.toString(), routeQuery(route)].filter(Boolean).join('&');
}

export function sameRoute(a: GalleryRoute, b: GalleryRoute): boolean {
  return routeQuery(a) === routeQuery(b);
}
