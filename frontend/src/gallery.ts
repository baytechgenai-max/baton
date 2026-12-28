import { isExternalLink, type Env } from './data/env';
import {
  authorMatches,
  filterValue,
  identityOptions,
  normalizeQuick,
  quickFilterActive,
  quickFilterGroups,
  quickFilterKey,
  quickFilterMatches,
  type IdentityOption,
  type QuickFilter,
  type QuickState,
} from './filter';
import { DetailFlow, type DetailPorts } from './flows/detail';
import { el, errorText } from './render';
import { actionBar, type ActionBar } from './ui/action-bar';
import { ackCount, artifactRow, setRowSelected } from './ui/artifact-row';
import { DEFAULT_UI, applyChrome, applyTheme, type UiConfig } from './ui/config';
import { detailHead } from './ui/detail-head';
import { detailPane } from './ui/detail-pane';
import { versionBar } from './ui/detail-versions';
import { detailEmpty, emptyListModel, emptyState, skeletonRows } from './ui/empty-state';
import type { LastUpdatedLine, lastUpdatedLine } from './ui/last-updated';
import { addressLabel, who } from './ui/identity';
import { onListKey, rowButtons, syncTabStops } from './ui/list-keys';
import { PRESETS, type SurfaceId, type SurfacePreset } from './ui/presets';
import { quickFilterBar, quickSummary, type QuickFilterBar, type QuickFilterKind } from './ui/quick-filters';
import { sameRoute, type GalleryRoute } from './ui/route';
import { galleryShell, type ListView } from './ui/shell';
import { capNote, filteredInboxTotal, shownNote, spaceStats } from './ui/space-stats';
import { ViewMenu } from './ui/view-menu';
import type { Artifact, Body, Identity, Kind, Snapshot, Source } from './types';

// Kept as re-exports: entries and tests imported these from here before the
// components were extracted.
export { addressLabel, shownNote, who };
export type { SurfaceId };

/** The environment when an entry passes none: theme only, no platform abilities. */
const BARE_ENV: Env = { applyTheme };

/**
 * Apply full records (from live events or a pickup answer) to a snapshot:
 * pickups (`ack_count`, `acks`) and the public link change in place; list
 * membership and order are left to the hub's listing.
 */
export function patchSnapshot(data: Snapshot, records: readonly Artifact[]): Snapshot {
  if (records.length === 0) return data;
  const byId = new Map(records.map((r) => [r.id, r]));
  const patch = (list: Artifact[]): Artifact[] =>
    list.map((x) => {
      const r = byId.get(x.id);
      return r ? { ...x, ack_count: r.ack_count, acks: r.acks, share: r.share } : x;
    });
  return { ...data, artifacts: patch(data.artifacts), inbox: patch(data.inbox) };
}

function findArtifact(data: Snapshot | null, id: string): Artifact | undefined {
  return data ? [...data.artifacts, ...data.inbox].find((a) => a.id === id) : undefined;
}

type View = ListView;

export interface GalleryOptions {
  /** Platform abilities (clipboard, files, links, presence, theme), built by the entry. */
  env?: Env;
  ui?: UiConfig;
  onUiChange?: (config: UiConfig) => void;
  /** Surface constants (id, limits, copy); defaults to the web preset. */
  preset?: SurfacePreset;
  /** @deprecated pass `preset`; kept so older callers still mount. */
  surface?: SurfaceId;
  /** Initial selection/compare/tab/search, usually parsed from the URL. */
  route?: GalleryRoute;
  /** Called when the selection, compare, tab or search changes (for the address bar). */
  onRouteChange?: (route: GalleryRoute) => void;
  /**
   * The status line's "Updated 2m ago · Refresh" (`ui/last-updated`), for a preset with
   * `lastUpdated` (chat). Passed in by the entry rather than imported here, so the web
   * page, which follows the hub live, does not ship it.
   */
  lastUpdatedLine?: typeof lastUpdatedLine;
}

