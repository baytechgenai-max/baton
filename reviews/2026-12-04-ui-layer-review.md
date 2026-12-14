# UI layer review — current state (2026-12-04)

Scope: `frontend/src/*`, `frontend/src/ui/*`, both Vite entries, `frontend/e2e/*`, `infra/bundle-ui.mjs`, `backend/src/app.ts` (serving/CSP), `code/src/server.ts` (MCP App tool/resource). Read-only; nothing was built or run. Line numbers reflect the tree on 2026-12-04 after the `frontend/src/ui/` v1 landed (config, registry, view menu); earlier documents in this folder cite the pre-v1 tree (`gallery.ts` was 398 lines, now 425; `web.ts` 233 → 251; `styles.css` 661 → 811). Treat the recon digests as the baseline and this file as the delta plus assessment.

## Verdict

The safety core and the `Source` seam are sound, and the config/layout/theme layer that landed today is the right first slice. But composition is still one hand-built `Gallery` class, and the chat surface still ignores most of what the host offers (sizing, palette variables, link/clipboard capabilities), so "pluggable" today means switching a CSS arrangement, not a UI layer. Extend the existing seam in place — surface profile + component extraction + a DOM contract — rather than adopting a pack system or rewriting.

## What works and must be preserved

- **`Source` capability seam.** Web and chat differences are optional methods on one interface (`frontend/src/types.ts:68-80`), implemented independently (`frontend/src/web.ts:74-111`, `frontend/src/mcp-app.ts:32-72`); `gallery.ts` contains no host branch. This is the pattern the whole layer should grow from.
- **Structural safety.** Text nodes only, no `innerHTML` anywhere; links restricted to http(s)/mailto (`frontend/src/render.ts:43`); HTML/SVG only in a `sandbox=""` iframe (`frontend/src/render.ts:392-397`). Layout experiments can proceed without a new security review.
- **Self-contained delivery.** One inline-script HTML per surface (`frontend/vite.config.ts`), served under `default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'` with `frame-ancestors 'none'` (`backend/src/app.ts:57-67`), not embeddable (`:466-485`).
- **Token handling.** Invite token lands in the fragment, moves to `localStorage`, is stripped from the URL before any request (`frontend/src/web.ts:242-248`); the MCP frame has no network and never sees it (`frontend/src/mcp-app.ts:8-11`).
- **Config v1.** Validated precedence URL → stored → default, storage wrapped so private windows and sandboxed frames degrade instead of throwing (`frontend/src/ui/config.ts:60-113`); three-state theme that hands `system` back to the host (`:125-134`, `frontend/src/mcp-app.ts:93-98`); layouts as data plus CSS (`frontend/src/ui/registry.ts:24-41`, `frontend/src/styles.css:372-414`); an accessible keyboard-driven View menu (`frontend/src/ui/view-menu.ts:29-156`) already covered by both browser suites (`frontend/e2e/web.e2e.mjs:154-194`, `frontend/e2e/mcp-app.e2e.mjs:110-125`).
- **Bounded rendering and graceful failure.** 200k char / 300 CSV row / diff-cell caps (`frontend/src/render.ts`), SSE reconnect (`frontend/src/web.ts:114-140`), `Loading…`/empty/error states, console-error-free as an e2e gate.

## Ranked issues

### High

**H1. `Gallery` is still the composition root, so nothing is actually pluggable below arrangement.**
The shell, rows, detail composer, action bar, versions, identity editing, toasts and permission checks are all hand-built in one class (`frontend/src/gallery.ts:58-100`, `:181-232`, `:242-424`). The new registry stores only `{id,label,description}` and CSS does the rest (`frontend/src/ui/registry.ts:13-41`). Adding a layout is cheap; adding a publish flow, a share redesign or a new surface means editing this class and the stylesheet together, and the surface-specific branches (`.mcp` class, web-only `renameUser`, chat-only `askAgent`/`onSelect`) still live in shared code (`frontend/src/mcp-app.ts:14`, `frontend/src/gallery.ts:193-199`, `:327-330`, `:239`).
*Why it matters:* the owner's ask ("UI layer switchable/pluggable/configurable, others isolated as components") is only one third met; every further slice inherits the monolith.

