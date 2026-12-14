# 2026-12-04 — Theming and configuration

Status: **Accepted (2026-12-11, owner)**. Proposed 2026-12-04. Numbered ADR-003. Interaction behaviour and its roadmap are ADR-002; architecture is [ADR-001 — UI layer architecture](2026-12-04-001-ui-layer-architecture.md).

**Decision:** Accepted as written, with the defaults for the open questions (see [Owner answers](#owner-answers-2026-12-11)). `--baton-*` is the permanent public token prefix, and the legacy aliases (`--bg` and the rest, and `--baton-height`) are removed at M4.

Inputs:

- [Proposal D — theming/config](../reviews/2026-12-04-ui-layer-proposal-d-theming-config.md) — the token system, precedence and host mapping this record adopts (M1–M2), with the policy half deferred
- [Adversarial challenge](../reviews/2026-12-04-ui-layer-challenges.md) — §0.1.5–0.1.7, §4: the concrete bugs and the authority problem
- [User judgment](../reviews/2026-12-04-ui-layer-judgment-user.md) — §3/§6/§8: token + pre-paint + one deployment default is the best value per day
- [Maintainer judgment](../reviews/2026-12-04-ui-layer-judgment-maintainer.md) — fold the token pass into the extraction window; one config owner
- [MCP App host constraints](../reviews/2026-12-04-mcp-app-host-constraints.md) — host fields, three-state theme rule, storage and clipboard limits
- [UI layer review](../reviews/2026-12-04-ui-layer-review.md) — invariants the token/config work must preserve

Paths are relative to the repository root, tree as of 2026-12-04.

## Context

Config v1 landed today: `frontend/src/ui/config.ts` resolves `{layout, density, theme}` with precedence valid URL > stored > default, validates against registries, persists under `baton.ui`, mirrors into the web URL, and never throws on blocked storage; `registry.ts` holds the two layouts; `view-menu.ts` is the accessible Display popover; `frontend/test/config.test.ts` pins invalid-URL fallback. That is the right seam and stays.

What v1 does not provide, all evidenced in the reviews:

1. **A token vocabulary.** `frontend/src/styles.css` defines 14 colour tokens and nothing else; type sizes (10–18 px), radii (5–14 px), spacing (2–24 px), control heights (~26 px) and shadows are literals in component rules. There are no motion tokens and no reduced-motion handling.
2. **Host adoption.** `frontend/src/mcp-app.ts` writes the spec's `--color-*`/`--border-radius-*` variables via `applyHostStyleVariables`, but the stylesheet reads `--bg/--fg/--line/--panel/--accent`; zero `--color-` usages exist. Only `data-theme` and host fonts actually land.
3. **Honest sizing.** The chat shell is pinned to a fixed height (`styles.css` app block, `.mcp .baton`), while `containerDimensions` is ignored or clamped unsafely. A host granting `maxHeight: 320` clips the pane; a fullscreen host leaves dead space.
4. **Pre-paint theme.** `frontend/src/web.ts` awaits `GET /v1/space` before constructing `Gallery`, and only the constructor applies the theme, so a stored dark preference flashes white. The landing card and `/s/:share` never apply the chosen theme at all.
5. **Operator configuration.** A self-hoster can change each viewer's menu choice; there is no deployment default, no file, no env var. "Configurable" today means "each viewer picks."
6. **Density by patch.** Compact mode re-patches `.row`, `.msg`, `.meta`, `.kind`, `.badges` individually; the next component will not inherit it.

Constraints (ADR-001, unchanged): one self-contained HTML per surface; hub CSP allows inline script, no external origins; chat frame has no network and storage may throw; the invite token must never enter the chat frame or any config; artifact content is untrusted.

Review consensus: D's token/pre-paint/host-mapping half is the best engineering in the set; the policy half (locks, allow-lists, flags, `components`, space policy, `/_a/` logo) presumes authorities and a component registry that do not exist and is deferred.

## Decision

### D1 — Two layers, one hard rule

- **Token layer:** CSS custom properties with a documented `--baton-*` vocabulary. Components consume semantic tokens only. Light, dark and density are token blocks, never component patches.
- **Presentation config:** a small JSON object, resolved once per page load into `ResolvedUi { theme, layout, density, menu, surface }`. It is applied as `data-theme` on `<html>`, `data-layout`/`data-density`/`data-surface` on the shell, and — for the one constrained colour — `style.setProperty()` on `:root`.

**Hard rule:** config values are never concatenated into CSS text, never used as selectors, never `innerHTML`. A colour is validated as a hex colour and re-serialized; a size is an integer clamped and emitted as `${n}px`; a layout/density/theme is an id checked against a registry. This keeps the existing text-node-only invariant (`frontend/src/render.ts` header rule, `SECURITY.md`).

### D2 — Token system

Extend the existing structure (light in `:root`, dark in `[data-theme='dark']`, `prefers-color-scheme` guarded by `:root:not([data-theme='light'])`) with one vocabulary:

| Group | Tokens | Replaces |
|---|---|---|
| Colour | `--baton-color-bg`, `-surface`, `-fg`, `-fg-muted`, `-border`, `-border-strong`, `-accent`, `-accent-fg`, `-ok`, `-warn`, `-danger`, `-attention`, `-provenance-user/-agent/-machine`, `-diff-add`, `-diff-del`, `-focus-ring`, `-shadow-color` | `--bg/--fg/--muted/--line/--panel/--accent/--accent-fg/--ok/--err/--user/--agent/--machine/--add/--del`. `-attention` splits the handoff count away from `--err` (a handoff is not an error). |
| Type | `--baton-font-sans`, `-font-mono`; `--baton-text-xs` 11, `-sm` 12, `-md` 14, `-lg` 16; `--baton-heading-sm` 18, `-md` 22; weights 400/600/700; line-heights 1.25/1.45 | 10–18 px literals; resolves the h1-vs-`.md h2` competition deliberately. 11 px is the legibility floor. |
| Space | `--baton-space-1..8` = 4, 8, 12, 16, 20, 24, 32, 40 | ad-hoc 2–24 px values; 4 px grid. |
| Radius | `--baton-radius-sm` 6, `-md` 8, `-lg` 12, `-pill` 999 | 5–14 px literals. |
| Control | `--baton-control-h` 28 / 26 compact; `--baton-tap-min` 44 under `@media (pointer: coarse)` | ~26 px buttons; tap-target gap. |
| Motion | `--baton-duration-fast` 120 ms, `-base` 180 ms, `-ease`; all motion disabled under `prefers-reduced-motion: reduce` | none exist today. |
| Elevation | `--baton-shadow-pop` | the view-menu's one-off shadow. |
| Runtime | `--baton-frame-height` (set from the host grant; not themeable) | the pinned app height. |

**Migration:** define `--baton-*` in `:root`, then alias the old names (`--bg: var(--baton-color-bg)` …). Existing rules keep working; new and edited rules use `--baton-*`; M4 deletes the aliases. Add one cheap CI check: every token defined in the light block must also be defined in every dark block (a silent light-colour leak in dark mode is otherwise invisible).

Three-state theme semantics are unchanged: `system` removes `data-theme` and hands control to the page/OS or the chat host; explicit light/dark pins. `data-theme` stays on `documentElement` so host theme and `prefers-color-scheme` compose.

### D3 — Density and layout modes

Density becomes token indirection:

```css
[data-density='compact'] {
  --baton-row-pad-y: 7px; --baton-row-gap: 8px;
  --baton-text-meta: 11px; --baton-control-h: 26px; --baton-kind-w: 38px;
}
```

Components write `padding: var(--baton-row-pad-y) 14px` once; the only behavioural rule stays `[data-density='compact'] .msg { display: none }`.

Layouts stay a static registry (`frontend/src/ui/registry.ts`): an id plus CSS keyed off `[data-layout]`. Additions:

- An `auto` sentinel, not shown in the menu, resolved by container width: **720 px for both web and chat** (the existing media-query breakpoint), below which `focus` is chosen. This keeps `auto` and the responsive collapse from disagreeing.
- Menus are per-surface: full on web and chat unless `surfaces.<id>.show_menu: false`; absent on share.
- No JS layout algorithm beyond selecting the value.

### D4 — Configuration sources and precedence

Resolution is **per key**, shallow-merged; the first source that yields a valid value wins:

| # | Source | Surfaces | Trust | Example |
|---|---|---|---|---|
| 1 | URL query | web, share | untrusted (shared links) | `?layout=focus&density=compact&theme=dark` |
| 2 | Stored `baton.ui` v2 | web | same-origin storage, guarded | `{"v":2,"theme":"dark"}` |
| 3 | Deployment default (injected JSON block) | web, chat, share | operator | `{"version":1,"theme":{"default":"dark"}}` |
| 4 | Host context | chat only: `theme` when the choice is `system`; height always. Web: OS `prefers-color-scheme` when `system` | host/browser | `theme: 'dark'`, `containerDimensions` |
| 5 | Built-in default (`DEFAULT_UI` in `frontend/src/ui/config.ts`) | all | code | `layout: classic` |

- An invalid value **falls through to the next source**, never resets or crashes; pinned by `frontend/test/config.test.ts`. Extend that test rather than adding a second resolver.
- URL accepts only `layout`, `density`, `theme` enums. No brand, flag or component parameters in production.
- Stored blob is `baton.ui` v2: keep the three known keys, drop unknown/invalid, cap ~1 KB, migrate v1 objects by reading known keys.
- **Deferred sources, not shipped in v1:** locks, allow-lists, feature flags, `components` overrides and space-level policy (`space.ui`). Triggers: locks when an operator asks for a kiosk/branded deployment; space policy when the store has a creator/admin distinction (identity is currently self-declared headers, so any space policy is either spoofable or unenforceable); component overrides when a component registry exists.

### D5 — Per-surface configuration shape

| Surface | Menu | Sources (high → low) | Persistence | Theme | Height |
|---|---|---|---|---|---|
| **Web** (`/`, `frontend/src/web.ts`) | full Display popover | URL > `baton.ui` v2 > deployment > OS > built-in | `baton.ui` v2 + URL mirroring | resolved before the first await | fills the window |
| **Chat** (`frontend/src/mcp-app.ts`, MCP resource) | full unless `surfaces.chat.show_menu:false` | deployment (injected into the resource) > host > built-in | none; storage may throw and degrades to memory | `system` = host theme; explicit pin wins and clears host colours, keeps host fonts/radii | `fill` from `containerDimensions`, never above the grant; 560 fallback only when absent |
| **Share** (`/s/:share`) | none | deployment > OS > built-in | none | resolved before first render | single column, max-width 900 px |
| **Landing / invite** | none | deployment > OS > built-in | none | same resolved theme as the gallery | content height |

Density and theme are personal everywhere; layout defaults per surface; nothing in chat depends on storage or network for a correct first render.

### D6 — Deployment config, delivery and schema

One object, one env-var family:

- `BATON_UI_CONFIG_JSON` (inline JSON, wins) or `BATON_UI_CONFIG` (path) for the hub; `BATON_APP_UI_CONFIG_JSON` / `BATON_APP_UI_CONFIG` for the MCP server, following the existing `BATON_UI_PATH` / `BATON_APP_UI_PATH` precedent.
- Malformed config is a startup warning plus `{}`; it must never fail the boot. Config is cosmetic.
- Deliberately **not** a dozen orthogonal vars (`BATON_UI_DEFAULT_THEME` …): one object validates and tests as one thing.

Delivery: both `backend/src/server.ts` and `code/src/server.ts` run the loaded HTML through one helper that inserts, immediately before `</head>`:

```html
<script id="baton-ui-config" type="application/json">{"version":1,"theme":{"default":"dark"}}</script>
```

Serialization escapes `<`, `>`, `&`, U+2028/2029 so `</script>` can never appear; payload capped at 8 KB; `JSON.parse` wrapped in try/catch, where failure means defaults. The chat resource handler already rebuilds HTML per read, so no protocol change is needed; the resource URI still gets a version suffix (ADR-002 P0-6) so hosts cannot serve a stale UI. Hub responses are `Cache-Control: no-cache`, so a restart is visible on the next load. No `/v1/ui-config` endpoint: the chat frame could not use it, it adds a critical-path request, and space-free deployment config already has a delivery path.

Compact schema (documented contract; the runtime validator is hand-written in the same style as `config.ts`, no new dependency):

```json
{
  "$id": "https://baton.local/schema/ui-config-1.json",
  "title": "Baton UI configuration (deployment)",
  "type": "object",
  "additionalProperties": false,
  "required": ["version"],
  "properties": {
    "version": { "const": 1 },
    "theme": {
      "type": "object", "additionalProperties": false,
      "properties": { "default": { "enum": ["system", "light", "dark"] } }
    },
    "layout": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "default": { "type": "string", "pattern": "^[a-z][a-z0-9-]{0,31}$" },
        "auto": { "type": "boolean" }
      }
    },
    "density": {
      "type": "object", "additionalProperties": false,
      "properties": { "default": { "enum": ["comfortable", "compact"] } }
    },
    "brand": {
      "type": "object", "additionalProperties": false,
      "properties": { "accent": { "type": "string", "pattern": "^#[0-9a-fA-F]{6}$" } }
    },
    "surfaces": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "web":   { "$ref": "#/$defs/surface" },
        "chat":  { "$ref": "#/$defs/surface" },
        "share": { "$ref": "#/$defs/surface" }
      }
    }
  },
  "$defs": {
    "surface": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "height": { "enum": ["fill", "fixed", "auto"] },
        "height_px": { "type": "integer", "minimum": 240, "maximum": 1600 },
        "show_menu": { "type": "boolean" }
      }
    }
  }
}
```

Notes: unknown top-level keys are rejected by the schema but **warned and ignored** at runtime (forward compatibility with a newer core). Unknown layout ids warn once and are ignored. Strings are length-capped so a hostile or fat-fingered config cannot bloat the HTML. The schema intentionally has no `locks`, `allow`, `components`, `flags` or `space` keys — adding them is a versioned decision, not an accident.

### D7 — Host-theme adoption in the in-chat app

Replace "dump every host variable" with an explicit mapping in a new `frontend/src/ui/host-theme.ts`:

| Host variable | Baton token |
|---|---|
| `--color-background-primary` | `--baton-color-bg` |
| `--color-background-secondary` | `--baton-color-surface` |
| `--color-text-primary` | `--baton-color-fg` |
| `--color-text-secondary` | `--baton-color-fg-muted` |
| `--color-border-primary` | `--baton-color-border` |
| `--color-text-info` (fallback `--color-background-info`) | `--baton-color-accent`, only if it passes the contrast check |
| `--border-radius-md` | `--baton-radius-md` |
| `--font-sans`, `--font-mono` | `--baton-font-sans`, `-font-mono` |
| `--shadow-md` | `--baton-shadow-pop` |

Rules:

- Apply a host value only if it validates: `CSS.supports('color', v)` for colours, `CSS.supports('border-radius', v)` for radii, no `url()` anywhere; write with `setProperty` on `:root`.
- **Clear stale values:** when the host omits a key, or the user pins light while the host is dark, explicitly remove the previously written property. Inline host properties otherwise override a pin forever.
- When the user pins light/dark: stop applying host **colours** (and clear them), but keep host fonts and radii. `system` re-applies the host palette. `data-theme` remains the single switch.
- `--baton-color-ok/warn/danger` and the provenance colours are never host-themed; semantic colours must not follow a host palette.
- Accent contrast is checked **pairwise** (text-on-accent and accent-on-background) per mode, not once by luminance; if either fails for that mode, that mode keeps Baton's accent. A host accent that passes neither still contributes surfaces/text/borders.

Host context updates arrive partial and must be merged field by field, never replaced. `applyHostStyleVariables`/`applyHostFonts` are no longer called directly; `host-theme.ts` owns the mapping.

### D8 — Height and display mode

- One runtime token, `--baton-frame-height`; `.baton[data-surface='chat'] { height: var(--baton-frame-height) }`.
- Height rule, in order: numeric `containerDimensions.height` → use it; numeric `maxHeight` → `min(maxHeight, 560)`; absent/null → 560. **Never exceed the host grant and never impose a floor above it.** Remove the app surface's `min-height: 360px`; a host granting 320 gets 320.
- `surfaces.chat.height: 'fixed'` + `height_px` exists for tests and docs (the e2e host is 900×580 and sends no dimensions); screenshots stay deterministic.
- **Expand** appears only when `availableDisplayModes` includes `fullscreen`; it calls `app.requestDisplayMode({mode:'fullscreen'})` and re-lays out from the result's `mode`, never from the request. No auto-fullscreen, no flag system.
- No CSS pin remains, so the SDK's `autoResize` can report list↔detail size changes to the host.

### D9 — Security rules

| Vector | Control |
|---|---|
| Deployment config (operator) | Treated as untrusted data anyway: schema validation, enums only, hex only, integer px, length caps, warn-and-ignore on unknown keys. |
| URL parameters (shared links) | Only `layout`/`density`/`theme` enums, validated; invalid values fall through. No brand/flag/component params in production. |
| `localStorage` | Same-origin; parse errors → empty; length cap; versioned key. The chat frame treats any storage failure as "no preference". |
| Host context | Allowlisted keys only, `CSS.supports` gate, no `url()`, stale-value clearing, contrast gate for accent. |
| CSS injection | No config string reaches `cssText`, `innerHTML`, `insertAdjacentHTML` or a selector. Colours re-serialized from validated hex; numbers emitted as integers with `px`. |
| HTML injection via the config block | JSON `<script>` block, escaped `<`/`>`/`&`/U+2028/29, 8 KB cap, parse failure = defaults; content is server-authored, never user input. |
| Assets | No remote fonts, images or styles; the CSP is unchanged (`backend/src/app.ts` `UI_CSP`). `brand.logo` is **not** in v1 because the hub serves no `/_a/` asset route — validating a route that 404s is worse than omitting the knob. |
| Secrets | UI config is public by definition; no token, path or env value is interpolated into it. The chat frame still never receives the invite token. |

### D10 — Delivery slices

| Slice | Scope | Effort | Acceptance |
|---|---|---|---|
| **M1 — tokens, no visual change** | `frontend/src/styles/tokens.css`, legacy aliases, density token block, token-parity check | 0.5–1 d | Both Chrome suites green; regenerated screenshots byte-identical or one deliberate diff reviewed. |
| **M2 — config plumbing** | `ui/schema.ts`, `resolveUi`, injected block in both servers, env vars, pre-paint theme, share/landing theming, unit + injection tests in the existing `frontend/test/*.test.ts` (`tsx --test`) | 1–1.5 d | Dark default with an empty profile paints `data-theme="dark"` before first paint; a config containing `</script>` is escaped and the page still boots; share/landing themed; invalid URL still falls through. |
| **M3 — host adoption** | `ui/host-theme.ts`, `--baton-frame-height` policy, Expand, host harness extended with `styles.variables`, `containerDimensions`, display modes and a second context update | 1–1.5 d | Computed background equals the mapped host value; an invalid value is ignored; height follows the grant (320 stays 320, 900×580 test host stays 580); `requestDisplayMode` observable in the harness. |
| **M4 — cleanup** | Delete legacy aliases and the `.mcp` class; consolidate fallback constants | 0.5 d | No `--bg`-era token remains in rules; grep for `.mcp` empty; screenshots reviewed. |

M1–M3 land in the same P0 window as ADR-002's interaction fixes. Deferred: locks, allow-lists, flags, `components`, space policy, `brand.logo`, `font_scale`.

## Alternatives rejected

- **Arbitrary CSS theme packs / runtime skins.** Impossible under single-file bundles, `script-src 'unsafe-inline'` and no external origins; pretending otherwise either loosens the CSP or ships dead plumbing. A true multi-theme product should be build-time stylesheet entries, not runtime config.
- **Server-side per-user preferences.** Identity is self-declared headers; a "personal" server setting keyed on that label is spoofable and buys no real sync. Local storage stays personal state.
- **Space-level policy now (`space.ui`).** No legitimate author exists: write tokens are equal and the store has no creator/admin flag. Unauthenticated policy is worse than absent.
- **Locks, allow-lists, flags and `components` in v1.** Each presumes an operator demand, a component registry or a code path that does not exist; they are compatibility promises with no consumer. Revisit under the triggers in D4.
- **`/_a/` brand logo.** The route is not served by the hub (challenge §0.1.5); the schema would validate a 404.
- **A `/v1/ui-config` endpoint.** The chat frame cannot use it, it adds a request on the critical path, and deployment config is already deliverable through the served HTML.
- **A dozen orthogonal env vars.** One JSON object matches the schema and is testable as one thing.
- **Trusting the host palette blindly.** Low-contrast hosts would produce unreadable links; the allowlist plus pairwise contrast keeps Baton's accent when the host fails.
- **A single relative-luminance check for accent.** Accent is used both as a fill behind text and as text/link colour; WCAG needs pairwise checks per use.
- **A big-bang token rename.** It touches every rule in an 800-line stylesheet and the committed screenshots; aliases then a deadline (M4) are cheaper and reversible.
- **Proposal D's height formula** (`min(maxHeight ?? 560, 560)` with a 360 px floor): a 320 px grant is clamped upward and clipped. Also rejected: two competing variable names (`--baton-app-height` vs the tree's `--baton-height`). One rule, one name.
- **`font_scale` in v1.** Scaling text inside a 380 px list pane is the easiest way to break layout; density covers the real need.

## Consequences

Easier:

- New components are density-aware and themeable for free by consuming tokens; a second layout is still one registry entry plus CSS.
- Host variables actually take effect; the chat card stops looking foreign in every host that sends a palette.
- A self-hoster gets deployment defaults (theme/layout/density/menu/height, one accent) with no rebuild, applied before first paint.
- The share page and landing card no longer ignore the theme; the white-flash regression gets a test.
- One config schema and one precedence rule; every later proposal consumes it instead of adding a second.

Harder / stays open:

- Two names for tokens until M4; forgetting the cleanup forks the vocabulary.
- The injected-config helper is duplicated in `backend` and `code` (the packages publish independently). Mitigation: one shared fixture (`infra/ui-config.fixture.json`) with an identical-output test in both packages; move to a shared module only if a real shared package lands.
- Screenshot review is manual by construction: `screenshots.mjs` is not in CI, and `mcp-app.e2e.mjs` rewrites `docs/mcp-app.png` as a side effect. Token changes need one deliberate regeneration and review.
- Every knob is a compatibility promise; the schema `version` gates breaking changes.
- Chat storage remains unreliable; preferences reset per open. That is stated behaviour, not a bug.
- Contrast gates can make the app slightly less "native" in hosts with extreme palettes.

## Open questions

1. **Token prefix:** keep `--baton-*` as the permanent public vocabulary? (Recommendation: yes; aliases die at M4.)
2. **Default density in chat:** `compact` from the start (560 px shows ~4 comfortable rows) or `comfortable` with better rows? Decide after the height fix, with a screenshot.
3. **View menu in chat:** keep it (with `show_menu:false` as the escape hatch for hosts that want native-only), or hide presentation controls there entirely?
4. **Build-time branded palettes:** is accent-plus-tokens enough, or is a second shipped palette wanted? (Recommendation: wait until someone asks; then a Vite define, not runtime config.)
5. **Space policy:** is a creator/admin flag in the store acceptable, or should space look stay deployment-only indefinitely?
6. **Locks and allow-lists:** ship when the first kiosk/branded deployment exists; confirm default-off is acceptable to self-hosters.
7. **Stored config:** is dropping unknown v1 keys on migration acceptable, or must prompts appear? (Recommendation: drop silently; the keys are ours.)

### Owner answers (2026-12-11)

The owner accepted the defaults. Where this record states none, the default is the design above:

1. Yes: `--baton-*` is permanent; the aliases go at M4.
2. The chat density default stays as it is until the screenshot check this question asks for.
3. Keep the View menu in chat, with `show_menu: false` as the escape hatch (D3).
4. No second palette until someone asks; then a Vite define.
5. Space look stays deployment-only until the store has a creator/admin distinction (D4).
6. Locks and allow-lists stay unbuilt, and default-off, until the first kiosk or branded deployment.
7. Unknown stored keys are dropped silently.

## Inconsistencies with ADR-001 and with proposal D

1. **Ordering.** ADR-001's follow-up list places the token pass third, after extraction. This ADR schedules M1–M3 in the same P0 window as the interaction fixes, per the user judgment. Architecture is unchanged; the sequence is amended (ADR-002 records the same amendment).
2. **Surface key naming.** Proposal D's schema and precedence use `app`; ADR-001/ADR-002 use `chat`. This record standardizes on `chat` for `data-surface` and `surfaces.chat`, so config and tests share one value set.
3. **Precedence scope.** D ranks locks above URL and space policy above deployment defaults. This record removes both sources from v1 (no authority model; no funded lock), so the shipped order is URL > stored > deployment > host > built-in. The deferred sources are listed with triggers, not silently dropped.
4. **Height formula and variable name.** D's `min(maxHeight ?? 560, 560)` plus a 360 px floor can exceed a 320 px grant; the tree's concurrent edit uses `--baton-height` with a `Math.max(240, …)` clamp that has the same class of bug. This record fixes the rule (never exceed the grant, no app floor) and picks `--baton-frame-height`; both old names are removed at M4.
5. **Auto-layout breakpoint.** D states 840 px (web) in one place and 720 px in another; the existing media query is 720 px. This record uses 720 px for web and chat so `auto` and responsive collapse agree.
6. **Brand logo.** D validates a same-origin `/_a/` asset; the hub serves no such route. Dropped from v1.
7. **Host variables.** ADR-001 lists host mapping as a follow-up; this record makes it part of P0/M3 because it is a live user-visible defect (dead `--color-*` writes), not polish.
8. **Preset height field.** Proposal E's `SurfacePreset.frameHeight` conflicts with the host-grant rule. In this record the preset supplies only a fallback; the resolved height always comes from `containerDimensions`, capped by the grant.
9. **`baton.ui` version.** ADR-001 names one versioned `baton.ui`; this record defines v2 and its v1→v2 migration (keep known keys, drop unknown, cap 1 KB) without changing the precedence rule pinned in `frontend/test/config.test.ts`.
