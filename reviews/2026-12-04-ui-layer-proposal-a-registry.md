# A-REGISTRY proposal

Status: Proposal for owner review, 2026-12-04

**Recommendation:** grow the layout registry that already landed today (`frontend/src/ui/registry.ts`) into the app's full composition model: typed components, named slots, a capability-derived context, and per-surface descriptors. Adopt it incrementally in six steps; the first two are behavior-preserving refactors that keep every current selector and test green.

---

## Problem

The owner asks for a UI layer that is switchable, pluggable and configurable, with everything else "as isolated as components." Today the tree is half-way there but only for appearance:

- `frontend/src/ui/config.ts` already resolves a `UiConfig {layout, density, theme}` from URL > localStorage > defaults (`:97-110`), validates against registries, applies `data-*` chrome (`:113-116`), and shares state through `?layout&density&theme` (`:134-140`).
- `frontend/src/ui/registry.ts` already has a static registry of two layouts (`:24-41`) with `registerLayout` (`:45-50`).
- `frontend/src/ui/view-menu.ts` builds its popover from those registries (`:55-59`).
- Both e2e suites already assert this system: `frontend/e2e/mcp-app.e2e.mjs:112-124`, `frontend/e2e/web.e2e.mjs:154-213`.

What is **not** switchable is the UI itself. `Gallery` (`frontend/src/gallery.ts`, 425 lines) owns data orchestration, shell DOM, search/tabs, rows, detail head, permission-gated actions, versions/compare, identity editing and status text in one class. Adding a component variant, a different row, or a share-page layout means editing (or forking) this monolith. Surface differences leak into shared code: `mcp-app.ts:14` adds the `.mcp` class, `styles.css:75-90` pins a 560 px frame, `gallery.ts:193-199` branches on `source.renameUser`, `gallery.ts:327-330` branches on `source.askAgent`. The public share page re-implements head/body instead of reusing the detail view (`web.ts:217-240` vs `gallery.ts:332-381`).

The `Source` interface (`frontend/src/types.ts:68-80`) is the one real seam today, and it proves the approach: optional members act as capability flags and the web/MCP surfaces already share all rendering. Option A generalizes exactly that pattern — optional capabilities as data, implementations resolved from a registry — from data access to the whole UI.

Non-goals, inherited from the stack: no framework, no runtime-loaded third-party code (single-file bundles under `UI_CSP`, `backend/src/app.ts:57-67`; sandboxed frame with no network, `mcp-app.ts:8-11`). "Pluggable" here means *compile-time pluggable, runtime switchable among shipped variants* — stated honestly in docs, see Trade-offs.

---

## Design

### 1. One state owner, pure component functions

Extract all mutable state from `Gallery` into a `GalleryStore` (`frontend/src/app/store.ts`): snapshot, selection, view, query, per-name version lists, per-id loaded bodies, compare target, preview mode, `UiConfig`. Components are pure functions `(ctx, model) -> HTMLElement` — no per-component state, no module singletons. This matches the current full re-render model (`gallery.ts:181-210`) and keeps the existing text-node-only safety invariant (`render.ts:1-5`).

Re-render stays wholesale per section (list, detail) as today; the store only needs `subscribe(fn)` and coarse `emit()`. Per-section targeting is a later optimization, not part of this proposal.

### 2. Slots

A fixed, small vocabulary of insertion points, declared in `frontend/src/ui/slots.ts`:

| Slot | Filled by | Notes |
|---|---|---|
| `toolbar.search` | `SearchField` | replaces inline input at `gallery.ts:63-72` |
| `toolbar.tabs` | `Tabs` | All / For me, `gallery.ts:73-78` |
| `toolbar.extras` | `ViewMenu`, refresh | `gallery.ts:79-91` |
| `list.empty` | `EmptyState` | `gallery.ts:206-209` |
| `card` | `GalleryCard` (also `InboxItem` variant) | `gallery.ts:212-232` |
| `detail.empty` | `EmptyState` | `gallery.ts:243-246` |
| `detail.head` | `DetailHead` + `IdentityChips` + `HandoffBadges` + `ShareBadge` | `gallery.ts:332-350` |
| `detail.actions` | `ActionBar` | `gallery.ts:280-330` |
| `detail.viewer` | `ArtifactViewer` (kind-dispatched) | `gallery.ts:253-278`, `render.ts:376-408` |
| `detail.compare` | `ComparePane` | `gallery.ts:256-266` |
| `detail.versions` | `VersionBar` | `gallery.ts:383-421` |
| `composer` | `Composer` (reserved) | no web publish flow exists yet |
| `status` | `StatusLine` | `gallery.ts:123-126` |

