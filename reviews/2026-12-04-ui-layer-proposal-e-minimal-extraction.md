# E-MINIMAL proposal

**Status:** Proposal for owner review, 2026-12-04.
Independent design pass E (did not read the A–D drafts). Compared against the archetypes named in the brief; if those drafts mean something narrower, the comparison axes still apply.

**Bottom line:** Extract the two entries and the `Gallery` monolith into isolated modules behind one `SurfacePreset` + `UiConfig` seam. No pack system, no registry-of-UI-layers, no framework, no build or serving changes. Roughly 2–3 focused days, each step independently shippable, existing browser suites stay green throughout.

---

## Problem

The owner's brief: *"help me design and decide. like better ui and interaction. ui layer switchable/pluggable/configurable. (all others well, as isolated as components better)."*

What exists today (as read on 2026-12-04; the recon digests predate the working tree and are stale on this point):

- Two 12-line HTML entries (`frontend/index.html`, `frontend/mcp-app.html`) build to single-file bundles via `frontend/vite.config.ts:7-16`, copied by `infra/bundle-ui.mjs:11-14` and served by `backend/src/app.ts:466-484` (hub, `UI_CSP` at `:57-67`) and `code/src/server.ts:36-50` (`loadUi`).
- The first slice of the seam **already landed**: `frontend/src/ui/config.ts` (config resolution + `applyChrome`/`applyTheme`), `frontend/src/ui/registry.ts` (static layout map), `frontend/src/ui/view-menu.ts` (the View popover), `Gallery` consuming `{ ui, onUiChange }` (`gallery.ts:45-112`), CSS keyed off `data-layout`/`data-density` (`styles.css:371-416`), and e2e coverage of layout/density/theme switching (`frontend/e2e/mcp-app.e2e.mjs:110-124`).
- What that slice did **not** fix: `Gallery` is still a 398-line class that mixes data orchestration (`:163-171`), shell DOM (`:82-99`), permission-gated actions (`:280-330`), identity editing (`:129-161`), detail rendering with local preview/compare state (`:242-424`), and toasts (`:123-126`). `web.ts` (251 lines) mixes token boot, REST adapter, SSE, landing, shared page, and dispatch (`:74-251`). Surface divergence still leaks as a document class (`.mcp`, `mcp-app.ts:14`, consumed at `styles.css:74-90` for the fixed 560 px height), a host-theme branch (`mcp-app.ts:93-98`), and per-surface fetch constants (`web.ts:80,86` vs `mcp-app.ts:39`). The public share page re-implements the detail head and body by hand (`web.ts:217-240`) instead of reusing the gallery's.
- Consequence: "switchable/configurable" currently stops at three knobs, and adding or changing a surface still means editing entries, adapters, CSS, and tests in place. The e2e suites, screenshot generator (`frontend/e2e/screenshots.mjs`), and demo recorder (`frontend/e2e/record-demo.mjs`) pin the class contract, so every further change is entangled with the docs pipeline.

The decision on the table is how far to go: minimal extraction (this proposal), a UI pack/registry system (A), or a component-framework/package rewrite (B).

---

## Design

### The decision in one sentence

Keep the vanilla-TS, single-file, one-controller architecture, but (1) move every surface-specific concern into a `SurfacePreset`, (2) move data I/O into adapter modules implementing the existing `Source` contract (`types.ts:68-80`), and (3) turn the Gallery's inline DOM builders into small prop-and-callback components, with one pure policy module deciding which actions exist.

### Principles (the rules that make the extraction meaningful)

