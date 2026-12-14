> Archived copy of the former top-level `PROGRESS.md`, superseded by `STATUS.md` on 2026-12-11; kept verbatim below.
# Baton — progress and status

_Last updated: 2026-12-05. This is the single top-level status file; decision records live in `key_decisions/`, point-in-time reviews in `reviews/`, and dated session notes in `logs/`._

## What it is

Baton is a self-hostable artifact hub: people, agents and machines publish and fetch artifacts over MCP (and REST). It ships two UIs built from one gallery: the hub web UI and an in-chat MCP App rendered by MCP hosts. Space tokens never leave the browser page; the chat frame talks only through the host's tools.

```
backend/   hub: HTTP + SSE, plain-file storage (content-addressed blobs + JSONL log)
code/      baton-mcp MCP server, baton CLI, MCP App resource
frontend/  vanilla TS + Vite; one self-contained HTML per surface
infra/     Docker/compose/fly, bench, soak, demo, bundle script
docs/      API, hosting, architecture, launch material, screenshots
```

## Current state (2026-12-05)

| Area | Status |
| --- | --- |
| Hub API, storage, SSE, share links | Done; `npm run verify` green |
| MCP server + CLI + MCP App resource | Done; round-trip and e2e suites green |
| UI layer v1: layout/density/theme config, view menu | Landed 2026-12-04 |
| UI layer design: 5 proposals, review, challenge, 2 judgments, ADR-001–003 | Done; ADRs **proposed**, awaiting owner |
| P0 interaction fixes (DOM hooks, focus, Copy/Share, detail re-read, inbox honesty, pre-paint theme, host theming/sizing, chat loading states) | Landed 2026-12-05; only the last-updated status line remains |

### Test baseline

`npm run verify` runs build → typecheck → `tsx --test` suites → both Chrome suites:

| Check | Latest 2026-12-05 (after the P0 loops) |
| --- | --- |
| Frontend unit (`tsx --test`) | 12/12 pass (~0.1 s) |
| Client MCP/CLI/HTTP tests | 19/19 pass (~6 s) |
| Web UI e2e (real Chrome) | pass |
| MCP App e2e (sandboxed iframe, real `baton-mcp`) | pass, 14 host tool calls (two are detail re-reads) |
| Bundle sizes | hub 43.5 KB raw / 13.9 KB gzip; app 274.7 KB raw / 73.0 KB gzip (ext-apps dominates; ~+6 KB per surface from the P0 work) |

Other tools: `node infra/bench.mjs 10000` (~2.5k publishes/s), `node infra/bench-mcp.mjs 200`, `node infra/soak.mjs 15`, `node infra/smoke.mjs <hub> <mcp>`, `npm run demo`.

## Decisions

| Record | Status | What it settles |
| --- | --- | --- |
| [ADR-001 UI layer architecture](key_decisions/2026-12-04-001-ui-layer-architecture.md) | Proposed | Minimal extraction (option E): one controller, `SurfacePreset`, `Env` ports, adapters, prop-and-callback components; no registry/packs until a second shipped skin |
| [ADR-002 Interaction model](key_decisions/2026-12-04-002-interaction-model.md) | Proposed | State as data, one feedback channel, re-read after writes, capabilities gate actions, focus is a feature; P0 roadmap |
| [ADR-003 Theming and config](key_decisions/2026-12-04-003-theming-and-config.md) | Proposed | `--baton-*` tokens, validated JSON presentation config, precedence URL > stored > deployment > host > built-in |

Owner questions still open (defaults in the docs): browser publish in 0.1 (default no), a second shipped skin ever (default not now), one shared config helper vs duplicated with a fixture.

## P0 loop (current)

Scope from ADR-002, in order. Each item lands with a test and a green `npm run verify`.

- [x] P0-1 additive DOM contract: `data-role`, `data-surface`, `data-artifact-id`, `data-action`, `data-version`; class names unchanged
- [x] P0-2 re-read the open detail after writes (`Source.get` in web and chat)
- [x] P0-3 focus retention, `aria-current`, tab `aria-pressed`
- [x] P0-4 one feedback channel: Copy disabled until loaded, honest truncation, selectable share URL, visible clipboard failure, inline action errors + Retry
- [x] P0-5 inbox and identity honesty: `seq`/`inboxTotal`/limit plumbed, cap note, own address with Copy, empty-inbox action
- [x] P0-6 chat host theming/sizing: validated `--color-*` → `--baton-*` mapping with stale-value clearing, height never above the host grant, markdown links via `openLink`, `clipboardWrite` permission declared, versioned resource URI
- [x] P0-8 pre-paint theme and themed landing/share
- [ ] P0-7 chat never looks broken: shell retained on connect failure, three skeleton rows, 4 s waiting state with Retry — **last-updated/Refresh status line still open**

Then P1 product backlog (routes, filters, version menu, share framing, keyboard grammar, live status) — scheduled separately.

## Recent changes — 2026-12-05

- **Gallery contract.** All rows, detail head, action bar, version bar, status, tabs and views now carry `data-role` / `data-artifact-id` / `data-action` / `data-version`; `data-surface` is `web` or `chat` (the share page sets `share`). Class names are unchanged.
- **Truthful writes.** `Source.get` re-reads the open artifact after an ack or a live change, so the pane shows who picked it up instead of only a count. Web uses `GET /v1/artifacts/:id`; chat uses `baton_fetch`.
- **One feedback channel.** Copy stays disabled until the body loads; a truncated copy says so; a blocked clipboard shows an inline error; share URLs render as selectable `<code>`; every server action gets `aria-busy`, inline error + Retry. The ambient status line no longer reports click results.
- **Identity and caps.** The header shows `you: user/agent@machine` with Copy; the inbox reports `Showing the newest N of M` from the API's `total`; a capped list says it is showing the newest N.
- **Theming.** Web applies the saved theme before the first fetch; landing and share pages are themed too. The chat app validates host `--color-*` values, maps them onto Baton tokens only while following the host, and clears them on an explicit theme (stale-value cleanup is e2e-tested). Height follows `containerDimensions` and never exceeds the grant.
- **Chat resilience.** The shell survives a failed connect; three skeleton rows paint immediately; after 4 s without data the status offers Retry. Markdown links go through the host's `openLink`.
- **Protocol.** The MCP App resource declares `clipboardWrite` and its `ui://` URI is versioned (`?v=<version>`), so hosts that cache frames pick up a new build.
- **Tests.** Frontend unit tests 8 → 12 (`addressLabel`, `shownNote`, host-theme mapping/clearing); browser suites moved to `data-role` selectors and gained assertions for surface, focus, own address, `aria-current`, Copy readiness, share URL, ack re-read, host colours and frame height. All suites pass.

## How to continue

1. `npm run verify` to confirm the baseline.
2. Pick the next unchecked P0 item; add the failing assertion first (unit or Chrome e2e), then the fix.
3. Update this file's status and test table after each green pass.
4. For every derived counter that survives restart, persist or make replay idempotent (lesson from earlier storage bugs).

## Known open questions

Collected across the decision docs; defaults noted there. The single decision that unblocks the rest: approve ADR-001 with its defaults. See `logs/2026-12-04-ui-layer-design-session.md` for the 15-minute review order.
