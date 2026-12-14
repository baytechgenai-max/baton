# 006 — Gallery deep links, surface presets and the in-chat connect deadline

- **Status:** Accepted (2026-12-11, owner). Implemented 2026-12-11 behind a green `npm run verify`.
- **Decision:** Accepted as implemented. The surface id stays `chat`; selections do not create browser history entries; no host accent colour for 0.1; tags on the public share page are fine. The URL keys `artifact`, `compare`, `view` and `q` are now a public contract.
- **Record:** ADR 006
- **Stream:** UI (log: [`../logs/2026-12-11-ui-stream.md`](../logs/2026-12-11-ui-stream.md))
- **Builds on:** [001 UI layer architecture](./2026-12-04-001-ui-layer-architecture.md) (minimal extraction, `SurfacePreset`), [002 Interaction model](./2026-12-04-002-interaction-model.md) (routes, focus), [003 Theming and config](./2026-12-04-003-theming-and-config.md) (URL > stored > default, host mapping)

## Context

The 2026-12-05 status listed three UI gaps: the selection and compare could not be linked, `Gallery` was still the only composition root, and the in-chat app had no fallback when no host answered `connect()`. The 2026-12-11 UI stream closed all three. Several of the choices are user-visible or are contracts others will build on, so they are recorded here instead of left in code comments.

## Decisions

### 1. Deep-link URL shape (web surface only)

`/?view=inbox&q=<text>&artifact=<id>&compare=<version>`, after any display keys (`layout`, `density`, `theme`).

- **Artifact id, not name.** Ids are stable, unique per version and already in the DOM contract (`data-artifact-id`). A link to an older version (not in the latest-versions list) still opens; the gallery fetches it by id. Names would read better but are ambiguous across versions and break on rename.
- **`compare` is a version number** of the same name, not an id. It is dropped when the selection is missing, when the version no longer exists, or when the artifact is not text.
- **Same precedence rules as the display config:** a valid URL value wins; an invalid one is dropped without breaking the page. A dead `artifact` link shows one error line and is removed from the address bar.
- **Not persisted.** A route is what one link points at, not a viewer preference, so it is never written to `localStorage`.
- **`replaceState`, not `pushState`.** Copying or reloading the URL reproduces the state; the browser Back button does not step through selections. Adding history entries needs `popstate` handling and is deferred until someone asks for it.
- **A route change never copies stored display preferences into the URL.** Before this change any View-menu change wrote all non-default display values to the address bar; that is unchanged. Selecting an artifact keeps whatever display part the URL already had, so a shared link does not force the sender's theme on the recipient.
- **Tokens never appear in a route.** A link opens only for someone who already holds access; combined with an invite (`/?artifact=…#t=…`) the token is still stripped from the address bar (e2e-tested).
- **The chat surface is not addressable** (`SurfacePreset.addressable = false`): a sandboxed frame has no address bar. Reporting the selection to the model already happens through `updateModelContext`.

### 2. Surface presets

`frontend/src/ui/presets.ts` holds every per-surface constant that used to drift: `id` (written to `data-surface`), `systemTheme`, `maxBytes` (400 KB web/share, 200 KB chat), `addressable`, the chat timing values and the empty-list hint. The surface id stays **`chat`**, not ADR-001's proposed `app`, because `data-surface="chat"` already shipped in the DOM contract and both Chrome suites. Renaming is a one-line change in the preset plus the tests; the owner should decide whether to do it before 0.1.

### 3. In-chat connect deadline

- No parent frame (the HTML opened directly): no connection attempt; an explanation that this view needs an MCP host, immediately.
- No answer within **3 s**: a waiting state with Retry, while the attempt continues. A slow host that answers later still wins and the skeleton returns.
- A rejection: the shell stays, with the error and Retry (unchanged behaviour, now also in the list area).

3 s is a guess: real hosts answer `ui/initialize` in well under 100 ms in the test harness. It is one number in the preset.

### 4. Host colours

Host `--color-*` values map onto the neutral Baton tokens only (`--fg`, `--muted`, `--bg`, `--panel`, `--line`); for each token the first valid key in priority order wins. Accent and semantic colours (ok/err, identity chips, diff) are never taken from the host, because their contrast against Baton's own text is designed and a host palette could make them illegible. Values must be one colour (`CSS.supports('color', v)` plus a strict pattern); `light-dark()` is accepted. A pinned light/dark theme always wins and clears the host values.

### 5. Share page reuses the detail head

The public `/s/:share` page now renders through the same `detailHead` component. It deliberately shows the message and tags but **not** the addressee or the pickup records (who picked it up), since those describe people inside the space. Tags are new on the share page.

## Consequences

- Easier: linking a teammate to "v1 compared with v2" of a plan; adding a surface or changing a limit in one place; testing what a row shows or which actions exist without a browser (`artifactRowModel`, `availableActions`).
- Harder: the URL keys `artifact`, `compare`, `view` and `q` are now a public contract; changing them later breaks links people have shared.

## Risks and mitigations

- *A link leaks an artifact id.* Ids are opaque and useless without a space token; the hub checks the token on every read.
- *A slow host sees the waiting state flash.* Only after 3 s, and it disappears when the host answers.

## Open questions for the owner

1. Keep `chat` as the surface id, or rename to `app` before 0.1?
2. Should selections create browser history entries (Back steps through them)?
3. Should a host accent colour ever be adopted, behind a contrast check?
4. Is showing tags on the public share page acceptable?

**Answered 2026-12-11 (owner):** 1. keep `chat`; 2. no history entries; 3. no host accent colour for 0.1; 4. yes.
