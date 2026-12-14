# D-THEMING-CONFIG proposal

Status: Proposal for owner review, 2026-12-04.

Scope: design tokens and theming, host-theme/displayMode adoption in the MCP App, density and layout modes, per-surface configuration with a precedence order, persistence, feature flags, component-level overrides, the JSON schema, delivery to both surfaces, security, and test implications. Component internals and the routing/view-model split are covered by the sibling proposals; this one defines the contract those sit on.

## Decisions requested

1. **Adopt a two-layer model**: fixed semantic design tokens in CSS custom properties, plus a validated JSON presentation config that can only pick enum values, booleans, numbers and constrained colors — never CSS text or HTML. Recommend: yes.
2. **Precedence** (highest wins, per key): deployment/space **locks** → URL query → stored viewer preference → space policy default → deployment default → host context (only for `system`/`auto` values) → built-in default. Recommend: yes; see the table in Design §5.
3. **Persistence split**: personal look in `localStorage` (`baton.ui`, versioned v2); policy (locks, allowed sets, brand accent, flags) injected by the server. No per-user server settings — the hub has no trustworthy account identity (see §6). Recommend: yes.
4. **Delivery**: inject `<script type="application/json" id="baton-ui-config">` into the built HTML at serve time, in both `backend` and `code` loaders. Space policy rides on `/v1/space` (web) and `baton_gallery.structuredContent` (chat), additively. No new fetch, no network in the chat frame. Recommend: yes.
5. **Fix four concrete defects found in the current code** while doing this: host variables are applied but unused, the chat frame is pinned to 560 px, the web UI flashes the wrong theme before first paint, and the share/landing pages ignore theme entirely. Recommend: yes, items are small and independently shippable.

If only one thing is approved, approve (1) and (2); everything else is additive on top.

## Problem

The `frontend/src/ui/` module landed today (`config.ts`, `registry.ts`, `view-menu.ts`) and already does layout/density/theme with URL > storage > defaults (`config.ts:97-110`), validated against registries (`config.ts:43-53`), persisted under `baton.ui` (`config.ts:28`), and synced into the web address bar (`web.ts:204-209`). The e2e suites already pin that behaviour (`frontend/e2e/web.e2e.mjs:154-204`, `frontend/e2e/mcp-app.e2e.mjs:108-124`). That v1 is a good base, but as a *theming and configuration* layer it has gaps:

1. **The token vocabulary is too small.** `frontend/src/styles.css:1-55` defines 14 color tokens and nothing else. Type sizes (10, 11, 12, 13.5, 14, 15, 17, 18 px), radii (5–14 px, 999 pill), spacing (2–24 px), and shadows are hardcoded in component rules. There is no motion token at all (zero `transition`/`animation` in the stylesheet). Any second skin or density variant has to re-patch each selector.
2. **Host styling is half-adopted.** `mcp-app.ts:96` calls `applyHostStyleVariables(ctx.styles.variables)`, which writes the spec's `--color-*`, `--font-*`, `--border-radius-*` keys (`node_modules/@modelcontextprotocol/ext-apps/dist/src/spec.types.d.ts:31`) onto the root. The stylesheet reads none of them (`grep -- '--color-' frontend/src/styles.css` → 0 hits; Baton uses `--bg/--fg/--line/--panel/--accent`). Only `data-theme` and host fonts actually land, so the app "matches" the host only by coincidence.
3. **The chat frame is pinned to 560 px.** `.mcp .baton { height: 560px }` (`styles.css:88-90`) while `App` defaults `autoResize: true`. The host context carries `displayMode`, `availableDisplayModes` and `containerDimensions` (`spec.types.d.ts:221-255`), all ignored; `.mcp` is a class set at `mcp-app.ts:14`, not data. The frame can never fill, expand, or shrink.
4. **Theme is applied too late on the web.** `start()` awaits `GET /v1/space` before constructing `Gallery` (`web.ts:190-202`), and only the constructor applies the theme (`gallery.ts:96-97`). A stored dark preference therefore renders white first. The landing card (`web.ts:142-188`) and the public share page (`web.ts:217-240`) never apply the chosen theme at all — the share page builds its own markup and does not use `Gallery`.
5. **No policy layer.** There is no deployment default, no config file, no env var, no lock, no allowed-set, no feature flag, no component override hook. What "configurable" means today is "each viewer can pick in a menu"; a self-hoster who wants a branded or kiosk-style deployment cannot say so, and a shared link cannot be prevented from resetting the look.
6. **Density is selector patches, not a mode.** `styles.css:396-416` re-patches `.row`, `.msg`, `.meta`, `.kind`, `.badges` individually. The next component (a timeline, an empty state, a keyboard hint) will not inherit density unless someone remembers to add four more rules — the opposite of the isolation goal.

None of this is a rewrite. It is one vocabulary, one config object, and two small server-side injections.

## Design

### 1. The two layers, and the rule between them

