# B-PACKS proposal

Status: Proposal for owner review, 2026-12-04.
Inspected: `frontend/src/{web,mcp-app,gallery,render,types}.ts`, `frontend/src/styles.css`, `frontend/src/ui/{config,registry,view-menu}.ts`, `frontend/vite.config.ts`, `frontend/package.json`, `frontend/e2e/*`, `backend/src/{app,server}.ts`, `code/src/server.ts`, `infra/bundle-ui.mjs`, `docs/`, `README.md`.

## Problem

The owner wants a UI layer that is **switchable, pluggable and configurable**, with everything else isolated as components. Today Baton has half of that:

- Config, density, theme and two layouts already exist as data: `UiConfig` with URL > stored > defaults precedence (`frontend/src/ui/config.ts:16-20,97-110`), a layout registry (`frontend/src/ui/registry.ts:13-62`), and a View menu that renders from both registries (`frontend/src/ui/view-menu.ts:29-64`). Layouts are CSS arrangements keyed off `data-layout` (`frontend/src/styles.css:372-414`), applied at `frontend/src/ui/config.ts:113-116`. This is "switchable" at the *arrangement* level only.
- The surface still cannot be swapped. `Gallery` (`frontend/src/gallery.ts:38-424`) fuses three jobs in one class: data orchestration and async races (`:163-171`, `:356-423`), shell composition (`:58-100`), and interaction policy — which actions exist, when, and what they do (`:242-330`). Composition is hardcoded (`frontend/src/web.ts:190-214`), and three surfaces each hand-roll layout: hub gallery, public share page (`web.ts:216-240`, which re-implements head/body rendering instead of reusing the detail pane), and the in-chat app (`frontend/src/mcp-app.ts:82-117`).
- Surface divergence is handled with a global CSS class and capability flags scattered across the `Source` interface (`frontend/src/types.ts:68-80`): `.mcp` pins the frame to 560 px (`frontend/src/styles.css:75-90`, set from `mcp-app.ts:14`); `renameUser` is web-only (`gallery.ts:193-199`); `askAgent`/`onSelect` are chat-only (`mcp-app.ts:53-71`). Consequences visible today: the in-chat "Copy" button likely does nothing (no clipboard in a `sandbox="allow-scripts"` frame, `frontend/e2e/host.ts`), downloaded content is impossible in chat although `app.downloadFile` exists, host palette variables are applied under `--color-*` names (`mcp-app.ts:96`) that `styles.css` never reads, and the share page can drift from the gallery.

A pack is the right unit of "pluggable": a named presentation module that owns *chrome and interaction*, consumes a headless view model, and never touches data access or state. Config picks a pack per surface; layouts become pack-contributed variants; a third party can later add a pack without forking the controller.

## Design

### Three rings, one direction of dependency

```
data ports (Source)  ->  controller (state, async, policy)  ->  view model (plain data)
                                                                    |
                                                packs (chrome + interaction) consume VM,
                                                dispatch commands back to the controller
```

1. **Data ports.** `Source` keeps its role but shrinks to pure data: `load`, `read`, `history`, `ack`, `share`, `imageUrl`. Behavior that belongs to the *environment* — clipboard, file download, opening links, telling the chat host what is selected, asking the agent, persisting the viewer's name — moves out of `Source` into an `Env` ports object. Today those live as optional `Source` members used as capability flags (`types.ts:74-79`), which is why they leak into the gallery (`gallery.ts:315-330`).
2. **Controller** (`BatonController`): a headless class that owns everything currently in `Gallery` fields (`gallery.ts:39-56`) plus the closure state now hidden inside `renderDetail` (`gallery.ts:251-278`: preview toggle, compare target): snapshot, `selectedId`, view, query (debounced), UI config, detail loading state, version list, compare state, status/toast. It guards async reads with the existing ticket pattern (`gallery.ts:163-171`, `stale()` at `:248`), computes which actions exist (moving `gallery.ts:293-330` into one policy function), and publishes a **view model**. It never touches the DOM.
3. **Packs** consume the view model and render chrome. A pack may use shared, safety-critical content renderers (`renderMarkdown`, `renderBody`, `renderPreview`, `renderDiff` — `frontend/src/render.ts:150,244,376,396`) and shared atoms (`el`, `who`), but it may not call `Source` and may not read `localStorage`. Every interaction goes through named controller commands; artifact actions go through `controller.run(actionId)` using ids from the VM, so a generic or third-party pack can render actions it does not understand.