1. **One seam.** Entries choose a `SurfacePreset` and an adapter; nothing else branches on "am I the web or the chat". Presets supply defaults, theme ownership, frame height, and parity constants. Viewer preferences (URL > storage > preset default) resolve on top, web only.
2. **Components are functions that return `HTMLElement`.** Props in, callbacks out. No component imports a `Source`, reads `location`/`localStorage`, or touches `ext-apps`. This is what makes them reusable by the share page and portable to a future pack/framework (A or B) unchanged.
3. **Only adapters do I/O.** `data/rest-source.ts`, `data/mcp-source.ts`, `data/live.ts`. This isolates the two platform assumptions that actually differ: same-origin `fetch` + SSE + localStorage vs. postMessage tool calls with no network.
4. **Safety stays in `render.ts`.** Components compose nodes built by `el()`; no `innerHTML` anywhere (`render.ts:1-5`). Preview stays a `sandbox=""` iframe (`render.ts:396-408`).
5. **CSS arrangement is data-keyed.** `data-layout`, `data-density`, and a new `data-surface` live on the gallery shell; component class names remain the styling contract (tests depend on them, see Risks). No JS reads computed styles to decide behavior.

### What gets extracted (file → file, all paths real today)

| From | To | Notes |
|---|---|---|
| `gallery.ts:21-29` `who()` | `ui/identity.ts` | Used by rows, detail, share; currently exported from Gallery's module |
| `gallery.ts:212-232` `row()` | `ui/artifact-row.ts` | Props: artifact, selected, onSelect |
| `gallery.ts:334-350` head/handoff/acks/tags | `ui/detail-head.ts` | Takes a `ArtifactView`, not `Artifact` (see share note) |
| `gallery.ts:406-421` versions bar | `ui/detail-versions.ts` | Props: versions, activeId, onPick |
| `gallery.ts:280-330` action assembly | `ui/action-bar.ts` + `ui/policy.ts` | Policy is pure and unit-testable; controller maps ids → handlers |
| `gallery.ts:206-209` empty copy | `ui/empty-state.ts` | Copy becomes a prop so share/inbox/search variants stay local |
| `gallery.ts:82-99` shell composition | `ui/shell.ts` | Returns named element references, layout unchanged |
| `web.ts:142-188` landing | `flows/landing.ts` | Create-space only when `open_signup` (`web.ts:165-185`) |
| `web.ts:217-240` shared page | `flows/shared.ts` | Reuses `detail-head` + `renderBody`; no token, no Gallery mount |
| `web.ts:74-111` `restSource` | `data/rest-source.ts` | Takes `{ token, limits }` |
| `web.ts:114-140` SSE loop | `data/live.ts` | Unchanged behavior |
| `mcp-app.ts:32-72` tool-backed source | `data/mcp-source.ts` | The only module besides the entry importing `ext-apps` |
| `gallery.ts:38-424` remainder | `flows/gallery.ts` | Controller: data, selection, ticket, view/query, composition only |
| `web.ts` / `mcp-app.ts` remain | entries, ~40–60 lines each | Token/invite boot (`web.ts:242-251`), host bridge and theme (`mcp-app.ts:93-117`), mount |

Deliberately **left untouched**: `render.ts` (already a pure, dependency-free module; splitting it by kind now is churn with no consumer), `types.ts`, the single `styles.css` entry, and the e2e scripts (only additive `data-role` hooks, see Migration step 0). `ui/registry.ts` stays as a constant layout table; if the word "registry" reads as over-reach, rename the file to `layouts.ts` — it is configuration data, not a loader.

### Deliberately out of scope (not hidden inside E)

Hash routing/deep links, keyboard list navigation and focus retention, SSE patch-in-place and `seq` gap handling, a canonical REST snapshot endpoint, server-side capability flags (`can_ack`/`mine`/`open`), the artifact `kind` taxonomy, pagination past the 200 cap, a members/space switcher, runtime pack loading, third-party skins, and any framework adoption. These are real interaction and API improvements, but they are separate decisions; E must not pretend architecture work is UX work, or vice versa.

---

## Code/file-layout and interface sketches

### Target layout