**H2. The chat surface ignores the host: fixed height, mismatched palette variables, actions that can fail in the sandbox.**
`autoResize` is on by default in ext-apps, but CSS pins the shell to 560 px (`frontend/src/styles.css:75-90`), so `containerDimensions`, `availableDisplayModes` and `requestDisplayMode` are unused and the frame hosts two nested scroll panes. `applyHostStyleVariables` writes `--color-*` names while the stylesheet reads `--bg/--fg/--line/--panel` (`frontend/src/mcp-app.ts:96`, `frontend/src/styles.css:1-15`), so host palettes are effectively no-ops; only theme and fonts land. `Copy` and share-URL copy call `navigator.clipboard` (`frontend/src/gallery.ts:310-313`, `:321-325`), which an opaque-origin frame may not expose, and markdown links open via `target=_blank` without `allow-popups`; `app.openLink`/`app.downloadFile` exist in 2.0.4 and are unused. The test host grants only `allow-scripts` (`frontend/e2e/host.ts:37`), so this is the realistic default.
*Why it matters:* these are user-visible failures today (dead Copy/Share, non-adapting frame), not layer aesthetics. The `mcp-app-host-constraints` review has the full list.

**H3. No view model or route, and the open detail goes stale.**
Selection, tab, search, preview-vs-source and compare are mutable fields or closures on `Gallery` (`frontend/src/gallery.ts:39-44`, `:249-251`, `:268-273`); only the UI config reaches the URL (`frontend/src/ui/config.ts:137-143`), and boot dispatch is the only routing (`frontend/src/web.ts:250-251`). Deep links, back-button support and shareable artifact/compare state are impossible. Worse, `refresh()` re-renders the list but never re-renders the open detail (`frontend/src/gallery.ts:163-171`, `:242-247`), so after an SSE event or an ack the pane shows the previous version; list re-render also drops keyboard focus (`:203`).
*Why it matters:* live updates are a headline feature, and the UI shows stale content while claiming to be live. Routes are also the cheapest way to make every later screen testable.

### Medium

**M1. Class names and markup are the undeclared component API.**
Four scripts assert exact selectors (`frontend/e2e/web.e2e.mjs`, `frontend/e2e/mcp-app.e2e.mjs`, `frontend/e2e/screenshots.mjs`, `frontend/e2e/record-demo.mjs`), and the docs screenshots/demo are generated by two of them. Any visual redesign pays selector churn first, and a third-party skin cannot be swapped without touching tests. There is no `data-*` contract (`ui-test-matrix` has the inventory).

**M2. Adapters diverge and the snapshot contract is not canonical.**
Web composes three REST calls (`frontend/src/web.ts:77-84`); chat gets one tool payload (`frontend/src/mcp-app.ts:33-37`, `code/src/server.ts:360-375`). `Snapshot` drops `seq` and `query` (`frontend/src/types.ts:52-56`) though both are returned. Caps differ: list 200 / read 400 KB on web vs list 100 / read 200 KB in chat (`frontend/src/web.ts:80,86`; `frontend/src/mcp-app.ts:39`; `code/src/server.ts:361`). SSE exists only on web (`frontend/src/web.ts:114-140`); chat depends on host replay plus a 1.2 s fallback (`frontend/src/mcp-app.ts:110-113`). Error text and capability gating also differ. `SpaceOverview.members` is fetched but never shown (`frontend/src/types.ts:42-49`).

**M3. Presentation policy still lives in the server.**
`kind` is a server-computed renderer taxonomy (`backend/src/store.ts:303-318`, `:571`); `preview` is stored and used for search (`:377`, `:619`) but stripped from every listing, so the web search box cannot say why a row matched; handoff open/closed and broadcast semantics are server-only (`backend/src/store.ts:335`, `:697`); four serializations of one artifact force UI code to know endpoint→shape (`frontend/src/types.ts:30-34`); the public share page re-implements the detail head/handoff instead of reusing one view model (`frontend/src/web.ts:217-240`). `kind` fallback works (`KIND_LABEL[...] ?? 'FILE'`), but a new previewable type still needs a backend change.