Rule of thumb that keeps the VM honest: **the VM carries every string and decision that needs a domain rule** (action gating, pickup eligibility, label formatting, truncation, empty-state copy); packs only decide layout and styling. This is also the component-isolation answer: components that must stay identical across packs (markdown, diff, sandboxed preview, identity chips) are shared renderers; components that are chrome (row density, action bar, header, version bar, toasts, popovers) live *inside* a pack and may legitimately diverge — that divergence is the point of a pack.

### View model contract (`core/vm.ts`)

```ts
export const CONTRACT_VERSION = 1;

export type Surface = 'hub' | 'chat' | 'share';
export type View = 'all' | 'inbox';

export interface GalleryVM {
  contract: 1;
  surface: Surface;
  ui: UiConfig;                       // pack, layout, density, theme (resolved)
  header: HeaderVM;
  tabs: TabsVM;
  list: ListVM;
  detail: DetailVM;
  status: StatusVM;
}

export interface HeaderVM {
  spaceName: string;
  statsLine: string;                  // pre-formatted (gallery.ts:186-192)
  identity: { user: string; agent: string; machine: string; editable: boolean };
  live: 'live' | 'polling' | 'offline' | null;
}

export interface TabsVM { view: View; inboxCount: number }   // count '' vs '3' rule kept from gallery.ts:200

export interface ArtifactRowVM {
  id: string;
  name: string;
  version: number;
  kindLabel: string;                  // KIND_LABEL moved out of gallery.ts:6-18
  kind: string;                       // for `k-${kind}` styling
  metaLine: string;
  messageLine?: string;
  badges: { to?: string; pickedUp: boolean };
  selected: boolean;
}

export interface EmptyStateVM { text: string; hint?: string }  // gallery.ts:206-209 copy moves here

export interface ListVM { rows: ArtifactRowVM[]; empty: EmptyStateVM | null; loading: boolean }

export type BodyVM =
  | { mode: 'text'; text: string; truncated: boolean }
  | { mode: 'markdown' | 'csv' | 'json' | 'diff-view' | 'pre'; text: string }   // renderBody handles
  | { mode: 'preview'; kind: 'html' | 'svg'; source: string }                   // packs offer a toggle
  | { mode: 'compare'; from: number; to: number; lines: DiffLineVM[] }
  | { mode: 'image'; alt: string }
  | { mode: 'binary'; mime: string; size: string; how: string };               // gallery.ts:379-381

export interface ArtifactActionVM { id: string; label: string; style: 'primary' | 'normal'; enabled: boolean }

export interface DetailVM {
  state: 'empty' | 'loading' | 'ready' | 'error';
  error?: string;
  artifact?: {
    name: string; version: number; author: Identity;
    metaLine: string; handoff?: { to?: string; message?: string };
    acks: { by: Identity; note?: string; when: string }[];
    tags: string[];
  };
  body?: BodyVM;
  versions?: { id: string; version: number; current: boolean; title: string }[];
  actions: ArtifactActionVM[];
  back: boolean;                      // focus/mobile layout affordance
}

export interface StatusVM { text: string; tone: 'info' | 'error'; ephemeral: boolean }
```

Notes:

- `DiffLineVM[]` requires splitting `renderLineDiff` (`render.ts:298-360`) into a pure `computeLineDiff(old, new): DiffLineVM[]` plus the DOM renderer. The bounded-cell rule (`render.ts:291`) stays in the pure side. This is the only content renderer that changes shape; markdown/csv/preview remain DOM-producing and shared.
- Formatting (`timeAgo`, `humanSize`, `errorText` — `render.ts:21-36`) moves to `core/format.ts` so the controller can pre-format; `render.ts` re-exports for compatibility.
- Region VMs are reusable by a small read-only controller for the share surface (same `DetailVM`/`BodyVM`, no `ListVM`).
- The VM is *not* required to be wire-safe or serializable beyond JSON; it is a render input. Golden JSON fixtures in tests give it a stability check.

### Controller contract (`core/controller.ts`)