```
frontend/src
  web.ts                    entry: invite/token boot, dispatch, mount web preset
  mcp-app.ts                entry: ext-apps bridge, host theme, mount mcp preset
  flows/
    landing.ts              invite acceptance + create space
    shared.ts               /s/:share read-only page
    gallery.ts              controller (data, selection, ticket, search, tabs, ui)
  ui/
    config.ts               UiConfig resolution (exists)
    registry.ts             static layout table (exists)
    presets.ts              SurfacePreset map — the seam (new)
    view-menu.ts            exists
    shell.ts                header/tools/panes/status composition (new)
    identity.ts             identity chips (new)
    artifact-row.ts         list row (new)
    detail-head.ts          title/meta/handoff/acks/tags (new)
    detail-versions.ts      version buttons (new)
    action-bar.ts           renders buttons from ActionId[] (new)
    policy.ts               pure: availableActions(ctx) (new)
    empty-state.ts          empty list copy (new)
  data/
    rest-source.ts          fetch adapter + ApiError (from web.ts)
    mcp-source.ts           tool adapter (from mcp-app.ts)
    live.ts                 SSE refetch loop (from web.ts)
  render.ts                 unchanged, pure
  types.ts                  unchanged; exported Artifact/Identity/Ack reused by ArtifactView
  styles.css                unchanged entry; may later @import tokens/components/surfaces
```

### Dependency rules

| Module | May import | Must not import |
|---|---|---|
| `web.ts`, `mcp-app.ts` (entries) | `flows/*`, `data/*`, `ui/presets`, `ui/config`, `styles.css`, `ext-apps` (mcp only) | component internals; each other |
| `flows/*` | `ui/*` components, `render`, `types`, `data` interfaces | `ext-apps`; the entries; `fetch`/`localStorage` directly |
| `ui/*` | `render` (`el`), `types` (types only), `ui/config` | `Source` implementations, `ext-apps`, `fetch`, `location`, `localStorage` |
| `data/*` | `types`, platform APIs (`fetch`, `App`) | `render`, `ui/*` |
| `render.ts` | nothing | everything |

Enforcement is by review plus one cheap check: a `frontend/src` import-boundary grep in CI (e.g., forbid `from '../gallery'` in `ui/`, forbid `ext-apps` outside `mcp-app.ts`/`data/mcp-source.ts`). No ESLint plugin needed.

### The seam

```ts
// frontend/src/ui/presets.ts
import { DEFAULT_UI, type UiConfig } from './config';

export type SurfaceId = 'web' | 'mcp';

export interface SurfaceLimits {
  /** List page size for adapters that page (web: 200, web.ts:80). */
  listLimit: number;
  /** Content bytes fetched for preview (web 400_000 web.ts:86; mcp 200_000 mcp-app.ts:39). */
  maxBytes: number;
}

export interface SurfacePreset {
  id: SurfaceId;
  /** Fallbacks before a viewer's URL or stored preference. */
  defaults: UiConfig;
  /** Who owns the palette when theme === 'system'. */
  systemTheme: 'page' | 'host';
  /** Shell height inside a chat frame; omit to fill the window. */
  frameHeightPx?: number;
  limits: SurfaceLimits;
}

export const PRESETS: Record<SurfaceId, SurfacePreset> = {
  web: { id: 'web', defaults: DEFAULT_UI, systemTheme: 'page', limits: { listLimit: 200, maxBytes: 400_000 } },
  mcp: { id: 'mcp', defaults: DEFAULT_UI, systemTheme: 'host', frameHeightPx: 560, limits: { listLimit: 200, maxBytes: 200_000 } },
};
```

```ts
// ui/config.ts — existing function, one added argument
export function applyChrome(root: HTMLElement, config: UiConfig, surface: SurfaceId): void {
  root.dataset.layout = config.layout;
  root.dataset.density = config.density;
  root.dataset.surface = surface;
}
```