- **Token layer** — CSS custom properties with a versioned, documented vocabulary (`--baton-*`). Components consume semantic tokens only. Light, dark, and density are *token blocks*, not component patches.
- **Presentation config** — a small JSON object (schema in §7) resolved once per page load into a `ResolvedUi`: `{ theme, layout, density, flags, menu }`. It is applied as `data-theme` on `<html>`, `data-layout`/`data-density` on the gallery shell (as today at `config.ts:113-116`), `data-surface` on the shell, and — only for the two constrained brand values — `style.setProperty()` on `:root`.

**Hard rule:** config values are never concatenated into CSS text, never used as selectors, never `innerHTML`. A color is validated as a color and set via `setProperty`; a size is an integer clamped to a range and emitted as `${n}px`; a layout/density/theme is an id checked against a registry. This keeps the existing "text nodes only, no HTML injection" invariant (`render.ts:1-5`, README security section) intact.

### 2. Token system

Keep the current structure (`:root` light, `[data-theme='dark']`, `prefers-color-scheme` guarded by `:root:not([data-theme='light'])`, `styles.css:1-55`) — it is correct and already tested. Extend the vocabulary:

| Group | Tokens | Notes / replaces |
|---|---|---|
| Color | `--baton-color-bg`, `-surface`, `-fg`, `-fg-muted`, `-border`, `-border-strong`, `-accent`, `-accent-fg`, `-ok`, `-warn`, `-danger`, `-attention`, `-provenance-user/-agent/-machine`, `-diff-add`, `-diff-del`, `-focus-ring`, `-shadow-color` | Today: `--bg/--fg/--muted/--line/--panel/--accent/--accent-fg/--ok/--err/--user/--agent/--machine/--add/--del`. `-attention` splits the handoff count away from `--err` (the red count badge reads as an error today, `styles.css:256-267`). |
| Type | `--baton-font-sans`, `-font-mono`, sizes `-text-xs` 11, `-text-sm` 12, `-text-md` 14, `-text-lg` 16, `-heading-sm` 18, `-heading-md` 22; weights 400/600/700; line-heights 1.25/1.45 | Replaces the 10–18 px literals; gives the h1 vs `.md h2` competition (18 vs 17) a deliberate answer. 11 px is the legibility floor — the 10 px kind badge becomes `-text-xs` with tighter tracking. |
| Space | `--baton-space-1..8` = 4, 8, 12, 16, 20, 24, 32, 40 | 4 px grid. |
| Radius | `--baton-radius-sm` 6, `-md` 8, `-lg` 12, `-pill` 999 | Replaces 5/6/7/8/12/14 literals. |
| Control | `--baton-control-h` 28 (comfortable) / 26 (compact); `--baton-tap-min` 44 under `@media (pointer: coarse)` | Current buttons are ~26 px tall; tap target is a real accessibility gap. |
| Motion | `--baton-duration-fast` 120 ms, `-duration-base` 180 ms, `-ease` `cubic-bezier(.2,.7,.3,1)` | None exist today. All motion behind `@media (prefers-reduced-motion: reduce) { * { transition: none } }`. |
| Elevation | `--baton-shadow-pop` | The view menu's one-off shadow (`styles.css:297`). |
| Runtime (not themeable) | `--baton-app-height` | Set from host `containerDimensions`; see §4. |

**Migration without a big-bang rename:** define the new tokens in `:root`, then alias the old names:

```css
:root {
  --baton-color-bg: #ffffff;
  /* …all tokens… */
  --bg: var(--baton-color-bg); --fg: var(--baton-color-fg);
  --muted: var(--baton-color-fg-muted); --line: var(--baton-color-border);
  --panel: var(--baton-color-surface); --accent: var(--baton-color-accent);
  /* … */
}
```

Every existing rule keeps working; new/edited rules use `--baton-*`; a later mechanical pass deletes the aliases. Add a tiny CI check (node script, no test framework) that every token defined in the light block is defined in the dark blocks too — cheap insurance against a token that silently inherits light in dark mode.

**Light/dark:** unchanged semantics. `system` removes `data-theme` (`config.ts:122-131`) and lets media/host decide; explicit light/dark sets it. In chat, "system" resolves to the *host* theme, falling back to `prefers-color-scheme` only when the host sends none (`mcp-app.ts:89`, `93-98` — keep this, it is already the right rule).

### 3. Density and layout modes

**Density** stays two values (`comfortable`, `compact`) but becomes token indirection:

```css
[data-density='compact'] {
  --baton-row-pad-y: 7px; --baton-row-gap: 8px; --baton-text-meta: 11px;
  --baton-control-h: 26px; --baton-kind-w: 38px;
}
```

Components write `padding: var(--baton-row-pad-y) 14px` once; compact needs no per-component rules. The one behavioural part (hide the message line in compact) stays as the existing `[data-density='compact'] .msg { display:none }`. This is the concrete thing that makes future components density-aware for free.

**Layout** keeps the registry (`ui/registry.ts:24-41`) as the only source of truth; registering a layout still just needs an id + CSS keyed off `[data-layout]` (`styles.css:371-394`). Additions:

- Add an `auto` sentinel that is **not** shown in the menu. At boot the surface resolves it by width: web/shell `< 840px` → `focus`, chat `< 520px` → `focus`, else `classic`. This is what mobile and narrow chat frames should get by default without making the viewer learn the menu.
- `layout.allow` (policy) trims the menu; `layout.lock` hides it entirely; with one allowed layout the picker group disappears.
- Keep the `[data-layout]` CSS contract; there is no JS layout algorithm beyond selecting the value.

Responsive collapse stays as-is: inside an iframe the media query measures the frame, so `@media (max-width: 720px)` (`styles.css:785-811`) behaves as a container query for the chat surface. The new `auto` resolution uses the same breakpoint, so the two cannot disagree.

### 4. Host theme and displayMode in the MCP App

**Theme.** Replace the "dump all host variables" call with an explicit mapping in a new `frontend/src/ui/host-theme.ts`:

| Host variable (`spec.types.d.ts:31`) | Baton token |
|---|---|
| `--color-background-primary` | `--baton-color-bg` |
| `--color-background-secondary` | `--baton-color-surface` |
| `--color-text-primary` | `--baton-color-fg` |
| `--color-text-secondary` | `--baton-color-fg-muted` |
| `--color-border-primary` | `--baton-color-border` |
| `--color-text-info` (fallback `--color-background-info`) | `--baton-color-accent` |
| `--border-radius-md` | `--baton-radius-md` |
| `--font-sans`, `--font-mono` | `--baton-font-sans`, `-font-mono` (already effective via `applyHostFonts`) |
| `--shadow-md` | `--baton-shadow-pop` |

Only apply a host value if it validates: `CSS.supports('color', v)` for colors, `CSS.supports('border-radius', v)` for radii, length/`var()`-free checks otherwise. Values are written with `setProperty` on `:root` — same mechanism, narrower surface. Runtime context changes re-apply (`onhostcontextchanged`, `mcp-app.ts:104`), so a mid-chat host theme flip transitions over `--baton-duration-fast`. Guard accent use: if the host accent fails a contrast ratio against our bg (simple relative-luminance check), keep Baton's accent and use the host palette only for surfaces/text/borders.

**displayMode and height.** Remove `.mcp .baton { height:560px }`; instead resolve a height policy per surface:

- `app.height: 'fill'` (default): if `containerDimensions.height` is present use it, else `min(containerDimensions.maxHeight ?? 560, 560)`, floor 360 px; write `--baton-app-height` and set `.baton { height: var(--baton-app-height) }` for the app surface only (`[data-surface='app']`).
- `app.height: 'fixed'` with a number, for tests/screenshots that need determinism (the existing host harness is 900×580, `frontend/e2e/host.ts:37`).
- When `availableDisplayModes` includes `fullscreen` and the detail pane is open, show an **Expand** ghost button that calls `app.requestDisplayMode({ mode: 'fullscreen' })`; hide it otherwise. Gate behind flag `expand` initially.
- With no CSS pin, `App`'s default `autoResize` can emit `size-changed` on view changes (list → detail), which is what the host needs.

This is configuration of *presentation*, not capability negotiation: the app still works with no host context at all (`mcp-app.ts:93` already returns early).

### 5. Configuration sources and precedence

Sources, in resolution order (this table is the contract; both surfaces implement the same function):

| # | Source | Surfaces | Trust | Mutability | Example |
|---|---|---|---|---|---|
| 1 | **Locks** from space policy, then deployment policy | web, app, share | operator/space owner | static per deployment; space policy changeable only through an explicit API | `theme.lock: true` |
| 2 | **URL query** | web, share | untrusted (shared links) | per visit | `?layout=focus&density=compact&theme=dark` |
| 3 | **Stored viewer preference** `baton.ui` v2 | web | untrusted-ish (same-origin storage, guarded) | until cleared | `{"v":2,"theme":"dark"}` |
| 4 | **Space policy default** (`space.ui` on `/v1/space`, `baton_gallery` snapshot) | web, app | space owner | policy API (future) | `layout.default: "classic"` |
| 5 | **Deployment default** (config file/env, injected into HTML) | web, app, share | operator | redeploy/restart | `density.default: "compact"` |
| 6 | **Host context** | app only; also `prefers-color-scheme` on web | host/browser | live | `theme=dark`, `containerDimensions` |
| 7 | **Built-in default** (`DEFAULT_UI`, `config.ts:22-26`) | all | code | code change | `layout: classic` |

Resolution is **per key**, shallow-merged. A lock does not "win the ranking" so much as make the key immutable: if `theme.lock` is true, sources 2–4 are ignored for `theme`, and the view menu disables that group. URL values are validated exactly as today (`config.ts:55-57, 106-108`): an invalid `?layout=nope` falls back to the next lower source, it does not reset the page — this behaviour is already asserted (`web.e2e.mjs:200-204`) and must not change.

**Deployment config shape** (same object the schema validates):