```ts
export interface ControllerOptions {
  env: Env;
  ui: UiConfig;
  debounceMs?: number;                // default 220, from gallery.ts:71
}

export class BatonController {
  constructor(source: Source, opts: ControllerOptions);
  subscribe(fn: (vm: GalleryVM, changed: ChangedRegions) => void): () => void;
  vm(): GalleryVM;

  // commands (the only way packs mutate state)
  refresh(): Promise<void>;
  setQuery(q: string): void;           // debounced internally
  setView(view: View): void;
  select(id: string): void;            // idempotent; env.presence.onSelect fires here
  setUi(next: UiConfig): void;         // persists via env.preferences, emits
  run(actionId: string): Promise<void>;
  renameUser(name: string): Promise<void>;
  note(text: string, isError?: boolean): void;   // status line / toast
  dispose(): void;
}
```

`ChangedRegions` (`{ header?: true; tabs?: true; list?: true; detail?: true; status?: true }`) lets packs update subtrees instead of replacing everything, which is how we stop losing focus on SSE refreshes (today every render rebuilds all rows, `gallery.ts:181-210`).

Action ids and their gating move into `core/actions.ts`, one function:

```ts
export function detailActions(a: Artifact, snap: Snapshot, env: Env, source: Source): ArtifactActionVM[]
```

This is the single source of the rules currently spread over `gallery.ts:293-330`, and it makes the "Copy appears only when a clipboard exists" and "Download appears in chat via the host" fixes a one-line capability check.

### Environment ports (`ports/env.ts`)

```ts
export interface Env {
  surface: Surface;
  capabilities: {
    network: boolean;        // false in chat (mcp-app.ts:8-12)
    storage: boolean;        // uiStorage() !== undefined (web.ts:32-39, mcp-app.ts:74-80)
    clipboard: boolean;
    live: boolean;           // SSE available (web.ts:113-140)
  };
  preferences: {             // baton.ui persistence + renameUser
    read(): Partial<UiConfig>;
    write(config: UiConfig): void;
    setUserName(name: string): Promise<void>;
  };
  clipboard?: (text: string) => Promise<void>;
  download?: (a: Artifact) => Promise<void>;      // web: blob save (web.ts:65-72); chat: app.downloadFile
  openLink?: (url: string) => void;               // chat: app.openLink
  presence?: {
    onSelect(a: Artifact): void;                  // chat: updateModelContext (mcp-app.ts:59-71)
    askAgent(a: Artifact): Promise<void>;         // chat: sendMessage (mcp-app.ts:53-58)
  };
  theme?: { apply(choice: ThemeChoice): void };   // chat: host theme (mcp-app.ts:93-98)
}
```

The chat entry builds this once (`chatEnv(app)`), the web entry builds `webEnv()`; the controller is identical. `renameUser` becomes a preferences concern instead of a `Source` member.

### Pack manifest and registry (`packs/registry.ts`)

```ts
export interface PackManifest {
  id: string;                 // validated like LAYOUT_ID, ui/registry.ts:22
  name: string;
  version: string;
  contract: 1;                // must equal CONTRACT_VERSION
  surfaces: Surface[];        // which surfaces this pack may serve
  layouts: LayoutDefinition[];         // contributes to ui/registry.ts
  defaultLayout: string;
  testIds: Record<string, string>;     // conformance harness hooks (see Migration)
}

export interface PackContext {
  root: HTMLElement;
  controller: BatonController;
  config: UiConfig;
  env: Env;
}

export interface BatonPack {
  manifest: PackManifest;
  mount(ctx: PackContext): { dispose(): void };  // pack subscribes itself
}

export function registerPack(pack: BatonPack): void;      // mirrors registerLayout, ui/registry.ts:45-50
export function resolvePack(surface: Surface, wanted?: string): BatonPack;
// wanted (if registered and surfaces.includes(surface)) else surface default
// hub -> 'web', chat -> 'inchat', share -> 'share'
```

Registration validates: id regex, contract major, unique id, layout ids valid. Invalid config falls back exactly like `layout=nope` does today (covered at `frontend/e2e/web.e2e.mjs:200-204`) instead of breaking the page.

### Config schema and precedence

`UiConfig` (`ui/config.ts:16-20`) gains one field:

```jsonc
{ "pack": "web", "layout": "classic", "density": "comfortable", "theme": "system" }
```