```ts
// flows/gallery.ts
export interface GalleryOptions {
  surface: SurfacePreset;
  ui?: UiConfig;
  onUiChange?(next: UiConfig): void;
}
// constructor: shell = buildShell(); applyChrome(shell, ui, surface.id);
//   if (surface.frameHeightPx) shell.style.setProperty('--surface-height', `${surface.frameHeightPx}px`);
```

```css
/* styles.css — replaces .mcp .baton { height: 560px } (:88-90) */
.baton[data-surface='mcp'] { height: var(--surface-height, 560px); }
```

Entries become boring on purpose:

```ts
// web.ts
const preset = PRESETS.web;
const token = store(TOKEN_KEY);
const gallery = new Gallery(root, restSource(token, preset.limits), {
  surface: preset,
  ui: readUiConfig(location.search, uiStorage()),
  onUiChange: (c) => { writeStored(uiStorage(), c); history.replaceState(null, '', /* uiQuery(c) */); },
});
```

```ts
// mcp-app.ts
const preset = PRESETS.mcp;
const gallery = new Gallery(root, mcpSource(app), {
  surface: preset,
  ui: readUiConfig('', uiStorage()),
  onUiChange: (c) => { writeStored(uiStorage(), c); if (c.theme === 'system') applyContext(app.getHostContext()); },
});
```

### Components and policy

```ts
// ui/policy.ts — no DOM, testable with node:test
export type ActionId = 'ack' | 'preview' | 'copy' | 'download' | 'share' | 'ask';
export interface ActionContext {
  role: 'read' | 'write';
  inInbox: boolean;
  text: boolean;
  previewable: boolean;
  can: { ack: boolean; share: boolean; download: boolean; ask: boolean; copy: 'clipboard' | 'agent' | false };
}
export function availableActions(ctx: ActionContext): ActionId[];
```

```ts
// ui/artifact-row.ts
export interface RowProps { artifact: Artifact; selected: boolean; onSelect(a: Artifact): void; }
export function artifactRow(p: RowProps): HTMLElement; // returns the same <li.item><button.row> structure
```

```ts
// ui/detail-head.ts — the view-model that lets the share page reuse it
export interface ArtifactView {
  name: string; version: number; kind: string; mime: string; text: boolean;
  size: number; author: Identity; created_at: string;
  message?: string; to?: string; tags?: string[]; acks?: Ack[];
}
export function detailHead(view: ArtifactView, opts?: { onBack?: () => void }): HTMLElement;
```

`Artifact` satisfies `ArtifactView`; `publicDetail` (no `id`, `space`, `to`, `sha256`, `acks`) also satisfies it — this is the structural reason the share page can stop duplicating markup. The controller keeps preview/compare local state; only the head, versions, actions, and row are extracted, not `renderDetail`'s async orchestration (`gallery.ts:242-424`).

---

## Surface coverage

| | Web gallery (`/`) | In-chat MCP App | Share (`/s/:share`) & invite | Mobile |
|---|---|---|---|---|
| Mount | `flows/gallery.ts` with `web` preset | `flows/gallery.ts` with `mcp` preset | `flows/shared.ts` / `flows/landing.ts`; **no** Gallery | same web gallery (viewport mode) |
| Data | `data/rest-source.ts` + `data/live.ts` (SSE) | `data/mcp-source.ts` via `app.callServerTool`; no network, no SSE | tokenless REST `/v1/shared/:share`; no live updates | same as web |
| Config | URL params > `baton.ui` storage > preset (config.ts:97-110); View menu synced to URL (web.ts:204-209) | storage (often throws in sandbox; guarded config.ts:76-83) > preset; no URL | none; single artifact, fixed chrome | URL/storage as web |
| Theme owner | page (`prefers-color-scheme`) | chat host (`applyContext`, mcp-app.ts:93-98) | page | page |
| Height | fills window | preset `frameHeightPx: 560` via `data-surface` | content height | responsive CSS (`styles.css:785-811`) |
| Capabilities | ack/share/download/imageUrl/renameUser | ack/share/askAgent/onSelect; no download/imageUrl/rename | none (read-only) | as web |
| Copy action | `clipboard.writeText` (`gallery.ts:310-313`) | clipboard typically unavailable in `sandbox="allow-scripts"` (`frontend/e2e/host.ts:35-38`) — must become `copy: 'agent' \| false` in policy | absent | as web |

