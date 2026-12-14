# 001 — UI layer architecture: pluggable presets, isolated components

- **Status:** Accepted (2026-12-11, owner). Proposed 2026-12-04.
- **Decision:** Accepted as written, with the default answer to every open question (see [Owner answers](#owner-answers-2026-12-11)). It supersedes the free-form [pluggable UI layer](./2026-12-04-pluggable-ui-layer.md) record. Two defaults were already overtaken by the also-accepted [006](./2026-12-11-006-deep-links-presets-connect-deadline.md): the chat surface id is `chat`, not `app`, and web deep links are query parameters, not hash routes.
- **Record:** ADR 001
- **Deciders:** repo owner
- **Working decision it formalizes:** [2026-12-04-pluggable-ui-layer.md](./2026-12-04-pluggable-ui-layer.md) (status: accepted). This record restates that decision with the amendments from the maintainer and user judgments; on owner acceptance it supersedes the free-form record. Until then the free-form record remains in force.
- **Inputs:** proposals A–E, the adversarial challenge, and two judgments — full paths in [References](#references).

## Context

The owner asked for three things: better UI and interaction, a UI layer that is switchable/pluggable/configurable, and everything else isolated as components where that pays off.

What exists today (tree at 2026-12-04, after the `frontend/src/ui/` v1 landed):

- One hand-built `Gallery` class (`frontend/src/gallery.ts`, 460 lines) is the composition root for shell, rows, detail, actions, versions, identity editing and status. It is shared by two entry points: the hub web UI (`frontend/src/web.ts`, 251 lines, REST + SSE) and the in-chat MCP App (`frontend/src/mcp-app.ts`, 132 lines, host tools, no network).
- The config seam landed: `UiConfig { layout, density, theme }` resolved URL > stored > default (`frontend/src/ui/config.ts:97-113`), a static layout table (`frontend/src/ui/registry.ts`), a keyboard View menu (`frontend/src/ui/view-menu.ts`), and CSS keyed off `data-layout`/`data-density` (`frontend/src/styles.css`). Both Chrome suites pin it. That covers *arrangement*, not *composition*.
- Surface differences still leak as code: the `.mcp` document class (`frontend/src/mcp-app.ts:14`), `source.renameUser` / `source.askAgent` branches (`frontend/src/gallery.ts:218-224`, `:362-365`), and per-surface fetch constants (`frontend/src/web.ts:80,86` vs `frontend/src/mcp-app.ts:39`). The public share page re-implements the detail head instead of reusing it (`frontend/src/web.ts:217-240`).
- Visible defects remain: Copy can copy an empty string while content is still loading (`frontend/src/gallery.ts:344-349`), Share reports a URL only in the status line and swallows clipboard failure (`:354-361`), the inbox total returned by the API is dropped by the adapter (`frontend/src/web.ts:78-83`), the viewer's own address is never shown, chat Copy fails silently in a `sandbox="allow-scripts"` frame, host colour variables are written under `--color-*` names the stylesheet never reads (`frontend/src/mcp-app.ts:96`), and the frame keeps a 560 px pin even though `containerDimensions` is now read (`:100-112`).

Binding constraints (these are the reason "pluggable" has a ceiling):

1. Both UIs are one self-contained HTML file per surface (`frontend/vite.config.ts` + `vite-plugin-singlefile`), served under `default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'` with `frame-ancestors 'none'` (`backend/src/app.ts`, `UI_CSP`). Runtime-loaded UI code is impossible without weakening a deliberate security boundary.
2. The MCP App runs in a sandboxed iframe with no network of its own; storage may throw; host context is partial and optional. The resource URI is fixed (`ui://baton/gallery.html`, `code/src/server.ts:13`) and the app version is a literal (`frontend/src/mcp-app.ts:16`), so hosts may serve a cached frame.
3. Artifact content is untrusted. Rendering is text-node only; HTML/SVG preview only inside a `sandbox=""` iframe (`frontend/src/render.ts`).

Five proposals were written independently, then challenged and judged twice. They answer three different questions; only A vs E is a real either/or:

| Option | What it is | Verdict (challenge + both judgments) |
| --- | --- | --- |
| **E — minimal extraction** | Keep vanilla TS / single-file / one controller; move surface differences into a `SurfacePreset`, I/O into adapters, DOM builders into prop-and-callback components; pure `policy.ts`. | **Survives best; adopted.** Weighted 3.95 vs A 3.15 vs B 2.40 (maintainer rubric). Cheapest, safest, matches the repo. |
| **A — registry** | Full component registry: slots, typed `ComponentDef`, `UiConfig.components`, presets. | Correct vocabulary, premature machinery. One consumer, no funded second skin. Keep the slot table as documentation; revisit when a second shipped skin exists. |
| **B — packs** | Headless controller + versioned `GalleryVM`; packs consume the VM; operator-injected packs. | Refuted as stated. A "pack" is a folder convention under the fixed build; the unique feature (injected same-origin code next to `baton.token`) is a security liability. Keep `Env` ports and `ChangedRegions` framing. |
| **C — interaction** | `SurfaceProfile`, serializable routes, 22 interaction items, publish dialog. | Not the layer. Stage 0 (stale detail, focus, dead Copy/Share, silent caps, own address) is the highest user value in the whole set and is adopted now; the rest is product backlog. |
| **D — theming/config** | Semantic tokens, validated JSON presentation config, precedence, host-theme/displayMode adoption. | Half survives and is the best engineering in the set: tokens, pre-paint, precedence, host mapping, deployment defaults. The policy half (locks, allow-lists, `components`, `surfaces`, space branding, `/_a/` logo) presumes authorities and a registry that do not exist. |

The user-side judgment adds one scheduling fact: **none of A/B/E improves what a user sees.** Only C Stage 0, D's token/pre-paint slices and a few protocol fixes do. The architecture work is adopted because it is cheap and makes those fixes land in small components instead of a monolith — not because it is itself a feature.

## Decision

### 1. Winner

**Adopt E (minimal extraction) as the UI-layer architecture.** Keep vanilla TypeScript, the single-file builds, one `Gallery` controller and the static layout registry. No framework, no pack runtime, no heterogeneous registry.

"Pluggable" for v1 means, honestly: **compile-time pluggable, runtime-switchable among shipped presets.** A new layout/theme/density is a registry entry plus CSS and token overrides, selected by valid URL, stored preference, deployment default or host context. Third-party skins, operator-injected UI code and per-space branding are out of scope until there is a second funded skin, an authority model for spaces, and a sandbox story for code.

### 2. Grafted ideas (exact list)

The hybrid is supported by both judgments. These ideas are adopted *inside* E, not as separate systems:

1. **B's `Env` ports** — move clipboard, download, `openLink`, presence (`updateModelContext`/`sendMessage`), theme application and preference persistence out of the optional `Source` members (`frontend/src/types.ts:68-80`) into a typed environment object built by each entry. This shrinks `Source` to data and is the actual fix for dead Copy, absent Download and unmapped host theming. Landed inside E's adapter step.
2. **B's `ChangedRegions` framing** — not a VM contract. Used only as the acceptance criterion for C Stage 0's focus work: a refresh must not destroy focus or the open detail.
3. **D's M1 and M2** — semantic token layer with legacy aliases, density via token indirection, motion tokens/reduced-motion; one validated config schema, per-key precedence, pre-paint theming, host-variable mapping, deployment-default injection. **Not** D's locks, allow-lists, flags, `components`, `surfaces`, space policy or brand logo.
4. **C's Stage 0 only** — `Source.get` + re-read the open detail after writes; focus retention; per-action pending/success/inline error; fix the Copy race and clipboard fallbacks; show share URLs as selectable text; plumb inbox `total`; show the viewer's own address. Not the router, profile object, filters, publish dialog or full keyboard grammar as part of this decision.
5. **A's slot table and `Surface`/`ComponentDef` vocabulary as documentation only** — written into `docs/ui-architecture.md` so a future registry has a ready design; no registry code, no `UiConfig.components`, no preset build matrix now.
6. **The cross-cutting items all five proposals missed** (challenge §6), adopted as explicit follow-ups inside the milestones below: `_meta.ui.permissions.clipboardWrite` on the app resource; a versioned/cache-busted resource URI or config-version check; host colour-variable mapping with stale-value cleanup; one surface vocabulary; measured bundle baseline (hub `dist/index.html` 35,138 B vs app `dist/mcp-app.html` 265,338 B at the 16:39 build — the weight is the ext-apps client, not gallery code); accessibility kept as a gate; copy as props for i18n; `docs/ui-architecture.md`; new unit tests inside the existing `tsx --test frontend/test/*.test.ts` glob.

### 3. Explicitly rejected or deferred

- **A's registry machinery** (`UiConfig.components`, heterogeneous `registerComponent`, preset matrix): defer; re-propose only when a second shipped skin is funded.
- **B's pack registry, `GalleryVM` and operator-injected packs:** reject. A controller/VM split as a *test seam* remains optional; a second code-execution channel next to `baton.token` does not ship.
- **C Stages 1–4** (routes, filters, history menu, publish dialog, chat host grammar): product backlog, scheduled with their own test budgets. Stage 0 is not deferred.
- **D's policy half and `space.ui`:** reject until accounts or a creator/admin flag exist; identity is self-declared headers (`backend/src/app.ts:120-129`) and every write token is equal. `brand.logo` stays out until an asset route exists; the hub serves only `/`, `/s/:share`, `/favicon.ico` and `/v1/*`.
- **Runtime plugin loading:** never under the current CSP; that is a security boundary, not a missing feature.

### 4. Vocabulary decided now

Surface ids become a CSS/test contract, so they are fixed here before any code writes attributes: **`web | app | share`**.

- `web` — the hub page at `/`;
- `app` — the MCP App in any host (not only chat hosts, hence not "chat");
- `share` — the public `/s/:share` page.

`data-surface` carries the value on the gallery shell (additive; `.mcp` remains a CSS alias for one release). `data-role`, `data-artifact-id`, `data-action` and `data-version` are the DOM hooks tests and demos migrate to. No class renames in the same change.

## Component inventory and isolation rules

A component is a function from props to `HTMLElement`. Props in, callbacks out. No component owns async work, reads platform state, or knows which surface it is on — surface differences arrive as values (preset defaults, capabilities, copy), never as branches inside a component.

| Component / module | Owns | May import | Must not import or touch |
| --- | --- | --- | --- |
| `ui/artifact-row.ts` — `ArtifactRow` | One `<li class="item" data-id>` + `<button class="row">`: kind badge, name/version, author line, first message line, addressee and pickup badges. Emits `onSelect(artifact)`. | `render.ts` (`el`, formatters), type-only `types.ts`. | `Source`, `Env`, `gallery`/`flows`, `ext-apps`, `fetch`, `location`, `localStorage`. |
| `ui/detail-head.ts` — `DetailHead` | Title/version, back control, provenance chips slot, handoff block (`to`/message), ack lines, tags. Takes `ArtifactView` (see below). | `render.ts`, `identity.ts`, type-only `types.ts`. | Actions, data fetching, selection state, surface branches. |
| `ui/action-bar.ts` — `ActionBar` | Buttons rendered from `ActionSpec[]` (`id`, `label`, `style`, `enabled`, `busy`), per-button pending state; emits `onAction(id)`. | `render.ts`, type-only `types.ts`. | Permission/policy logic, `Source`, clipboard, host SDK. |
| `ui/detail-versions.ts` — `VersionBar` | Version buttons, active marker, `onPick`. | `render.ts`, type-only `types.ts`. | Fetching history, compare logic. |
| `ui/identity.ts` — `IdentityChips` | User / agent / machine chips with accessible group labels; display only. The identity editor stays in the controller until it has a second consumer. | `render.ts`, type-only `types.ts`. | `Source.renameUser`, storage. |
| `ui/empty-state.ts` — `EmptyState` | One sentence + optional hint, copyable command or primary action; all copy passed as props. | `render.ts`, type-only `types.ts`. | Surface detection, hard-coded host copy. |
| `ui/shell.ts` — `Shell` | Header/toolbar/panes/status composition; returns named element references; applies `data-layout`, `data-density`, `data-surface`. | `render.ts`, `ui/config.ts` (apply functions), type-only `types.ts`. | Data, `Source`, `Env`, host SDK. |
| `ui/policy.ts` — `availableActions()` | Pure action gating: role, inbox membership, text/previewability, capabilities → `ActionSpec[]`. No DOM. | type-only `types.ts` (and the `Env` capability type). | DOM, `Source` calls, storage, host SDK. Unit-tested with `tsx --test`. |
| `ui/config.ts` | The **single** owner of config resolution, validation, persistence, `applyChrome`, `applyTheme`, `uiQuery`. | `ui/registry.ts`, DOM types. | `Source`, `flows`, host SDK. One owner; no second resolver anywhere. |
| `ui/registry.ts` | Static layout table (`classic`, `focus`). | nothing (constant data). | Loaders, runtime registration from network. |
| `ui/host-theme.ts` (M3) | Host `--color-*` → Baton token mapping, validation (`CSS.supports`), stale-property cleanup, contrast guard for accent. | DOM types only. | Components, `Source`. |
| `flows/gallery.ts` — controller | All mutable state (snapshot, selection, view, query, tickets, loaded bodies, compare/preview state, `UiConfig`), async orchestration, ticket staleness, wiring components, calling `Source` and `Env`. | `ui/*` components, `ui/policy`, `render.ts`, `types.ts`, `Source`/`Env` interfaces, `data/*` interfaces. | `ext-apps`, direct `fetch`/`localStorage`, entry modules. |
| `flows/landing.ts`, `flows/shared.ts` | Token paste/create-space flow; public read-only page composed from `DetailHead` + `renderBody` over `ArtifactView`. | `ui/*` components, `render.ts`, `data/rest-source` via the entry, types. | Mounting `Gallery`, host SDK, token use on the share page. |
| `data/rest-source.ts`, `data/mcp-source.ts`, `data/live.ts` | The only platform I/O: REST calls, MCP tool calls, SSE loop. Implement `Source`. | `types.ts`, platform APIs (`fetch`, `App` in `mcp-source` only). | `render.ts`, `ui/*` components, `flows`. |
| `data/env.ts` — `Env` | Typed platform capabilities: clipboard, download, `openLink`, presence (`onSelect`, `askAgent`), theme apply, preferences (`read`/`write`/`renameUser`). Constructed by the entries. | types, platform types. | Components, `render.ts`. |
| `web.ts`, `mcp-app.ts` (entries) | Boot only: invite/token handling, `Env` construction, host bridge and context, preset choice, mount, SSE start. | `flows/*`, `data/*`, `ui/config`, `ui/presets`, `styles.css`, `ext-apps` (MCP entry only). | Component internals, each other. |
| `render.ts` | Safe content renderers and formatters (`el`, markdown, body, preview, line diff, `humanSize`, `timeAgo`, `errorText`). | **nothing.** | Everything. |
| `types.ts` | Wire types (`Identity`, `Ack`, `Artifact`), view types (`Snapshot`, `Body`), `Source` (data only after M4). | nothing. | DOM, platform APIs. |
| `styles/tokens.css` (M2) | `--baton-*` semantic tokens, light/dark/density blocks, motion; legacy aliases `--bg`, `--fg`, … for one release. | nothing. | Selectors on components, runtime config text. |

Structural contracts worth naming:

- **`ArtifactView`** (`name, version, kind, mime, text, size, author, created_at, message?, to?, tags?, acks?`) is what `DetailHead` takes. `Artifact` satisfies it; the share page's `publicDetail` (no `id`/`space`/`to`) also fits. That is the structural reason the share page can stop duplicating markup (`frontend/src/web.ts:217-240` disappears).
- **`ActionSpec`** is the only interface between policy and `ActionBar`; a swapped action bar cannot invent different permission rules.
- **`Env`** replaces capability flags on `Source`. Copy availability is `host && permission`, never `surface === 'app'`.

### Enforcement

- Dependency rules are reviewable in the import table above and checked by one grep step in CI: `ui/` must not import `flows/` or `data/*` implementations; only `web.ts`, `mcp-app.ts` and `data/mcp-source.ts` may import `@modelcontextprotocol/ext-apps`; `ui/` and `render.ts` must not contain `fetch(`, `localStorage` or `document.cookie`.
- An in-memory fake `Source` drives the controller through list → select → detail → ack without Chrome (isolation audit slice 6). The same fake is the seam every later component test uses.
- The safety invariants are non-negotiable and must appear in every milestone's review: no `innerHTML`; text nodes only; link allowlist http/https/mailto; HTML/SVG preview only in `sandbox=""`; one self-contained HTML per surface; the token never leaves the web page and never enters the MCP frame; bounded rendering (content, CSV rows, diff cells); config values are data, never CSS text or selectors.

## Module and file boundaries

Target layout after M4/M5 (all paths relative to `frontend/src` unless stated):

```
web.ts                  entry: invite/token, Env, dispatch, mount web preset
mcp-app.ts              entry: ext-apps bridge, Env, host context, mount app preset
flows/
  gallery.ts            controller (state, tickets, composition)
  landing.ts            invite acceptance + create space
  shared.ts             /s/:share read-only page
ui/
  config.ts             one resolver + persistence + apply functions
  registry.ts           static layout table
  presets.ts            SurfacePreset map (the seam)
  policy.ts             pure action gating
  view-menu.ts          exists
  host-theme.ts         host variable → token mapping (M3)
  shell.ts identity.ts artifact-row.ts detail-head.ts detail-versions.ts action-bar.ts empty-state.ts
data/
  rest-source.ts mcp-source.ts live.ts env.ts
render.ts               unchanged, pure
types.ts                wire + view types (protocol package is a separate decision)
styles/
  tokens.css            tokens + light/dark/density + motion (imported by styles.css)
styles.css              component rules; one entry, still inlined by the build
```

Import direction is one-way: `entries → flows → ui/data → render/types`; `data` may not import `ui` or `render`; `ui` may not import `data` implementations or `flows`; `render.ts` imports nothing. `ui/registry.ts` stays a constant table — if the word "registry" over-promises, rename the file to `layouts.ts`; that is cosmetic and decided at M5.

Not moved: `render.ts` (already pure), `types.ts` (protocol extraction is the isolation audit's separate slice 2), and the single `styles.css` entry. Splitting CSS into more files is allowed only through `@import` into the one entry; the single-file build must remain one inline script and one stylesheet.

Config delivery helper: `loadUiConfig` / `renderUiHtml` (JSON parse, validation, escaping `</script>`, 8 KB cap) must exist **once**. Recommended: a dependency-free workspace `shared/ui-config` consumed by `backend/src/server.ts` and `code/src/server.ts`. If the owner rejects a fourth workspace, the fallback is byte-identical copies pinned by a shared fixture test — never two independently edited implementations of an escaping function.

## Configuration model

**One schema, one resolver, one owner.** `frontend/src/ui/config.ts` is the only place that resolves presentation config, on both surfaces.

- **Viewer preference (persisted):** `baton.ui` v2 `{ "v": 2, "layout": string, "density": "comfortable"|"compact", "theme": "system"|"light"|"dark" }`. Malformed JSON, unknown keys and invalid values are ignored; storage exceptions degrade to "no preference". v1 objects migrate by reading the three known keys.
- **Deployment config (injected, operator-authored):** a small JSON subset — defaults for `theme`/`layout`/`density` and `show_menu` — inserted before `</head>` as `<script type="application/json" id="baton-ui-config">…</script>` (escape `<`, `>`, `&`, U+2028/2029; cap 8 KB; parse failure = defaults, never a blank page). A `<meta>` attribute is an acceptable alternative; a config fetch endpoint is rejected (the app frame has no network and it adds a critical-path request).
- **Precedence, per key:** valid URL value → stored preference → deployment default → built-in default. An invalid URL value falls through to the **stored** choice, not to the default; this rule is already implemented (`frontend/src/ui/config.ts:109-111`) and pinned by `frontend/test/config.test.ts` — extend that test, never add a second resolver. Locks and allow-lists are deferred until an operator asks for them.
- **URL ownership:** `?layout&density&theme` only. Component ids, flags and brand values are not URL-routed. The invite handler must preserve `location.search` when stripping `#t=` (`frontend/src/web.ts:244-248` currently drops it); this is part of M2, not a router.
- **Theme ownership:** `system` clears `data-theme`; the web page follows `prefers-color-scheme`, the app follows the host theme; an explicit light/dark wins on both. Host colour variables are mapped onto Baton tokens only through validated keys (`CSS.supports`), cleared when the host later omits them, and never used for semantic colours (`ok`/`warn`/`danger`).
- **Height:** from `containerDimensions` when granted, clamped **never above** the grant; 560 px only as the fallback when the host sends no dimensions; one variable name, `--baton-height` (already in the tree and the stylesheet). No `min-height` that exceeds a smaller grant.
- **Config is data:** enum-validated, never concatenated into CSS text, never a selector, never `innerHTML`. The only raw values that may ever reach tokens are a validated hex brand accent (deferred) and a validated integer/px value.

## Migration milestones

Ordering follows the user judgment: fix what users feel first, keep every step revertible, and do the extraction incrementally as the earlier work touches files. Existing suites gate every milestone: `npm test` (includes the frontend `tsx --test test/*.test.ts` glob), `npm run test:ui -w frontend`, `npm run test:app -w frontend`, and console-error-free as a hard assertion. CI runs `npm test` and the two browser scripts; `verify`, `screenshots.mjs` and `record-demo.mjs` are not CI steps — docs images drift silently unless regenerated deliberately.

| # | Milestone | Effort | Ships |
| --- | --- | --- | --- |
| M0 | Vocabulary + DOM contract freeze, file ownership | 0.5–1 d | No behavior change |
| M1 | C Stage 0 interaction correctness | 1–2 d | The visible trust fixes |
| M2 | D M1–M2 tokens, pre-paint, one config model | 1.5–2 d | No flash, themed share, operator defaults |
| M3 | Host adoption + protocol fixes | 1–2 d | A chat card that fits its host |
| M4 | E extraction (adapters + `Env`, presets, components, share reuse) | 3–4 d | The architecture |
| M5 | Cleanup + documentation | 1 d | One name per concept |

### M0 — Decide and freeze

- Fix `web | app | share`; add `data-role`, `data-surface`, `data-artifact-id`, `data-action`, `data-version` next to existing classes (additive, no renames).
- Appoint one owner for `frontend/src/gallery.ts` and `frontend/src/mcp-app.ts` (the tree moved mid-review: 425→460 and 117→132). Re-run `npm run verify` and record the result as the baseline. Re-baseline every estimate against this tree.
- Move any new unit tests into the existing `tsx --test test/*.test.ts` glob; do not add a second runner.
- **Acceptance:** both browser suites green untouched; screenshots byte-identical; import-boundary grep added and green.
- **Tests to update:** `frontend/e2e/web.e2e.mjs`, `mcp-app.e2e.mjs`, `screenshots.mjs`, `record-demo.mjs` learn to prefer `data-role`/`data-id` where they query structure — no behavior assertions change.

### M1 — Interaction correctness (C Stage 0)

Already partially landed and must be kept: `data-id` rows, in-place selection, focus restore after re-render (`frontend/src/gallery.ts:228-234`, `:265-275`), and detail re-render when version or ack count changes (`:135-146`). Remaining work:

1. `Source.get(id)` (or the ack response) and re-read the open detail after ack/share, not only after a list refresh.
2. Per-action pending/success/inline error; action errors stop going to the global status line.
3. Copy disabled or deferred until content resolves; when no clipboard exists, fall back to selectable text and honest copy. Share renders the URL as a selectable field, never only as status text, and surfaces clipboard failure (`frontend/src/gallery.ts:344-361`).
4. Inbox `total` plumbed through `Snapshot`/`inboxTotal` (the adapter drops it today, `frontend/src/web.ts:78-83`) with an honest cap notice; the viewer's own address shown in the header and inbox empty state.
- **Acceptance:** an ack/share/mutation updates the open detail without a full reload; focus survives an SSE refresh; no control reports success without doing the thing; the inbox count cannot silently lie. No class renames.
- **Tests to update:** `frontend/e2e/web.e2e.mjs` gains assertions for focus-after-refresh, detail-after-pickup, copy-after-load and visible share URL; `mcp-app.e2e.mjs` unchanged except label literals if any; pure classification extracted from this work goes to `frontend/test/*.test.ts`.

### M2 — Tokens, pre-paint, one configuration model (D M1–M2)

1. `styles/tokens.css`: `--baton-*` semantic tokens (colour incl. `-attention` for the inbox count now red as `--err`, type ladder, space, radius, control height/tap, motion, elevation), with legacy aliases so M2 is visually identical; density becomes token indirection; `prefers-reduced-motion` disables motion.
2. Pre-paint: resolve injected config + storage and apply theme before `await api('/v1/space')` (`frontend/src/web.ts:190-202`); theme the landing card (`:142-188`) and the share page (`:217-240`); preserve `location.search` when stripping the invite fragment (`:244-248`).
3. Deployment defaults through the shared config helper; `baton.ui` v2 with migration; one resolver, per-key precedence; invalid URL falls through to stored.
- **Acceptance:** a stored dark preference paints dark on the first frame; `/s/:share?theme=dark` applies; one config schema exists in the tree; screenshots regenerated once with a deliberate visual diff (aliases must be pixel-identical in M2).
- **Tests to update:** extend `frontend/test/config.test.ts` (precedence matrix, v1→v2, invalid values, lock-free defaults); `web.e2e.mjs` gains first-paint-dark, share-theme and computed-colour assertions (test matrix B2/B3/B4, A1–A9); one hub-level test asserts the injected block exists and a `</script>` payload is escaped; a fresh profile with no storage must not flash.

### M3 — Host adoption and protocol fixes

Do the host harness first (`frontend/e2e/host.ts`): it currently grants only `allow-scripts`, is a fixed 900×580 iframe, sends no `containerDimensions`, and implements no download/openLink handlers.

1. Map host `--color-*` variables onto Baton tokens in `ui/host-theme.ts`; validate with `CSS.supports`; clear stale properties on host changes; keep Baton accents when contrast fails; never theme semantic colours.
2. Height policy from `containerDimensions`, clamped to the grant; remove the fixed 560 pin except as fallback; replace `.mcp` with `data-surface="app"` (keep `.mcp` as an alias one release).
3. Declare `_meta.ui.permissions.clipboardWrite` on `registerAppResource` (`code/src/server.ts:379-387`); Copy capability = host AND permission.
4. Version the resource URI (build hash or config version) or make the frame compare a version delivered with the tool result; test that a restarted server with new config changes what a fresh frame sees.
5. Route markdown links through `app.openLink` when advertised; wire Download through `app.downloadFile` when advertised; keep the shell and show an error/retry card instead of replacing the app on connect failure (`frontend/src/mcp-app.ts:130-132`).
- **Acceptance:** the frame fills or shrinks to the host grant (including a 320 px grant, never clamped above it); Copy works where granted and degrades visibly where not; links/download do what the host advertises; no stale config after a restart; no whole-app replacement on transient failure.
- **Tests to update:** `frontend/e2e/host.ts` advertises permissions, dimensions and display modes, and implements `onopenlink`/`ondownloadfile`; `mcp-app.e2e.mjs` intentionally changes its "no Download" assertion; add computed-background mapping, invalid-value-ignored, grant-clamp and resource-metadata tests (`code/test/*`).

### M4 — Substrate extraction (E steps 0–4, incrementally)

1. Move data I/O out of the entries into `data/rest-source.ts`, `data/mcp-source.ts`, `data/live.ts`; introduce `data/env.ts` and move clipboard/download/openLink/presence/theme/preferences off `Source`. `types.ts` shrinks; `Source` keeps `load`, `read`, `history`, `ack`, `share`, `imageUrl`.
2. Add `ui/presets.ts` (`SurfacePreset`: id, defaults, theme ownership, frame height, `maxBytes`) and `data-surface`. Do **not** put `listLimit` in the preset: the chat list size is server-side (`code/src/server.ts`, `baton_gallery` uses `limit: 100`); E's parity claim there is dead config.
3. Extract `identity`, `artifact-row`, `detail-head` (`ArtifactView`), `detail-versions`, `action-bar`, `policy`, `empty-state`, `shell`; `flows/gallery.ts` stays the controller. The identity editor stays in the controller until a second consumer exists.
4. Extract `flows/landing.ts` and `flows/shared.ts`; the share page composes `DetailHead` + `renderBody` from `ArtifactView` and keeps the `.shared` wrapper and exact heading text asserted by `web.e2e.mjs`.
- **Acceptance:** DOM and copy unchanged; both suites green (except M3's intentional changes); only entries and `data/mcp-source.ts` import `ext-apps`; `policy.ts` is pure and unit-tested; the share page no longer duplicates detail markup; presets carry every surface constant that used to drift.
- **Tests to update:** `frontend/test/policy.test.ts` (action gating matrix) in the existing runner; `web.e2e.mjs` share-page assertions preserved (`:211-212`-era); screenshots regenerated only if a pixel changes, in the same PR.

### M5 — Cleanup and documentation

- Delete legacy token aliases and the `.mcp` class; remove any duplicated config helper; keep one name per concept.
- Write `docs/ui-architecture.md`: module map, dependency rules, the slot table from proposal A as a forward-looking design note, and a one-screen "how to add a layout / theme / component / surface" recipe. Add one paragraph to `CONTRIBUTING.md` and the operator config reference to `docs/hosting.md` — including the honest sentence: pluggable means compile-time pluggable, runtime-switchable presets; there is no runtime third-party code under the current CSP.
- **Acceptance:** grep check green; `npm run verify` green; README and docs images regenerated once, deliberately.

### Deferred backlog (not milestones)

Routes/deep links, filters, version history menu, compare rewriting, publish dialog (C Stages 1–4); A's registry (on a second shipped skin); B's packs (never without a sandbox story); D's locks/allow-lists/`space.ui`/brand logo; `baton-protocol` (separate isolation decision); share-page no-JS/print fallback; full i18n/RTL pass (copy becomes props from M4, which is the prerequisite).

## Consequences

**Positive**

- Surface differences become preset data and adapter choice; the entries shrink to boot code. A new layout/theme is an entry plus CSS, covered by the same resolver and suites.
- Web, app and share render from the same components; the share page stops drifting. Permission rules live in one pure, unit-tested function.
- The interaction fixes users actually feel (focus, stale detail, dead Copy/Share, silent caps) land first and inside small components, so the refactor and the UX improvement share PRs instead of stacking.
- Every step is revertible; no new CSP, bundle, serving or storage-format change; one optional small workspace for the config helper.
- The repo keeps its guarantees: single-file delivery, text-node-only rendering, token containment, bounded rendering, no runtime plugin surface.

**Negative**

- "Pluggable" is narrower than the brief's most literal reading: no component swapping by config, no downloadable skins, no third-party layouts. The ADR says so plainly rather than shipping dead config.
- One big-bang step remains (M4 item 3) and must be reviewed carefully; the identity editor has no new home in the component table until it is reused.
- Two names exist transiently (legacy token aliases, `.mcp` alias), and rule enforcement is grep-plus-review, not the compiler.
- `Gallery` remains a coordinator and re-render remains wholesale; at 200 rows this is fine, at thousands it is not.
- Config precedence is a five-source question ("why is this dark?"); the View menu must always reflect resolved state, and the boot config should be visible in dev.

## Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Selector/copy coupling breaks CI and the docs pipeline. Five scripts plus the demo recorder pin classes and button text (`'Mark picked up'`, `'For me'`, `'Compare with v2'`, `'v1 alone'`). | M0 adds `data-*` hooks before any move; no label renames in M1–M4; update scripts in the same PR as any deliberate copy change; regenerate `docs/mcp-app.png` and `docs/web-ui-*.png` deliberately, not as a side effect. |
| The tree moves under the work (it already did mid-review: `gallery.ts` 425→460, `mcp-app.ts` 117→132). | One owner per file, per milestone; `npm run verify` baseline at M0; re-baseline estimates before scheduling. |
| Silent safety regression: HTML pass-through, external loads, config reaching CSS text. | Keep the hostile-markdown and sandbox-preview tests per renderer; config validated as data; no `innerHTML`; the CSP is unchanged by this decision. |
| Host harness lag makes every M3 fix untestable. | Extend `frontend/e2e/host.ts` first (permissions, dimensions, display modes, openLink/download handlers), and budget it inside M3. |
| Config schema drift: every option wants to add a key. | One owner (`frontend/src/ui/config.ts`), one versioned `baton.ui`, one precedence model, one test file; later proposals consume it, never extend it privately. Locks and component maps are explicitly out. |
| `Env` ports become the new capability flags on `Source`. | `Source` shrinks to data in M4; env capabilities are built once per entry and passed as values; policy takes them as input, components never see them. |
| Dependency rules decay after extraction. | Grep check in CI + fake-`Source` conformance test + `docs/ui-architecture.md`; `render.ts` imports nothing and stays that way. |
| Resource caching hides new config/UI in chat. | M3 versions the URI or compares a version; a restart test asserts a fresh frame sees the new config. |
| Plugin pressure returns as A or B under a new name. | The ADR states the trigger for revisiting A (a funded second skin) and the bar for B (an iframe + message-protocol sandbox). Until then, the answer is no. |
| Bundle growth or confusion from the extraction. | Baseline recorded (hub 35 KB, app 265 KB, ext-apps-dominated); components add no dependency; if a variant ever pulls a dependency, revisit at that point. |
| Docs assets drift silently (`screenshots.mjs` and `record-demo.mjs` are not in CI). | Regenerate in the PR that changes pixels; treat the committed PNGs as reviewed artifacts, not test output. |

## Open questions for the owner

Each has a recommended default so this does not block work:

1. **Is browser publish part of 0.1?** Default: no. It stays C Stage 3 product work with its own suite (base64 overhead, 1.4× body limit, `unchanged:true`, 409/413/429); empty states say "ask the agent" until then.
2. **Will "pluggable" ever mean a second shipped skin?** Default: not now. If yes, design that skin before M4 so component boundaries are shaped by a real consumer and A can be re-evaluated against it.
3. **Confirm the surface vocabulary `web | app | share`.** Default: adopt as written; it becomes a CSS/test contract at M0.
4. **Keep "For me" or rename to "Inbox"?** Default: keep the label through M1–M4 to avoid five-script copy churn; decide after `data-role` migration.
5. **Enable Download in chat via `app.downloadFile` when the host advertises it?** Default: yes in M3; it changes one explicit test expectation deliberately.
6. **Config helper: shared `shared/ui-config` workspace, or duplicated with a shared fixture?** Default: the workspace (one implementation of an escaping function beats a fixture that can drift).
7. **Deep links: hash routes (`/#/a/:id`) acceptable when C Stage 1 happens?** Default: yes; server paths would need a backend route and a CSP review.
8. **Share page no-JS/print: product gap, out of scope?** Default: record it in `docs/` as a known gap; do not smuggle it into this ADR.

### Owner answers (2026-12-11)

The owner accepted the defaults above:

1. Browser publish is not part of 0.1.
2. No second shipped skin now.
3. Surface vocabulary adopted, with the surface id **`chat`** instead of `app` ([006](./2026-12-11-006-deep-links-presets-connect-deadline.md), accepted the same day).
4. Keep "For me" through M4.
5. Download in chat via `app.downloadFile` when the host advertises it, in M3.
6. The config helper is a shared workspace.
7. Superseded by [006](./2026-12-11-006-deep-links-presets-connect-deadline.md): web deep links are query parameters (`?artifact=&compare=&view=&q=`) with `replaceState`, so no backend route is needed.
8. Share page no-JS/print stays a documented known gap.

## References

Proposals (all in `reviews/`):

- `reviews/2026-12-04-ui-layer-proposal-a-registry.md`
- `reviews/2026-12-04-ui-layer-proposal-b-packs.md`
- `reviews/2026-12-04-ui-layer-proposal-c-interaction.md`
- `reviews/2026-12-04-ui-layer-proposal-d-theming-config.md`
- `reviews/2026-12-04-ui-layer-proposal-e-minimal-extraction.md`

Challenge and judgments:

- `reviews/2026-12-04-ui-layer-challenges.md` — refutations, ground-truth corrections, ranked shortlist
- `reviews/2026-12-04-ui-layer-judgment-maintainer.md` — weighted rubric (E 3.95, A 3.15, B 2.40), hybrid recommendation
- `reviews/2026-12-04-ui-layer-judgment-user.md` — self-hoster view, impact/effort table, reordering, two owner questions

Recon and supporting reviews:

- `reviews/2026-12-04-ui-layer-review.md` — current state, ranked issues, invariants
- `reviews/2026-12-04-ui-ux-review.md` — visual/interaction findings (H1–H4)
- `reviews/2026-12-04-ui-test-matrix.md` — browser coverage and gaps (A–G cases)
- `reviews/2026-12-04-mcp-app-host-constraints.md` — host theme/sizing/sandbox limits
- `reviews/2026-12-04-component-isolation-audit.md` — package/module boundaries, `baton-protocol`
- `reviews/2026-12-04-pluggable-ui-architecture.md` — first options survey

Related decision records:

- `key_decisions/2026-12-04-pluggable-ui-layer.md` — the working decision this record formalizes