Slot elements carry `data-slot="card"` and the rendered root carries `data-component="card.default"`; both are additive to the existing class names, never replacements.

### 3. Typed component contracts

The six named components plus the smaller pieces. All receive one `ComponentContext` and a typed model; nothing reaches into globals.

```ts
// frontend/src/components/types.ts
export interface ComponentContext {
  surface: 'web' | 'mcp' | 'share';
  caps: Capabilities;              // derived once per surface; replaces `if (source.download)` checks
  actions: Actions;                // ack, share, copyText, download, askAgent, openLink, renameIdentity
  notify(message: string, kind?: 'info' | 'error'): void;
  refresh(): void;
  openArtifact(a: Artifact): void; // navigation intent; the surface owns history/selection policy
}

export interface Capabilities {
  write: boolean;                  // role === 'write'                       (gallery.ts:293)
  ack: boolean; share: boolean; download: boolean;
  copy: boolean;                   // clipboard available (false in sandboxed frames today)
  askAgent: boolean;               // MCP only                                (gallery.ts:327)
  renameIdentity: boolean;         // web only                                (gallery.ts:193)
  live: boolean;                   // SSE present                             (web.ts:114-140)
  openLink: boolean; fullscreen: boolean;  // host bridge                         (mcp only)
  maxBodyBytes: number;            // 400_000 web / 200_000 MCP — parity constant, today duplicated
}
```

```ts
export interface GalleryCardModel {
  artifact: Artifact;
  selected: boolean;
  variant: 'default' | 'inbox';
  presence?: { mine: boolean; open: boolean; ackedBy?: Identity[] }; // computed by policy.ts, not the card
}
export type GalleryCard = (ctx: ComponentContext, m: GalleryCardModel) => HTMLElement;

export interface ArtifactViewerModel {
  artifact: Artifact;
  content: string | null;          // null while loading
  truncated: boolean;
  mode: 'source' | 'preview';
}
export type ArtifactViewer = (ctx: ComponentContext, m: ArtifactViewerModel) => HTMLElement;

export interface ComparePaneModel {
  base: Artifact; target: Artifact;
  baseText: string; targetText: string;
}
export type ComparePane = (ctx: ComponentContext, m: ComparePaneModel) => HTMLElement;

export interface InboxItemModel extends GalleryCardModel { variant: 'inbox' }
export type InboxItem = (ctx: ComponentContext, m: InboxItemModel) => HTMLElement;

export interface ComposerModel {                 // reserved slot; see Open questions
  draft: { name: string; kind: string; text: string; tags: string[] } | null;
  busy: boolean;
  onPublish(draft: NonNullable<ComposerModel['draft']>): Promise<void>;
}
export type Composer = (ctx: ComponentContext, m: ComposerModel) => HTMLElement;

export interface ShareBadgeModel { state: 'none' | 'creating' | 'ready'; url?: string }
export type ShareBadge = (ctx: ComponentContext, m: ShareBadgeModel) => HTMLElement;
```

Smaller contracts follow the same shape: `IdentityChips`, `ActionBar` (renders `ActionSpec[]`), `VersionBar`, `EmptyState` (takes `{title, hint, command?}` so the CLI hint at `gallery.ts:206` becomes data), `StatusLine`, `SearchField`, `Tabs`.

Permission semantics move into a pure policy module, not components: `frontend/src/app/policy.ts` exports `detailActions(model, caps): ActionSpec[]` and `presence(snapshot, artifact)`. This is the single place that encodes "for me / open / picked up" so a swapped ActionBar cannot invent different rules (the API contract risks in recon-api §5 — `addressedTo` broadcast aliases, direct-vs-broadcast closing — stay in one file).

### 4. Registry and resolution