Notes:

- **Invite is a flow, not a surface.** Token capture stays in `web.ts:242-248`; the landing card (`web.ts:142-188`) is shared with "no token yet". `open_signup` gating is preserved (`web.ts:165-185`).
- **Mobile is a mode of web, not a preset.** The `viewing` class contract (`gallery.ts:177,236,333`; asserted `frontend/e2e/web.e2e.mjs:155-161`) also drives the `focus` layout (`styles.css:384-390`), so extraction must keep toggling the same shell class. Touch-target and wrap fixes belong to the interaction pass, not here.
- **Surface parity constants move into the preset** (`limits`), so `web.ts:80,86` vs `mcp-app.ts:39` can no longer drift silently.

---

## Migration plan

Each step is independently shippable; verification is the existing suites (documentation pass did not run them). Root gate: `npm run verify` (`package.json:20`); frontend-specific: `npm run test:ui -w frontend`, `npm run test:app -w frontend` (`frontend/package.json:12,14`).

| # | Step | Files touched | Risk | Verify |
|---|---|---|---|---|
| 0 | **Freeze the DOM contract, additively.** Add `data-role`/`data-surface` hooks next to existing classes; teach e2e to prefer `data-role` where it already queries structure. Do not rename classes. | `gallery.ts`, e2e scripts | Low | web + mcp suites; screenshots regenerate identically |
| 1 | **Move data adapters out of entries.** `rest-source.ts`, `mcp-source.ts`, `live.ts`; entries keep boot only. No DOM change. | `web.ts`, `mcp-app.ts`, new `data/*` | Low | both suites |
| 2 | **Extract UI pieces + policy.** identity, row, detail-head, versions, action-bar, empty-state, shell; add `policy.ts` with pure tests. | `gallery.ts` → `flows/gallery.ts`, new `ui/*` | Medium (selector-adjacent) | both suites; `node:test` for policy |
| 3 | **Extract flows.** `flows/landing.ts`, `flows/shared.ts` reusing detail-head; `web.ts` shrinks to boot + dispatch. | `web.ts`, new `flows/*` | Medium (share page shape) | `web.e2e.mjs:164-169` (shared h1/markdown) |
| 4 | **Introduce `presets.ts` and `data-surface`.** Replace the `.mcp` document class with `data-surface="mcp"`; move fixed height to `--surface-height`. Keep a `.mcp` CSS alias for one release. | `presets.ts`, `config.ts`, `styles.css:74-90`, entries | Low | mcp suite (theme/frame), screenshots at 900×580 |
| 5 | **Optional: split CSS** into `styles/{tokens,components,surfaces}.css` with one `@import` in `styles.css`, only once component count justifies it. Vite still inlines to one file. | `styles.css` | Low | screenshot diff; light/dark |
| 6 | **Document the rules.** One paragraph in `CONTRIBUTING.md` + link from this review; ADR if accepted. | docs | None | — |

Effort ballpark: step 0–1 half a day, step 2 one day, step 3 half to one day, step 4 half a day. Total ~2–3 days for one person familiar with the code. No new dependencies; no build, CSP, bundle, serving, or storage-format changes; no server work.

---

## Trade-offs

### What E buys

