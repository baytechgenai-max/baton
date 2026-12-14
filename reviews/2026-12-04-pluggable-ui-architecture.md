# Pluggable UI architecture: options and recommendation

Reviewed 2026-12-04. Scope: `frontend/` sources, the two build entries, hub serving, and the existing e2e suites. Read-only; no code changed.

Current state: one `Gallery` class builds the whole shell, list and detail by hand (`frontend/src/gallery.ts:31-85`, `:185-205`, `:215-397`); renderers are an if-chain (`frontend/src/render.ts:376-388`); there is no config layer at all. Both entries are single-file Vite builds (`frontend/package.json:9`, `frontend/vite.config.ts:10`) copied by name in `infra/bundle-ui.mjs:11-14`.

## 1. Architecture options

### Option A — static descriptor registry inside the bundle

A `src/ui/registry.ts` exports typed records of layouts, themes, densities, view definitions and renderers. Config resolves to an id; the shell looks it up. A layout is a function receiving slot factories:

```ts
type Layout = { id: string; mount(slots: ShellSlots): LayoutHandle };
type ShellSlots = { header: HTMLElement; toolbar: HTMLElement; list: HTMLElement; detail: HTMLElement; status: HTMLElement };
```

Themes are token sets applied as CSS custom properties, reusing the variables already defined at `frontend/src/styles.css:1-55`; density is a `data-density` attribute with variable overrides beside them.

- Plug-in shape: add a module under `src/ui/layouts/` and one registry line. Bundler includes it; nothing loads at runtime.
- Bundle/CSP: unchanged. The hub's CSP allows inline script only, no `'self'` (`backend/src/app.ts:57-67`), so anything that ships a second file is served but refused. Keeping everything in the entry preserves `viteSingleFile` and the two-file copy contract.
- Isolation/testability: each layout/theme is a pure function of props; config resolution is testable without a browser. Renderers stay text-only DOM builders (`frontend/src/render.ts:7-19`).
- Migration cost: lowest. Slices are behavior-preserving moves inside an already-shared codebase (`gallery.ts` is imported by both entries, `web.ts:2`, `mcp-app.ts:3`).

### Option B — runtime plugin modules (dynamic import / URL)

Load layout or theme modules by URL at runtime.

- Blocked three ways today: the CSP has `script-src 'unsafe-inline'` without `'self'` (`backend/src/app.ts:59`), so a same-origin chunk is refused; the build emits one HTML file with no chunks (`frontend/vite.config.ts:10-15`); and the MCP App has no network of its own (`frontend/src/mcp-app.ts:7-11`), so it could never load a plugin at all — you would end up maintaining two incompatible plugin systems.
- Security: a runtime plugin runs with full DOM privileges next to untrusted artifact content. The whole renderer is deliberately text-only (`frontend/src/render.ts:1-5`, `SECURITY.md:11`); a plugin that returns raw HTML silently reopens XSS. There is also no trust/signing story for a self-hosted hub.
- Verdict: reject for v1; revisit only if a signed, same-origin plugin channel ever exists.

### Option C — extracted UI package consumed by both builds

Split `frontend/src` into `ui-core` (state, config, registry, view-models; no DOM), `ui-dom` (components) and thin entries (`web.ts`, `mcp-app.ts`), as a workspace package.

- Bundle/CSP: unchanged — the package is compiled into each single file.
- Isolation: the real gain is enforcement. Today nothing stops a web-only API (e.g. the localStorage wrapper at `frontend/src/web.ts:13-21`) from being imported by the MCP entry; a package boundary plus `tsconfig` references catches it. Also enables `tsx --test` unit tests, matching backend/code (`backend/package.json:29`) — frontend has no unit-test runner today (`frontend/package.json:8-15`).
- Migration cost: medium — workspace plumbing, path aliases, build ordering (`package.json:14`). Most of the "package" already exists as shared modules; the cost buys boundary enforcement, not new capability.

## 2. Recommendation

**Option A now, shaped like Option C's layering, without the npm/pnpm workspace split.** Use `src/config/` and `src/ui/` folders with a one-way import rule (entries → ui → core), and promote to a package only when a third consumer appears.

Why: the binding constraints are CSP and the single-file contract, and only A holds both without ceremony. C's enforcement value is real but can be had cheaply with folder rules and a unit-test script; the workspace cost pays for itself later.