Extend `frontend/src/ui/registry.ts` from layouts-only to a heterogeneous, slot-typed registry:

```ts
export interface ComponentDef<K extends SlotName, M> {
  id: string;                        // '<slot>.<variant>', e.g. 'card.dense'
  slot: K;
  label: string;
  description?: string;
  priority?: number;                 // default 0; higher wins among matches
  match?(ctx: ComponentContext): boolean;   // capability gating, e.g. shareBadge only when caps.share
  render: (ctx: ComponentContext, model: M) => HTMLElement;
}

export function registerComponent<K extends SlotName, M>(def: ComponentDef<K, M>): void;

// Typed by slot key, so callers get the right model type without casts:
export function components(ctx: ComponentContext, config: UiConfig): ComponentSet;
```

`components()` resolves each slot once per render cycle: requested id from config (ignored with a console warning if absent or capability-gated out) → highest-priority matching def → the slot's default. Defaults register in one explicit file, `frontend/src/ui/defaults.ts`, imported by every surface entry, so registration order is a code review surface, not import-order luck.

`ComponentSet` is a plain interface, no dynamic lookup at call sites:

```ts
export interface ComponentSet {
  card: GalleryCard; inboxItem: InboxItem;
  viewer: ArtifactViewer; compare: ComparePane;
  composer: Composer; shareBadge: ShareBadge;
  identityChips: IdentityChips; actionBar: ActionBar; versionBar: VersionBar;
  emptyState: EmptyState; statusLine: StatusLine;
  searchField: SearchField; tabs: Tabs;
}
```

Kind dispatch for viewers is its own tiny registry (`registerViewer(kind, ArtifactViewer)` with a mandatory `viewer.text` fallback), so a future video/audio kind is a registration, not an `if` chain — and unknown kinds degrade to text instead of breaking (recon-api §2, §5).

### 5. Per-surface descriptors

A surface is data, not a class hierarchy:

```ts
// frontend/src/ui/surface.ts
export interface Surface {
  id: 'web' | 'mcp' | 'share';
  rootClasses: string[];                       // ['mcp'] replaces mcp-app.ts:14
  caps: Capabilities;
  overrides?: Partial<Record<SlotName, string>>;   // component ids
  defaults?: Partial<UiConfig>;
  live?: (refresh: () => void) => () => void;  // web supplies SSE here; others return no-op
}
```

Today's divergences become fields:

| Today | Becomes |
|---|---|
| `mcp-app.ts:14` `.mcp` class | `mcpSurface.rootClasses` |
| `styles.css:88-90` fixed 560 px | surface default `--baton-frame-height: 560px`, still a token so hosts/`requestDisplayMode` can override later |
| `gallery.ts:193` rename branch | `caps.renameIdentity` |
| `gallery.ts:327` ask branch | `caps.askAgent` |
| `web.ts:114-140` SSE loop | `webSurface.live` |
| `web.ts:76` vs `mcp-app.ts:39` byte caps | `caps.maxBodyBytes` |

Host-specific glue stays in `frontend/src/surfaces/mcp.ts` as a `HostBridge` (`openLink`, `downloadFile`, `requestDisplayMode`, `updateModelContext`, theme vars) that only the MCP adapter constructs; components receive it through `ctx.actions`, never as `window`.

### 6. Config: presets, URL, storage

`UiConfig` gains one field:

```ts
export interface UiConfig {
  layout: string; density: Density; theme: ThemeChoice;
  components: Record<string, string>;   // slot -> component id, validated against registry
}
```

Precedence stays exactly as `ui/config.ts:97-110` defines it: URL > stored > surface defaults > global defaults. Component overrides are *not* URL-routed by default (keeps skin links stable and URLs short); they come from presets and localStorage. A `?ui=card.dense,viewer.full` param is a cheap later addition if wanted (Open question 2).

Self-hoster switch/override story, two levels:

1. **Named preset, rebuild-free config edit:** `frontend/src/ui/presets.ts` maps a name to `{config, components}` (e.g. `compact`, `terminal`, `print`). Build with `BATON_UI_PRESET=compact` — same env-driven pattern as `BATON_ENTRY` in `frontend/vite.config.ts:7`, surfaced via `define: { __BATON_PRESET__ }`. Default preset = today's exact UI.
2. **Replace an implementation:** edit `ui/defaults.ts` to register a different `card`, or drop a variant file into `frontend/src/components/` and point the preset at it; `npm run build` in `frontend` emits the same two single-file bundles (`package.json:9`), copied by `infra/bundle-ui.mjs:11-14`, served unchanged by `backend/src/app.ts:466-471` and `code/src/server.ts:36-51`.

No new serving, routing, or CSP work is required — the existing "swap the file at deploy" mechanism (`loadUi`) composes with component-level config without changes.

---

## Code / file layout and interface sketches

```
frontend/src/
  app/
    store.ts            GalleryStore: state + subscribe + actions
    policy.ts           detailActions(), presence() — the only permission/handoff rules
    boot.ts             boot(root, deps): builds context, resolves ComponentSet, mounts shell
  components/
    types.ts            ComponentContext, Capabilities, all *Model types, ComponentSet
    card.ts             GalleryCard default;  card.dense.ts, card.inbox.ts variants
    viewer.ts           kind dispatch + source/preview wrapper; viewers/{markdown,diff,csv,json,image,text}.ts
    compare.ts          ComparePane (wraps renderLineDiff, render.ts:298-360)
    composer.ts         Composer (reserved)
    share-badge.ts      ShareBadge
    identity.ts         IdentityChips (who(), gallery.ts:21-29) + identity editor (gallery.ts:128-161)
    action-bar.ts       renders ActionSpec[]
    version-bar.ts      VersionBar (gallery.ts:383-421)
    empty-state.ts      EmptyState
    status.ts           StatusLine
    toolbar.ts          SearchField, Tabs
  surfaces/
    web.ts              surface descriptor + REST Source (from web.ts:74-140) + landing
    mcp.ts              surface descriptor + HostBridge + tool Source (from mcp-app.ts:18-72)
    share.ts            surface descriptor + read-only Source over /v1/shared/:share
  ui/
    slots.ts            SlotName union + SlotModel map
    registry.ts         layouts (existing) + components + viewers  [extended, ~+80 lines]
    defaults.ts         registers the default ComponentSet and viewers
    presets.ts          named presets for self-hosters
    config.ts           [extended: components map, preset merge]
    view-menu.ts        [unchanged for now]
    surface.ts          Surface type
  dom.ts                el(), formatters (split from render.ts; markdown/diff/csv stay as pure helpers)
  web.ts, mcp-app.ts    shrink to: import surface, boot(root, deps)
  styles.css (or styles/{base,web,mcp}.css imported per entry)
```

Boot shape:

```ts
// frontend/src/app/boot.ts
export interface AppDeps { surface: Surface; source: Source; host?: HostBridge; storage?: Storage; search?: string }

export function boot(root: HTMLElement, deps: AppDeps): void {
  const ui = readUiConfig(deps.search ?? '', deps.storage);   // existing config.ts:97
  const ctx = makeContext(deps, ui);                          // caps ∩ source capabilities
  const set = components(ctx, ui);
  const shell = mountShell(root, ctx, set, ui);               // slots + data-layout/data-density
  deps.surface.live?.(() => store.refresh());
}
```

`makeContext` intersects declared surface capabilities with what the `Source` actually provides (`Source.ack?` etc.), exactly the rule the gallery uses today at `gallery.ts:293-330`, so a stripped `Source` still degrades gracefully.

---

## Surface coverage

**Web (`/`)** — unchanged behavior, new assembly: REST source plus SSE (`web.ts:114-140`) via `surface.live`; identity editor enabled (`caps.renameIdentity`); download/copy/share actions; `Composer` slot hidden until a web publish flow exists. Landing and token-fragment handling (`web.ts:142-188, 224-233`) stay in `surfaces/web.ts` — they are surface onboarding, not gallery components.

