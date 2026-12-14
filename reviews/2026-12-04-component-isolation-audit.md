# Component isolation audit (2026-12-04)

Scope: `package.json`, all three workspace manifests, `tsconfig.base.json`, every import in `backend/src`, `code/src`, `frontend/src`, `infra/*.mjs`, `.github/workflows/ci.yml`, plus the in-flight `frontend/src/ui/`. Read-only; nothing changed. Line numbers reflect the tree at review time; `frontend/src/ui/` was still being written and is treated as proposed, not settled.

## 1. Current boundaries

**Already isolated.**

- Acyclic package graph. `baton-hub` imports nothing from the monorepo; `baton-agent` depends on the hub only for four type names (`code/src/client.ts:1,4`, `code/package.json:36`); the frontend imports nothing outside its own `src` (no `baton-hub`/`baton-agent` import anywhere under `frontend/src`). Direction is already hub ← agent, frontend → nothing.
- The runtime boundary is HTTP. The agent never imports hub code; it speaks REST through `HubClient` (`code/src/client.ts`). Tests use the published surface — `code/test/*.test.ts:8` and `frontend/e2e/*.mjs:10` import `startHub` from `baton-hub` — so test seams sit at package level, where they belong.
- A real UI capability seam. `Source` (`frontend/src/types.ts:68-80`) expresses web-vs-chat differences as optional methods, implemented separately in `web.ts:64-101` and `mcp-app.ts:31-71`; `gallery.ts` has no host branch. This is the pattern the pluggable-UI goal should extend, not replace.
- The entries are thin (`web.ts` 233 lines, `mcp-app.ts` 99) and share `gallery.ts`, `render.ts` and one stylesheet; `frontend/vite.config.ts` plus `vite-plugin-singlefile` enforce self-contained HTML.

**Coupling and duplication.**

1. **Wire types exist three times and have already drifted.** Hub: `backend/src/store.ts:31-93` — `Identity`, `Ack`, `ArtifactMeta` with required `space` (:45), required `acks` (:63), `deleted` (:65), and the `Kind` union (:15). Agent: `code/src/client.ts:6-38` re-declares `Ack` and `ArtifactMeta`, makes `space` and `acks` optional, widens `kind` to `string`, and adds `ack_count: number`. Frontend: a third copy in `frontend/src/types.ts:1-56` that omits `space` and `deleted` entirely. `ack_count` — the field both clients rely on — is not in the hub's own type at all; it is synthesized during serialization (`backend/src/app.ts:155-164`). `Kind` values are re-enumerated as DOM labels in `gallery.ts:6-18`. Adding one field is a three-file edit plus a serializer edit, and renaming one in the hub type still typechecks in the other two packages.
2. **The published agent drags the hub along.** Because `code/src/client.ts:1,4` re-exports hub types, the emitted `code/dist/client.d.ts:1` references `baton-hub`; installing `baton-agent` requires `baton-hub` even though no hub code ever runs. The coupling is on the public artifact, not just inside the repo.
3. **The UI is copied into both server packages by a post-build step.** `infra/bundle-ui.mjs:15-18` copies `frontend/dist/{index,mcp-app}.html` into `backend/dist/ui` and `code/dist/ui`; `package.json:17` sequences it after three separate builds. Both servers *also* probe the monorepo path at runtime (`backend/src/server.ts:39-45`, `code/src/server.ts:36-43`, each joining `../../frontend/dist/...`). Two mechanisms for one contract, and neither states it: the HTML must be the gallery build produced from this tree, versioned with the server that serves it.
4. **Presentation logic lives inside the MCP server module.** `humanSize`/`whoLabel`/`artifactLine` are defined in `code/src/server.ts:60-78` and imported by the CLI (`code/src/cli.ts:10`). The CLI therefore depends on the MCP SDK module to format a list, and agent-facing output cannot change without touching tool wiring. `frontend/src/render.ts:21` re-implements `humanSize` independently.
5. **The version is four constants** — `backend/src/version.ts`, `code/src/version.ts`, the literal in `frontend/src/mcp-app.ts:15`, and `package.json:3` — with no check between them. Cosmetic, but the same "one fact, N owners" pattern.
6. **The hub over-exports its engine.** `backend/src/index.ts:5-6` publishes `Store`, `StoreError`, `DEFAULT_LIMITS`, `detectKind`, `validateName` and every wire type. Nothing outside tests and infra imports `Store`; exposing it makes the on-disk JSONL log format public API by default.

File size alone is not the problem: `store.ts` (982 lines), `app.ts` (487) and `server.ts` (390) each have a coherent job. What is missing is named internal seams.

## 2. Target structure

Keep three workspace packages; add exactly one: **`baton-protocol`** — dependency-free, types only — holding the wire vocabulary: `Identity`, `Role`, `Ack`, `ArtifactMeta` (including `ack_count`), `SpaceInfo`, `Member`, `SpaceOverview`, `Kind`.