**"Pluggable" in v1 means:** new layouts, themes, densities, view definitions and artifact renderers can be added by writing one module and registering it in the static registry, then selected through config (URL for the web UI, host context for the MCP App) with persistence where storage exists. Interfaces are typed and tested; adding a built-in layout must not touch `gallery.ts`'s state logic.

**It does not mean yet:** loading third-party code at runtime, fetching themes/layout descriptors from the hub (the MCP App must not depend on it — `frontend/src/mcp-app.ts:7-11`), accepting layout HTML/CSS from server config (untrusted), or a React/component-framework rewrite. The plugin trust model does not exist, so the registry is for code that ships in the bundle and gets reviewed.

## 3. Component boundary map

| Boundary | Owner today | Interface to introduce |
|---|---|---|
| Shell | `gallery.ts:69-85` (constructor builds header/tools/panes/status) | `mountShell(root, {layout, density, theme}): ShellSlots`; shell owns variable application and the `viewing` class toggle (`:146-152`, `:209`) that CSS keys off (`styles.css:635-661`). |
| Toolbar | `gallery.ts:50-78` | `ToolbarProps {q, view, views, inboxCount, onSearch, onView, onReload}`; pure render + wiring. |
| List | `gallery.ts:175-205` | `toRow(a: Artifact): ListRow` plus `ListProps {rows, selectedId, onSelect}`; layouts may render rows differently without cloning row logic. |
| Detail | `gallery.ts:215-397` | Split into `DetailHeader`, `DetailActions` (`:253-303`, capability-gated by `Source`) and `DetailBody` (`:226-251`, `:326-354`). |
| Renderers | `render.ts:376-413` | `RendererRegistry: Record<string, {label, render(text,name): Node, preview?: boolean}>`, replacing both the if-chain and `KIND_LABEL` (`gallery.ts:4-16`) — today two files independently know the kind list. |
| Source adapter | `types.ts:68-80` | Already the right seam; keep unchanged. `restSource` (`web.ts:64-101`) and the MCP source (`mcp-app.ts:31-71`) are the two implementations. Config must not travel through `Source`. |
| Config | none | `UiConfig {layout, theme, density, detailView, views}`; `resolveConfig(defaults, {query, hash}, store)`; adapters `webStore` (wrap `web.ts:13-21`) and `hostStore` (memory-only; host theme from `mcp-app.ts:75-80` wins). Precedence: URL > stored > defaults. |
| View menu | `View = 'all'\|'inbox'` (`gallery.ts:29`) + `setView` (`:146-152`) | `ViewDescriptor {id, label, items(snapshot): Artifact[], count?(snapshot): number}`; the two current tabs become descriptors; later views (tags, saved searches) need no gallery changes. |

## 4. Phased migration and risks

Each slice ends with `npm run verify` green and both Chrome suites unchanged.

1. **Renderer registry + row view-model.** Move `renderBody`'s dispatch and `KIND_LABEL` into one registry; assert existing output. Existing checks already cover markdown, diff, CSV and hostile input (`frontend/e2e/web.e2e.mjs:77-130`).
2. **Config core + unit tests.** Pure resolution functions with `tsx --test`; add a `test` script to `frontend/package.json`. Wire only `web.ts`; defaults reproduce today's UI. Storage reads must be try/catch like `web.ts:13-21`, or the MCP App may throw on first read.
3. **Extract Toolbar/List/Detail modules** with identical class names; both suites must pass with zero selector edits (`web.e2e.mjs:66-160`, `mcp-app.e2e.mjs:104-144`).
4. **Layout registry, two layouts** (split, compact single-pane), `?layout=`, screenshots via `frontend/e2e/screenshots.mjs`.
5. **Theme/density tokens**; skip font overrides when the host provided them (`applyHostStyleVariables`, `mcp-app.ts:78`); user choice stays a `data-theme` attribute, matching `styles.css:39-55`.
6. **View descriptors** replacing the enum.

Main risks: (a) e2e selectors are the de facto component contract — slice 3 must move DOM, not rename it; (b) a future build change that emits chunks silently breaks the hub UI because the CSP lacks `'self'` — add a build check that `dist/index.html` contains exactly one inline script (true today); (c) renderer "pluggability" could reintroduce raw HTML — keep the text-only invariant (`SECURITY.md:11`) enforced by a hostile-markdown test per renderer, modeled on `web.e2e.mjs:45-52`; (d) host theme precedence — never let a saved user theme overwrite inline host variables.
