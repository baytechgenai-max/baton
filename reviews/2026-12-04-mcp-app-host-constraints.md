# MCP App host constraints for a configurable UI layer

2026-12-04. Read-only review. Inspected: `frontend/src/mcp-app.ts`, `frontend/src/types.ts`,
`frontend/e2e/mcp-app.e2e.mjs`, `frontend/e2e/host.ts`, `frontend/e2e/host.html`,
`frontend/src/gallery.ts`, `frontend/src/styles.css`, `code/src/server.ts`, and
`node_modules/@modelcontextprotocol/ext-apps@2.0.4` (README, `dist/src/*.d.ts`,
`dist/src/generated/schema.json`, minified `app.js`). Severity: P1 blocks the UI layer,
P2 should fix in v1, P3 nice-to-have.

## 1. What the host provides, and what the app uses

`McpUiHostContext` (schema.json `$defs.McpUiHostContext`) has twelve optional fields and
`additionalProperties: {}` — no `required` list at all: `toolInfo`, `theme`,
`styles.variables`, `styles.css.fonts`, `displayMode`, `availableDisplayModes`,
`containerDimensions`, `locale`, `timeZone`, `userAgent`, `platform`,
`deviceCapabilities{touch,hover}`, `safeAreaInsets`. `containerDimensions` is a union:
fixed `width`/`height` **or** `maxWidth`/`maxHeight`, and `maxHeight` may be `null`, not
a number. `displayMode` is `inline | fullscreen | pip`; mode-change results report the
mode actually set, "may differ from requested" (`McpUiRequestDisplayModeResult`).

The app consumes exactly three of these (`frontend/src/mcp-app.ts:75-80`): `theme` via
`applyDocumentTheme`, `styles.variables` via `applyHostStyleVariables`, `styles.css.fonts`
via `applyHostFonts`; re-applied on `onhostcontextchanged` (`mcp-app.ts:86`) and once after
connect (`mcp-app.ts:91`). Everything else is ignored: `displayMode`,
`availableDisplayModes`, `containerDimensions`, `deviceCapabilities`, `platform`,
`safeAreaInsets`, `locale`, and `getHostCapabilities()` is never called.

Concrete consequences (P1/P2):

- **Height ignores the host.** `.mcp .baton { height: 560px }` (`styles.css:88`, min 360
  at `:82`). A host that grants `maxHeight: 320` clips the pane; a fullscreen host leaves
  dead space. Width does adapt, because the iframe viewport is the container and
  `@media (max-width: 720px)` (`styles.css:635`) measures it — so a container-width
  switcher already works for free, but the height must come from
  `containerDimensions.maxHeight` (clamped, treating null/absent as unknown), not a constant.
- **Color tokens are dead, fonts are live.** `applyHostStyleVariables` writes the host's
  `--color-*`/`--font-*` inline on `documentElement` (app.js `applyHostStyleVariables`),
  but `styles.css` defines its own `--bg/--fg/...` and only reads `--font-sans`
  (`styles.css:64`). So the theme "integration" today is fonts plus `data-theme`, and the
  color half has no effect. Any pluggable theme that maps host tokens must reintroduce the
  conflict described in §3.
- **Test coverage is thin.** The e2e host sets only `{theme:'dark', displayMode:'inline'}`
  (`frontend/e2e/host.ts:54`) and the spec asserts `data-theme === 'dark'`
  (`frontend/e2e/mcp-app.e2e.mjs:108`). No test feeds `containerDimensions`,
  `deviceCapabilities`, `safeAreaInsets`, or a second context change, so new code that
  reads them would ship untested.

## 2. What configuration is possible inside the sandbox

The app runs in a sandboxed iframe — the official pattern and the test host use
`sandbox="allow-scripts"` only (`host.ts:30-31`), i.e. an opaque origin with no network
(the absence of network is a deliberate design, `mcp-app.ts:8-10`).

| Channel | In the MCP App | In the hub web UI | Reliability |
|---|---|---|---|
| Host context | yes, the only environment signal | n/a | Reliable field-by-field, but all optional; `getHostContext()` returns `undefined` before connect (`app.d.ts:333-348`); updates arrive **partial** and are merged (`app.js` `hostcontextchanged`) |
| Tool arguments | `baton_gallery` takes `q`,`tag` (`server.ts:351-354`), echoes `query` (`:374`); also `ontoolinput` (`app.d.ts:375`) | n/a | Weak: the model/host decides, and on reopen nothing is replayed (hence the 1.2 s refresh, `mcp-app.ts:93`) |
| Query string | no | yes | The resource URI is fixed (`server.ts:13`) and served inline (`server.ts:385`); hosts commonly use `srcdoc` (`host.ts:55`) or a proxy URL — never parse `location.search` for settings |
| Hash | no | reserved: invite token consumed then cleared (`web.ts:226-230`) | Do not overload |
| localStorage | can throw (SecurityError on opaque origin); may exist in `allow-same-origin` hosts, per-host-origin, and can be cleared | yes | Use only behind try/catch. `web.ts:12-21` is the pattern; `mcp-app.ts` has no storage code, keep it that way |
| `matchMedia('(prefers-color-scheme)')` | works | works | The only pre-handshake signal; CSS already uses it guarded by `:root:not([data-theme])` (`styles.css:19-20`) — keep |
| Host capabilities | yes, `getHostCapabilities()` (`app.d.ts:300`) | n/a | Use it before showing host-mediated actions |

