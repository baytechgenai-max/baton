# Baton — product status

The single top-level status file, updated in place. Last updated: 2026-12-17. History lives in `logs/` (the former `PROGRESS.md` is archived at `logs/2026-12-05-progress-archive.md`).

## Snapshot

Baton is a self-hosted handoff space for people and coding agents: one hub (web UI, REST, SSE), one MCP server with ten tools, one CLI, and a gallery that also renders in the chat as an MCP App. Every artifact records the user, agent and machine that published it; handoffs carry an addressee and a pickup record. Space tokens never leave the browser page; the chat frame talks only through the host's tools. Since 2026-12-17: `baton up` puts a hub and MCP endpoint on the LAN in one command with links another machine can use at once, and handoffs can carry a checkout's code state that `baton resume` rebuilds and verifies (decision [011](key_decisions/2026-12-17-011-baton-up-and-resumable-handoffs.md)).

Version 0.1.0, MIT, not on npm. Run from a checkout; `npm run demo -- --open` starts a seeded demo. A read-only replay of the web UI is live at https://baton-hub-demo.pages.dev/ (no hub behind it; decision [009](key_decisions/2026-12-15-009-static-web-demo.md)). The three npm packages (`baton-protocol`, `baton-hub`, `baton-agent`) pack, install offline and run (`npm run release:rehearse`); publishing waits on the npm name decision ([010](key_decisions/2026-12-15-010-npm-name-clash.md), proposed: `baton`, `baton-mcp`, `baton-cli`, `baton-ai` and `batonhq` are other projects on npm), the final GitHub org, and the pre-publish steps in [the release-readiness review](reviews/2026-12-11-release-readiness.md). Repository metadata points at `baytechgenai-max/baton` for now (portfolio decision N4).

```
backend/   hub: HTTP + SSE, plain-file storage (content-addressed blobs + JSONL log)
code/      baton-mcp MCP server, baton CLI, MCP App resource
protocol/  baton-protocol: types-only wire format (one hand-written index.d.ts)
frontend/  vanilla TS + Vite; one self-contained HTML per surface; components in src/ui/
infra/     Docker/compose/fly, bench, soak, smoke, demo, bundle script, package and script checks
docs/      API, hosting, architecture, launch material, screenshots
```

## Verified