**In-chat MCP App** — same `ComponentSet`, same shell; differences are descriptor fields only. `caps` derive from the tool source: `download`/`imageUrl` absent means the Download/view-image affordances stay hidden exactly as today (`types.ts:73-74`), and `askAgent` present adds the Ask button. Selection continues to call `updateModelContext` (`mcp-app.ts:59-71`) through `ctx.actions`, not from the card component. `live` is a no-op; the status line becomes the honest "Refresh + last updated" variant and `seq` (dropped today by `Snapshot`, `types.ts:52-56`) can later power "N new since you looked." Frame height moves from `.mcp .baton` (`styles.css:88-90`) to a surface token with the same 560 px default, so existing host screenshots still match. Host theme variables (`mcp-app.ts:93-98`) are mapped onto Baton tokens inside `surfaces/mcp.ts` only.

**Share/invite** — `/s/:share` switches from hand-rolled markup (`web.ts:217-240`) to `boot()` with the `share` surface: a `DetailView` composition (head + viewer + ShareBadge, no actions, no token). This kills the duplication and guarantees the public page tracks detail-view improvements. Invite links remain the landing flow (`web.ts:146-153`); no component work.

**Mobile** — the ≤720 px pane switch already keys off `.viewing` added in `select()` (`gallery.ts:234-239`, `styles.css:635-661`). Components keep that contract: the shell still toggles `.viewing`; cards, head and action bar keep their class names. A `card.minimal` variant for narrow widths is possible later via a `match(ctx)` on viewport, but responsive behavior stays CSS-first — no JS width branching in components.

---

## Migration plan

Every step is independently shippable and verified by the existing suites (`frontend/package.json:12-14`: `test:ui`, `test:app`; docs screenshots `screenshots.mjs`).

0. **Seed (already in tree).** `ui/config.ts`, `ui/registry.ts`, `ui/view-menu.ts`; layout/density/theme tested at `web.e2e.mjs:154-213` and `mcp-app.e2e.mjs:112-124`. Nothing to do; this proposal builds on it rather than replacing it.
1. **Store extraction.** Move `Gallery` fields (`gallery.ts:39-47`) into `GalleryStore`; gallery delegates. No DOM changes. Gate: both e2e suites pass untouched.
2. **Leaf components.** Extract `card` (`:212-232`), `identity` (`:21-29`, `:128-161`), `empty`, `status`. Register defaults in `ui/defaults.ts`; render through `components(ctx, ui)`. Add `data-slot`/`data-component` attributes alongside existing classes. Gate: e2e green; `.item`, `.row`, `.chip`, `.empty`, `.count` unchanged.
3. **Detail decomposition.** Split `renderDetail` into head / ActionBar (via `policy.ts`) / VersionBar / viewer dispatch / ComparePane. Viewer registry with `viewer.text` fallback. Gate: diff/preview/pickup/compare assertions in `web.e2e.mjs:78-146` and `mcp-app.e2e.mjs:126-149` green.
4. **Surface descriptors + boot.** Move `.mcp` class, SSE wiring, rename/ask gating, body caps into descriptors; rewrite `web.ts`, `mcp-app.ts`, add `surfaces/share.ts` reusing DetailView. Gate: all suites + regenerate `docs/web-ui-{light,dark}.png`, `docs/mcp-app.png` via `screenshots.mjs`.
5. **Config + presets.** Extend `UiConfig.components`, `uiQuery`, `readUiConfig`; add `presets.ts` and the `__BATON_PRESET__` define; document the self-hoster workflow in `docs/hosting.md`.
6. **Contract freeze.** Move e2e selectors onto `data-slot` / `data-component` / stable `data-artifact-id`, keeping classes as the styling contract. Extend `screenshots.mjs` to a small matrix (2 layouts × 2 densities) so skins have visual baselines.

Steps 1-2 are low-risk plumbing on one file each; step 4 is the behavioral pivot and should land alone, with no other changes in the same PR.

---

## Trade-offs