**M4. Visual and interaction debt is concrete, not taste.**
Identity chips make "you" and "the author" look identical; the inbox count is `--err` red (`frontend/src/styles.css:256-262`); the artifact title (18 px, `:543`) competes with `.md h2` (17 px); selected-row contrast is weak; buttons are ~26 px tall; the 560 px chat frame shows about four rows; empty states are 12 px muted text with no action. Details and prioritized fixes: `reviews/2026-12-04-ui-ux-review.md`.

**M5. Adding a surface touches four places and has no seam.**
A new surface requires a Vite entry (`frontend/vite.config.ts`), a build line (`frontend/package.json:9`), a copy rule (`infra/bundle-ui.mjs:9-12`) and a load path (`code/src/server.ts:36-50`); the hub serves one `loadUi` file (`backend/src/app.ts:467`). That is deploy plumbing, not a registry — fine for two surfaces, costly for five.

### Low

**L1. The gallery tool declares no output schema.** `baton_gallery` returns `structuredContent` without `outputSchema` (`code/src/server.ts:344-377`); `mcp-app.ts` silently ignores any result that is not a `Snapshot` (`:101-103`). Hosts may validate or drop the payload; there is no "N new since you looked" affordance despite `seq` being returned.
**L2. The registry is deliberately static and undocumented as an API.** No runtime loading (correct under CSP), but `registerLayout` currently adds a menu entry without CSS or a documented stability promise (`frontend/src/ui/registry.ts:7-10`, `:45-50`).
**L3. Persistence is implemented but not isolated by tests.** `web.e2e.mjs:183-194` reloads with the query still present, so URL precedence is re-proven, not storage; the resolver now validates present-but-invalid values (`frontend/src/ui/config.ts:105-112`) and should make the earlier red assertion pass — confirm before trusting it (`ui-test-matrix` §1b). In-chat, storage is blocked in a `allow-scripts` sandbox, so preferences reset per open; that is graceful but should be a stated behavior.
**L4. No build guard for the single-file promise.** A future chunk split would break the hub silently under `script-src 'unsafe-inline'` (no `'self'`); `vite.config.ts` has no assertion that each output has exactly one inline script (`pluggable-ui-architecture` risk b).

## Invariants a redesign must keep

1. No `innerHTML`; text nodes only; link allowlist http/https/mailto; HTML/SVG only inside `sandbox=""` with no scripts.
2. One self-contained HTML per surface; no external fonts, CSS or network in the chat frame; hub UI stays non-embeddable.
3. The token never leaves the browser page: fragment → storage, stripped from the address bar; the MCP frame never receives it; no tokens in paths or query strings sent to servers.
4. `Source` remains the data seam; optional capability = hidden action, never a thrown host branch.
5. Bounded rendering (content, CSV rows, diff cells) and graceful degradation (blocked storage, SSE failure, missing host theme, missing capability).
6. Config precedence and validation (URL > stored > default; invalid values fall through, never reset or crash); `data-theme` stays on `documentElement` so host theme and `prefers-color-scheme` compose.
7. The current DOM/class behavior, or a deliberately migrated `data-*` contract: row selection, empty `.count` semantics, `.viewing` single-pane switching ≤720 px, error-free console. Docs screenshots and the demo are generated by selector-driven scripts — migrate them in the same change that changes markup.
8. API conventions: additive `/v1`, stable error codes, `kind` unknown-fallback, `X-Frame-Options: DENY`, no inline `innerHTML` from artifact content.

## Risks

