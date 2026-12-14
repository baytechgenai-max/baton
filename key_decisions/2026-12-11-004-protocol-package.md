# 2026-12-11 — `baton-protocol`: one types-only package for the wire format

**Status:** Accepted (2026-12-11, owner) — implemented 2026-12-11 in `protocol/`, adopted by `backend/` and `code/`, and by the frontend in UI loop 2 the same day.

**Decision:** Accepted, and `baton-protocol` is published to npm at 0.1 together with `baton-hub` and `baton-agent`, protocol first (the open question's default).

**Decision number:** 004
**Stream:** engine/quality (log: `../logs/2026-12-11-engine-stream.md`)

## Context

The hub's JSON shapes were declared three times: `backend/src/store.ts` (the stored record), `code/src/client.ts` (the agent's REST client) and `frontend/src/types.ts` (the gallery). The copies had already drifted:

- The client typed `kind` as `string`, `space` as optional, and used one `ArtifactMeta` with optional `acks` for both listing and single-artifact responses.
- The hub's response builders returned `Record<string, unknown>`, so nothing checked them against any of the copies.
- Live events (`GET /v1/events`) sent the raw stored record without `ack_count`, while every HTTP response carried it. `baton watch` printed `artifactLine(a)`, which reads `ack_count`, so pickups never showed in `watch` output. No type caught this because the CLI cast the parsed JSON to the client's type.

STATUS.md listed a types-only `baton-protocol` package as planned.

## Decision

1. **A workspace package `baton-protocol` at `protocol/`, holding one hand-written `index.d.ts` and no JavaScript.** It names every wire shape: `Identity`, `Ack`, `Kind`, `Role`, `SpaceInfo`, `Member`, `ArtifactRecord` (stored form), `ArtifactSummary` (listings: no `acks`/`preview`, plus `ack_count`), `ArtifactFull` (single reads and events: record plus `ack_count`), `ArtifactDetail`, `PublicArtifact`, request bodies, every response envelope, `ErrorResponse`, and the SSE payloads `ArtifactEvent` and `HelloEvent`.
2. **Consumers use `import type` / `export type` only.** A value import fails at runtime on purpose, so the package can never add to a bundle or a cold start.
3. **The hub's response builders are typed against the protocol** (`summary(): ArtifactSummary`, `full(): ArtifactFull`, `c.json({...} satisfies ListResponse)` and so on). Renaming or dropping a field fails `npm run typecheck`.
4. **Live events now carry `ArtifactFull`**, so `ack_count` is present everywhere an artifact appears. This adds a field and removes none.
5. **`protocol/test/contract.ts` holds compile-time assertions:** listings never carry `acks` or `preview`, the full form adds only `ack_count`, a public share hides `to`, `acks`, `id`, `space`, `share` and `sha256`, and `kind` is a closed set. `protocol/tsconfig.json` sets `skipLibCheck: false`, because the base config's `skipLibCheck: true` would otherwise skip the very `.d.ts` this package is. The gate runs it through the root `typecheck` script.

## Why a hand-written `.d.ts`, not `src/*.ts` compiled to `dist/`

- No build step and no build order. Backend and code use `rootDir: src`, so they cannot include a sibling `.ts` source. A compiled package would have to build first in `npm run build` and in the Dockerfile.
- "Types only" is then structural, not a convention: there is no `.js` to import.
- The cost: a declaration file is not type-checked under `skipLibCheck: true`. That is why the package has its own `skipLibCheck: false` typecheck and contract file.

## Consequences

- Easier: one place to read the API's shapes. Drift between the hub and its typed clients is now a compile error. Third-party TypeScript clients can depend on the protocol alone.
- Harder: a wire change is now a protocol change by construction. It touches `protocol/index.d.ts` first, and renames need a decision record.
- `baton-hub` and `baton-agent` list `baton-protocol` as a dependency because their emitted `.d.ts` files reference it. If they are ever published to npm, the protocol must be published first.
- The root `package.json` gained the `protocol` workspace. The lockfile gained only the workspace link (checked with a plain diff).

## Risks and mitigations

- *Someone writes a value import.* It fails at the first test run (tsx) and at runtime. The README and the file header say why.
- *The frontend keeps its own copy for a while.* Its `Artifact` type is structurally compatible with `ArtifactSummary | ArtifactFull` today. Adopting the protocol there is a mechanical follow-up for the UI stream.

## Open questions for the owner

- Publish `baton-protocol` to npm alongside the other packages at 0.1, or keep it private until a third-party client asks? Default: publish together, since the published `.d.ts` files of hub and agent reference it. **Answered 2026-12-11 (owner): publish together at 0.1, protocol first.**

## Links

- STATUS.md, Known gaps (wire types duplicated)
- `../protocol/README.md`