- `npm run verify` (`infra/verify.mjs`: the build, then side by side: package check `check:pack`; typecheck incl. the `protocol/` contract, every workspace's tests, the frontend boundary/token/contrast checks, the DOM fixture and a parse of every hand-run script; unit suites via `scripts/run-tests.mjs` in each workspace; the Chrome suites. `npm run verify:serial` runs them in order): backend 109 (incl. the seeded store fault fuzz, seeds 1–12), frontend 70, code 36, gallery DOM tests 7 (real `Gallery`, fake `Source`/`Env`), web UI e2e, and in-chat MCP App e2e (official App Bridge). About 9–18 s on the development laptop. `verify:serial` takes 31–57 s, and the old chain took 91 s at the start of 2026-12-12 under heavy load. See Latest loop for the run observed for this update.
- Static web demo (2026-12-15): https://baton-hub-demo.pages.dev/ answers 200 (`index.html`, title "Baton demo: agents hand work to people"; `replay.json`), with the hub UI's CSP. `frontend/e2e/demo.e2e.mjs --url` passed against it (five steps, no write buttons, no foreign requests, autoplay), and `infra/check-demo.mjs` found no leak in a fresh download. Second claims check (2026-12-15 ~05:00 HKT): the demo bar and meta description no longer say "two machines"; they say it is a scripted story recorded from a real hub and that agent and machine names are labels. Rebuilt with `npm run demo:static` (leak check ok); the live site still has the old wording until the lead redeploys. Audit gap fix (2026-12-15 ~12:50 HKT, branch `fix/audit-gaps`): a visible intro above the replay says what Baton is, what the replay shows and how to get it (self-host from source; the repository opens at launch). Built and checked locally; not deployed yet, because Cloudflare login is blocked (log: `logs/2026-12-15-demo-intro.md`).
- Release rehearsal (loop 5): the three tarballs install with `npm install --offline` into an empty directory and run: `baton --help`, `baton-hub` serving the bundled UI, `baton init/push/pull`, `baton-mcp` over stdio (initialize, 10 tools, a fetch), and a consumer typecheck of all three packages' types. Third-party packages are vendored from `node_modules` (the npm cache lacks them), so a registry install is still unverified.
- Every README command that runs locally was run in loop 5 (quick start, all CLI commands, remote mode, `infra/smoke.mjs` against a local hub and gateway, demo, bench, bench-mcp, soak 60).
- README quick start (D4), 2026-12-15, branch `ci/quickstart`, PR #1: the CI `quickstart` job runs the README blocks marked `<!-- quickstart -->` in order on a fresh ubuntu runner with Node 20 (install, build, hub, init, mcp-config, demo), then checks the invite link opens the gallery, a second user joins with it, the printed MCP config starts a server that publishes and fetches through the hub, and the demo link opens; 19 s. README fix: `baton join` from a checkout. `infra/quickstart-check.mjs`, `logs/2026-12-15-quickstart.md`.
- Soak (loop 5): 60 s `fsync` off (77,436 publishes, 26,080 acks, 20,679 deletes, 230,096 events) and 30 s on (6,050 publishes, 3,823 reads, 18,057 events); 3 restarts and 40/40 live names byte-for-byte in each. Loop 4's 30 s runs passed too.
- Docker (2026-12-15, CI run 49376276326 on PR #2): the CI `docker` job builds the image, runs `docker compose -f infra/docker-compose.yml up`, and `infra/smoke.mjs` passes against it (hub ok, 10 MCP tools, a handoff between two remote agents published, fetched and acknowledged, gallery app 282,574 bytes). Not run on this laptop (Docker Hub unreachable here).
- CI runs the test suites on Node 20 and 22 and the README quick start on Node 20. Node 24 runs passed earlier in the project, not in CI.
- Bundles: hub 58.0 KB raw / 19.1 KB gzip; app 282.6 KB raw / 76.2 KB gzip (2026-12-12 round 3: 57,848 / 19,067 B and 282,637 / 76,151 B; round 2: 57,966 / 19,053 and 282,755 / 76,139; before it 57.9/19.0 and 289.5/78.0; loop 5: 58.3/19.1 and 289.3/77.9; loop 4: 60.6/19.4 and 291.7/78.2; loop 3: 56.8/18.3 and 287.9/77.1; loop 2: 56.1/18.1 and 287.2/77.2; start of 2026-12-11: 48.8/16.1 and 281.2/75.5; 2026-12-05: 43.5/13.9 and 274.7/73.0).
- Other tools: `node infra/bench.mjs 10000 [--fsync]`, `node infra/bench-fsync.mjs 600 [--old <store.ts>]`, `node infra/bench-mcp.mjs 200`, `node infra/soak.mjs 30 [--fsync]`, `node infra/smoke.mjs <hub> <mcp>`, `npm run check:pack`, `npm run release:rehearse`.
- UI pixels: `npm run visual -w frontend` (a bare run compares 18 web states with the previous run's baseline in `data/tmp/visual/`; `-- accept`; or `capture`/`compare` explicitly): 18 of 18 identical across loops 3, 4 and 5 and across the 2026-12-12 refactors. One intended change on 2026-12-12: the dark count badge's text (7 dark states, 29 pixels each; baseline accepted). Since round 2 the web e2e, `visual.mjs` and `screenshots.mjs` serve `frontend/dist` directly; before that a frontend-only build was not what they tested (the hub prefers the `backend/dist/ui` copy).

Benchmark, 2026-12-11 on the development laptop (numbers move with machine load; the publish gain held in all three alternating before/after pairs on the same day, the rest is noise). Loop 2's crash-safe log append was A/B'd against the plain append: medians 3,400 vs 3,260 publishes/s, i.e. no cost (a first version with an extra `fstat` per append cost ~15% and was reworked).

| Measure | 2026-12-11 | 2026-12-05 |
| --- | --- | --- |
| Publish, 10,000 artifacts, 16 concurrent | ~2,661 / s (same-day before: ~1,540 / s, ~1.7×) | ~1,050 / s |
| List latest 50 | p50 0.57 ms | p50 0.76 ms |
| Search, 10,000 artifacts | p50 1.70 ms | p50 2.14 ms |
| Inbox | p50 1.17 ms | p50 1.14 ms |
| Restart (log replay) | 27 ms (29–39 ms after loop 2, now including the temporary-file sweep; 37 ms in loop 5 at load 8–11) | 32 ms |
| MCP `baton_publish` (5 KB) | p50 1.1–1.2 ms (unchanged by today's work) | p50 2.4 ms |
| Publish with `BATON_FSYNC=1`, 2,000 artifacts, 16 concurrent (ABBA) | loop 4 (group commit): ~118 / s vs ~2,900 / s off; loop 3: ~97 / s; loop 5 (durable reads), one run: 117 / s (macOS `F_FULLFSYNC`; Linux not measured) | — |

## Recent changes

- **2026-12-04/05** — UI layer v1 (layout/density/theme config, Display menu, host-aware theme/height) and the P0 interaction loop: `data-role` DOM contract, detail re-read after writes, focus retention, one feedback channel, inbox/identity honesty, pre-paint theme, chat loading states; live refreshes coalesced, bodies cached. Details: `logs/2026-12-05.md`, `logs/2026-12-05-progress-archive.md`.
- **2026-12-11 — engine stream** ([log](logs/2026-12-11-engine-stream.md)):
  - `baton-protocol` types-only package, adopted by backend and code (decision 004). The typing found that live events lacked `ack_count`, so `baton watch` never showed pickups; events now carry `ArtifactFull`.
  - MCP App resource URI is `?v=<version>-<sha256[:12]>`; each server serves the snapshot it advertised; `clipboardWrite` sits on the content item (decision 005). `infra/smoke.mjs` read a URI the server no longer registered; fixed.
  - Publish writes the content-addressed blob before joining the per-space queue, which now orders only the log append (~1.7× publish throughput).
  - Windows hardening: win32-only rename retry, atomic config writes, CRLF/CR-tolerant SSE parsing in `baton watch`, portable `npm run hub`. Tests: backend +8, code +7.
- **2026-12-11 — UI stream** ([log](logs/2026-12-11-ui-stream.md), decision 006):
  - ADR-001 minimal extraction started: `artifactRow`, `detailHead` (now shared with the public share page), `availableActions`/`actionBar`, `SurfacePreset` under `frontend/src/ui/`.
  - Host `--color-*` palette maps onto Baton tokens. Two bugs fixed: a theme-only host delta wiped the palette, and a secondary key overrode a primary one. Validation is stricter.
  - Web deep links: `?artifact=<id>&compare=<v>&view=inbox&q=…`.
  - In-chat connect deadline: an immediate standalone explanation, a 3 s waiting state with Retry, and the shell kept on failure.
  - Keyboard: roving tabindex in the list, `/` focuses search, Escape acts as Back, and focus returns to the row. Frontend tests 12 → 32.
- **2026-12-11 — engine loop 2** ([log](logs/2026-12-11-engine-stream.md), sections Loop 2 and 2b). Every fix has a regression test that was confirmed to fail with the fix removed.
  - **Full disk:** a partial log record from ENOSPC used to swallow the next good record on replay, so a publish that had returned 201 could vanish on restart. Partial bytes are now cut back off (or the next append starts a new line). ENOSPC answers `507 disk_full` instead of 500; a full disk no longer stops the hub from starting (compaction is skipped); a failed version prune no longer fails a stored publish; `space.json` is written atomically.
  - **Crash leftovers:** startup sweeps only the store's own `*.<6>.tmp` names, regular files older than process start minus a minute; each `baton` config write does the same for its own temporaries.
  - **Shutdown:** `close()` stops accepting, ends streams and long-polls, lets in-flight requests finish (5 s grace), then waits for every started write; new writes get `503 shutting_down`. SIGINT/SIGTERM everywhere plus SIGBREAK and console close (SIGHUP) on Windows; a second signal exits at once. Tested with a real SIGINT during a 300-publish burst. `infra/fly.toml` sets SIGTERM and a 10 s kill timeout.
  - **Slow and greedy clients:** slow-loris headers cut at 15 s (checked every second, not every 30 s); a stalled SSE reader is dropped past 1 MiB of backlog; long-polls capped at 200 per space; space-creation and ack bodies limited to 16 KB; `baton_publish {path}` and `baton push` refuse a file over the hub limit before reading it.
  - Root `.gitattributes` (LF everywhere, CRLF for `.bat/.cmd/.ps1`, binaries marked). Backend and code `npm test` run through a node runner, so cmd/PowerShell work.
  - `baton_gallery` returns `inbox_total` and `limit` (typed `GalleryContent` in `baton-protocol`); its text reports the true handoff count.
  - Timing-sensitive tests are event-driven (no sleeps or wall-clock asserts); six concurrent suite runs were all green.
- **2026-12-11 — UI loop 2** ([log](logs/2026-12-11-ui-stream.md), section Loop 2):
  - `baton-protocol` adopted; `frontend/src/types.ts` no longer declares wire shapes, and tests are typechecked.
  - ADR-001 extraction: `data/` adapters (`rest-source`, `mcp-source`, `live`) behind `Source`, platform abilities behind `Env` ports (clipboard, save, open link, presence, ask-agent), `ui/shell.ts`, `flows/landing` and `flows/shared`; the entries now only boot.
  - `--baton-*` token layer (ADR-003) in `src/styles/tokens.css`, pixel-identical across 18 captured web states; legacy names are aliases for one release.
  - Gate checks: import boundaries (`check-boundaries.mjs`) and token completeness (`check-tokens.mjs`), both mutation-tested.
  - Copy is hidden where the platform has no clipboard API (e.g. a hub over plain http on a LAN) instead of failing on click.
  - Live `acked`/`shared` events patch rows and the open pane in place (zero re-list requests); a pickup in the chat costs one fewer host round trip.
  - Both surfaces show honest cap notes ("Showing the newest 100 of 101."), and the "For me" count uses the real total. The MCP App e2e now proves this with 101 real handoffs.

- **2026-12-11 — loop 3** ([log](logs/2026-12-11-loop3.md), decision [007](key_decisions/2026-12-11-007-fsync-durability.md)):
  - ADR-001 extraction finished for the detail pane's view parts: `ui/detail-versions.ts` (version strip, compare bar) and `ui/empty-state.ts` (skeleton, empty/unavailable list with one action, empty detail). Additive `data-role` contract; 18 of 18 web states pixel-identical.
  - New gallery DOM suite (`npm run test:dom -w frontend`, in the gate): selection, a live ack (zero source calls, focus kept), Copy port missing, capped inbox note, empty states, version/compare bars. Four planted bugs each turned a test red.
  - It found that a live ack re-fetched the version history; the list is now reused, so a pickup in the chat costs one fewer host call (MCP e2e: 11 tool calls, was 12).
  - `--baton-frame-height` replaces `--baton-height` (kept as a read alias until M4; e2e proves both).
  - Opt-in `fsync` (`BATON_FSYNC=1`, `HubOptions.fsync`, default off) with a tested flush order (blob bytes → rename → log record → reply) and failed-flush undo; measured and recorded in 007.
- **2026-12-11 — loop 4** ([log](logs/2026-12-11-loop3.md), section "Loop 4"; decision [007](key_decisions/2026-12-11-007-fsync-durability.md) updated):
  - **Group commit in durable mode.** Concurrent writers to a space share one log flush (`backend/src/flush-group.ts`), and directory flushes are shared the same way. Replies, live events (in sequence order) and blob removals wait for the flush that covers their record. A publish of bytes another publish is still flushing now waits for that flush (the gap recorded in 007).
  - **A failed log flush** now answers 503 `storage_failed` to every waiter, cuts the log back, reloads the space, and pauses its writes until a restart.
  - **Measured on macOS:** log-flush ceiling 244 → 836/s; all flushes on, 98–101 → 119/s in the store bench, and ~97 → ~118/s over HTTP. Per-blob `F_FULLFSYNC` is now the limit. Off is unchanged.
  - **Tests:** 6 durability and 5 `FlushGroup` tests, which caught 6 of 6 mutants.
  - **ADR-001: the detail pane's async logic moved to `flows/detail.ts`** (`DetailFlow`, with `DetailPorts` and `DetailView`). It has 9 unit tests with fake ports, which caught 5 of 5 mutants. `gallery.ts` went from 835 to 714 lines. The 18 web states are pixel-identical, and `docs/mcp-app.png` is byte-identical across the refactor.
  - **P0-7 closed: the chat status line** reads "Updated 2m ago · Refresh" (`ui/last-updated.ts`, `SurfacePreset.lastUpdated`, chat only). A failed refresh keeps the data and offers Retry. Unit, DOM and MCP App e2e tests cover it.
  - `docs/api.md` documents `storage_failed`, `disk_full`, `shutting_down` and `too_many_waiters`. `infra/soak.mjs` has `--fsync`. `infra/bench-fsync.mjs` has `--old`, `--variants` and `--concurrency`, and reports flush counts.
- **2026-12-11 — loop 5** ([log](logs/2026-12-11-loop5.md); decisions [007](key_decisions/2026-12-11-007-fsync-durability.md) updated and [008](key_decisions/2026-12-11-008-npm-packaging.md); [release-readiness review](reviews/2026-12-11-release-readiness.md)):
  - **Durable reads.** With `fsync` on, every read route goes through `Store.view`. A read that overlaps a flush waits on a barrier that holds the space's queue until everything appended is flushed, then reads synchronously. `seq` (listings, `hello`) is the last durable one. A read after a failed flush sees the reloaded space.
  - **Startup flush.** A durable start flushes what a run without `fsync` left (blobs, then directories, then logs) and writes `durable.json`. A non-durable start removes it, so switching on again flushes again. A failed startup flush refuses the start. Reusing an unreferenced blob file flushes it once.
  - Default still off; the off path is unchanged (list p50 0.54 ms). Backend 97 → **100** tests; 7 of 7 mutants killed.
  - **Packaging bugs fixed:**
    - no LICENSE in any tarball;
    - no README for the hub or the agent;
    - `baton-agent` declared `baton-hub` and `@modelcontextprotocol/client` as runtime dependencies (test-only, now devDependencies);
    - `infra/smoke.mjs` had not parsed since loop 2.
  - New gate checks: `check:pack` (contents, entry points, bins, exact imports-versus-dependencies) and `check-scripts` (parses every hand-run script). CI runs `check:pack` and the gallery DOM suite, which it used to skip. `npm run release:rehearse` installs the tarballs offline and runs them.
  - **Docs.** `api.md` gained Hub, Limits and Durability sections and the missing errors and limits. The `hosting.md` backup layout and `BATON_DATA_DIR` default were wrong; it also gained the gateway's variables and its 4 MB limit. README quick start: `--client`, not `--agent`. `CONTRIBUTING.md` matches the gate.
  - **Bundles.** About −2.3 KB raw per page (`#private` members, which the minifier renames), 18/18 pixels identical. A bare `npm run visual -w frontend` now compares with a baseline.

- **2026-12-12 — optimize loop** ([log](logs/2026-12-12-optimize.md)). Optimization only; no features, no owner decision touched.
  - **Gate about 5× faster.** `infra/verify.mjs` builds, then runs the eight checks side by side. In alternating A/B runs, serial took 57.5 s and 49.6 s; concurrent took 17.8 s and 14.4 s. The CLI and MCP tests start the compiled `dist/` programs when the build is current (tsx otherwise): code suite 19–23 s → 13 s. The MCP App e2e checks the 3 s connect deadline in a parallel page: 7.3–7.8 s → 4.9 s.
  - **Flakiness.** Sleeps, polls and wall-clock asserts in 8 backend and code tests became waits on listeners or child output, with timeouts far from the waits. The backend and code tests are now typechecked, which found 7 type errors in `durability.test.ts`. All 18 concurrent gate runs were green.
  - **Shutdown no longer waits for spare connections.** `closeIdleConnections()` skips a connection that never sent a request, such as fetch's preconnects. The hub and the gateway now cut every connection once no request is open. Measured: 3,680 ms → 1 ms after cancelled fetch streams, and 23 → 1–2 ms with a Chrome tab. Regression tests killed both mutants.
  - **No false leak warning.** From the 11th live stream or long-poll, the hub no longer prints `MaxListenersExceededWarning` (test added).
  - **`gallery.ts` 714 → 559 lines.** New `ui/space-stats.ts`, `ui/detail-pane.ts` and `ui/list-keys.ts`. 18/18 pixel-identical.
  - **Web page no longer ships the chat-only status line.** `GalleryOptions.lastUpdatedLine` is injected by the chat entry. Hub page −447 B raw / −55 B gzip; MCP App +193 / +143 (component props).
  - **Accessibility.** A main landmark on the gallery, share and landing pages, and the list ("Artifacts") and preview ("Preview") are named. The dark count badge was 2.77:1 and is now 6.42:1. `check-tokens` now enforces 4.5:1 on 18 text pairs in each theme block.
- **2026-12-12 — optimize round 2** ([log](logs/2026-12-12-optimize.md), section "Round 2"). Optimization only; no owner decision touched.
  - **MCP App −6.8 KB raw / −1.9 KB gzip** (289.5 → 282.8 KB, 78.0 → 76.1 KB). ext-apps imports only `Protocol` from `@modelcontextprotocol/client`, which declares no `sideEffects`. Marking that package side-effect-free in `vite.config.ts` drops the unused `Client`/OAuth chunk and the browser JSON Schema validator. Every used module is byte-identical, the MCP App e2e passes, and `docs/mcp-app.png` is byte-identical. zod and the rest of the client are reachable from `Protocol`, so they need upstream changes.
  - **README screenshots regenerated** from the current UI (`npm run screenshots -w frontend`). Decided by Claude, pending owner review.
  - **Durable-mode bug fixed:** after a failed log flush, a writer still inside the space's queue could leave a pending event behind, so `seq` stayed past the cut-back log until a restart. A gate run under load caught it (1 of 4). The fix comes with a new deterministic test that holds that writer's append open.
  - **One `h1` per page (round 1's list-view gap closed):** the gallery's brand line ("Baton <space>", logo glyph hidden) is the `h1`, and the open artifact's title is an `h2`; the share page keeps the title as its `h1`. Pixel-identical (18/18, `docs/mcp-app.png` byte-identical). `check-tokens` also checks the focus ring at 3:1.
  - **Faster unit suites:** backend 5.8–6.5 s → 3.5–4.8 s (an uncleared 5 s timer kept `events.test.ts` alive; the `replaceFile` backoff test slept 1.9 s). `cli.test.ts` 3.8–5.0 s → 2.6–3.7 s (independent CLI runs start together). The browser suites now bound the gate, so its wall time is unchanged at about 8–9 s.
  - **Browser suites test the fresh build:** the web e2e, visual and screenshot scripts pass `uiPath`. Before, after `npm run build -w frontend` alone they served the previous build's copy in `backend/dist/ui`.
  - **The burst check is load-proof:** instead of "at most 4 refreshes", the web e2e asserts that list refreshes start at least 240 ms apart (browser clock, 250 ms window). A mutant with a 0 ms window failed.

- **2026-12-12 — optimize round 3** ([log](logs/2026-12-12-optimize.md), section "Round 3"). No owner decision touched.
  - **Seeded fault-injection fuzz for the store** (`backend/test/store-faults.test.ts`): concurrent publishes, acks, deletes, prunes and new spaces across spaces, restarts with crash leftovers and compaction, failures at every write seam (temporary writes, short log appends, cut-back, log flush, path flushes, rename; EIO/ENOSPC), fsync off and on. After every batch and restart it checks acknowledged writes survive, failed ones are invisible, `seq`/counters/version numbers, blob refcounts and files, temporaries, and that events match what persists. CI: seeds 1–12; locally `BATON_FUZZ_SEEDS=2000`. It catches round 2's bug and 8 other mutants.
  - **Three store bugs found and fixed**, each with a regression test that fails on the old code: (1) a short write that landed a whole record without its newline, plus a failed cut-back, made a publish answered 507 reappear after a restart; (2) with fsync on, a failed cut-back after a failed flush served (and replayed) the failed writes; now memory reloads only the flushed prefix and the log is rewritten as that prefix if `ftruncate` fails; (3) with fsync on, a failed publish of the same bytes could remove the blob of a delete whose flush then failed (`blob_missing`); the release now pins the blob until the write settles.
  - **Markdown headings nest under the title** in the gallery (`#` → `h3`; the share page keeps `h2`), styled by markdown level, 18/18 pixel-identical.
  - **`gallery.ts` 559 → 552 lines** (simpler pane focus keeping, one status helper; −172 B raw per page), with a new DOM test for focus kept in the redrawn pane.

- **2026-12-13 — independent review and hardening** ([log](logs/2026-12-13-review.md)). Read the 2026-12-12 changes as code. Each confirmed bug got a test that failed before its fix:
  - **`seq` past the durable log during a failed flush's recovery** (fsync on). The pending events were dropped before the cut-back's disk I/O, and the space was swapped only after it, so for those milliseconds a listing or a new stream's `hello` reported the failed records' `seq` (3 against a durable 1 in the test). The events now go in the same synchronous step as the swap.
  - **ENOSPC creating a blob shard directory answered 500 `internal`**, not 507 `disk_full`.
  - **Tests could silently run a stale build.** The CLI and MCP suites trusted `dist/` by mtime, so a source restored with `mv` or `cp -p` (how mutants are undone here) left a mutant's build counted as current. The code suites and all three browser suites load `backend/dist` through `baton-hub`, which nothing checked: after a store edit without a build, the web e2e passed on the old hub. Now the rule is the later of mtime and ctime, recursive. A code test fails on a stale hub build, and the browser drivers refuse a stale build with the command to run (`frontend/e2e/fresh.mjs`).
  - **The known failed-cut-back gap, narrowed.** When `ftruncate` and the rewrite both fail, a `log.cut.json` sidecar (byte range + hash of the failed writes) is written atomically before the 503. Replay skips that range only while the bytes still match, the next start compacts them away, and then the sidecar is removed. Only a third failure still leaves the reported edge (decision 007 updated).
  - **Fault fuzz** now also injects `open`, `mkdir` and `unlink` (new optional `DiskIO` seams); files a failed unlink leaves are an accepted leak.
  - Discarded, with reasons in the log: the client side-effect-free marking (the e2e exercises every App Bridge call the view makes), `verify.mjs` exit handling, the shutdown ack path, and a suspected flush-group race.

- **2026-12-15 — static web demo and release readiness** ([log](logs/2026-12-15-web-demo.md), decision [009](key_decisions/2026-12-15-009-static-web-demo.md)). D7 holds: no features.
  - **Demo:** https://baton-hub-demo.pages.dev/, a static page: the real `Gallery` on a read-only `data/static-source.ts` replaying five recorded steps (publish, handoff, pickup, new version, compare; 4 s each, autoplay). `infra/export-demo.mjs` records them from a throwaway hub; `npm run demo:static` builds `frontend/dist-demo/site/`. The hub page and MCP App bundles are unchanged.
  - **Leak test:** `infra/check-demo.mjs` (tokens, invite links, loopback, local paths, user name, the run's own secrets), in the export and on the live download.
  - **Tests:** frontend 64 → 70 (`static-source.test.ts`; 2 mutants killed); `npm run test:demo -w frontend` (local or `--url`), not in the gate.
  - **Release:** `CHANGELOG.md` (0.1.0, unreleased); the CI publish job `.github/workflows/release.yml`; `infra/check-version.mjs` (in `check:pack`); `infra/set-org.mjs <org> --write` for the org rename. Review section 5.
- **2026-12-15 — host steps and interview kit (docs only)** ([log](logs/2026-12-15-hosts-and-interviews.md)): README "Use it in your chat app" (Claude Desktop and VS Code through `mcp-config`; Claude web and ChatGPT not available, the gateway needs a bearer header; DeepSeek Harness core shows no view, `dsh-mcp-apps` limits). Marked not yet run in those apps. `docs/USER_INTERVIEWS.md` is the V3 interview kit with an empty results table.
- **2026-12-17 — hexagon push: the two-party wedge** ([review](reviews/2026-12-17-hexagon.md), [log](logs/2026-12-17-hexagon.md), decision [011](key_decisions/2026-12-17-011-baton-up-and-resumable-handoffs.md)). Owner asked to improve every product (overrides D7).
  - **`baton up`**: hub + remote MCP gateway in one process bound to the LAN; signup locked by a random admin token; the space is created once and reused; prints LAN links for a browser, `claude mcp add --transport http` (nothing installed), Codex and `baton join`. `baton-agent` now depends on `baton-hub` (imported only by `up`).
  - **Resumable handoffs**: `baton handoff`, `baton_publish {code_from}` and `baton resume`: base commit on the remote, unpushed commits, uncommitted changes (secret-named untracked files left out), a working-tree hash checked on arrival, and an automatic acknowledgement. Capture uses one throwaway index (300 new files: 6.5–10.7 s → 0.8–1.3 s).
  - **`baton init`** says when its invite names loopback and points to `baton up`.
  - **Two-home LAN test** (`code/test/lan.test.ts`): hub bound only to the LAN address (loopback refused), two separate home directories, zero-install MCP and CLI paths, code resumed byte for byte. Not a test of a real network (review explains).
  - Tests: code 36 → 45.
- **2026-12-17 — README demo clip**: `docs/demo-clip.mp4` (13.5 s, 323 kB) and `.gif` (0.8 MB), recorded headless from the local static demo build (handoff, pickup, compare); remake with `frontend/e2e/record-clip.mjs` + `cut-clip.sh`. Not recorded in a real chat host.

## Latest loop

| Check | Result |
| --- | --- |
| Full gate (`npm run verify`), 2026-12-17 (hexagon branch, from a `/tmp` copy) | **exit 0**, 26.2 s at load ~40: backend 109/109, frontend 70/70, code **45/45**, gallery DOM 7/7, web UI e2e ok, MCP App e2e ok, `check:pack` ok, `check-scripts` 31. Rerun on the final commits with `nice -n 10 npm run verify:serial`: exit 0, 163.5 s at load 85–207, same counts. |
| Full gate (`npm run verify`), 2026-12-15 (demo branch) | **exit 0** in 2 of 3 runs at load average 132–184 (other sessions): 28.4 s and 37.8 s; backend 109/109, frontend **70/70**, code 36/36, gallery DOM 7/7, web UI e2e ok, MCP App e2e ok, `check:pack` + `check-version` ok (3 `ORG-NAME-TBD` warnings), `check-scripts` 28 scripts. The other run failed only `fetch failed` in the 500-publish test (the known load bound below; no backend change on this branch); the backend suite passed alone right after, 109/109 |
| Full gate (`npm run verify`), review 2026-12-13 | **exit 0** in the last three runs, 7.9–9.6 s (load 29–31): `check:pack` with 3 `ORG-NAME-TBD` warnings, `check-scripts` 23 scripts, tokens ok, backend **109/109**, frontend 64/64, code **36/36**, gallery DOM 7/7, web UI e2e ok, MCP App e2e ok (11 host tool calls). Five other runs at load 26–79 (one beside 6 fuzz processes of mine; two while another application used about 5.6 cores) failed on wall-clock bounds only (the 8 s exit timer of the SIGINT test, the 8 s silent-host window, a 30 s test timeout, `fetch failed` in the 500-publish test); each failing suite passed alone |
| Store fault fuzz | CI seeds 1–12 (24 runs) in every gate. 2026-12-13, with `open`/`mkdir`/`unlink` faults and on the final store: **2,012 runs green** (seeds 1–1000 × fsync off/on, 40 batches; 54,350 injected faults, 25,485 of them on the new seams). The sidecar kept failed writes out on 442 restarts; 179 runs hit the remaining triple-failure edge. (2026-12-12: 12,000 runs green.) |
| Visual (`npm run visual -w frontend`) | 18 of 18 identical (2026-12-13); `docs/mcp-app.png` byte-identical to the pre-review copy |
| Release rehearsal (`npm run release:rehearse`) | pass, 2026-12-17 (hexagon branch; now also runs the installed `baton up` and checks its hub and MCP endpoint); pass, 2026-12-15 (21 packages offline in 8.1 s; all installed binaries ran) |
| Static demo (`npm run test:demo -w frontend`) | 2026-12-15: ok on the local build and with `--url https://baton-hub-demo.pages.dev/`; leak check ok on both |
| Demo intro, 2026-12-15 (branch `fix/audit-gaps`) | `npm run verify` exit 0 in 10.4 s at load 19–35: backend 109/109, frontend 70/70, code 36/36, gallery DOM 7/7, web UI e2e ok, MCP App e2e ok. `npm run test:demo -w frontend` ok on the local build, now with the intro checked at 1280 px and 390 px, light and dark. Leak check ok. Not deployed (Cloudflare auth error) |
| Soak | 2026-12-13: `soak.mjs 20 --fsync` (2,155 publishes, 3 restarts) and `soak.mjs 20`, 40/40 live names byte for byte. Round 3, after the store fixes: `soak.mjs 20 --fsync` (2,688 publishes, 3 restarts) and `soak.mjs 20` (13,505 publishes, 3 restarts), 40/40 live names byte-for-byte in each |
| Benchmarks | round 2: `bench.mjs 3000` A/B, no regression; `bench-mcp.mjs 200` ok. Not rerun in round 3 (the store changes touch only failure paths and durable deletes) |
| Claims fix, 2026-12-15 (branch `docs/claims-fix`, PR #2) | `npm run verify` exit 0 in 32.7 s at load 21–23: backend 109/109, frontend 70/70, code 36/36, gallery DOM 7/7, web UI e2e ok, MCP App e2e ok, `check:pack` ok with no org warnings; `node infra/check-pack.mjs --release` now passes. `bench.mjs 10000` at load 21: 1,044 publishes/s, list p50 1.03 ms, search p50 3.14 ms, restart 49 ms. Log: `logs/2026-12-15-claims-fix.md` |
| Not run | Docker on this laptop (it runs in CI), a registry install (no network), any Windows machine, `fsync` on Linux, real chat hosts |

## Known gaps

- **`fsync` is off by default.** The log and blobs survive a process crash, a full disk and a kill, but not power loss or a kernel crash, unless the operator sets `BATON_FSYNC=1` (~118 vs ~2,900 publishes/s on macOS, with group commit). Before any default-on: Linux numbers. Durable mode's remaining edges (decision 007, loop 5 caveats): a write's own reply may include another writer's still-flushing change to the same artifact; a revoked share link 404s a few milliseconds before the revoke is flushed; the first durable start over many blobs takes seconds on macOS.
- **Packages not published.** A registry install (newest versions within the `^` ranges) is unverified; the package names are unregistered and the `baton` name clashes on npm (decision 010, proposed); repository metadata points at the interim `baytechgenai-max/baton` (the `ORG-NAME-TBD` placeholder was an existing third-party org; replaced 2026-12-15); `@modelcontextprotocol/ext-apps`'s required peer brings the MCP client into every `baton-agent` install (accepted for 0.1); `CHANGELOG.md` and the CI publish job (`.github/workflows/release.yml`) exist but have never run; npm provenance needs the repository to be public (release-readiness review, section 5).
- **Cross-machine use has still not run on two physical machines.** `code/test/lan.test.ts` uses one machine's LAN address with two home directories; firewalls, NAT, Wi-Fi isolation, latency and a second OS are untested. `baton up`'s links are plain HTTP (trusted LAN only).
- **Resumable handoffs** need the base commit on the remote; `git am` needs a committer identity on the receiver; Windows is untested for them; patches are capped at 5 MB.
- Delayed write errors that only surface on `close()` (NFS and similar) are ignored.
- Event fan-out goes through one store emitter, so it is O(all listeners on the hub); the stream and long-poll caps are per space.
- Windows: nothing has run on a real machine. Shutdown signals (SIGBREAK, console close) are unit-tested against a fake process; the rename retry, CRLF handling and test runners are covered by injected-failure tests and static review only.
- The Docker image and `compose up` + smoke run in CI (2026-12-15); the VPS + Caddy, Fly.io and Render recipes have never been deployed end to end.
- The MCP App's script is about 67% `zod` (96.7 KB) and `@modelcontextprotocol/client` (83.8 KB, nearly all of it `Protocol` and what it reaches), which come through `@modelcontextprotocol/ext-apps`; Baton's own code is about 42 KB of 269 KB. Everything left is reachable from ext-apps' narrowest entry, so a smaller app needs upstream changes.
- The demo video was re-recorded on 2026-12-15 (`npm run demo:video`, 55.0 s, current UI; the end card no longer lists Claude Code, Codex, Cursor and VS Code). The static demo replays a recording: re-export it (`npm run demo:static`) after UI or wire-format changes, and redeploy.
- **Store fault edges:** a failed flush whose cut-back, rewrite *and* log-cut sidecar all fail is reported on the console, and a restart may then replay writes that were reported as failed (their blobs may be gone: `blob_missing`). The fuzz does not inject `stat`, reads or the `rm` that undoes a half-made space, and simulates no power loss. Inside a concurrent batch the interleaving comes from real I/O, so a rare race may show on one run of a seed only. A blob whose `unlink` fails stays on disk unreferenced (nothing collects such blobs at start).
- **The gate's wall-clock bounds** (an 8 s exit timer, an 8 s silent-host window, 30 s test timeouts) fail at load averages above about 35 on this laptop; nothing else did.
- ADR-001: the view parts are components, the detail pane's orchestration is `flows/detail.ts`, and the stats line, detail view and list keys are `ui/` components. `Gallery` still owns the list, selection, live patches and the route (`gallery.ts` 552 lines).
- ADR-003 leftovers: delete the legacy aliases (`--bg` etc. and `--baton-height`) at M4.
- Selections create no browser history entries (owner decision, 2026-12-11); the chat frame has no deep links.
- In-chat rendering is verified through the App Bridge, not inside each real chat host; `prefersBorder` stays unset until that check (owner decision, 2026-12-11).

## Owner decisions (2026-12-11)

Accepted, with each record's defaults for its open questions (answers recorded in each file):

- **ADRs 001–008 accepted.** 001 supersedes the free-form pluggable-UI record. `--baton-*` is the permanent token prefix; the legacy aliases go at M4.
- **Gateway body cap:** keep the MCP SDK's 4 MB for remote clients; documented next to the hub's 25 MB in `README.md`, `docs/hosting.md` and `docs/api.md` (local agents publish files directly).
- **`fsync`** ([007](key_decisions/2026-12-11-007-fsync-durability.md)): off by default, a documented opt-in; a failed flush pauses that space until restart.
- **Protocol** ([004](key_decisions/2026-12-11-004-protocol-package.md)): publish `baton-protocol` at 0.1 with hub and agent, protocol first.
- **MCP App** ([005](key_decisions/2026-12-11-005-mcp-app-resource-versioning.md)): `prefersBorder` unset and no sandbox `domain` until checked in a real host.
- **UI** ([006](key_decisions/2026-12-11-006-deep-links-presets-connect-deadline.md)): `chat` stays the surface id; no history entries for selections; no host accent colour for 0.1; tags on the share page are fine.
- **Release** ([008](key_decisions/2026-12-11-008-npm-packaging.md)): live with `ext-apps` pulling in the MCP client; publish from CI with provenance after a green `verify`, with 2FA; one repository per product under a GitHub organization; copyright holder "Baton contributors" (LICENSE files and `author`).

Pending: **GitHub org name and npm name.** On 2026-12-15 `node infra/set-org.mjs baytechgenai-max --write` pointed `repository`, `homepage` and `bugs` in the three package.json files and the README's clone line at the interim home (portfolio decision N4; the placeholder `ORG-NAME-TBD` is a real third-party org). When the org is named, transfer the repository and replace `baytechgenai-max` in those 10 places. The package names wait on [010](key_decisions/2026-12-15-010-npm-name-clash.md).

## Next loop

- With network: a registry install of the three tarballs in a clean directory (`node infra/check-pack.mjs --install` without `--vendor`), and `npm view` for the three names.
- `node infra/bench.mjs 2000 --fsync` ABBA and `node infra/bench-fsync.mjs 600` on a Linux host, added to 007; also a durable bench with concurrent readers, to measure the read barrier's cost to group commit.
- A real Windows CI run, including `npm run release:rehearse`, and a Windows run of `npm run verify` (the concurrent runner spawns through the shell, so `npm.cmd` should resolve; not yet run there).
- Owner review: the README screenshots were regenerated on 2026-12-12 (round 2), decided by Claude on the lead's instruction. The old images are not kept in the repo. The demo video was re-recorded on 2026-12-15 with the current UI (also Claude, not reviewed by the owner).
- Standing rules: any derived counter that survives a restart is persisted or replayed idempotently; timing tests wait on events, never on sleeps; a script nothing imports is still parsed in the gate; suites must stay runnable side by side (own temp dir, port 0, own browser); a token colour pair that carries text stays at 4.5:1 or above, and the focus ring at 3:1 (`check-tokens`); a browser script that starts a hub passes `uiPath` for the build it means to test; a suite that loads a build checks that it is current (mtime and ctime), and fails naming the build command otherwise; a test that races a timer clears it; a store change runs the fault fuzz for a few thousand seeds locally (`BATON_FUZZ_SEEDS=2000 npm test -w backend`).

## Read more

`README.md` (product and quick start) · `key_decisions/` (ADRs) · `reviews/` (dated reviews and proposals) · `logs/` (daily work logs, including the archived `PROGRESS.md`).