/**
 * The gallery controller: owns state (snapshot, selection, view, query,
 * cached bodies, UI config), async orchestration and staleness tickets. DOM
 * pieces come from `ui/*` components; surface differences come from the
 * preset; data comes from the `Source`; platform abilities come from the
 * `Env`. It calls no platform API (clipboard, storage, host bridge) itself.
 */
export class Gallery {
  #data: Snapshot | null = null;
  #selectedId = '';
  #view: View = 'all';
  #q = '';
  /** Publisher filter: one user, agent or machine name (empty means everyone). */
  #by = '';
  /** Quick filters over the list in hand: handoff status, kind and tag (narrowed here, not on the hub). */
  #quick: QuickFilter = {};
  #identities = new Map<string, IdentityOption>();
  #filterSignature = '';
  #ticket = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #listSignature = '';
  /** Artifact bodies are immutable per version; keep a small cache for re-opens. */
  readonly #bodies = new Map<string, Body>();
  /**
   * Records applied from live events, by id, with the event's space sequence.
   * A listing that started before the event (its `seq` is lower) would undo
   * the patch, so it is re-applied until a newer listing includes it.
   */
  readonly #livePatches = new Map<string, { record: Artifact; seq: number }>();
  /** The open artifact's version list, reused when a pickup or link change re-renders the pane. */
  #history: { name: string; list: Artifact[] } | null = null;
  /** What the stats line last said, so a refresh that changes nothing leaves its buttons alone. */
  #statsSignature = '';
  /** The artifact the detail pane last drew: a re-render of the same one keeps its scroll position. */
  #detailId = '';
  /** The viewer picked this artifact, so the pane scrolls back to the top. */
  #resetDetailScroll = false;
  /** Focus was on a version button when the pane was rebuilt; refocus it once the strip is refilled. */
  #refocusVersion = false;
  #ui: UiConfig;
  /** Version the open artifact is being compared with (part of the route). */
  #compareVersion: number | undefined;
  /** A deep link waiting for the first snapshot. */
  #pendingLink: GalleryRoute | null = null;
  #lastRoute: GalleryRoute = {};
  readonly #onRouteChange?: (route: GalleryRoute) => void;
  readonly #preset: SurfacePreset;
  readonly #onUiChange?: (config: UiConfig) => void;
  readonly #viewMenu: ViewMenu;
  readonly #quickBar: QuickFilterBar;
  readonly #source: Source;
  readonly #env: Env;
  readonly #shell: HTMLElement;
  readonly #spaceEl: HTMLElement;
  readonly #statsEl: HTMLElement;
  readonly #listEl: HTMLUListElement;
  readonly #detailEl: HTMLElement;
  readonly #statusEl: HTMLElement;
  readonly #feedbackEl = el('div', { class: 'action-feedback', role: 'status', 'data-role': 'action-feedback' });
  readonly #inboxCount: HTMLElement;
  readonly #setTab: (view: View) => void;
  readonly #searchInput: HTMLInputElement;
  readonly #filterEl: HTMLSelectElement;
  /** Chat only (`preset.lastUpdated`): "Updated 2m ago · Refresh" in the status line. */
  readonly #lastUpdated?: LastUpdatedLine;

