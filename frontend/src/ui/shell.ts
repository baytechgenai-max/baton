/**
 * The gallery shell: header (brand, space name, stats), toolbar (search, tabs,
 * view menu, refresh), the two panes and the status line.
 *
 * Props in, callbacks out, named element references back. The controller
 * fills the regions; the shell owns only their markup and the tab state's
 * presentation.
 *
 * DOM contract: .baton[data-role="gallery"][data-surface] >
 *   header[data-role="header"] > h1.brand > [data-role="space"]; [data-role="stats"]
 *   [data-role="toolbar"] > [data-role="search"], [data-role="tab"][data-view]*,
 *     [data-role="filter-by"], [data-role="inbox-count"], [data-role="refresh"]
 *   (props.quickFilters: the quick filter bar, ui/quick-filters)
 *   .panes[role="main"] > ul[data-role="list"][aria-label="Artifacts"],
 *     section[data-role="detail"][aria-label="Preview"]
 *   [data-role="status"]
 */
import { el } from '../render';
import type { SurfaceId } from './presets';

export type ListView = 'all' | 'inbox';

export interface ShellProps {
  surface: SurfaceId;
  /** The view menu's element (layout, density, theme), placed in the toolbar. */
  viewMenu: HTMLElement;
  /** The quick filter bar (ui/quick-filters), between the toolbar and the panes. */
  quickFilters: HTMLElement;
  onSearch(value: string): void;
  onTab(view: ListView): void;
  onFilter(by: string): void;
  onRefresh(): void;
}

export interface Shell {
  root: HTMLElement;
  space: HTMLElement;
  stats: HTMLElement;
  list: HTMLUListElement;
  detail: HTMLElement;
  status: HTMLElement;
  inboxCount: HTMLElement;
  search: HTMLInputElement;
  /** The publisher filter (everyone, or one user, agent or machine). */
  filter: HTMLSelectElement;
  /** Show which list is open. */
  setTab(view: ListView): void;
}

export function galleryShell(props: ShellProps): Shell {
  const space = el('span', { class: 'space', 'data-role': 'space' });
  const stats = el('div', { class: 'stats', 'data-role': 'stats' });
  // Named regions, so a screen reader's landmark and list navigation can tell them apart.
  const list = el('ul', { class: 'list', 'aria-label': 'Artifacts', 'data-role': 'list' });
  const detail = el('section', { class: 'detail', 'aria-label': 'Preview', 'data-role': 'detail' });
  const status = el('div', { class: 'status', role: 'status', 'aria-live': 'polite', 'data-role': 'status' });
  const inboxCount = el('span', { class: 'count', 'data-role': 'inbox-count' });
  const search = el('input', {
    type: 'search',
    placeholder: 'Search name, message, tag, author',
    'aria-label': 'Search artifacts',
    'data-role': 'search',
  });
  search.addEventListener('input', () => props.onSearch(search.value.trim()));
  const tabs: Record<ListView, HTMLButtonElement> = {
    all: el('button', { class: 'tab on', type: 'button', 'data-role': 'tab', 'data-view': 'all', 'aria-pressed': 'true' }, 'All'),
    inbox: el('button', { class: 'tab', type: 'button', 'data-role': 'tab', 'data-view': 'inbox', 'aria-pressed': 'false' }, 'For me', inboxCount),
  };
  tabs.all.addEventListener('click', () => props.onTab('all'));
  tabs.inbox.addEventListener('click', () => props.onTab('inbox'));
  const reload = el('button', { class: 'ghost', type: 'button', title: 'Refresh', 'aria-label': 'Refresh', 'data-role': 'refresh' }, '↻');
  reload.addEventListener('click', () => props.onRefresh());
  const filter = el('select', { class: 'tab filter', 'aria-label': 'Filter by user, agent or machine', 'data-role': 'filter-by' });
  filter.addEventListener('change', () => props.onFilter(filter.value));

  const root = el(
    'div',
    { class: 'baton', 'data-role': 'gallery', 'data-surface': props.surface },
    el(
      'header',
      { class: 'bar', 'data-role': 'header' },
      // The page's one h1 ("Baton <space>"); the open artifact's title is an h2 below it.
      el('h1', { class: 'brand' }, el('span', { class: 'logo', 'aria-hidden': 'true' }, '⇄'), el('b', {}, 'Baton'), space),
      stats,
    ),
    el('div', { class: 'tools', 'data-role': 'toolbar' }, search, tabs.all, tabs.inbox, filter, props.viewMenu, reload),
    props.quickFilters,
    el('div', { class: 'panes', role: 'main' }, list, detail),
    status,
  );

  return {
    root,
    space,
    stats,
    list,
    detail,
    status,
    inboxCount,
    search,
    filter,
    setTab(view) {
      for (const id of ['all', 'inbox'] as const) {
        tabs[id].className = id === view ? 'tab on' : 'tab';
        tabs[id].setAttribute('aria-pressed', id === view ? 'true' : 'false');
      }
    },
  };
}