```ts
interface UiPolicyConfig {
  version: 1;
  theme?: { default?: ThemeChoice; allow?: ThemeChoice[]; lock?: boolean };
  layout?: { default?: string; allow?: string[]; lock?: boolean; auto?: boolean };
  density?: { default?: Density; allow?: Density[]; lock?: boolean };
  brand?: { accent?: string; logo?: 'glyph' | 'none' | /** same-origin asset */ string };
  components?: Record<string, Record<string, string>>; // validated against component registry
  flags?: Record<string, boolean>;
  surfaces?: Partial<Record<'web'|'app'|'share', { height?: 'fill'|'fixed'|'auto'; height_px?: number; show_menu?: boolean }>>;
}
```

**Where it lives:** single environment variables, not a sprawl:

- `BATON_UI_CONFIG_JSON` — inline JSON (containers, one-liners), wins over the file.
- `BATON_UI_CONFIG` — path to `ui.json` (backend); `BATON_APP_UI_CONFIG` for the MCP server, following the existing `BATON_UI_PATH` / `BATON_APP_UI_PATH` precedent (`backend/src/server.ts:42`, `code/src/server.ts:40`).
- A malformed file/JSON is a startup-time log + fall back to `{}`; it must never fail the hub boot. Config is cosmetic.

Individual `BATON_UI_DEFAULT_THEME` etc. are deliberately *not* proposed: one JSON object is easier to document, validate, and test than a dozen orthogonal vars, and it matches the schema exactly.

### 6. Runtime persistence: local vs server

| Setting | Where | Why |
|---|---|---|
| layout, density, theme choice | `localStorage['baton.ui']` v2 | Personal, cheap, instant, survives reload (already tested). Add `"v":2`; migrate v1 objects by reading the three known keys and dropping anything else (`config.ts:60-73` already ignores unknown/invalid fields). Cap serialized length (~1 KB). Blocked storage falls back to session state (`config.ts:76-94`). |
| deployment policy | server, injected | Must apply before first paint and cannot be cleared by the viewer. |
| space policy (locks, brand) | server, on space | Only meaningful once the space is known. |
| "who I am" (`baton.user`) | `localStorage` (today, `web.ts:105-109`) | Unchanged. |
| per-user accounts/preferences | **not proposed** | The hub's identity is self-declared headers (`backend/src/app.ts:120-129`) and presence is only recorded on writes. Any server-stored "personal" setting keyed on that label is spoofable and would buy little. Revisit only if real accounts arrive. |
| feature flags | computed per load from policy + build | Flags gate code paths, not user taste; no need to persist viewer-side. |

**Ordering on the web:** resolve deployment config + storage **before** the first await. Concretely, `start()` should apply `applyTheme()` and shell attributes immediately after reading the injected JSON, then fetch `/v1/space`; the share page should call `readUiConfig`/`applyTheme` at module top (`web.ts:244-251`) before rendering. This removes the flash and fixes the theme-less share page.

### 7. JSON schema sketch

Runtime validation is hand-written (same style as `config.ts`; no new dependency); this schema is the documented contract and the fixture generator for tests.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://baton.local/schema/ui-config-1.json",
  "title": "Baton UI configuration",
  "type": "object",
  "additionalProperties": false,
  "required": ["version"],
  "properties": {
    "version": { "const": 1 },
    "theme": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "default": { "enum": ["system", "light", "dark"] },
        "allow": { "type": "array", "items": { "enum": ["system", "light", "dark"] }, "minItems": 1, "uniqueItems": true },
        "lock": { "type": "boolean" }
      }
    },
    "layout": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "default": { "type": "string", "pattern": "^[a-z][a-z0-9-]{0,31}$" },
        "allow": { "type": "array", "items": { "type": "string", "pattern": "^[a-z][a-z0-9-]{0,31}$" }, "uniqueItems": true },
        "lock": { "type": "boolean" },
        "auto": { "type": "boolean" }
      }
    },
    "density": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "default": { "enum": ["comfortable", "compact"] },
        "allow": { "type": "array", "items": { "enum": ["comfortable", "compact"] }, "minItems": 1, "uniqueItems": true },
        "lock": { "type": "boolean" }
      }
    },
    "brand": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "accent": { "type": "string", "pattern": "^#[0-9a-fA-F]{6}$" },
        "logo": { "type": "string", "pattern": "^(glyph|none|/_a/[A-Za-z0-9._-]+)$", "maxLength": 200 }
      }
    },
    "components": {
      "type": "object", "maxProperties": 32,
      "additionalProperties": {
        "type": "object", "maxProperties": 8,
        "additionalProperties": { "type": "string", "maxLength": 40, "pattern": "^[a-z0-9-]+$" }
      }
    },
    "flags": {
      "type": "object", "maxProperties": 64,
      "additionalProperties": { "type": "boolean" }
    },
    "surfaces": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "web": { "$ref": "#/$defs/surface" },
        "app": { "$ref": "#/$defs/surface" },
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

Notes: unknown top-level keys are rejected by the schema but *warned and ignored* at runtime (forward compatibility with newer cores); unknown `layout`/`components`/`flags` ids warn once and are ignored. Strings are length-capped everywhere so a hostile or fat-fingered config cannot bloat the injected HTML.