  constructor(root: HTMLElement, source: Source, options: GalleryOptions = {}) {
    this.#source = source;
    this.#env = options.env ?? BARE_ENV;
    this.#preset = options.preset ?? PRESETS[options.surface ?? 'web'];
    this.#ui = options.ui ?? DEFAULT_UI;
    this.#onUiChange = options.onUiChange;
    this.#onRouteChange = options.onRouteChange;
    this.#viewMenu = new ViewMenu(this.#ui, (next) => this.#setUi(next));
    this.#quickBar = quickFilterBar({
      onToggle: (filter, value) => this.#toggleQuick(filter, value),
      onClear: () => this.#clearQuick(),
    });
    const shell = galleryShell({
      surface: this.#preset.id,
      viewMenu: this.#viewMenu.element,
      quickFilters: this.#quickBar.element,
      onSearch: (value) => {
        this.#q = value;
        this.#emitRoute();
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => void this.refresh(), 220);
      },
      onTab: (view) => this.#setView(view),
      onFilter: (by) => {
        this.#by = by.trim();
        this.#emitRoute();
        void this.refresh();
      },
      onRefresh: () => void this.refresh(),
    });
    this.#shell = shell.root;
    this.#spaceEl = shell.space;
    this.#statsEl = shell.stats;
    this.#listEl = shell.list;
    this.#detailEl = shell.detail;
    this.#statusEl = shell.status;
    this.#inboxCount = shell.inboxCount;
    this.#searchInput = shell.search;
    this.#filterEl = shell.filter;
    this.#setTab = shell.setTab;
    root.replaceChildren(this.#shell);
    // Roving tab stop: the list is one Tab stop (the open or last-focused row),
    // not up to 200. Arrow keys move between rows (ui/list-keys).
    this.#listEl.addEventListener('keydown', (e) => onListKey(this.#listEl, e));
    this.#shell.addEventListener('keydown', (e) => this.#onShellKey(e));
    // Where the frame cannot navigate (a sandboxed chat frame), links go
    // through the environment. The renderer only emits allowlisted schemes.
    if (this.#env.openLink) this.#shell.addEventListener('click', (e) => this.#onLinkClick(e));
    // A linked tab and search apply before the first load; a linked artifact
    // opens once the first snapshot arrives (it may need its own fetch).
    const initial = options.route ?? {};
    if (initial.q) {
      this.#q = initial.q;
      this.#searchInput.value = initial.q;
    }
    if (initial.by) this.#by = initial.by;
    this.#quick = normalizeQuick({ state: initial.state, kind: initial.kind, tag: initial.tag });
    if (initial.view === 'inbox') this.#setView('inbox', false);
    if (initial.artifact) this.#pendingLink = initial;
    // The quick part is stored as normalized, so a link in odd letter case is not re-emitted as a change.
    this.#lastRoute = { ...initial, state: this.#quick.state, kind: this.#quick.kind, tag: this.#quick.tag };
    applyChrome(this.#shell, this.#ui);
    this.#env.applyTheme(this.#ui.theme);
    if (this.#preset.lastUpdated && options.lastUpdatedLine) {
      const line = options.lastUpdatedLine({ onRefresh: () => this.refresh() });
      this.#lastUpdated = line;
      setInterval(() => line.tick(), 30_000);
    }
    // First paint: the shell and three skeleton rows, so the chat frame never
    // looks empty or broken while the host round-trips the gallery.
    this.showSkeleton();
    this.#renderDetail();
  }

  #onShellKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    const typing = Boolean(target?.closest('input, textarea, select, [contenteditable="true"]'));
    if (event.key === '/' && !typing) {
      event.preventDefault();
      this.#searchInput.focus();
      this.#searchInput.select();
      return;
    }
    // Escape leaves a one-pane detail (focus layout, narrow screens), like Back.
    if (event.key === 'Escape' && !typing && this.#shell.classList.contains('viewing') && this.#listEl.getClientRects().length === 0) {
      event.preventDefault();
      this.#goBack();
    }
  }

  #onLinkClick(event: MouseEvent): void {
    const open = this.#env.openLink;
    const anchor = (event.target as Element | null)?.closest?.('a[href]');
    const href = anchor?.getAttribute('href') ?? '';
    if (!open || !anchor || !isExternalLink(href)) return;
    event.preventDefault();
    void open(href).catch(() => {});
  }

  /** Back to the list, with focus on the row that was open so keyboard users keep their place. */
  #goBack(): void {
    this.#shell.classList.remove('viewing');
    const rows = rowButtons(this.#listEl);
    // An older version is not listed; fall back to the list's tab stop.
    const row = rows.find((r) => r.getAttribute('data-artifact-id') === this.#selectedId) ?? rows.find((r) => r.tabIndex === 0);
    row?.focus();
  }

  /** Three placeholder rows while the first snapshot is on its way. */
  showSkeleton(): void {
    if (this.#data) return;
    this.#listSignature = '';
    this.#listEl.replaceChildren(...skeletonRows(3));
  }

  /**
   * Replace the placeholders with an explanation when no data can arrive yet
   * (no host, a host that does not answer). Ignored once data has arrived.
   */
  showUnavailable(text: string, action?: { label: string; run: () => void }): void {
    if (this.#data) return;
    this.#listSignature = '';
    this.#listEl.replaceChildren(
      emptyState({
        text,
        state: 'unavailable',
        action: action ? { id: 'retry-connect', label: action.label } : undefined,
        onAction: () => action?.run(),
      }),
    );
  }

  get uiConfig(): UiConfig {
    return this.#ui;
  }

  get surface(): SurfacePreset {
    return this.#preset;
  }

  /** What a link to the current state carries. */
  get route(): GalleryRoute {
    const route: GalleryRoute = {};
    if (this.#view === 'inbox') route.view = 'inbox';
    if (this.#q) route.q = this.#q;
    if (this.#by) route.by = this.#by;
    if (this.#quick.state) route.state = this.#quick.state;
    if (this.#quick.kind) route.kind = this.#quick.kind;
    if (this.#quick.tag) route.tag = this.#quick.tag;
    if (this.#selectedId) {
      route.artifact = this.#selectedId;
      if (this.#compareVersion !== undefined) route.compare = this.#compareVersion;
    }
    return route;
  }

  #emitRoute(): void {
    const route = this.route;
    if (sameRoute(route, this.#lastRoute)) return;
    this.#lastRoute = route;
    this.#onRouteChange?.(route);
  }

  /** Open a linked artifact: from the snapshot, else by id (older versions are not listed). */
  async #openLink(link: GalleryRoute): Promise<void> {
    const id = link.artifact;
    if (!id) return;
    let target = findArtifact(this.#data, id);
    if (!target && this.#source.get) {
      try {
        const fresh = await this.#source.get(id);
        if (fresh && fresh.id === id) target = fresh;
      } catch {
        target = undefined;
      }
    }
    // The viewer picked something else while the link resolved: theirs wins.
    if (this.#selectedId && this.#selectedId !== id) return;
    if (!target) {
      this.notify('The linked artifact is not in this space any more, or this link is for a different space.', true);
      this.#emitRoute();
      return;
    }
    this.#select(target, link.compare);
    const row = [...this.#listEl.children].find((li) => li.getAttribute('data-artifact-id') === id);
    row?.scrollIntoView?.({ block: 'nearest' });
  }

  #setUi(next: UiConfig): void {
    this.#ui = next;
    applyChrome(this.#shell, next);
    this.#env.applyTheme(next.theme);
    this.#viewMenu.update(next);
    this.#onUiChange?.(next);
  }

  get hasData(): boolean {
    return this.#data !== null;
  }

  setData(data: Snapshot): void {
    const before = findArtifact(this.#data, this.#selectedId);
    const pending: Artifact[] = [];
    for (const [id, p] of this.#livePatches) {
      if (data.seq === undefined || p.seq <= data.seq) this.#livePatches.delete(id);
      else pending.push(p.record);
    }
    data = patchSnapshot(data, pending);
    this.#data = data;
    this.#render();
    if (this.#lastUpdated) {
      // Fresh data replaces whatever the status line said (a waiting notice, a failed refresh).
      this.#lastUpdated.set(Date.now());
      this.#status(false, this.#lastUpdated.element);
    }
    if (this.#pendingLink) {
      const link = this.#pendingLink;
      this.#pendingLink = null;
      void this.#openLink(link);
      return;
    }
    // A pickup or a new version made elsewhere should show up in the open
    // pane without replacing it on every unrelated refresh.
    const after = findArtifact(data, this.#selectedId);
    if (before && after) {
      if (before.version !== after.version || ackCount(before) !== ackCount(after)) {
        // Compact listings omit the ack records themselves; re-read when the
        // source can, so the open pane shows who picked it up, not just a count.
        if (this.#source.get) void this.#reloadDetail();
        else this.#renderDetail(after);
      }
    }
  }

  /**
   * Patch one artifact in place from a full record (a live `acked`/`shared`
   * event, or the answer to this viewer's own pickup): rows, the inbox count
   * and the open pane update without a re-list or a re-read. Returns false
   * when a fresh listing is still needed: the record is one of the viewer's
   * open handoffs, and a pickup may close it (inbox rules live on the hub).
   */
  applyArtifact(next: Artifact, seq?: number): boolean {
    const data = this.#data;
    if (!data) return false;
    if (seq !== undefined && seq > (this.#livePatches.get(next.id)?.seq ?? -1)) this.#livePatches.set(next.id, { record: next, seq });
    const inInbox = data.inbox.some((x) => x.id === next.id);
    this.#data = patchSnapshot(data, [next]);
    this.#render();
    // A pickup or a link changes no version, so the version list is reused (no history call).
    if (this.#selectedId === next.id) this.#renderDetail(findArtifact(this.#data, next.id) ?? next, true);
    return !inInbox;
  }

  notify(text: string, isError = false): void {
    this.#status(isError, text);
  }

  /** A status line with one recovery action (Retry), for waiting and failure states. */
  notifyWithAction(text: string, label: string, action: () => void, isError = false): void {
    const button = el('button', { type: 'button', class: 'btn mini', 'data-role': 'status-action' }, label);
    button.addEventListener('click', action);
    this.#status(isError, el('span', {}, text), ' ', button);
  }

  #status(isError: boolean, ...content: (Node | string)[]): void {
    this.#statusEl.replaceChildren(...content);
    this.#statusEl.className = isError ? 'status err' : 'status';
  }

  async refresh(): Promise<void> {
    const ticket = ++this.#ticket;
    try {
      const data = await this.#source.load(this.#q, this.#by);
      if (ticket === this.#ticket) this.setData(data);
    } catch (err) {
      if (ticket !== this.#ticket) return;
      // With data on screen and no live stream (chat), say the data is older
      // than it looks and offer the way out; otherwise just the error.
      if (this.#lastUpdated && this.#data) this.notifyWithAction(`Could not refresh: ${errorText(err)}`, 'Retry', () => void this.refresh(), true);
      else this.notify(errorText(err), true);
    }
  }

  /** Re-read one artifact from the server, so acks and new versions are real, not assumed. */
  async #reloadDetail(): Promise<void> {
    const id = this.#selectedId;
    if (!id || !this.#source.get) return;
    const ticket = this.#ticket;
    try {
      const fresh = await this.#source.get(id);
      if (this.#selectedId !== id || ticket !== this.#ticket) return;
      this.#renderDetail(fresh);
    } catch {
      // The list refresh already reported what it could; keep the current pane.
    }
  }

  #setView(view: View, emit = true): void {
    this.#view = view;
    this.#setTab(view);
    this.#shell.classList.remove('viewing');
    this.#render();
    if (emit) this.#emitRoute();
  }

  /** Pick or unpick one quick filter chip; the list narrows in place (no server call) and the route follows. */
  #toggleQuick(filter: QuickFilterKind, value: string): void {
    const next: QuickFilter = { ...this.#quick };
    if (filter === 'state') next.state = next.state === value ? undefined : (value as QuickState);
    else if (filter === 'kind') next.kind = next.kind === value ? undefined : (value as Kind);
    else next.tag = next.tag === value ? undefined : value;
    const wasInBar = this.#quickBar.element.contains(document.activeElement);
    this.#quick = normalizeQuick(next);
    this.#emitRoute();
    this.#render();
    // The chip that was pressed can go away (a linked value with no matches): keep focus in the page.
    if (wasInBar && !this.#quickBar.element.contains(document.activeElement) && !this.#quickBar.focusFirst()) this.#focusListOrSearch();
  }

  /** Clear every quick filter; keyboard focus moves to the first chip, or back to the list when the bar goes away. */
  #clearQuick(): void {
    const before = document.activeElement as HTMLElement | null;
    const wasInBar = Boolean(before && this.#quickBar.element.contains(before));
    const hadFocus = Boolean(before && this.#shell.contains(before));
    this.#quick = {};
    this.#emitRoute();
    this.#render();
    if (wasInBar && this.#quickBar.focusFirst()) return;
    if (hadFocus) this.#focusListOrSearch();
  }

  /** Where keyboard focus goes when a control disappears: the open row, else the first row, else search. */
  #focusListOrSearch(): void {
    const rows = rowButtons(this.#listEl);
    const row = rows.find((r) => r.getAttribute('data-artifact-id') === this.#selectedId) ?? rows[0];
    (row ?? this.#searchInput).focus();
  }

  #render(): void {
    const data = this.#data;
    if (!data) return;
    const s = data.space;
    this.#spaceEl.textContent = s.space.name;
    // The hub narrows the main list by publisher and search; the inbox and the quick filters
    // (handoff status, kind, tag) are narrowed here, over the list in hand.
    const base = this.#view === 'inbox' ? data.inbox.filter((a) => authorMatches(a.author, this.#by)) : data.artifacts;
    const quickOn = quickFilterActive(this.#quick);
    const items = quickOn ? base.filter((a) => quickFilterMatches(a, this.#quick)) : base;
    this.#renderFilter(data.artifacts, data.inbox);
    this.#quickBar.render({ groups: quickFilterGroups(base, this.#quick), quick: this.#quick, total: base.length, shown: items.length });
    const env = this.#env;
    // A filter narrows the inbox here; it is not a cut, and a capped inbox does not tell how many match.
    const narrowed = Boolean(this.#by) || quickOn;
    const cap = capNote(
      this.#view,
      items.length,
      filteredInboxTotal(narrowed ? 'narrowed' : '', items.length, data.inbox.length, data.inboxTotal),
      data.listLimit,
      quickOn ? base.length : undefined,
    );
    // Rebuild the stats line only when what it says changes. A refresh must not
    // wipe the open rename form, so the form is carried over to the new line, and
    // focus inside the line (the form's field, the edit or Copy button) is restored.
    const statsSignature = [s.stats.artifacts, s.stats.users, s.stats.agents, s.stats.machines, s.you.user, s.you.agent, s.you.machine, cap].join('|');
    if (statsSignature !== this.#statsSignature) {
      this.#statsSignature = statsSignature;
      const active = document.activeElement as HTMLElement | null;
      const inStats = active && this.#statsEl.contains(active) ? active : null;
      const statsFocus = inStats ? (inStats.classList.contains('who-input') ? 'who-input' : (inStats.getAttribute('data-role') ?? inStats.getAttribute('data-action') ?? '')) : '';
      const selection = inStats instanceof HTMLInputElement ? ([inStats.selectionStart, inStats.selectionEnd] as const) : null;
      const form = this.#statsEl.querySelector('.who-form');
      this.#statsEl.replaceChildren(
        ...spaceStats({
          space: s,
          cap,
          rename: env.renameUser?.bind(env),
          onRenamed: async (user) => {
            await this.refresh();
            this.notify(`You are now ${user} here.`);
          },
          copyText: env.copyText?.bind(env),
          onError: (err) => this.notify(errorText(err), true),
        }),
      );
      if (form) this.#statsEl.querySelector('[data-role="edit-identity"]')?.replaceWith(form);
      if (statsFocus) {
        const target = this.#statsEl.querySelector<HTMLElement>(`[data-role="${statsFocus}"], [data-action="${statsFocus}"], .${statsFocus}`);
        target?.focus();
        if (selection && target instanceof HTMLInputElement) target.setSelectionRange(selection[0], selection[1]);
      }
    }

    // The real number of open handoffs, even when the inbox page is capped.
    const open = Math.max(data.inbox.length, data.inboxTotal ?? 0);
    this.#inboxCount.textContent = open > 0 ? String(open) : '';

    // Refreshes are frequent during bursts; rebuild the rows only when the
    // visible list actually changed.
    const quickKey = quickFilterKey(this.#quick);
    const signature = items.length
      ? `${this.#view}|${this.#q}|${this.#by}|${quickKey}|${items.map((a) => `${a.id}:${a.version}:${ackCount(a)}:${a.to ?? ''}`).join(',')}`
      : `empty|${this.#view}|${this.#q}|${this.#by}|${quickKey}`;
    if (signature === this.#listSignature) return;
    this.#listSignature = signature;
    if (items.length > 0) {
      // Refreshes rebuild the rows; keep keyboard focus on the same artifact.
      const focusedId = (document.activeElement as HTMLElement | null)?.closest('[data-role="artifact-item"]')?.getAttribute('data-artifact-id') ?? '';
      this.#listEl.replaceChildren(...items.map((a) => artifactRow(a, { selected: a.id === this.#selectedId, onSelect: (picked) => this.#select(picked) })));
      syncTabStops(this.#listEl, focusedId || this.#selectedId);
      if (focusedId) {
        // If a filter or a live change removed the focused row, land on the list's tab stop instead of <body>.
        const item = [...this.#listEl.children].find((li) => li.getAttribute('data-artifact-id') === focusedId);
        const target =
          item?.querySelector<HTMLElement>('[data-role="artifact-row"]') ?? this.#listEl.querySelector<HTMLElement>('[data-role="artifact-row"][tabindex="0"]');
        target?.focus({ preventScroll: true });
      }
      return;
    }
    const model = emptyListModel(this.#view, this.#q, this.#preset.emptyHint, this.#by, quickSummary(this.#quick));
    this.#listEl.replaceChildren(
      emptyState({
        ...model,
        onAction: (id) => {
          if (id === 'browse-all') this.#setView('all');
          else if (id === 'clear-search') {
            this.#searchInput.value = '';
            this.#q = '';
            this.#emitRoute();
            void this.refresh();
          } else if (id === 'clear-filter') {
            this.#by = '';
            this.#emitRoute();
            void this.refresh();
          } else if (id === 'clear-quick-filters') {
            this.#clearQuick();
          }
        },
      }),
    );
  }

  /** Fill the publisher filter from the identities seen so far; rebuild options only when they change. */
  #renderFilter(shown: readonly Artifact[], inbox: readonly Artifact[]): void {
    const authors: Iterable<Identity> = [...shown, ...inbox].map((a) => a.author);
    identityOptions(authors, this.#identities);
    if (this.#by) identityOptions([{ user: this.#by, agent: '', machine: '' }], this.#identities);
    const entries = [...this.#identities.entries()];
    const build = (): void => {
      const labels: Record<IdentityOption['group'], string> = { user: 'Users', agent: 'Agents', machine: 'Machines' };
      const options: HTMLElement[] = [el('option', { value: '' }, 'Anyone')];
      for (const group of ['user', 'agent', 'machine'] as const) {
        const groupEl = el('optgroup', { label: labels[group] });
        for (const [, o] of entries) if (o.group === group) groupEl.append(el('option', { value: o.value }, o.value));
        if (groupEl.children.length > 0) options.push(groupEl);
      }
      this.#filterEl.replaceChildren(...options);
      this.#filterEl.value = filterValue(entries.map(([, o]) => o.value), this.#by);
    };
    const signature = `${this.#by}|${entries.map(([k, o]) => `${o.group}:${o.value}`).join(',')}`;
    if (signature === this.#filterSignature) return;
    this.#filterSignature = signature;
    // Keep the open menu / focus: only rebuild when the option list or the value changed.
    const focused = document.activeElement === this.#filterEl;
    build();
    if (focused) this.#filterEl.focus();
  }

  #select(a: Artifact, compare?: number): void {
    const fromList = this.#listEl.contains(document.activeElement);
    this.#selectedId = a.id;
    this.#compareVersion = compare;
    this.#shell.classList.add('viewing');
    // Update selection in place: rebuilding the rows would drop focus from the
    // button the visitor just pressed (and from a keyboard user's row).
    for (const item of this.#listEl.children) setRowSelected(item, item.getAttribute('data-artifact-id') === a.id);
    syncTabStops(this.#listEl, a.id);
    this.#resetDetailScroll = true;
    this.#renderDetail(a);
    // In a one-pane layout the row just pressed is now hidden; without this
    // the focus falls to <body> and keyboard users lose their place.
    if (fromList && this.#listEl.getClientRects().length === 0) {
      this.#detailEl.querySelector<HTMLElement>('[data-role="back"]')?.focus();
    }
    this.#env.viewing?.(a);
    this.#emitRoute();
  }

  /** Keep at most 20 bodies; artifacts are immutable, so a hit is always valid. */
  #rememberBody(id: string, body: Body): void {
    if (body.content === undefined) return;
    this.#bodies.delete(id);
    this.#bodies.set(id, body);
    if (this.#bodies.size > 20) {
      const oldest = this.#bodies.keys().next().value;
      if (oldest !== undefined) this.#bodies.delete(oldest);
    }
  }

  /**
   * Draw the detail pane for `a` and hand its loading and actions to a
   * `DetailFlow` (flows/detail.ts). This method only builds the DOM: the
   * head, the action bar, the feedback line, the version strip and the body,
   * and keeps focus where it was across re-renders.
   */
  #renderDetail(a?: Artifact, reuseHistory = false): void {
    this.#feedbackEl.replaceChildren();
    if (!a) {
      this.#detailId = '';
      this.#refocusVersion = false;
      this.#detailEl.replaceChildren(detailEmpty());
      return;
    }
    const flow = new DetailFlow(a, this.#detailPorts(a), reuseHistory);
    const body = el('div', { class: 'body', 'data-role': 'detail-body' }, el('div', { class: 'hint' }, 'Loading…'));
    const bar: ActionBar = actionBar(flow.actions, (id) => flow.act(id));
    const head = detailHead(a, { onBack: () => this.#goBack() });
    const versions = versionBar((v) => this.#select(v));

    // Keep focus inside the open pane across re-renders (live refresh, re-read).
    // The version strip is refilled asynchronously, so a version button gets its
    // focus back once the history arrives (the callback passed to detailPane).
    const active = document.activeElement as HTMLElement | null;
    const inPane = active && this.#detailEl.contains(active) ? active : null;
    const action = inPane?.getAttribute('data-action');
    const role = inPane?.getAttribute('data-role');
    this.#refocusVersion = role === 'version';
    this.#detailEl.replaceChildren(head, bar.element, this.#feedbackEl, versions.element, body);
    if (action || (role && role !== 'version')) {
      this.#detailEl.querySelector<HTMLElement>(action ? `[data-action="${action}"]` : `[data-role="${role}"]`)?.focus();
    }
    // An in-place update (a pickup, a re-read) keeps the reader's place; opening
    // an artifact scrolls the pane back to the top.
    if (this.#resetDetailScroll || a.id !== this.#detailId) this.#detailEl.scrollTop = 0;
    this.#resetDetailScroll = false;
    this.#detailId = a.id;
    flow.start(
      detailPane(a, flow, body, bar, versions, this.#feedbackEl, () => {
        if (!this.#refocusVersion) return;
        this.#refocusVersion = false;
        versions.element.querySelector<HTMLElement>('[data-role="version"][aria-current="true"]')?.focus();
      }),
    );
  }

  /** The controller state a detail flow reads and changes. */
  #detailPorts(a: Artifact): DetailPorts {
    return {
      source: this.#source,
      env: this.#env,
      canWrite: this.#data?.space.role === 'write',
      inInbox: this.#data?.inbox.some((x) => x.id === a.id) ?? false,
      isCurrent: () => this.#selectedId === a.id,
      cachedBody: (id) => this.#bodies.get(id),
      rememberBody: (id, b) => this.#rememberBody(id, b),
      knownHistory: (name) => (this.#history?.name === name ? this.#history.list : undefined),
      rememberHistory: (name, list) => {
        this.#history = { name, list };
      },
      compareVersion: () => this.#compareVersion,
      setCompareVersion: (v) => {
        this.#compareVersion = v;
      },
      emitRoute: () => this.#emitRoute(),
      applyArtifact: (next) => void this.applyArtifact(next),
      refresh: () => this.refresh(),
      reloadDetail: () => this.#reloadDetail(),
    };
  }
}