1. **Real isolation without infrastructure.** After step 4, every surface difference is expressible as preset data plus an adapter choice. `ui/*` modules can be unit-reasoned and reused by share/landing; the entries become ~50 lines each.
2. **Zero blast radius.** Single-file bundles, `UI_CSP` (`backend/src/app.ts:57-67`), `X-Frame-Options: DENY` (`:470`), `loadUi` candidates (`code/src/server.ts:36-50`), and the no-network MCP invariant are untouched. Every step is a revertible commit, not a migration.
3. **It is the common substrate for A and B.** A pack system needs a component/config contract to hand pack authors; a framework rewrite needs boundaries worth porting. E produces exactly those (props/callbacks, `ArtifactView`, `policy.ts`, presets). Skipping E and going straight to A or B means building the pack loader or the React tree around today's monolith.
4. **Cheap correctness wins along the way:** shared detail composer (no more share-page drift), parity constants in one place, a testable permission policy, and a `copy` capability that reflects what the chat sandbox can actually do.

### What E cannot do

- No runtime-swappable UI layers, third-party layouts, per-space branding, or independently versioned surfaces. "Configurable" means the preset/config knobs (layout, density, theme, limits), not downloadable skins.
- No routing/deep links, focus retention, virtualized lists, or optimistic patching — the interaction backlog stays open.
- The controller still re-renders wholesale and holds mutable fields; at 200 rows this is fine, at thousands it is not.
- Component boundaries are enforced by convention + a grep, not by the compiler or module system.

### Comparison with A and B

