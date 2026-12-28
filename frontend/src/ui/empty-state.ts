/**
 * Empty states: the list placeholders (skeleton rows while the first snapshot
 * loads, "nothing here" with one way out, "cannot load yet" with Retry) and
 * the detail pane before anything is selected.
 *
 * `emptyListModel` is the pure half: what an empty list says and which single
 * recovery action it offers, given the view, the search and the surface hint.
 * The controller supplies the action's behaviour; the component only draws.
 *
 * DOM contract (additive; class names are unchanged and still style it):
 *   li.skeleton[data-role="skeleton"][aria-hidden="true"]                 x n
 *   li.empty[data-role="empty"][data-state="empty"|"unavailable"]
 *     > [data-role="empty-text"], button[data-role="empty-action"][data-action=<id>]?
 *   div.hint[data-role="detail-empty"]
 */
import { el } from '../render';

/** The recovery an empty list offers: back to all artifacts, clear the search, the publisher or the quick filters. */
export type EmptyActionId = 'browse-all' | 'clear-search' | 'clear-filter' | 'clear-quick-filters' | 'retry-connect';

export interface EmptyAction {
  id: EmptyActionId;
  label: string;
}

export interface EmptyListModel {
  text: string;
  action?: EmptyAction;
}

/**
 * What an empty list says: the quick filters, the inbox, a publisher filter and
 * a search each name their own way out. `quick` is the active quick filters as
 * one phrase (ui/quick-filters `quickSummary`), empty when none are picked.
 */
export function emptyListModel(view: 'all' | 'inbox', q: string, surfaceHint: string, by = '', quick = ''): EmptyListModel {
  if (quick) {
    const what = view === 'inbox' ? 'open handoffs for you' : 'artifacts';
    const from = by ? ` from ${by}` : '';
    return { text: `No ${what}${from} match ${quick}${q ? ' and that search' : ''}.`, action: { id: 'clear-quick-filters', label: 'Clear filters' } };
  }
  if (view === 'inbox' && by) return { text: `No open handoffs for you from ${by}.`, action: { id: 'clear-filter', label: 'Clear filter' } };
  if (view === 'inbox') return { text: 'No open handoffs for you.', action: { id: 'browse-all', label: 'Browse all artifacts' } };
  if (by) return { text: q ? `No artifacts from ${by} match that search.` : `No artifacts from ${by}.`, action: { id: 'clear-filter', label: 'Clear filter' } };
  if (q) return { text: 'No artifacts match that search.', action: { id: 'clear-search', label: 'Clear search' } };
  return { text: surfaceHint };
}

export interface EmptyStateProps extends EmptyListModel {
  /** `unavailable`: no data can arrive yet (no host, a host that does not answer). */
  state?: 'empty' | 'unavailable';
  onAction?: (id: EmptyActionId) => void;
}

/** One list item explaining an empty or unavailable list, with at most one action. */
export function emptyState(props: EmptyStateProps): HTMLLIElement {
  const li = el('li', { class: 'empty', 'data-role': 'empty', 'data-state': props.state ?? 'empty' }, props.text);
  const action = props.action;
  if (action) {
    const button = el('button', { type: 'button', class: 'btn', 'data-role': 'empty-action', 'data-action': action.id }, action.label);
    button.addEventListener('click', () => props.onAction?.(action.id));
    li.append(' ', button);
  }
  return li;
}

/** Placeholder rows while the first snapshot is on its way. */
export function skeletonRows(count = 3): HTMLLIElement[] {
  return Array.from({ length: count }, () =>
    el('li', { class: 'skeleton', 'data-role': 'skeleton', 'aria-hidden': 'true' }, el('span', { class: 'sk-line' }), el('span', { class: 'sk-line short' })),
  );
}

/** The detail pane before anything is selected. */
export function detailEmpty(text = 'Select an artifact to preview it.'): HTMLElement {
  return el('div', { class: 'hint', 'data-role': 'detail-empty' }, text);
}
