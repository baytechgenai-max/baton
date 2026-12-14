# 2026-12-11 — MCP App resource: content-hashed `ui://` URI and `_meta.ui` on the content item

**Status:** Accepted (2026-12-11, owner) — implemented 2026-12-11 in `code/src/server.ts`.

**Decision:** Accepted as implemented. `prefersBorder` stays unset and no sandbox `domain` is declared until the gallery has been checked inside a real host (the open questions' defaults).

**Decision number:** 005
**Stream:** engine/quality (log: `../logs/2026-12-11-engine-stream.md`)

## Context

MCP hosts fetch an app's view by the `ui://` URI that the tool's `_meta.ui.resourceUri` names, and may cache it by that URI. Before this change:

- The URI was `ui://baton/gallery.html?v=0.1.0`. It changed only when the package version changed, and the version has been `0.1.0` across every build so far. A host that cached the view would keep serving a stale UI after a rebuild or redeploy.
- `permissions.clipboardWrite` was declared only on the `resources/list` entry. The ext-apps 2.0.4 typings (`dist/src/spec.types.d.ts`, `McpUiToolMeta`, and `dist/src/server/index.d.ts`, `McpUiAppResourceConfig`) say hosts read `csp`/`permissions` from the **`resources/read` content item**, fall back to the list entry, and let the content item win.
- The server re-read the HTML file on every `resources/read`. If the file changed while a server was running, a host could receive HTML that differed from what the URI promised.
- `infra/smoke.mjs` read the unversioned `ui://baton/gallery.html`, which the server no longer registered. The deployment smoke test would have failed at that step.

## Decision

1. **URI = `ui://baton/gallery.html?v=<package version>-<first 12 hex of sha256(html)>`.** The version keeps the URI readable; the hash makes it change exactly when the bytes change. 48 bits is plenty to tell one build from another.
2. **Snapshot per server.** `loadUiResource()` reads and hashes the HTML once when a server is built, and that server advertises and serves that exact snapshot. The process cache is keyed by file path and revalidated by size and mtime, so the HTTP gateway (one server per request) neither re-reads nor re-hashes on each request, and still picks up a redeployed file.
3. **`_meta.ui` on both the content item and the list entry**, with one constant `UI_RESOURCE_META = { permissions: { clipboardWrite: {} } }`, typed as ext-apps `McpUiResourceMeta`.
4. **No `csp` declared.** The view is one self-contained file and reaches data only through host tool calls, so it needs no network origins, and an omitted CSP is the secure default. `domain` and `prefersBorder` are left to host defaults (see open questions).
5. **Removed the `UI_URI` constant** from `baton-agent`'s exports. A fixed constant cannot describe a hashed URI. In its place: `UI_BASE_URI`, `uiResourceUri(html)`, `loadUiResource(path?)` and `UI_RESOURCE_META`. Clients find the URI the way hosts do, from the tool's `_meta.ui.resourceUri`. `infra/smoke.mjs` now does this too.

## Alternatives rejected

- **Version only (status quo).** It is stale across rebuilds within a version, which is the normal development loop.
- **Hash in the path (`ui://baton/gallery-<hash>.html`).** It works the same, but every log line and test would show a different-looking resource. The query form keeps one stable base name.
- **Build-time hash written by `infra/bundle-ui.mjs`.** It would add a second artifact that could drift from the HTML, and it would not cover `BATON_APP_UI_PATH` or the fallback page. Hashing at load time costs under a millisecond for about 280 KB, once per process per build.
- **Re-read the file per `resources/read`.** That is the inconsistency this record removes.

## Consequences

- A rebuilt or redeployed gallery always reaches hosts that cache by URI. A running stdio server keeps serving the snapshot it advertised until it restarts, which is when hosts re-list tools anyway.
- Anything that hard-coded the old URI breaks. In this repo only the smoke test did, and it is fixed. The frontend e2e host loads `frontend/dist/mcp-app.html` directly and is unaffected.

## Risks and mitigations

- *A host that keys permissions by URI loses an earlier grant after a rebuild.* That is acceptable: the grant is re-requested from the same declaration.
- *Tests:* `code/test/mcp.test.ts` checks that the URI equals `uiResourceUri(served html)`, that the URI is listed, and that permissions appear on both the content item and the list entry. `code/test/engine.test.ts` checks that a rebuild changes the URI and that an older server keeps serving its own snapshot. `code/test/http.test.ts` checks that two per-request gateway servers advertise the same URI.

## Open questions for the owner

- `prefersBorder`: the ext-apps docs recommend an explicit value because host defaults vary. This is a visual call for the UI stream. Default: leave unset until the gallery is checked inside a real host.
- `domain` (a stable sandbox origin): not needed while the view makes no network requests. Revisit if the view ever fetches directly.

**Answered 2026-12-11 (owner):** both defaults. `prefersBorder` unset and no `domain`, until checked in a real host.

## Links

- STATUS.md, Known gaps (clipboard permission, fixed resource URI)
- `node_modules/@modelcontextprotocol/ext-apps/dist/src/spec.types.d.ts` (`McpUiResourceMeta`, `McpUiResourcePermissions`, `McpUiToolMeta`)