Working definitions (from the brief's axes; not read from the other drafts):

- **A — registry + pack system:** UI layers become build-time packs with a manifest; `loadUi` grows a surface→bundle map; operators or skins select a pack; a documented pack API.
- **B — component-framework/design-system rewrite:** Lit/React-style components, per-surface packages, component tests, a real state layer.

| Axis | E (this) | A (packs) | B (framework) |
|---|---|---|---|
| Time to first value | 2–3 days | +1–2 weeks on top of E-shaped work | 2–4+ weeks, rewrite |
| Infra touched | none | vite entries, `bundle-ui.mjs`, `loadUi`, CSP docs, test matrix × packs | package layout, deps (or hand-rolled runtime), test rewrite |
| Runtime flexibility | presets + URL/storage config | multiple first-party skins/surfaces | framework features, still one rendered UI at a time |
| Third-party skinning | impossible (CSP `script-src 'unsafe-inline'`) | possible only build-time unless CSP relaxed | same constraint |
| Risk to invariants | minimal | medium (per-surface CSP/doc, bundle sprawl) | highest (dependencies, hydration, network drift) |
| Right when | one maintainer, one gallery, need isolation + switchable presets now | ≥2 funded UI packs, per-space branding, or an operator plugin story | interaction complexity outgrows hand-built DOM, or the team grows |

What A buys that E cannot: independent surface lifecycles, operator-selectable skins, a platform story. What A still cannot do cheaply: true runtime plugins under today's CSP — so A is mostly a build-time merchandising system, and it *needs* E's component contract to be worth anything.

What B buys: reactivity, focus preservation, a11y primitives, component tests. What B costs: the ext-apps/no-network and single-file constraints don't go away; the class/screenshot suite must be rebuilt; a framework runtime lands in both bundles. B is justified by interaction ambitions, not by "configurable UI layer".

**Conditions under which E is the right call:** the owner wants the switchable layer to mean layout/density/theme presets plus clean component isolation, ships as a solo maintainer, values the single-file/CSP/no-network guarantees, and has no concrete demand for third-party skins or a second product surface this quarter. **When E is wrong:** if white-labeling or a mobile/native surface is already funded, go A and treat E's step 0–3 as pack v0; if the next interaction milestone is keyboard-first, virtualized, real-time patching, budget B and do E step 0–2 first so the rewrite starts from components, not a monolith.

---

## Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Class renames break `frontend/e2e/web.e2e.mjs`, `mcp-app.e2e.mjs`, `screenshots.mjs`, `record-demo.mjs`, and the README `<picture>` assets | Docs pipeline and CI fail; screenshots churn in the diff | Step 0 adds `data-role` hooks without renaming; keep classes for one release; regenerate `docs/web-ui-*.png`/`docs/mcp-app.png` in the same PR that changes markup |
| Share page fed a different shape (`publicDetail` lacks `id`/`space`/`to`/`acks`) | Reused components crash or render wrong metadata | `ArtifactView` view-model (above); `flows/shared.ts` maps before rendering |
| Copy action is dead in chat (opaque-origin sandbox; `navigator.clipboard` unavailable, `gallery.ts:311,323` unguarded) | Error toast on a visible button; trust erosion | Policy `copy: 'clipboard' ⎮ 'agent' ⎮ false`; mcp preset uses agent fallback ("ask the agent to copy") or hides it |
| Host theme re-application drifts when theme toggles "system" | Chat palette mismatch | Theme ownership stays in `mcp-app.ts:85-98` only; preset carries `systemTheme` but the entry does the applying |
| CSS split reorders rules and shifts layout | Visual regressions | Optional step 5; fixed import order in the single entry; screenshot diff before/after |
| Over-extraction (badges, toasts as components) adds ceremony | Slower future changes | Extraction rule: extract only if reused twice or has its own state/policy; leave `render.ts` and detail async logic alone |
| Concepts leak anyway (e.g., a component starts importing `Source`) | E decays into the monolith again | Dependency table + import-boundary grep in CI |
| Preset/config duplication grows into an accidental plugin API | Owner inherits A's maintenance without A's capability | Presets are internal; no external promise in docs until A is decided |

---

## Open questions

1. **"Registry" wording.** `ui/registry.ts:24-41` is a constant table, not a loader. Keep the name, or rename to `layouts.ts` to keep the no-registry promise unambiguous? My lean: rename; cost is one import site.
2. **Is `SurfacePreset` the only seam, or should build-time env defaults exist** (e.g., `BATON_UI_DEFAULT_LAYOUT=focus` for a self-hoster)? My lean: defer; it is operator configuration without an operator asking yet.
3. **Add `data-role` now or after extraction?** My lean: now (step 0); it is additive and makes every later step reviewable by diffing behavior, not selectors.
4. **Where does the `copy` capability live** — policy or `Source`? My lean: policy (it is about the frame's abilities, not the data source), with the preset supplying the chat value.
5. **Do share and landing belong in `flows/` or `surfaces/`?** My lean: `flows/`; only gallery mounts get presets, so "surface" should mean a preset-carrying mount.
6. **Split `styles.css` at all?** My lean: only when component count passes ~8 or a second skin actually lands; otherwise the 811-line sheet is still navigable and the screenshot risk is not worth it.
7. **Component tests.** Pure `policy.ts`/config via `node:test` (no DOM, no new deps), everything else through the two Chrome suites? My lean: yes — adding jsdom/vitest for six functions is not worth the dependency.
8. **Sequencing vs. interaction review.** Should step 2 land before or after the UX fixes from the interaction pass? My lean: before, so UX changes happen inside small components rather than inside a 400-line class.

---

## Evidence index (files read for this proposal)

`frontend/index.html`, `frontend/mcp-app.html`; `frontend/src/web.ts`, `mcp-app.ts`, `gallery.ts`, `render.ts`, `types.ts`, `styles.css`, `ui/config.ts`, `ui/registry.ts`, `ui/view-menu.ts`; `frontend/vite.config.ts`, `frontend/package.json`, `frontend/tsconfig.json`; `frontend/e2e/host.ts`, `web.e2e.mjs`, `mcp-app.e2e.mjs`; `infra/bundle-ui.mjs`; `backend/src/app.ts:50-70,455-495`; `code/src/server.ts:30-60,379-387`; `reviews/README.md`, `key_decisions/README.md`, `logs/2026-12-04.md`; root `package.json`. Documentation only — no product, test, config, or asset files were modified, and no suites were executed in this pass.
