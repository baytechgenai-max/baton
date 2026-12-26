# 2026-12-26 round 39: docs QA — README, docs and the Agent Skill checked against the code (branch `r39/baton-qa-docs`)

Base: main `ff19b1c` (round 38). Task: verify README.md / docs claims against the code — commands, flags, counts and
examples — run the repo check scripts, and fix stale items and broken examples. Docs edits only.

Commits: `38d309b` (README, CONTRIBUTING, code/README, docs/api.md, code/skills/baton/SKILL.md), `a8cb868` (CI publish
example, broadcast addressee, full triple), `9fb9045` (docs/hosting.md, STATUS.md, this log).

## What was stale, and what the code says

1. **README intro had the paragraph twice.** Round 34's `baton status` commit (`d0936de`) inserted a new copy of the
   "The handoff stays in the repository…" paragraph above the old one instead of editing it. Rounds 34–38 edited the new
   copy (doctor, bundles, gc, digest and `--html`, lint, export-handoff, board, compare-bundles, todo); the old copy
   stayed below and still named only `baton status`. Merged into one paragraph that includes `baton status` and every
   command the sections below cover.
2. **README `baton digest` intro named commands that do not exist**: "the same records `baton list`, `baton history`,
   `baton timeline` and `baton stats` read" — `baton list` is not a command and `baton history` reads the hub, not the
   local store. Now `baton resume --list`, `baton ls`, `baton timeline` and `baton stats` (as in the board and todo
   sections). The same phrase in round 37's STATUS row is historical and left as written.
3. **README brief-contents table had no Devin CLI entry** in the plan, files, commands, unrecorded or questions rows
   (round 29 added Devin to the `--from-session` list, the CLI block and the receiving-side paragraph only). Added from
   `code/src/devin-session.ts`: plan `todo_write` or `update_plan`; files `edit` / `write` / `multi_edit` /
   `notebook_edit` / `apply_patch` once their result is not an error; `exec` / `shell_command` with `Exit code: N` or a
   metadata exit code (error or nonzero = failed; background or no result = "outcome not recorded by Devin CLI"); and
   `ask_user_question` with no `answers` and no result.
4. **`docs/api.md` `unrecorded` row** omitted Reasonix's states (`background_started`, `running`), Amazon Q Developer
   CLI, Factory Droid CLI and Devin CLI from its per-agent descriptions, and its "Shown as" list omitted Roo Code, Kilo
   Code, Zed, Copilot Chat in VS Code, Mistral Vibe, Amazon Q Developer CLI, Factory Droid CLI and Devin CLI — all of
   whose readers set `unrecorded: true` (`grep unrecorded: true code/src/*-session.ts`). Added.
5. **README and `code/README.md` CLI synopses were missing flags `baton --help` prints**: `up` `--port`, `--mcp-port`,
   `--host`, `--public-host`, `--data` and `--for NAME[,NAME...]`; `handoff` `--repo`, `--local`, `-y`, `--from-session
   FILE`; `resume` `--repo`, `--branch`, `--local`; `send` `--to`, `--repo`, `--version`; `brief` `--json`; `pull` `-f`;
   `ls` `--prefix`, `-t`, `--to`, `--all-versions`; `watch` `--json`; `share --revoke`; and `--repo DIR` on `gc`, `diff`,
   `search`, `timeline`, `stats` and `digest` in `code/README.md`. Every `baton <cmd>` and flag in every README and docs
   code block now resolves against `code/src/cli.ts`.
6. **`CONTRIBUTING.md`**: "`infra/verify.mjs` runs the build first, then the eight checks" — it runs nine: round 7 added
   `npm run try` as the ninth check. It also said typecheck parses every script under "`infra/`, `data/` and
   `frontend/e2e/`", while `infra/check-scripts.mjs` parses eight folders (`infra`, `infra/two-machine`, `data`,
   `frontend/e2e`, `frontend/scripts`, `backend/scripts`, `code/scripts`, `scripts`; 42 scripts). README's `npm run
   verify` line now names `npm run try` too.
7. **`code/skills/baton/SKILL.md`**: the Freehand layout clause ("an `AGENTS.md` for Freehand …") and the "a Freehand
   brief has no plan …" note each appeared twice in a row; removed the second copy. The receive list had no clause for
   Reasonix, Qoder CLI, Qoder CLI CN, Factory Droid CLI, Devin CLI or Amazon Q Developer CLI (and no plan/unrecorded
   note for Reasonix, Qoder, Droid, Devin or Amazon Q); added from the readers and README's receiving-side paragraph.
8. **`examples/publish-ci-results/README.md`**: the CI example pushed `--to '*unread'`, which is not a broadcast (the
   hub's broadcast names are `*`, `all`, `everyone`, `anyone`, `backend/src/store.ts`) — nobody is addressed — while the
   note right below already said to use `--to '*'`. Its files (`build/test-report.json`, `dist/bundle.zip`) did not
   match its own `publish.yml` (`test-report.txt`, `dist/bundle.tgz`, named `ci/<branch>/…`); step 3 now pulls the name
   the workflow publishes.
9. **Handoff addressing**: README said "A handoff stays open until someone acknowledges it"; a broadcast (`*`) stays
   open until every recipient has acknowledged it (`docs/api.md`, `backend/src/store.ts`). Fixed in README and the
   example's closing line. Added the full `user/agent@machine` address to README and SKILL.md, as api.md lists it.
10. **`docs/hosting.md`**: "`baton-hub --help` prints the same list" — `baton-hub --help` omits `BATON_UI_PATH` (it is
    read by `backend/src/server.ts`); the sentence now says so.
11. **`STATUS.md`**: round 19's `r19/baton-oi` row (`6df22a5`) was added at line 1, above the `# Baton — product
    status` title; moved into the 2026-12-22 round-19 block (after `r19/baton-omp`). README's `## Stats for your
    sessions` heading had no blank line before it; added.

## Checked and found accurate

- Every `baton <command>` and flag in README, code/README, docs/*, CONTRIBUTING and SKILL.md bash blocks and inline code
  resolves against `baton --help` / `code/src/cli.ts` (after the fixes; only false positives left: `npm link -w code`,
  `--revoke` on a combined share line).
- Every `npm run …`, `npm test -w …` and `node infra/…` command in the docs exists in the root/workspace `package.json`
  or on disk; every markdown link and anchor resolves (relative and `#fragment`).