**Doing nothing.**
- The chat surface keeps its host mismatches; users hit dead Copy/Share and a frame that never fits, and each new host becomes a bug report rather than a config.
- Every new flow (publish, inbox page, share redesign) either forks `Gallery` or adds another branch; the four-file surface cost repeats.
- Stale detail after live updates undermines the product's core claim (shared, current artifacts).
- Selector coupling means no visual refresh lands without touching four scripts and regenerating docs assets; the pressure eventually produces a big-bang rewrite under worse conditions.
- The landed config layer stays arrangement-only, so the owner's request remains open while the codebase grows around it.

**A redesign.**
- Highest risk is silent safety regression: reintroducing HTML pass-through or external loads under `unsafe-inline`; keep hostile-markdown and preview tests per renderer.
- Extraction churn breaks the selector contract and the docs pipeline; do markup and test migration atomically.
- Host APIs behave differently per host; adopt them with capability detection and fallbacks, not assumptions (the test host is `allow-scripts` only).
- A pack/plugin system (proposal B) adds indirection for a single in-repo consumer and would widen the trust boundary if it ever loads third-party code; defer until a concrete external pack exists.
- Wholesale token renaming (proposal D's `--baton-*`) touches every rule; map host variables onto current tokens first, rename later.
- A partial surface profile leaves web and chat on two code paths longer than necessary; land the profile with the first extraction, not after it.

## Recommendation on scope

Keep the landed v1; it is the right seam. Deliver the rest as small, independently shippable slices, in this order:

1. **Freeze the DOM contract, then extract.** Add `data-*` hooks to rows, detail head/body, action bar and version bar; move the four e2e scripts onto them; then extract `ArtifactRow`, `DetailHeader`, `ActionBar`, `VersionBar`, `IdentityChips`, `Toast` out of `gallery.ts`. This is proposal E's minimal plan with proposal A's component vocabulary and no behavior change.
2. **One surface profile.** Replace the `.mcp` class and the `renameUser`/`askAgent` branches with a `SurfaceProfile` (capabilities, copy, defaults, sizing policy) consumed by `Gallery`; wire share as the third profile using the same detail view model (`frontend/src/web.ts:217-240`). This is the core of proposals B/C without the pack runtime.
3. **Route and view model.** Hash routes for artifact, inbox, compare; re-render the open detail from the latest snapshot; restore focus after list re-render. Fixes H3 and makes every screen testable (proposal C).
4. **Adopt the host.** Container dimensions, `requestDisplayMode` for focus/detail, `openLink` for markdown, clipboard fallback, and map `--color-*` host variables onto Baton tokens; drop the fixed 560 px (`mcp-app-host-constraints`, proposal D).
5. **Tokens and visual fixes.** Semantic token aliases, type ladder, identity distinction, count color, selection contrast, empty-state actions (`ui-ux-review` H1–H4); then density-aware row heights and a compact table only if real spaces exceed a screen.

Defer: proposal B's pack system (no second consumer), runtime plugin loading (CSP forbids it by design), server-side `kind`→UI negotiation (needs an additive API decision first), and publish-from-chat (product decision, not layer work).

Decide this in `key_decisions/2026-12-04-pluggable-ui-layer.md`; the proposals to weigh are [A — registry](./2026-12-04-ui-layer-proposal-a-registry.md), [B — packs](./2026-12-04-ui-layer-proposal-b-packs.md), [C — interaction](./2026-12-04-ui-layer-proposal-c-interaction.md), [D — theming/config](./2026-12-04-ui-layer-proposal-d-theming-config.md) and [E — minimal extraction](./2026-12-04-ui-layer-proposal-e-minimal-extraction.md), with the host limits in [MCP App host constraints](./2026-12-04-mcp-app-host-constraints.md), the visual findings in [UI/UX review](./2026-12-04-ui-ux-review.md), the test contract in [Browser tests](./2026-12-04-ui-test-matrix.md), and package boundaries in [Component isolation audit](./2026-12-04-component-isolation-audit.md). The earlier options survey is [Pluggable UI architecture](./2026-12-04-pluggable-ui-architecture.md).

*Net position:* adopt E's delivery, A's vocabulary, C's routing, D's token mapping, and H1–H4 from the UX review now; hold B until there is a second consumer.
