# 2026-12-27, round 46: docs check after the round-45 merge (6d44794)

Branch `r46/baton-docs-round45` (worktree `.claude/worktrees/r46-baton-docs-round45`) from `main` `6d44794`.
Cache copy `~/.cache/vibe-r13/r46-baton-docs` (archive of `6d44794`; `node_modules` linked, with the four workspace
links `baton-agent` / `baton-hub` / `baton-protocol` / `baton-frontend` pointing at the copy's own folders).
Node 24.22.0, `nice -n 19`. Docs only: no code, test, view, workflow or manifest change.

## What was asked

Verify the round-45 merged tree and the numbers now in STATUS.md, README.md, CHANGELOG.md, the docs and the launch
drafts; check the CI record; check internal consistency (monotonic test counts and build/pack sizes, commit shas
exist, log links exist).

## Checked against main 6d44794

- **Rebuilt the merged tree** in the cache copy:
  - `npm run build` exit 0 — hub `index.html` 61,976 bytes -> `backend/dist/ui/index.html`; app `mcp-app.html`
    287,592 bytes (287.59 kB / 78.07 kB gzip) -> `code/dist/ui/mcp-app.html`.
  - `npm run typecheck` exit 0 (`check-scripts: 42 scripts parse`; design tokens ok, 20 text pairs, 3 themes).
  - `npm test -w backend`: **133 tests, 133 pass, 0 fail, 0 skipped**.
  - `npm test -w frontend`: **92 tests, 92 pass, 0 fail, 0 skipped**.
  - `npm test -w code`: **904 tests, 904 pass, 0 fail, 0 skipped**.
  - `npm run check:pack` exit 0 — `baton-protocol` 4 files 4.7 KB packed, `baton-hub` 20 files 67.2 KB,
    `baton-agent` **155 files, 712.2 KB** packed (2,690.7 KB unpacked); `check-version: ok (0.1.0)`.
  - `npm run demo:static` exit 0 (`export-demo: 9 steps, 4 bodies, replay.json 52117 bytes`);
    `node infra/check-demo.mjs frontend/dist-demo/site` exit 0 — `leak check: ok (3 files)`, `story check: ok`.
  - Browser suites and `npm run verify` as a whole not run (docs only); CI run 52065784618 ran them.
  - All five round-45 QA claims match: backend 133, frontend 92, code 904, `baton-agent` 155 files 712.2 KB,
    demo leak + story ok.
- **STATUS `Verified` bullet was stale**: it had round 44's `code 903` and `baton-agent 155 files, 711.1 KB packed`.
  Now code 904 (round-45 merged tree `6d44794`), 712.2 KB, and the CI run 52065784618 with its per-OS result.
- **STATUS `Last updated` line** now names the merged commit `6d44794`, the merged-tree gates and CI run
  52065784618. The round-45 QA entry itself did not say "not merged" and matches the QA log; left as is.
- **STATUS `Latest loop`** gets one row for this audit (build, typecheck, backend 133, frontend 92, code 904,
  `check:pack` 712.2 KB, demo leak + story, CI run 52065784618).
- **docs/launch-post.md and docs/launch-post.html** still had the 2026-12-20 counts: "276 automated tests (hub 110,
  gallery 72, MCP server and CLI 94; CI run 50581191012)", "7 gallery DOM tests", "one hub test (a SIGINT
  mid-burst) is skipped on Windows". Now 1,129 tests (hub 133, gallery 92, MCP server and CLI 904), 13 gallery DOM
  tests, CI run 52065784618 (2026-12-27, commit `6d44794`), and the skips as CI showed them: on Windows 2 hub
  tests (`SIGINT mid-burst`, the delayed close error during a directory flush) and 3 code tests
  (platform-specific); on Linux 4 code tests on Node 20 and 1 on Node 22 (no `node:sqlite` / zstd / macOS sqlite3).
  The OWNER header lines now say which facts are as of 2026-12-20 and which as of 2026-12-27.
- **README, code/README, docs/api.md, docs/hosting.md, docs/HOST_RUNS.md, CHANGELOG.md**: round-45 text matches
  `code/src/handoff.ts` and the QA log — CHANGELOG's bullet describes the generated-boundary check (heading plus
  this handoff's own code-state table), the `\## Code state` escape in `renderHandoff` / unescape in
  `handoffNote`, and the plain-heading fallback. README's handoff paragraph (BOM, CRLF, patch fences, note read
  with LF) is unchanged by round 45 and still accurate. No other test counts are quoted in these files.
- **Consistency checks**: code tests monotonic (904 > 903 > 902 > 901 > 900...); backend 133 and frontend 92 flat
  since round 41; `baton-agent` packed size monotonic (712.2 > 711.1 > 710.9 > 710.4 KB); commits `6d44794`,
  `c5a9bd1`, `ee47dc9`, `9216c01`, `6a4ae05`, `3c71f41`, `49b3d1d` all `git cat-file -t` -> commit; relative links
  in STATUS.md and the docs resolve (log links in the top entries included); the new log file exists.

## CI record (`gh run list` / `gh run view`, `baytechgenai-max/baton`, token from `gh auth token -u baytechgenai-max`)

| run | head | started (UTC) | duration | result |
|---|---|---|---|---|
| 52065784618 | 6d44794 (Round 45 QA: a note's own Code state heading ...) | 2026-12-27T05:57:48Z | 10m24s | **success — 12 of 12 jobs** |
| 52056700116 | c5a9bd1 (Round 44 QA: handoff with no patch block ...) | 2026-12-27T04:27:08Z | 11m5s | success — 12 of 12 jobs |

- **52065784618 (6d44794)**: `test (20)`: backend 133/133, frontend 92/92, code 904 tests (900 pass, 4 skipped);
  `test (22)`: 133/133, 92/92, 904 (903 pass, 1 skipped); `test (macos-15-intel)`: 133/133, 92/92, 904/904;
  `test (windows-latest)`: 133 (131 pass, 2 skipped), 92/92, 904 (901 pass, 3 skipped); `browser` 13/13;
  `docker` `test:two-machine` 62/62; `quickstart`, `app-check`, `try` and the four `git install` jobs green.

## Gates (cache copy `~/.cache/vibe-r13/r46-baton-docs`, Node 24.22.0, nice 19)

All of the above: build exit 0; typecheck exit 0; backend 133/133; frontend 92/92; code 904/904; `check:pack` ok
(155 files, 712.2 KB; `check-version: ok (0.1.0)`); `demo:static` 9 steps, replay.json 52,117 bytes;
`check-demo` leak ok (3 files), story ok.

## Not done / left

- Docs only: no source, test, view, workflow or manifest change. Not merged or pushed.
- Not verified: browser suites locally (`npm run test:browser`), `npm run verify` as a whole, a registry install,
  two physical machines, real chat hosts.