### 8. Feature flags

- A **static registry** in code (`ui/registry.ts` gains `flags`), each entry `{ id, default, description, removesWhen? }`. Config can force on/off; an unknown flag name is ignored with one console warning.
- Initially: `expand` (displayMode button), `deep_links` (hash router — depends on sibling proposals), `host_open_link` (route markdown links through `app.openLink`), `keyboard_nav`. Every flag is a code-reviewed boolean around a specific code path; **no flag may change security properties**, and none gates theming/config itself.
- URL `?ff=` is **off in production** unless the deployment sets `flags.dev_url: true`; shared links must not be able to flip behaviour. In dev builds (`import.meta.env.DEV`) it is allowed.
- Flags are reported once at boot (`console.info`) in dev only, so the cause of an odd screenshot is findable.

### 9. Component-level overrides

This is the seam that makes "isolated as components" and "configurable" compatible:

- Each component root carries `data-c="<component>"` (e.g. `data-c="chip"`, `data-c="view-menu"`) as a stable hook for CSS, tests, and overrides. This is data, not a class API — class names can still change.
- `components.<id>.<prop>` may only select from a registry-defined enum (e.g. `chip.variant: outline|filled`, `logo.mark: glyph|none`, `empty_state.tone: neutral|accent`). Unknown component/prop/value → warn + ignore.
- Components consume `--baton-*` tokens and their own `data-c`-scoped rules. They must not be styled by config-provided selectors or inline styles.
- The only raw values config may add to the token layer are `brand.accent` (hex, contrast-checked against both light and dark backgrounds; if it fails in one mode, that mode keeps the default accent) and `brand.logo` (same-origin `/_a/` asset or `none`; never a remote URL — `img-src 'self' data: blob:` in `backend/src/app.ts:57-67` would block it anyway, but the config validator must reject it first so the failure is explicit).

### 10. How config reaches the web UI and the in-chat app

Build and serve (all existing):

1. `frontend/package.json:9` builds `dist/index.html` and `dist/mcp-app.html` as single files; `infra/bundle-ui.mjs:9-12` copies them into `backend/dist/ui/` and `code/dist/ui/`.
2. `backend/src/server.ts:36-60` and `code/src/server.ts:36-50` pick a UI file (`BATON_UI_PATH` / `BATON_APP_UI_PATH` overrides).
3. **New, shared shape:** both loaders call `renderUiHtml(html, config)`, which inserts one block immediately before `</head>`:

```html
<script id="baton-ui-config" type="application/json">{"version":1,"theme":{"default":"dark"},"layout":{"default":"classic"}}</script>
```

   Serialization escapes `<`, `>`, `&`, U+2028/2029 (`<` etc.) so `</script>` can never appear; payload capped at 8 KB; `JSON.parse` wrapped in try/catch (a broken block means defaults, never a blank page). The resource handler `code/src/server.ts:379-387` already rebuilds the HTML per read, so the MCP app gets deployment config with no protocol change. Hub responses are `Cache-Control: no-cache` (`backend/src/app.ts:471`), so a restart with a new config is visible on next load.
4. **Web boot:** parse the block → `resolveUi('web', { deployment, space: undefined, url: location.search, stored: uiStorage() })` → `applyTheme` + shell attrs **before** the `/v1/space` await (`web.ts:190-202`). After the space loads, merge `space.ui` policy (additive field on `GET /v1/space`) and re-resolve; on `onUiChange`, persist to `baton.ui` and keep the URL in sync (`web.ts:204-209`, unchanged).
5. **Chat boot:** parse the block → `readUiConfig` with storage that may throw (`mcp-app.ts:74-80` already guards; a sandboxed frame usually has none, which simply means "no stored preference") → mount → `connect()` → host context merges into `system`/`auto`/height. Space policy arrives in the first `baton_gallery` result (`space.ui`) and is applied by calling `gallery.applyPolicy(...)` without remounting.
6. **Share/landing:** `shared()` (`web.ts:217-240`) and `landing()` (`web.ts:142-188`) apply the resolved theme at module top; the share page shows no menu (policy only), the landing page follows the same theme so the first page and the gallery agree.
7. **No fetch endpoint is added.** A `/v1/ui-config` route was considered and rejected: the chat frame cannot use it, it adds a request on the critical path, and the space policy already has a natural home in `/v1/space`.

### 11. Security model