| package | may import | must not import |
|---|---|---|
| `baton-protocol` | nothing | everything else |
| `baton-hub` | protocol | agent, frontend (already true) |
| `baton-agent` | protocol | baton-hub (drop `code/package.json:36`) |
| `frontend` | protocol, **types only** | baton-hub, baton-agent |
| `infra`, tests | published entry points | another package's `src/` |

Inside packages, name seams instead of making packages:

- **hub**: public API becomes `createApp`, `startHub`, protocol re-exports. Demote `Store`/`detectKind` from `index.ts`; tests import `./store.js` or a documented `baton-hub/testing` entry. Extract `ui.ts` (candidate paths, `FALLBACK_UI`, `UI_CSP`) from `app.ts:57-73,466-484`.
- **agent**: `format.ts` (`artifactLine`, `whoLabel`, `humanSize`) consumed by `cli.ts` and `server.ts`; `ui.ts` (`UI_URI`, `loadUi`) consumed by `server.ts:13-46,382-386`. `server.ts` becomes tool surface plus instructions only.
- **frontend**: stay one package. Codify the layering now emerging in `frontend/src/ui/`: `types` (protocol re-export plus `Snapshot`/`Body`/`Source`) → `render` (pure DOM) → `ui/` (config, static registry, presentational menus) → `gallery` → entries. Rule: only `web.ts`/`mcp-app.ts` may import a host SDK (`mcp-app.ts:2`), and `ui/` modules never fetch or touch `Source`.

**Deliberately stays together.** Both HTML entries in one package: they share nearly all code and a one-file bundler config; splitting them means inventing a shared UI package to satisfy a build that already works. The hub's store + HTTP layer: one deployment, one version, no in-process second consumer. Tool descriptions and instructions in `server.ts`: they are the agent-facing product. Labels and formatting stay out of `baton-protocol`.

## 3. Phased plan

Each slice lands independently and is checkable.

1. **Pin the wire before moving it.** Add a hub test asserting listing/detail JSON carries exactly what the clients read (`ack_count` present, `kind` within `Kind`, `space` on detail), plus a CI check that `frontend/src` contains no `baton-hub`/`baton-agent` import. This is the drift baseline.
2. **Introduce `baton-protocol`.** Move the eight types; hub re-exports for compatibility; agent deletes its copies and its `baton-hub` dependency; frontend `types.ts` re-exports protocol types and keeps only view types. Test: typecheck and all suites unchanged, then pack `baton-agent` into an empty directory and verify its `.d.ts` no longer resolves `baton-hub` (`code/dist/client.d.ts:1` today).
3. **Split agent formatting.** Write `format.test.ts` first — tags, `ack_count` 0, newline and 160-char message truncation (`code/src/server.ts:77`) — then extract. The CLI golden output stays green.
4. **Split UI loading.** One `ui.ts` per server with a stated contract; test that an explicit `uiPath` wins and a missing file yields the fallback page (both paths exist but are untested directly today).
5. **Backend seams.** Extract `ui.ts`; test CSP is set on `/` and `/s/:share` but not `/v1/*` (`app.ts:466-484`). Then demote `Store` from `index.ts:5-6` and adjust the test import.
6. **Frontend conformance.** An in-memory fake `Source` driving `Gallery` through list → select → detail → ack with no browser host; and an import-graph check that only entries import `@modelcontextprotocol/ext-apps`. These make layout experiments testable per layout (`frontend/src/ui/registry.ts:45-62`).

## 4. Risks / don't do

- **Don't package the UI layers.** `render`, `gallery` and `ui/` have exactly one consumer and one bundle; a package per layer adds workspace wiring and version pins for zero reuse.
- **Don't ship a runtime plugin API.** The registry comment is right (`registry.ts:7-10`): single-file builds have no network. A dynamic loader would also widen the hub UI's trust boundary — that HTML runs under `script-src 'unsafe-inline'` (`app.ts:57-68`), so it must stay code you built.
- **Don't lift `Store` into its own package.** It deploys with `app.ts` and has no second consumer; splitting freezes the on-disk log format behind semver. Demote the export instead.
- **Don't let `baton-protocol` become a junk drawer.** Rule: if changing a symbol cannot change a JSON body or a URL, it does not belong there — no labels, no limits policy, no formatting.
- **Sequence the protocol move after the in-flight `frontend/src/ui/` work merges.** Both touch `types.ts` and `gallery.ts`; do it as an import-only commit.
- **Version drift**: generate `VERSION` from `package.json` at build time or add a release check; don't add a version package.

**Recommendation.** Do slices 1-3 now: they remove the only coupling with public consequences (type drift and the agent→hub install dependency) and add no package beyond one types-only module. Treat 4-6 as follow-ups.