Resolution order for every surface: **URL query > `baton.ui` in storage > injected deployment defaults > code defaults**. The existing `readUiConfig(search, storage)` (`config.ts:97-110`) gains an optional `defaults` argument; `uiQuery` (`config.ts:134-140`) includes `pack` when non-default.

Deployment defaults are injected as a meta tag so operators can configure without rebuilding, uniformly for hub and chat (the chat frame has no network, so a fetch of `/v1/ui.json` is not an option there):

```html
<meta name="baton-ui" content="{&quot;pack&quot;:&quot;web&quot;,&quot;theme&quot;:&quot;system&quot;}">
```

- Hub: the `ui()` handler (`backend/src/app.ts:466-473`) injects the tag into the loaded HTML from `BATON_UI_DEFAULTS` / `opts.uiDefaults` (same env-name family as the existing `BATON_UI_PATH`, `BATON_APP_UI_PATH`).
- Chat: `loadUi()` (`code/src/server.ts:36-48`) does the same from `BATON_APP_UI_DEFAULTS`.
- Escaping: `JSON.stringify` then escape `"` and `<`; parse failures are ignored. The tag is server-authored, never user data.

The View menu stays the per-viewer control for layout/density/theme; `pack` is not in the menu by default (operator choice), but `?pack=` and storage make it overridable for testing and power users. The View menu's layout section already renders from the registry (`view-menu.ts:55-59` via `listLayouts()`), so pack-contributed layouts appear automatically — that part needs no changes.

### How packs are built as single-file bundles

The build shape does not change: one entry per HTML file via `BATON_ENTRY`/`BATON_OUT` and `viteSingleFile` (`frontend/vite.config.ts:7-16`), two entries in `npm run build` (`frontend/package.json:9`), copied by `infra/bundle-ui.mjs:9-14`.

- Packs are ordinary TS modules registered in the entry's module graph. `web.ts` imports the `web` and `share` packs; `mcp-app.ts` imports the `inchat` pack. Vite inlines everything, so a single `index.html` serves both the hub gallery and `/s/:share` (`backend/src/app.ts:483-484` dispatch, `web.ts:250-251` routing) with both packs present.
- Pack CSS ships as `packs/<id>/<id>.css` imported with `?inline` and injected as a `<style>` at `mount`, scoped by a `data-pack` attribute on the shell (alongside `data-layout`/`data-density`, `config.ts:113-116`). A pack is only styled while mounted; the base sheet (`styles.css`) keeps tokens (`styles.css:1-55`) and shared primitives only.
- Cost: the hub bundle grows by the share pack (~KB, mostly already-inlined renderers); the chat bundle carries only `inchat`. There is no dynamic import — under the single-file constraint it would just be inlined anyway.
- Unchanged: CSP (`backend/src/app.ts:57-67`), serving routes, `loadUi` candidates (`backend/src/server.ts:40-56`, `code/src/server.ts:36-48`), npm package layout.

### Third-party packs (later, explicitly bounded)

Two supported paths, in trust order:

1. **Build-time (any surface, any fork).** Drop `packs/<id>/` in the tree, import it in the entry, `registerPack`. The published bundle stays single-file. This is the recommended path for the first external pack.
2. **Hub-side injected packs (operator-installed only).** Extend `AppOptions` with `uiPacks?: () => Promise<{ id: string; js: string }[]>` (backed by a directory, e.g. `BATON_UI_PACKS_DIR`). The `ui()` handler prepends an inline `<script>` per pack before the app bundle; each pack is an IIFE that calls a global `window.__batonRegisterPack(manifest, mount)`, validated against the same registry rules. The chat resource can do the same in `loadUi()` (`code/src/server.ts:36-48`) if an operator needs it.

Honesty about the boundary: CSP allows inline script only (`app.ts:57-67`), so a third-party pack is *inlined code in the hub page* and runs same-origin with access to `baton.token` in the same JS realm. There is no safe sandbox for a DOM pack short of an iframe + message protocol, which would forfeit the shared-DOM benefits. Therefore: operator-installed packs are trusted code, like a plugin with binary trust; never accept a pack URL from an untrusted party. This is a documented constraint, not a solution. The chat surface has no network and cannot fetch packs at all, so "third-party in chat" means "inlined by the operator building the resource".

## Code / file-layout and interface sketches