Two extra traps: `callServerTool`/`sendMessage` **warn** if called before the handshake
and will **throw** in a future release (`app.d.ts:30-36`), so the UI layer must never load
its config through a tool call at module top; and `navigator.clipboard.writeText`
(`gallery.ts:311`, `:323`) can reject in a sandbox because the resource declares no
`_meta.ui.permissions.clipboardWrite` (`server.ts:379-387`), although
`McpUiResourcePermissions` supports it. Either declare the permission on
`registerAppResource` or make Copy degrade with an explicit message (today the second
call site swallows the failure, `gallery.ts:323`).

## 3. A safe design for a view switcher inside the app

Keep every host API in `mcp-app.ts`; the gallery receives one resolved, frozen config and
nothing else. Resolution order, low to high: defaults → host environment (theme,
dimensions, device capabilities, locale) → tool-argument hint (initial view only) →
explicit user choice for this session.

- **Theme is three-state**: `auto | light | dark`, default `auto`. In `auto`, apply host
  theme, host color variables and fonts. When the user pins light/dark, apply the app's
  own palette, keep host **typography** (fonts, `--font-*`, radii) but stop applying host
  **colors** — otherwise inline `--color-*` values from a dark host override a light
  choice. Keep `data-theme` on `documentElement` as the single switch: `styles.css:39`
  keys off it, and the e2e asserts it. A later host theme change must not override a pin;
  a `null`/absent `theme` must leave the CSS `prefers-color-scheme` rule in charge.
- **Never replace the config on `onhostcontextchanged`; merge per field** — the
  notification carries only changed keys (schema: "Partial context update containing only
  changed fields"). `applyContext` already checks each field (`mcp-app.ts:76-79`); pre-
  serve that style in the config store.
- **State lives in memory**, in a small module the web UI and app both instantiate.
  Persistence is a separate, optional adapter: in the web UI it wraps the existing `store`
  helper; in the app it attempts `localStorage` once inside try/catch and, on failure,
  silently continues in memory — the toggle still works, it just won't survive a reopen.
  Do not show an error; at most a one-time "not remembered in this client" hint.
- **Layout switches off measured facts, not host names**: container width via the media
  query, height clamp from `containerDimensions`, `deviceCapabilities.hover === false` for
  tap-visible actions, `safeAreaInsets` as padding. Treat every value as possibly
  `null`/missing and keep today's defaults.
- **Display mode is a request, not a command**: offer "Expand" only when
  `availableDisplayModes` includes `fullscreen`, call
  `app.requestDisplayMode({mode:'fullscreen'})`, and re-layout from `result.mode`, never
  from the request. Guard `sendMessage`/`updateModelContext` with
  `getHostCapabilities()?.message?.text` / `?.updateModelContext` (`mcp-app.ts:52-70`
  assumes both and swallows failures).
- **Hosts that render without a bridge**: `connect()` defaults to a `PostMessageTransport`
  over `window.parent` (app.js `connect`), and in a frame whose host never answers
  `ui/initialize` the promise can stay pending forever. The frame then sits on the
  "Loading…" row (`gallery.ts:83`) because the refresh fallback is inside `.then`
  (`mcp-app.ts:88-96`). Race `connect()` against a ~3 s timeout and render a static panel:
  "This gallery needs a chat client that supports MCP Apps; the tool output lists the same
  artifacts" — no spinner, no retry loop.

## 4. Cross-host implications and fallback checklist

MCP Apps hosts (Claude, ChatGPT per the package README, plus VS Code, Goose, Postman and
others) differ in how much optional context they send and which capabilities they
advertise; none of it is required, so the UI layer treats host context as an enhancement.
In a tools-only host such as a DeepSeek Harness MCP client, the `ui://` resource is never
rendered: only the tool's `content` text is seen, and `baton_gallery` already returns a
self-sufficient listing (`server.ts:365-375`). Keep that text the fallback product surface
— never make view configuration the only route to information. Hosts may re-render the app
per tool call with no carried state, so config must be re-derivable from the tool result
plus host context; resource URIs may be cached, so bump the app version on UI changes.

Checklist before merging the UI layer:

1. Theme applies from context and degrades cleanly when `theme` is absent; user pin wins.
2. Fixed 560 px height replaced by the app default clamped to `maxHeight` when numeric.
3. `requestDisplayMode` guarded by `availableDisplayModes`; layout follows the returned mode.
4. `message`/`updateModelContext` buttons gated on `getHostCapabilities()`.
5. All storage behind try/catch; memory-only mode works and is not an error.
6. Clipboard either declared via `_meta.ui.permissions.clipboardWrite` or degrades visibly.
7. `connect()` timeout produces the text panel, not an endless "Loading…".
8. Extend `frontend/e2e/host.ts:54` with `containerDimensions`, `deviceCapabilities` and a
   mid-test context change; assert merging and the pinned-theme rule.
9. Tool-argument hints are optional and never required for a correct first render.

**Recommendation.** Ship the UI layer with a resolver that reads only the host context
fields above, a three-state theme and an in-memory store, and no parsing of
`location`/`localStorage` on the app path. These constraints are cheap to honor now and
expensive to discover per host later.

— Reviewed at `reviews/2026-12-04-mcp-app-host-constraints.md`; feeds
`key_decisions/2026-12-04-pluggable-ui-layer.md`.
