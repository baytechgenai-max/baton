# 2026-12-15 — Claims fix: the Baton findings of the claims audit

Agent `fix-baton`, branch `docs/claims-fix` (from main 77c8129), draft PR
https://github.com/baytechgenai-max/baton/pull/2. Input: `.lead/claims-audit-2026-12-15.md`,
sections 0 and 4. Nothing renamed, nothing published, nothing merged.

## What changed

| Audit finding | Fix | Commit |
| --- | --- | --- |
| `ORG-NAME-TBD` (a real third-party GitHub org) in the README clone line and 3 package.json files | `node infra/set-org.mjs baytechgenai-max --write` (10 places; portfolio decision N4). No `ORG-NAME-TBD` left outside dated logs, reviews, decision records and the two scripts that look for it. `node infra/check-pack.mjs --release` now passes (it failed on the placeholder before) | 972d2ef |
| `npx baton-hub`, `npm install -g baton-agent`, `import … from 'baton-protocol'` in the package READMEs (npm 404) | Each package README says "not on npm yet", marks the commands "after the npm release (not runnable yet)" and gives the checkout command (`node backend/dist/cli.js`, `node code/dist/cli.js`, `node code/dist/mcp.js`). The dead npmjs.com links are gone | 015a1a4 |
| Name clash on npm | Not renamed. [Decision 010](../key_decisions/2026-12-15-010-npm-name-clash.md) (proposed) lists what exists and the options for the owner. New since the audit: `baton-ai` (0.3.1, "Pass your Claude Code or Codex session to the next agent") also exists, and both `baton-cli` and `baton-ai` install a `baton` command | 705342d |
| "75 automated tests" (launch-post.md, .html) | "215 automated tests (hub 109, gallery 70, MCP server and CLI 36)", CI run 49370976125, plus 7 gallery DOM tests and two browser e2e runs | 70e9c1b |
| "works from Claude Code, Codex, Cursor and VS Code" (html) | `mcp-config` prints snippets for them; the server is tested with the MCP SDK's own client, not yet inside those apps. Same caveat added to the README's "Connect your agent" and to launch-post.md | 70e9c1b |
| First-person HN comment ("I work with several agents on different machines…") | Neutral description of the problem, opened by `[OWNER: fill in your own experience …]`; the limits paragraph says it was tested with the SDK client on one machine and the App Bridge in Chrome | 70e9c1b |
| Reddit / X drafts drop the in-chat caveat | "(not yet run inside a real chat host)" added; the X draft says "from an agent" instead of "from Claude Code" | 70e9c1b |
| "~2,000 publishes/s" | Says it was measured with the per-space rate limit raised (`bench.mjs` sets `writesPerMinute: 1e9`) and that a default hub accepts 300 writes per minute per space; "2020s laptop" → Apple M5 Max; "at light machine load"; README adds today's loaded run | 70e9c1b |
| Restart "about 25 ms" (stale) | "about 30–40 ms" (STATUS benchmark rows); README adds today's 49 ms at load 21 | 70e9c1b |
| "Docker Compose smoke test" (stale: last run before 2026-12-04) | Refreshed instead of caveated: the CI `docker` job now runs `docker compose up` and `infra/smoke.mjs` (run 49376276326: hub ok, 10 tools, handoff published, fetched and acknowledged, gallery app 282,574 bytes, `smoke test passed`) | deb4b03 |
| "fresh-checkout runs on Node 20, 22 and 24" | "the test suites run on Node 20 and 22" (CI) | 70e9c1b |
| Demo video presented as current (stale, 2026-12-03 UI) | Re-recorded with `npm run demo:video` (55.0 s, current UI). The end card said "Claude Code, Codex, Cursor, VS Code"; it now says "MCP over stdio or HTTP". README states the date and that names in it are labels | 1f5cb8e |
| Replay / README "on another machine" (unverifiable) | "a scripted story recorded from a real hub (one hub on one machine; the agent and machine names are labels)"; in-chat gallery caveat at its first mention in the README | 70e9c1b |
| Hosting recipes, "1 vCPU / 512 MB is enough" (unverifiable) | `docs/hosting.md`: status line (image + compose + smoke in CI; VPS/Fly/Render never deployed end to end); 512 MB called an estimate, with the 400 MB benchmark reading | 70e9c1b |
| STATUS "frontend 64", "Docker image not rebuilt", `ORG-NAME-TBD` pending | Updated in place | b5d75b6 |
| Launch drafts: repo private, `<repository-url>` unfilled | Not fixable by me. An `[OWNER: before posting]` block at the top of launch-post.md and an HTML comment in launch-post.html list what to do first | 70e9c1b |

Not changed: "Thirty seconds to a handoff" (CI quick start 17–19 s on a warm runner; plausible),
the opening scenario lines ("A teammate's Codex on another laptop…"), which describe the use case
rather than claim a test.

## Checks

- npm registry, 2026-12-15 about 04:15 HKT: `baton-hub`, `baton-agent`, `baton-protocol` 404;
  `baton` 0.0.0 (2013), `baton-mcp` 0.2.0, `baton-cli` 0.6.2, `baton-ai` 0.3.1 exist.
- `npm run verify`: exit 0 twice. 32.7 s at load 21–23 (after the org change and doc edits), and
  35.9 s at load 17–19 on the final tree: backend 109/109, frontend 70/70, code 36/36, gallery DOM
  7/7, web UI e2e ok, MCP App e2e ok (11 tool calls), `check:pack` ok with no org warnings,
  typecheck ok. `docs/mcp-app.png` came out byte-identical.
- `node infra/bench.mjs 10000` at load 21: 1,044 publishes/s, list p50 1.03 ms, search p50
  3.14 ms, restart 49 ms, RSS 319 MB. Light-load numbers in the docs come from the STATUS benchmark
  table (2026-12-11).
- CI on PR #2: run 49376276326 green (all five jobs, the first with the compose smoke);
  run 49378276069 on the code and doc commits green (docker 44 s with the compose smoke,
  quickstart 20 s, test 20 and 22, browser).