- **Win: one skin seam.** New visual ideas (row layouts, detail structures, share pages) become a registered function plus CSS, not edits to a 425-line class. Surface divergence (`.mcp`, rename, ask, byte caps) becomes configuration data in one descriptor file.
- **Win: parity is enforced by construction.** In-chat and web render from the same `ComponentSet`; the share page reuses detail instead of drifting (`web.ts:217-240` is the evidence that drift happens immediately).
- **Win: testability.** Pure `(ctx, model) -> HTMLElement` functions can be driven with fake contexts in a real browser page; `data-component` makes "which variant rendered" assertable.
- **Cost: indirection.** ~12 small modules instead of one class. Tracing a pixel from screen to code takes one more hop; `data-component` attributes mitigate this in the inspector.
- **Cost: typed heterogeneous registry.** The `registerComponent`/`components()` pair needs careful generics and one containing cast; the slot-typed facade (`ComponentSet`) keeps casts out of call sites.
- **Cost: configuration matrix.** Adding `components` to `UiConfig` multiplies what e2e could cover; we deliberately cap it — presets are few, and components must not change behavior asserted by tests.
- **Honest limit: not a runtime plugin system.** `UI_CSP` (`backend/src/app.ts:57-67`), single-file bundles (`vite.config.ts:9-16`) and the sandboxed frame make loading foreign code at runtime both unsafe and impossible. "Pluggable" = fork-and-build with a supported registry API; say so in `docs/hosting.md`.
- **Bundle size.** Variants ship in the bundle (~1-3 KB minified each, expected). Tree-shaking through static preset imports alone won't remove unused variants; acceptable at this scale, revisit if a variant pulls a dependency.

Rejected within this option: class-based components with `mount/update` (state re-enters components, and vanilla TS gains nothing over full re-render), and a global event bus (reintroduces hidden coupling the `ctx` object exists to prevent).

---

## Risks

1. **Test/doc coupling is the top risk.** Four scripts assert class selectors — `frontend/e2e/web.e2e.mjs`, `mcp-app.e2e.mjs`, `screenshots.mjs`, `record-demo.mjs` — and two README screenshots depend on them. Mitigation: step 6 freezes `data-*` before any visual reskin; never rename classes during steps 1-5.
2. **Silent registry misses.** A preset naming an unregistered or gated-out component must warn loudly (console + `data-component="<slot>.missing"`) rather than fall through unnoticed; otherwise self-hosters get "my override did nothing."
3. **Host theming stays half-wired.** `applyHostStyleVariables` writes `--color-*` while `styles.css` uses `--bg/--fg/...`; mapping must live in `surfaces/mcp.ts` (a token bridge), not leak into components. Do not claim full host-style inheritance until mapped.
4. **Policy duplication.** If `presence`/`detailActions` logic forks (e.g., a new ActionBar recomputes "mine"), badges and ack behavior drift from `store.addressedTo`/`store.inbox` semantics. One module, reviewed like API code.
5. **Over-granularity.** Components smaller than a slot's cohesion (e.g. splitting `ShareBadge` from head) cost more than they buy. Rule of thumb: extract only when (a) surfaces differ, (b) config may swap it, or (c) tests assert it.
6. **Host constraints creep back.** A component that fetches, touches `localStorage`, or needs real clipboard breaks in the sandboxed frame. Capabilities gate rendering, and the MCP e2e host (`frontend/e2e/host.ts`, `sandbox="allow-scripts"`) should stay the CI canary.
7. **Unknown kinds.** The server's `kind` taxonomy (`backend/src/store.ts:303-318`) can grow; the viewer registry's `text` fallback is a contract, not a convenience.

---

## Open questions

1. **Runtime vs rebuild:** is switching a component without rebuilding a real requirement? Recommendation: no — build-time presets + fork registration, given CSP and single-file constraints. If the owner wants runtime skin choice, the compromise is URL-routed built-in variants only.
2. **URL ownership of component choice:** should `?ui=` join `?layout&density&theme` (shareable exact skin) or stay local-only (stable links)? Recommendation: local-only initially.
3. **Composer scope:** when web publish lands, is the draft model shared with CLI `baton push`, and does it render in-chat through the same slot (MCP already has `baton_publish`, so a chat composer is technically reachable)? Needs product input.
4. **Advanced view menu:** expose component variants in the View popover or keep them preset-only? (Current menu UX at `ui/view-menu.ts` is clean; a second tier risks overwhelming it.)
5. **Contract versioning:** should `frontend/src/ui/public.ts` re-export the registry types as the documented fork API with a stability promise?
6. **Layouts beyond classic/focus:** desired presets — timeline, board, print/share-first? Each is a CSS block plus, at most, a slot reorder.
7. **Accessibility accountability for swapped components:** rely on the existing "no console errors" e2e gate plus manual review, or add automated checks when variants exist?