```
frontend/src/
  core/
    controller.ts        # BatonController: state, async guards, commands (from gallery.ts:163-424)
    vm.ts                # CONTRACT_VERSION, GalleryVM and region VMs
    actions.ts           # detailActions() policy (from gallery.ts:293-330)
    format.ts            # timeAgo, humanSize, errorText, KIND_LABEL (from render.ts:21-36, gallery.ts:6-18)
    diff.ts              # computeLineDiff(): DiffLineVM[] (split from render.ts:298-360)
  ports/
    env.ts               # Env, Surface, port types
  packs/
    registry.ts          # PackManifest, registerPack, resolvePack
    web/
      index.ts           # manifest { surfaces: ['hub','share'] initially }, mount, chrome
      web.css
    share/
      index.ts           # read-only detail page pack (from web.ts:216-240) + ShareController
      share.css
    inchat/
      index.ts           # chat pack: host sizing, host ports, no .mcp class hack
      inchat.css         # host var -> token mapping, containerDimensions sizing
  render/                # shared safe content renderers (split from render.ts)
    dom.ts markdown.ts diff.ts preview.ts body.ts chips.ts
  ui/                    # existing config.ts, registry.ts, view-menu.ts (config gains pack + defaults)
  types.ts               # wire types; Source shrunk to data members
  web.ts                 # boot: env, config(+meta defaults), resolvePack, mount, SSE
  mcp-app.ts             # boot: env(app), config, resolvePack, host context, fallback reload
  styles.css             # tokens + shared primitives only
```

Entry sketches:

```ts
// web.ts (replaces web.ts:190-214)
const token = store(TOKEN_KEY);
const env = webEnv();                                    // clipboard, prefs, download(blob), live
const config = readUiConfig(location.search, uiStorage(), metaDefaults());
const pack = resolvePack(surfaceOf(location.pathname), config.pack); // hub | share
const controller = new BatonController(restSource(token), { env, ui: config });
pack.mount({ root, controller, config, env });
await controller.refresh();
if (env.capabilities.live) void live(token, () => void controller.refresh());
```

```ts
// mcp-app.ts (replaces mcp-app.ts:82-117)
const app = new App({ name: 'Baton gallery', version: '0.1.0' }, {});
const env = chatEnv(app);          // clipboard:false, download via app.downloadFile,
                                   // openLink, presence (updateModelContext/sendMessage),
                                   // theme via applyDocumentTheme/applyContext
const config = readUiConfig('', env.capabilities.storage ? uiStorage() : undefined, metaDefaults());
const controller = new BatonController(sourceOverTools(app), { env, ui: config });
resolvePack('chat', config.pack).mount({ root, controller, config, env });
app.ontoolresult = (p) => { if (isSnapshot(p.structuredContent)) controller.setSnapshot(p.structuredContent); };
```