- Every `BATON_*` environment variable named in the docs appears in code/infra; every repo-relative path exists except
  build outputs (`code/dist/…`, `backend/dist/…`) and external agents' docs.
- Every `--flag` named anywhere in the docs exists in the CLI, gateway or hub sources (or is another tool's flag:
  `--teleport`, `fly launch --no-deploy`, docker compose `--build`, `npm run demo --open`, `bench.mjs --fsync`).
- Counts: 36 session agents (`SESSION_AGENTS`, README "all thirty-six agents"), 11 MCP tools, 35 `--client` clients +
  `dsh` (see `agent-consistency.test.ts`), 18 visual states (`frontend/e2e/visual.mjs`: 9 × light/dark), 5 doctor
  checks, 9 verify checks, 42 parsed scripts, 9 browser-demo replay steps (`infra/export-demo.mjs`), 100 streams / 200
  waiters / 50 acks / 100 versions / 25 MB / 1 GB / 10,000 spaces / 300 writes per minute, 15 s / 300 s timeouts, 25 s
  ping, 1 MiB backlog, brief caps (2,000 chars prompt, 40 steps, 60 files, 32 KB), 2 s status/doctor hub timeout, five
  `Open now` rows in the digest, three waiting handoffs in `baton status`.
- README sample outputs that can be run with no state (`board`, `todo`, `lint`, `bundles`, `gc`, `digest`, `status`
  with no config) match the built CLI in a scratch git repository.
- `baton-hub --help`, `baton --help`, the gateway's `--http` options and env vars match `docs/hosting.md`.
- CI workflow (`.github/workflows/ci.yml`) matches the README's Status and CONTRIBUTING's description (Linux Node 20 and
  22, macOS/Windows Node 22, browser job, docker + two-machine, quickstart, git-install, app-check).

## Gates (cache copy `~/.cache/vibe-r13/r39-baton-qa-docs`, Node 24.22.0)

- `npm run build`: exit 0.
- `npm run typecheck`: exit 0 (import boundaries ok; design tokens ok: 18 colour tokens, 52 --baton-* names, 18 text
  pairs and the focus ring; `check-scripts: 42 scripts parse`).
- `npm run check:pack`: exit 0 (`packaging checks passed`: baton-protocol 4 files, 4.4 KB packed; baton-hub 20 files,
  61.3 KB; baton-agent 143 files, 662.3 KB; `check-version: ok (0.1.0)`).
- `npm test`: backend 110/110, frontend 83/83, code 813 tests in all. The queued `npm test` (shared heavy queue) ran
  backend 110/110 and frontend 83/83, then in `code` passed 699 tests up to `session-handoff.test.ts`'s oh-my-pi test
  before the queue stopped it (load 120–280). One test failed there: `connect.test.ts`'s "the CLI: --write for every
  client in a temporary HOME …", its own 120 s timeout reached because the whole job was SIGSTOPped mid-test (354 s
  wall). The queue never resumed for the rest, so the rest was run alone at nice 19: `connect.test.ts` 229/229 in
  31.5 s (the timed-out test 21.8 s), `session-handoff.test.ts` 36/36 (3 tests were after the pause point), and the
  remaining 10 files (`session`, `stats`, `status`, `timeline`, `tls`, `todo`, `verify`, `vibe-session`,
  `vscode-session`, `zed-session`) 110/110. 699 + 1 + 3 + 110 = 813 code tests, all passing outside the pause.
- `code/test/agent-consistency.test.ts` on the edited docs: 5/5 pass.

## Not done / notes

- No code files changed: docs, examples, STATUS.md and this log only.
- `npm run verify` (browser suites, `npm run try`, release rehearsal) was not run: the shared queue sat at load
  100–280 throughout and paused/resumed the `npm test` job several times. The suites that read the docs
  (`agent-consistency`, `check-scripts`), the full unit suites, `check:pack` and `typecheck` were run from the cache
  copy instead.