| Vector | Control |
|---|---|
| Deployment config (operator-supplied) | Treated as data anyway: schema validation, enum allowlists, length caps, warning-and-ignore on unknown keys. Config is *not* trusted to be CSS-safe by construction. |
| Space policy (future API) | Separate write path for policy, not the artifact API; recommend creator/admin-only (open question — the store has no creator flag today). At minimum it cannot contain CSS/text, so the worst case is an ugly-but-valid palette. |
| URL parameters (untrusted: shared links) | Only `layout`, `density`, `theme` enums; no token/flag/brand params in production (`?ff=` dev-gated). Invalid values are ignored, never thrown (`config.ts:60-73, 97-110`). Locks prevent a link from overriding a managed deployment. |
| `localStorage` | Same-origin only; parse errors → empty (`config.ts:60-73`); length cap; versioned key. The MCP frame treats storage failure as "no preference". |
| Host context (semi-trusted: host integrator) | Only mapped, validated keys are applied; `CSS.supports` gate; no host key is copied verbatim into a URL-bearing property (no `url()` acceptance); brand assets from config restricted to same-origin `/_a/`. |
| CSS injection | No config string ever reaches `style.cssText`, `innerHTML`, `insertAdjacentHTML`, or a selector. Colors re-serialized through the validated value; numbers emitted as integers with `px`. |
| HTML injection via the injected block | JSON script block, escaped `<`/`>`/`&`, 8 KB cap; parse failure = defaults. |
| CSP | Unchanged: `default-src 'none'; script-src/style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'` (`backend/src/app.ts:57-67`). The design deliberately adds no font/image/style origin. |
| Secrets | UI config is public by definition (it is in the HTML). No token, path, or env value is interpolated into it. |

### 12. Test implications

Existing coverage that must stay green: theme switching inside the frame (`mcp-app.e2e.mjs:108-124`), URL > stored > default precedence and invalid-value fallback (`web.e2e.mjs:154-204`), narrow-pane switching (`web.e2e.mjs` around 206), console-error-free runs (suite fails on any console error, so a config warning must be deliberate and only in dev), screenshot regeneration (`screenshots.mjs:29` picks `colorScheme`, so token changes require regenerating `docs/web-ui-*.png`, `docs/mcp-app.png`, and the demo video).

New tests, in the same style (playwright-core against real Chrome; no new runner):

1. **Token parity (cheap, non-browser or unit):** a `tsx --test frontend/test/ui-config.test.ts` (tsx is already a root devDependency) covering: precedence matrix, lock semantics, schema rejects unknown keys/bad hex/overlong strings, v1→v2 migration, `auto` layout resolution. Wire into `verify` before `test:browser`.
2. **Injection:** start a hub with `BATON_UI_CONFIG_JSON`; assert the served HTML contains the block; assert a config containing `</script>` is escaped and the page still boots; assert `theme.default: dark` yields `data-theme=dark` on first paint with an empty profile (this also tests the flash fix).
3. **Host mapping:** extend `frontend/e2e/host.ts` to send `styles.variables` with `--color-background-primary` and a contrasting `--color-text-primary`; assert the shell's computed background equals the mapped value, and that an invalid value (e.g. `url(...)`) is ignored.
4. **displayMode:** advertise `availableDisplayModes: ['inline','fullscreen']` in the host; assert the Expand button appears only with the flag and calls `requestDisplayMode`; assert the `.baton` height follows `containerDimensions.height` rather than 560 px.
5. **Share/landing theming:** load `/s/:share` under a dark default; assert `data-theme` and a dark background; same for the landing card.
6. **Locks:** deploy with `theme.lock` + `density.allow: ['compact']`; assert the menu hides/disables those groups and that `?theme=light` does not override.
7. **No external requests:** route intercept in the e2e page; fail if any request leaves the origin when a config with fonts/logo URLs is deployed (they should have been rejected).

## Code/file-layout and interface sketches

```
frontend/
  src/
    ui/
      config.ts        # extend: v2 storage, resolveUi(surface, sources), locks, allow lists
      registry.ts      # layouts + densities + component ids + flags (static registries)
      schema.ts        # runtime validator for UiPolicyConfig (hand-written, no deps)
      host-theme.ts    # NEW: host var → Baton token map + validation + contrast check
      view-menu.ts     # hide/disable locked groups; fewer options than registry
      index.ts         # NEW: applyResolved(), readInjectedConfig(), bootstrap helpers
    styles/
      tokens.css       # NEW: semantic tokens, light/dark, density blocks, motion
      (styles.css keeps the rules; `@import './styles/tokens.css';` at the top)
    web.ts             # pre-paint bootstrap; share/landing theming; space policy merge
    mcp-app.ts         # host-theme mapping; height policy; displayMode; policy apply
  test/
    ui-config.test.ts  # NEW: pure-function tests via tsx --test
backend/src/
  ui-config.ts         # NEW: loadUiConfig(env/file) + renderUiHtml(html, config)
  server.ts            # loadUi() → renderUiHtml()
code/src/
  ui-config.ts         # NEW: same helper (small duplication; see Trade-offs)
  server.ts            # loadUi() → renderUiHtml(); space.ui passthrough (future)
```

Interfaces:

