# 009 — A static, read-only web demo that replays a recorded hub

- **Status:** Accepted (2026-12-15, by Claude on the lead's instruction for the overnight launch run; pending owner review).
- **Record:** ADR 009
- **Log:** [`../logs/2026-12-15-web-demo.md`](../logs/2026-12-15-web-demo.md)
- **Builds on:** [001](./2026-12-04-001-ui-layer-architecture.md) (the `Source` port and `Env` ports), [006](./2026-12-11-006-deep-links-presets-connect-deadline.md) (deep links, which open each step)
- **Portfolio context:** decision log `2026-12-12-portfolio-launch-strategy.md`, D7 (feature freeze: docs and release work only) and the note that Baton's value "isn't visible in a short clip, and you need two people before you see any".

## Context

Seeing Baton work needs a hub and two parties. The README has a 55-second video of an older UI and `npm run demo`, which needs a checkout. Nobody can click through it from a link. A public hub would be a writable service on the internet that someone has to run, rate-limit and clean.

## Decision

1. **The demo is a static page on Cloudflare Pages** (project `baton-hub-demo`, https://baton-hub-demo.pages.dev/): `index.html`, `replay.json` and `_headers`. There is no hub and no write path on the internet.
2. **It is the real web UI.** `frontend/src/demo.ts` boots the same `Gallery`, components and styles as the hub page, through a new read-only adapter `data/static-source.ts`. No hub code and no gallery code changed. The adapter has `load`, `read`, `get`, `history` and `raw`, and no `ack` or `share`, so the existing capability rules hide "Mark picked up" and "Create public link".
3. **The data is recorded, not written by hand.** `infra/export-demo.mjs` starts a throwaway hub and plays the story through the REST API (`HubClient` for the agents, the web UI's own reads for the viewer). After each step it saves what the web UI reads for the viewer: overview, listing, inbox, version lists, full records and bodies.
4. **The story is five steps, 4 s each (20 s), autoplaying:** Claude Code on `alice-mbp` publishes a plan; Codex on `bob-linux` hands a diff to `maya` by name; she picks it up; Claude Code publishes v2 of the plan to her; she compares v1 with v2. A replay bar shows the step, a one-line caption, Back/Play/Next; `?step=N&play=0` deep-links a step.
5. **Two presentational adjustments, both stated in the export script:**
   - Timestamps are spread over the last hour (the recording takes milliseconds) and shifted on load so the story ends a minute before the visitor arrived.
   - Rows carry their pickup records. A live viewer gets them from the `acked` event; a plain listing has only the count, so without this the pickup step would show no "picked up by maya".
6. **Leak check before anything is written as done:** `infra/check-demo.mjs` fails on a space or read token, a bearer header, an invite link, a loopback address, a local path, a temporary directory, the machine's user name, and the run's own token, hub URL and data directory. It runs in the export and on the downloaded live copy.

## Consequences

- One link shows the value in 20 seconds, on any device, without sign-up or install.
- The demo shows the current UI, unlike `docs/demo.gif`.
- Cost: a new entry (`demo.html`), an adapter, a component and a stylesheet in `frontend/`, about 370 lines; the hub page and the MCP App bundles are unchanged (they do not import them).
- The recording must be re-exported when the UI or the wire format changes; `npm run demo:static` does both steps.

## Risks and mitigations

- **A stale recording against a newer UI:** `parseReplay` rejects an unknown format, and `frontend/e2e/demo.e2e.mjs` checks each step through the `data-role` contract (also against the live URL with `--url`).
- **A secret or path in the public folder:** the leak check, with unit tests that plant each kind of leak; the export passes the run's real token and paths as extra patterns.
- **Visitors think it is a live service:** the bar says "Read-only replay of a scripted story recorded from a real Baton hub", and the README says nothing is sent anywhere.

## Open questions (owner)

- Keep the project name `baton-hub-demo`, or move it under a custom domain once there is one?
- Should the demo be in the gate? Now it is `npm run demo:static` plus `npm run test:demo -w frontend`, run by hand.