(`setSnapshot` is the VM's entry for host-delivered data; the controller still owns the refresh ticket and derived regions.)

## Surface coverage

| Surface | Entry / route | Pack (default) | Data port | Environment specifics handled by |
|---|---|---|---|---|
| Hub web gallery | `/`, `web.ts` | `web` | REST adapter (`web.ts:74-111`) | clipboard, blob download, SSE (`web.ts:113-140`), `baton.ui` storage, `?pack=` |
| In-chat MCP App | `ui://baton/gallery.html` (`code/src/server.ts:379-387`) | `inchat` | tools over `callServerTool` (`mcp-app.ts:32-72`) | host sizing (`containerDimensions`, no 560 px pin), host palette vars (`--color-*` → Baton tokens), `app.downloadFile`/`openLink`, `updateModelContext`/`sendMessage`, no storage/network |
| Public share/invite | `/s/:share` (`backend/src/app.ts:484`) | `share` | `/v1/shared/:share` (`web.ts:220-221`) — note `publicDetail` has no `id`/`space` | read-only: no actions, no token, no SSE; invite-link landing stays in `web` pack (`web.ts:142-188,242-248`) |
| Mobile | same entries, viewport ≤720 px (`styles.css:785-805`) | same packs | same | pane collapse stays a layout rule inside `web` pack; `focus` layout already models one-pane + back (`styles.css:372-395`) |

Surface notes:

- **Web**: keeps class names and behavior of the current gallery; `web` pack initially claims `['hub','share']` so step 4 can split the share pack without a flag day. The View menu continues to list pack-contributed layouts (classic, focus) and pack-agnostic density/theme.
- **In-chat**: the pack is deliberately thinner — fixed frame budget, no `.mcp` global class (pack CSS mounts with the pack), actions derived from `Env` (Copy only if the host provides a clipboard port; Download appears via `app.downloadFile` instead of being absent; "Ask the agent" is the presence port). Theme: inchat CSS maps host variables onto Baton tokens (`--bg: var(--color-background-primary, #fff)` etc.) instead of relying on `applyHostStyleVariables` writing names nobody reads (`mcp-app.ts:96`, `styles.css:1-55`).
- **Share/invite**: `ShareController` fetches `/v1/shared/:share` and produces a `DetailVM`; the share pack renders it with the shared content renderers. `capabilities` are all false, `actions` is empty; public URLs stay server-formed (`backend/src/app.ts:417`).
- **Mobile**: not a pack — altering arrangement per width is what layouts are for; a separate mobile pack would duplicate state handling for zero structural gain.

## Migration plan

Each step is independently shippable and keeps both Chrome suites green at its end; classes/markup do not change until step 6.

| # | Step | Touches | Gate |
|---|---|---|---|
| 0 | **Done** (this increment): config resolution, layout registry, density/theme, View menu | `ui/*`, `gallery.ts:33-112`, `web.e2e.mjs:156-205` | green today |
| 1 | Extract `core/` (controller, VM, actions, format, pure diff); `Gallery` becomes a thin renderer subscribing to the controller. No DOM change. | `gallery.ts` → `core/*` + `packs/web/index.ts` | `web.e2e.mjs` + `mcp-app.e2e.mjs` pass **unmodified** |
| 2 | Introduce `Env`/ports; move clipboard/download/openLink/presence/rename into web and chat envs; drop those members from `Source`. Fixes dead in-chat Copy and enables host Download. | `types.ts:68-80` shrinks; `web.ts`, `mcp-app.ts` | mcp-app suite updated **intentionally** for Download presence; web suite unchanged |
| 3 | Pack registry, `?pack=`, meta-injected defaults, `data-pack` attribute, pack-scoped CSS via `?inline`. Only `web` registered; nothing visible changes. | `packs/registry.ts`, `ui/config.ts`, `backend/src/app.ts:466-473`, `code/src/server.ts:36-48` | new resolution tests mirror `layout=nope` (`web.e2e.mjs:200-204`) |
| 4 | Split share surface into `packs/share` + `ShareController`; delete the re-implementation at `web.ts:216-240`. | `web.ts`, `packs/share` | share-page assertions (`web.e2e.mjs:227-228`) unchanged |
| 5 | Split `packs/inchat`: host sizing via `containerDimensions`, host-var token mapping, `.mcp` class retired. | `mcp-app.ts`, `styles.css:75-90`, new pack CSS | mcp-app suite: theme assertion (`data-theme=dark`) unchanged; height behavior checked in the host harness |
| 6 | Freeze the DOM contract: manifest `testIds`, pack conformance suite (same scenario script run per pack through `testIds`), golden `GalleryVM` fixtures; controller unit tests via `node --test`. | `frontend/e2e/*`, `frontend/test/core.*` | conformance + goldens green for `web` and `inchat` |
| 7 | (Deferred) third-party loading: `opts.uiPacks` inline injection for hub; docs + validation. | `backend/src/app.ts`, `code/src/server.ts`, docs | manual smoke + registry fallback test |

Ordering rationale: step 1 proves the seam with zero user-visible change; step 2 converts environment differences into data (the actual cause of surface drift); steps 3–5 make surface choice configuration; step 6 pays down the class-selector debt the recon flagged before pack count grows; step 7 is additive and can wait for a real external pack request.

## Trade-offs

Gains:

- **One state machine, N skins.** Pickup gating, compare, ticket staleness, truncation and empty states exist once; web/chat/share cannot drift on semantics. The share page reuses the detail renderers instead of re-implementing them (`web.ts:216-240` disappears).
- **Real configurability.** Pack per surface via URL/storage/injected defaults; operators can change defaults without rebuilding; the chat resource can adapt to different hosts through `Env` instead of a hardcoded `.mcp` block.
- **Honest host integration.** Clipboard, download, links, presence and theme become capability-checked ports — dead buttons disappear instead of failing silently; `app.downloadFile`/`app.openLink` get used.
- **Testability.** Policy and async state get headless tests; packs get a conformance suite through manifest `testIds` instead of brittle class coupling.
- **Clear extension story.** A third-party pack is a manifest + `mount`, with an explicit trust boundary.

Costs:

- **Indirection.** ~5 new core modules; contributors must learn the VM↔chrome split. Mitigated by keeping the VM flat and documented, and by step 1 being a pure move.
- **VM churn risk.** A controller field added without a VM field is invisible to packs. Mitigated by `contract: 1`, golden fixtures, and the rule that actions/strings (not raw wire data) are the VM's payload.
- **Two customization axes** (pack vs layout) can confuse. Mitigated: layouts remain the only viewer-facing choice; packs are operator/config-facing.
- **Bundle growth** on the hub entry from the share pack; trivial (~KB), and the single-file constraint makes any alternative worse.
- **Migration touches every UI file once.** Sequenced so each PR is reviewable and suites gate it.
- **No framework.** Deliberately preserved; nothing here needs one.

Explicitly out of scope: client-side routing/deep links, pagination, API reshaping (beyond an additive `Snapshot.seq`), and a plugin marketplace.

## Risks

1. **Contract drift between controller and packs.** Mitigation: versioned contract, golden VM fixtures in CI, conformance suite through `testIds`, and the rule that packs never call `Source` or `localStorage` (enforced by convention now, lint later).
2. **Breaking the class-selector contract mid-migration.** `web.e2e.mjs`, `mcp-app.e2e.mjs`, `screenshots.mjs` and `record-demo.mjs` depend on classes; docs images are generated from them. Mitigation: no markup changes in steps 1–5; step 6 moves selectors to `testIds` in one dedicated change with test updates in the same PR.
3. **CSP and single-file constraint forbid runtime pack loading.** `script-src 'unsafe-inline'` only (`backend/src/app.ts:57-67`); the chat frame has no network by design. Mitigation: packs are bundled or operator-inlined; documented as a hard limit, not a bug. If external pack files are ever wanted, CSP must add `'self'` plus a static route — a decision, not a default.
4. **Host variance in chat.** Not every host supplies `containerDimensions`, `downloadFile` or `openLink`. Mitigation: capability detection at mount, fallbacks (hide action, copy-to-status instead of clipboard), and the test host (`frontend/e2e/host.ts`) extended to simulate missing capabilities so absence paths stay tested.
5. **Focus and selection loss on live refresh.** Today every render rebuilds rows (`gallery.ts:181-210`), and SSE can refresh mid-keyboard-navigation. Mitigation: `ChangedRegions` updates plus stable `data-id` keys, verified in step 6.
6. **Trust boundary erosion via injected packs.** Inlined hub packs run same-origin and can read `baton.token`. Mitigation: operator-installed only, documented; no remote pack URLs; the chat path never accepts runtime packs.
7. **Over-splitting.** If `inchat` and `web` converge later, merge back — packs are composition layers, shared renderers keep duplication near zero meanwhile.

## Open questions

1. Pack selection policy: per-viewer `?pack=` + storage, or operator-only? (Recommendation: both, with operator default and no menu entry for pack.)
2. Is the invite/create-space landing (`web.ts:142-188`) in scope as its own pack surface, or does it stay inside `web`? (Recommendation: stay inside `web` for now.)
3. Controller unit tests: adopt `node --test` with a small `tsc` test build (no new dependencies), or keep everything in playwright? (Recommendation: `node --test` for `core/`.)
4. Third-party pack injection: acceptable with inline scripts + operator trust, or should the hub only ever load compiled-in packs? (Recommendation: start compiled-in; add injection only with a concrete external pack.)
5. Should `Snapshot` gain `seq` as part of step 3 (additive; `baton_gallery` already returns it — `code/src/server.ts:369-375` — and the web adapter drops it at `web.ts:77-84`), or wait for the API-contract track?
6. Density: keep global (`data-density`, `styles.css:397-414`) or make it pack-defined? (Recommendation: keep global; it is genuinely pack-agnostic.)
7. When the share pack lands, should `/s/:share` also offer a lite "open in gallery" affordance for viewers who have a token, or stay strictly anonymous? (Recommendation: strictly anonymous; link affordances belong to the hub pack.)