```ts
// ui/config.ts
export type Surface = 'web' | 'app' | 'share';
export interface ResolvedUi {
  theme: ThemeChoice;            // system | light | dark, after locks/defaults
  layout: string;                // after `auto` resolution for this surface
  density: Density;
  flags: ReadonlySet<string>;
  menu: { layout: boolean; density: boolean; theme: boolean };
  surface: Surface;
}
export interface UiSources {
  builtIn?: Partial<UiConfig>;
  deployment?: UiPolicyConfig;
  space?: UiPolicyConfig;        // policy block only
  url?: string;                  // location.search, web only
  stored?: Storage | undefined;
  host?: { width: number; theme?: 'light' | 'dark' };
}
export function resolveUi(surface: Surface, sources: UiSources): ResolvedUi;
export function applyResolved(root: HTMLElement, ui: ResolvedUi): void; // html + shell attrs

// ui/host-theme.ts
export function applyHostTheme(
  vars: Record<string, string | undefined>,
  root?: HTMLElement,
): void; // validates each mapped key; ignores the rest

// ui/index.ts
export function readInjectedConfig(doc?: Document): UiPolicyConfig | null;
export function appHeightPolicy(host: McpUiHostContext | null, surface: Surface): string; // a px value

// backend/src/ui-config.ts and code/src/ui-config.ts (identical file, duplicated by design)
export function loadUiConfig(opts: { json?: string; file?: string }): UiPolicyConfig;
export function renderUiHtml(html: string, config: UiPolicyConfig | null): string;
```

## Surface coverage (web, in-chat, share/invite, mobile)

| Surface | View menu | Config sources | Persistence | Theme | Height/display |
|---|---|---|---|---|---|
| **Hub web** (`/`, `web.ts`) | Full (layout, density, theme) unless locked | deployment (injected) → space policy (`/v1/space.ui`) → URL → `baton.ui` | `baton.ui` v2 + URL sync | pre-paint from injected config + storage; `system` follows OS | fills the window; sticky header unaffected |
| **In-chat MCP App** (`mcp-app.html`) | Full unless locked; storage usually unavailable | deployment (injected into resource) → space policy (first `baton_gallery` result) → host context | none (sandbox: storage throws → defaults) | `system` = host theme (`applyDocumentTheme`), explicit choice wins; host palette mapped per §4 | `fill` from `containerDimensions`; Expand when host advertises `fullscreen`; 560 px fallback only if the host sends no dimensions |
| **Share page** (`/s/:share`) | none (read-only, no menu) | deployment only (no token, no space policy — deliberately, `publicDetail` has no space) | none | deployment default / `system`; applied before render | single column, max-width 900 px (`styles.css:779-783`) |
| **Landing / invite** (`landing()`) | none | deployment | none | deployment default / `system` | same tokens as gallery |
| **Mobile / narrow** | all web surfaces | same as parent surface; `auto` layout resolves to `focus` under 720 px (web) / 520 px (app) | same | same | coarse-pointer tap targets via token; safe-area padding when `viewport_fit` is later enabled (out of scope) |

Density and theme are personal everywhere; layout is defaulted per surface; nothing in chat depends on storage or network.

## Migration plan

Each step is shippable alone, keeps `npm run verify` green, and does not change the API.

- **M0 (today):** v1 config/registry/menu/tests. Done.
- **M1 — tokens, no visual change (~half day):** add `styles/tokens.css` with the full vocabulary and legacy aliases; move the light/dark blocks; convert density selectors (`styles.css:396-416`) to token overrides; add the token-parity check. Acceptance: screenshots byte-identical after regeneration or a deliberate diff reviewed once.
- **M2 — config plumbing (~1 day):** `schema.ts`, `resolveUi`, `readInjectedConfig`, `renderUiHtml` in both servers, env vars, deployment defaults + locks, view menu hiding, share/landing pre-paint theming, space policy field (returned but only enforced once set). Tests 1, 2, 5, 6.
- **M3 — host adoption (~1 day):** `host-theme.ts`, height policy, displayMode Expand (flagged), host-context tests. Removes `.mcp` class in favour of `data-surface="app"` (keep `.mcp` as an alias one release for the existing tests/screenshots).
- **M4 — flags + component overrides (~half day):** flag registry, URL dev gating, `data-c` hooks on components, brand accent/logo validation, policy API only if approved.
- **M5 — cleanup:** delete legacy token aliases, delete `.mcp` class, collapse `--baton-app-height` fallback constant with the test host config.

## Trade-offs

- **Injection vs a config endpoint.** Injection is one extra function in two servers and works identically in the sandboxed chat frame with zero network; the cost is a duplicated ~40-line helper (backend and code publish independently, so sharing a module means a new package or build step). A `/v1/ui-config` endpoint was rejected for the chat frame and for the extra critical-path request.
- **Alias tokens vs one big rename.** Aliases let M1 land without touching 600 lines of component CSS, at the cost of two names for a while. The cleanup step is mandatory, otherwise the vocabulary forks forever.
- **Strictness vs flexibility.** A real "theme pack" (arbitrary CSS) is not possible under single-file bundles + `style-src 'unsafe-inline'` + no external resources; pretending otherwise would force either loosening CSP or shipping unused plumbing. The proposed subset (brand accent, radius/font scale, component variants) covers the plausible self-hoster requests. A true multi-theme product should ship *build-time* stylesheet entries selected by `BATON_ENTRY`/a build flag, not runtime config.
- **Locks vs self-hosting culture.** Locks are opt-in and default off; a demo/kiosk deployment needs them, but an over-eager default would surprise self-hosters.
- **Host palette mapping vs guaranteed contrast.** Using the host accent can produce low-contrast links; the luminance check keeps Baton's accent in that case and accepts a slightly less "native" look. The alternative — trust the host blindly — looks better in most hosts and badly in some.
- **`localStorage` over server-side personal settings.** Server settings would sync across browsers, but only if identity were real; it is self-declared, so the benefit is illusory and the cost is an API plus trust assumptions.
- **Per-key resolution vs whole-object.** Per-key lets a deployment lock one axis and leave others free; it makes "why is this dark?" a five-source question. The view menu should therefore always reflect the resolved state, and the boot config should be visible in dev.

## Risks

- **Host variables can lower contrast or break dark.** Mitigation: allowlisted mapping + `CSS.supports` + luminance check; keep Baton's own palette for `--baton-color-ok/warn/danger` regardless of host (semantic colors must not be host-themed).
- **Theme flash regression on the web.** The pre-paint bootstrap must run synchronously in the module before any await; a test with a fresh profile and dark default is the guard.
- **Two servers drift.** `renderUiHtml` duplicated in `backend` and `code`; a shared fixture file (`infra/ui-config.fixture.json`) read by both packages' tests pins identical output.
- **Config injection escaping bug.** JSON in a `<script>` block is only safe if `<` is escaped; test 2 covers it. Alternative (and fallback): a `<meta name="baton-ui-config" content="...">` attribute, which cannot terminate a script tag at all.
- **Token migration churn.** Screenshots and the README `<picture>` depend on exact colors; M1 must regenerate and visually review once rather than let the docs pipeline silently drift.
- **Space policy authority.** If any write token can set the space's look, a collaborator can rebrand a shared space or lock everyone's theme. Until the store has a creator/admin concept, ship deployment-level policy only, and the space block read-only.
- **Over-configuration.** Every knob is a compatibility promise. Keep the set small, document deprecation, and treat `version` as the gate for breaking changes.
- **Height changes in chat.** Hosts that don't send `containerDimensions` fall back to 560 px; the existing e2e host and screenshots keep that path deterministic (fixed height in the harness), so a host-context bug cannot silently change doc screenshots.

## Open questions

1. **Theme packs at build time:** do you want 1–2 branded palettes (e.g. a neutral mono palette) shipped as build variants, or is the accent-plus-token override enough for now? The former needs a small Vite define, not runtime config.
2. **Who may set a space's look?** If space-level policy is wanted, the hub needs a creator/admin distinction. Is that acceptable to add to the store/API, or should policy stay deployment-only in v1?
3. **Default density in chat:** 560 px currently shows ~4 rows. Should the app default to `compact` (with the roomier look behind the menu), or keep `comfortable` and rely on better row design?
4. **`auto` layout:** agree that narrow shells should default to `focus` without user action? It changes what a shared link looks like on a phone versus a laptop.
5. **Should the view menu exist in chat at all,** or should the host's theme/displayMode be the only presentation control there? The owner asked for switchable UI; a host-rendered artifact with its own theme picker can feel foreign. Current recommendation: keep it, but hide it under `show_menu: false` for hosts that want native-only.
6. **Unit tests:** is adding `tsx --test frontend/test/*.test.ts` to `verify` acceptable, or should config resolution be tested only through the browser suites (slower, but one runner)?
7. **Token prefix:** `--baton-*` (proposed) versus keeping the short current names and treating them as the public vocabulary. Prefixing is safer for future embedding; renaming is cheaper later if you prefer minimal churn now.
8. **Font scale:** allow `font_scale` in config (0.875–1.25), or fix type sizes and only allow density? Scaling text in a 380 px list pane is the most likely way a self-hoster breaks the layout; a cap exists, but is it worth the knob?

---

Evidence index (all paths relative to repo root): `frontend/src/styles.css:1-55, 74-90, 256-369, 371-416, 779-811`; `frontend/src/ui/config.ts:22-26, 97-110, 113-116, 122-131`; `frontend/src/ui/registry.ts:24-50`; `frontend/src/ui/view-menu.ts:29-64`; `frontend/src/gallery.ts:58-112`; `frontend/src/mcp-app.ts:14, 74-98, 101-114`; `frontend/src/web.ts:33-39, 142-214, 217-251`; `backend/src/app.ts:57-67, 120-129, 466-485`; `backend/src/server.ts:36-60`; `code/src/server.ts:36-50, 379-387`; `infra/bundle-ui.mjs:9-12`; `frontend/package.json:9`; `frontend/e2e/web.e2e.mjs:154-204`; `frontend/e2e/mcp-app.e2e.mjs:108-124`; `frontend/e2e/screenshots.mjs:29`; `node_modules/@modelcontextprotocol/ext-apps/dist/src/spec.types.d.ts:31, 221-255`.
