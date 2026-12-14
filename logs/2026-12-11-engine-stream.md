# 2026-12-11 — Engine/quality stream

Scope: `backend/`, `code/`, `infra/` and a new `protocol/` workspace. A parallel UI stream ("baton-ui") edited `frontend/`; nothing there was touched by this stream. STATUS.md and PROGRESS.md were left alone; they are updated after both streams finish.

## What changed

### 1. `baton-protocol`: one definition of the wire format (decision 004)

- New workspace `protocol/` (package `baton-protocol`): one hand-written `index.d.ts`, no JavaScript. Consumers must use `import type`. It covers identities, artifacts in their three forms (`ArtifactRecord` stored, `ArtifactSummary` listings, `ArtifactFull`/`ArtifactDetail` single reads), `PublicArtifact`, request bodies, every response envelope, `ErrorResponse`, and the SSE payloads.
- `protocol/test/contract.ts`: compile-time assertions (listings never carry `acks`/`preview`; a public share never exposes `to`/`acks`/`id`/`space`/`share`/`sha256`; `kind` is closed). The package typechecks with `skipLibCheck: false`, since the base config would otherwise skip the `.d.ts`. A deliberately false assertion was confirmed to fail the typecheck.
- Backend: `store.ts` re-exports the protocol's basic types (`ArtifactMeta` = `ArtifactRecord`). In `app.ts` every response builder is typed (`summary(): ArtifactSummary`, `full(): ArtifactFull`, `c.json({...} satisfies ListResponse)`, and so on).
- Code: `client.ts` drops its duplicated interfaces. Each method returns the protocol's response type; `ArtifactMeta` stays as a compatible supertype for existing callers.
- **Bug found by the typing.** Live events carried the stored record without `ack_count`, so `baton watch` never showed "picked up by N". Events now carry `ArtifactFull`, an additive change.
- Root `package.json` gained the `protocol` workspace (`npm install --offline`; the lockfile diff is only the link). `backend` and `code` list it as a dependency because their emitted `.d.ts` reference it. The Dockerfile copies it in both stages.
- **Frontend still has its own `frontend/src/types.ts`.** Adoption is for the UI stream, and baton-ui has been told. Its types are structurally compatible today.

### 2. MCP App resource hygiene (decision 005)

- The resource URI is now `ui://baton/gallery.html?v=<version>-<sha256(html)[:12]>`. Previously it was `?v=0.1.0`, which never changed across rebuilds.
- Each server snapshots the HTML once and serves exactly what it advertised. A process cache, keyed by path and revalidated by size and mtime, keeps the per-request HTTP gateway cheap.
- `_meta.ui.permissions.clipboardWrite` is now on the `resources/read` content item, which is where ext-apps 2.0.4 says hosts read it first (`McpUiToolMeta` and `McpUiAppResourceConfig` docs in the installed `.d.ts`), as well as on the list entry. No `csp` is declared: the view makes no network requests.
- `UI_URI` was replaced by `UI_BASE_URI`, `uiResourceUri()`, `loadUiResource()` and `UI_RESOURCE_META`.
- **Bug fixed:** `infra/smoke.mjs` read the unversioned `ui://baton/gallery.html`, which the server had not registered since the `?v=` change. It now reads the URI from the tool, as a host does.

### 3. Hot path: publish throughput, with evidence

Each publish did all of its disk work inside the per-space queue (mkdir, write the blob temp file, rename, append the log), so publishes to one space ran strictly one after another. The blob is content-addressed and independent of ordering, so it is now written (and pinned) **before** the publish joins the queue. The queue only orders the log append. Concurrent publishes overlap their blob I/O.

Also:
- Known blob shard directories are cached, so the mkdir syscall is skipped. A shard removed underneath the cache is recreated on the next `ENOENT`.
- Cheap pre-checks (quota, parent) run before any disk I/O, but are skipped when the bytes match the latest version, so an identical retry on a full space is still "unchanged".
- A publish refused inside the queue unpins its blob, and the blob is removed.

### 4. Windows portability

Fixed:
- **`replaceFile()`** (backend `store.ts`, mirrored in `code/src/config.ts`): rename-over retries EPERM/EACCES/EBUSY with backoff, about 2 s in total, **only on win32**. Windows rename fails while antivirus, the indexer or a reader holds the target, or while it is pending deletion. On POSIX these codes are real errors and fail at once. It is used for blob writes and log compaction. Temporary files are removed on failure, and a lost blob-rename race counts as success, since the content is identical.
- **Config writes are atomic** (temp file + rename): a crash or a second `baton` can no longer leave a half-written `~/.baton/config.json`, which read back as `{}` and silently dropped the token. Mode 0600 is still applied on POSIX. On Windows the mode is ignored and the profile ACL applies (documented).
- **`baton watch` SSE parsing** handles CRLF and CR line endings, `data:` without a space, multi-line data and comments (`code/src/sse.ts`). The old parser split only on `\n\n`, so a proxy or Windows server that sends CRLF would have produced no output at all.
- Root `npm run hub` used `BATON_DATA_DIR=... node`, a POSIX-only env prefix. It now uses `node backend/dist/cli.js --data ./data/hub`.
- Checked and fine: every path is built with `path.join`/`path.resolve`; `os.homedir()`/`os.tmpdir()` are used; `demo.mjs` already uses `cmd /c start`; the codex TOML snippet escapes backslashes correctly via JSON; log replay tolerates `\r` (JSON whitespace), and there is now a test for it; tests spawn `process.execPath`, not a shell.

Fixed by the UI stream after this review: `frontend/package.json` used POSIX env prefixes (`BATON_ENTRY=index vite build`), which broke `npm run build`/`verify` under cmd/PowerShell. It now runs `vite build --mode index|mcp-app|e2e-host`, and baton-ui reports both bundles are byte-identical. Root and `infra/` scripts were re-checked: they use only `&&` chains, which `cmd.exe` supports, with no env prefixes, and the `infra/*.mjs` scripts make no shell calls.

Not fixed (listed for the owner):
- No `.gitattributes`. When the repo becomes a git repo, add `* text=auto eol=lf` so Windows checkouts keep LF in scripts and fixtures. It sits at the repo root, outside this stream's scope.
- `SIGTERM` handlers in `backend/src/cli.ts`, `code/src/mcp.ts` and `infra/demo.mjs` never fire on Windows; Ctrl+C (SIGINT) does. Graceful shutdown through a service manager on Windows is untested.
- Stale `*.tmp` files from a crash mid-write (blob shards or compaction) are not swept at startup. They are harmless, but they take disk space.
- Nothing has run on an actual Windows machine. All of the above comes from static review plus injected-failure tests.

## Tests added (all in the gate)

`backend/test/engine.test.ts` (8 tests):
- 60 concurrent publishes to one name get versions 1–60 in sequence order, and a restart reproduces seq, stats and history, with no reused version.
- A publish refused in the queue leaves no orphan blob or temp file.
- An identical retry on a full space is "unchanged", and a new publish is refused before touching disk.
- Two spaces publishing the same bytes concurrently share one blob, which is removed with the last reference.
- Publishing recovers after the blob directory is deleted. This test targets a cached shard deliberately, and a mutation check (retry disabled) makes it fail.
- `replaceFile` retries only on win32 and gives up after 9 attempts.
- A CRLF-rewritten log replays identically and accepts appends.
- SSE events carry `ack_count` and `acks`.

`code/test/engine.test.ts` (7 tests):
- The URI format is version plus hash, and the URI is stable for the same HTML.
- A rebuild gives a new URI, and an older server keeps serving its own snapshot (in-memory transport).
- The fallback URI matches its HTML.
- SSE parsing with LF/CRLF/CR, fed whole or one character at a time.
- Multi-line `data`.
- Atomic config writes leave no temporary files and keep mode 0600.
- `replaceFile` platform behaviour.

Updated tests:
- `code/test/mcp.test.ts`: URI == `uiResourceUri(served html)`, the URI is listed, permissions are on the content item and the list entry, and there is no CSP.
- `code/test/http.test.ts`: two per-request gateway servers advertise the same URI, and permissions are on the content item.

The derived-counter rule holds: nothing new survives a restart except what the log already records. The new tests assert seq, stats, history and next version after replay.

## Benchmarks

Same laptop. A is the pre-change build (a snapshot of `backend/dist` and `code/dist` taken before any edit), and B is this stream's build. Runs alternated A, B, A, B, A, B from a temp harness that only swaps the hub import.

`node infra/bench.mjs 10000` (median of 3 alternating pairs; the 2026-12-05 baseline is from STATUS.md):

| Measure | 2026-12-05 baseline | A (before) | B (after) | A → B |
| --- | --- | --- | --- | --- |
| Publish, 10,000, 16 concurrent | ~1,050/s | 1,540/s (1,470 / 1,720 / 1,540) | **2,661/s** (2,648 / 3,251 / 2,661) | **~1.7×**, in all 3 pairs |
| List latest 50, p50 | 0.76 ms | 0.63 ms | 0.57 ms | noise |
| Search, p50 | 2.14 ms | 1.86 ms | 1.70 ms | noise |
| Inbox, p50 | 1.14 ms | 1.09 ms | 1.17 ms | noise |
| Restart (replay) | 32 ms | 29 ms | 27 ms | noise |

`node infra/bench-mcp.mjs 200` (2 alternating pairs), p50: publish 5 KB 1.1–1.2 ms in both A and B, unchanged retry 0.5–0.7 ms, list 0.5 ms, fetch 0.4–0.6 ms, inbox 0.3–0.5 ms, ack 1.3–1.7 ms. **No change**, as expected: one serial caller never queued behind itself. The 2026-12-05 baseline for publish was 2.4 ms, so today's machine is simply less loaded.

`node infra/soak.mjs 30`: passed on both. B ran 40,801 publishes, 13,701 acks, 10,843 deletes, 122,391 events and 3 restarts, with 40/40 live names verified byte for byte. A's runs today were 45,232 and 35,059 publishes. The soak is latency-bound and noisy, so no delta is claimed.

## Verification

- `npm run verify` exit 0, last run after all edits: **backend 64/64** (56 + 8 new), **frontend 32/32** (owned by the UI stream), **code 26/26** (19 + 7 new), the protocol typecheck included in `typecheck`, web UI e2e ok, MCP App e2e ok (14 host tool calls).
- The first gate run failed in `web.e2e.mjs` with a console "Failed to load resource: 404" while baton-ui's `route.ts`/`web.ts` edits were in flight (files modified about a minute earlier). After waiting about 75 s and re-running, it passed, and a later run was green as well. baton-ui confirmed the cause: their new dead-link e2e (`/?artifact=art_doesnotexist`) ran before they had allowed that one expected 404. Not related to this stream.
- Not run: Docker build (the Dockerfile was edited but not built), `infra/smoke.mjs` against a deployment, any Windows machine.

## What is left

- The frontend adopts `baton-protocol` and the SSE `ack_count` (UI stream; noted as follow-ups in `logs/2026-12-11-ui-stream.md`).
- The remaining Windows items listed above, and a real Windows CI run.
- `key_decisions/README.md` now indexes 004–006 (006 is the UI stream's record); the next number is 007.
- `docs/api.md` already says events carry "the artifact" and that artifacts carry `ack_count`. It could name `baton-protocol` as the typed reference; `docs/` is outside this stream's scope.
- `docker build -f infra/Dockerfile .` to confirm the `protocol/` copy lines.
- Optional next hot path: the per-space queue still opens and closes `log.jsonl` on every append. A persistent append handle would help further, but it holds a file open, which is Windows-hostile for compaction and cleanup, so it was not done.

---

## Loop 2 (same day): crash leftovers, shutdown, full disk, slow clients

Scope as before (`backend/`, `code/`, `infra/`), plus a new root `.gitattributes`. `frontend/`, `STATUS.md`, `PROGRESS.md` and `key_decisions/` were not touched.

### Bugs found and fixed (each has a regression test)

1. **A full disk could lose an acknowledged write.** `appendFile` could land part of a record and then fail with ENOSPC. The next successful append was glued onto that partial line, so replay skipped both: a publish that had returned 201 disappeared on restart. Appends now count the bytes each write(2) lands. On failure they cut exactly those bytes back off, so the log is byte-for-byte as before. If the cut fails too, the next append starts with a newline, so the partial record stays on its own line and is skipped. The extra `fstat` happens only on the failure path (see Benchmarks).
2. **ENOSPC answered `500 internal`.** It now answers `507 disk_full` ("nothing was saved"). This covers blob writes, log appends and space creation. A blob's partial temporary is removed, and a pinned blob is released.
3. **A full disk stopped the hub from starting.** Startup compaction threw, and so did the newline repair write after a torn tail. Compaction is now best effort (with a warning, and the original log is kept). The torn-tail repair no longer writes anything at startup; it sets the newline-prefix flag instead.
4. **Pruning that failed made a stored publish report failure.** The version was already in the log and in memory, but the caller got an error and no `published` event. The event now goes out first, and pruning is best effort (the next publish catches up). The `published` event now also carries the publish's own sequence number; before, it carried the number after the prune deletes.
5. **`space.json` was written in place.** A crash mid-write left a space that was silently dropped on the next start, while its owner still held the token. It is now written to a temporary file and renamed. A failed create removes its brand-new directory, and new ids also skip directories already on disk.
6. **Crash leftovers were never cleaned up.** At startup the hub sweeps exactly `<sha256>.<6>.tmp` in blob shards and `log.jsonl|space.json.<6>.tmp` in space directories. It removes only regular files (not symlinks or directories) last modified before process start minus 60 s. The minute of grace protects a second process that is mid-rename. Each `baton` config write sweeps `config.json.<8 hex>.tmp` the same way.
7. **Shutdown cut in-flight requests and exited mid-write.** `close()` used to call `closeAllConnections()` and then `process.exit(0)`. Now it stops accepting connections, ends SSE streams and long-polls through an abort signal, lets in-flight requests finish (5 s grace), then waits in `Store.close()` for every started mutation to reach the disk. New mutations get `503 shutting_down`. `close()` is idempotent.
8. **On Windows, only Ctrl+C stopped the hub gracefully.** The new `onShutdown()` (`backend/src/shutdown.ts`, exported; mirrored in `code/src/shutdown.ts`, with a test that fails if the two drift apart) handles SIGINT and SIGTERM everywhere, plus SIGBREAK (Ctrl+Break) and SIGHUP (console window closed) on win32. SIGHUP is left alone on POSIX, for nohup. A second signal exits at once, and a stuck close exits 1 after 8 s. It is used by `baton-hub` and `baton-mcp --http`; `infra/demo.mjs` uses `shutdownSignals()`.
9. **A stalled SSE reader buffered without bound.** If a client stopped reading without closing its socket, every event queued in hub memory. Each stream now allows a 1 MiB unread backlog (`streamBacklogBytes`). Past that, the stream is aborted and its socket destroyed, and `baton watch` reconnects.
10. **Long-polls were unbounded.** They are now capped at 200 per space (`503 too_many_waiters`), the same approach as the 100-stream cap. On shutdown they answer immediately.
11. **Small endpoints accepted bodies the size of an artifact.** `POST /v1/spaces` and `/ack` buffered up to about 35 MB. They are now limited to 16 KB.
12. **Slow-loris.** The default Node timeouts held a header-trickling socket for up to 90 s, because timeouts are only checked every 30 s. The hub now uses headers 15 s and request 300 s, checked at least every second, configurable with `HubOptions.timeouts`. The gateway uses 15 s / 120 s. Tests show that SSE and long-polls are unaffected (the timeouts cover receiving the request only).
13. **A huge `path` could exhaust the MCP server's memory.** `baton_publish {path}` and `baton push` read the whole file and base64-encoded it before the hub refused it. They now check `stat` against the hub's `max_artifact_bytes` (`HubClient.hubInfo()`, cached) first, and again after reading.
14. **`infra/fly.toml`:** Fly's default kill (SIGINT, 5 s) would SIGKILL a draining hub, so it is now set explicitly to SIGTERM and 10 s.

Also added: a root `.gitattributes` (`* text=auto eol=lf`; CRLF for `.bat/.cmd/.ps1`; binary for images, video, audio, pdf, archives and fonts; `package-lock.json` marked generated). No file in the repo currently has CRLF.

New seam: `Store` takes an optional `DiskIO` (`append` with write(2) semantics, `truncate`, `write`). Production uses `NODE_IO`; tests inject a disk that writes half a record and then fails with ENOSPC.

### Tests added (all in the gate)

- `backend/test/disk.test.ts` (7): sweep (3 orphans removed; 7 look-alikes or fresh files, a directory and a symlink kept; tree diff shows exactly the orphans gone; log bytes and blobs unchanged), grace default, ENOSPC mid-append with truncate working and with truncate failing (restart equals memory; acknowledgement after the failure survives), 507 over HTTP for a blob and a space (no temporaries, no ghost space after restart), full-disk start with compaction skipped, prune failure still published, `close()` drains 40 publishes and then refuses.
- `backend/test/connections.test.ts` (7): slow-loris gets 408 in under 2 s, trickled body gets 408, SSE plus long-poll outlive a 300 ms request timeout, 413 on big space or ack bodies, 200-waiter cap (201st gets 503, one broadcast wakes all, slots released), stalled stream dropped (client receives under 20 MB of a 110 MB backlog), `close()` ends a stream and a 30 s long-poll in under 2 s.
- `backend/test/shutdown.test.ts` (8): signal sets per platform; on win32 each of SIGINT/SIGBREAK/SIGHUP/SIGTERM closes once and exits 0 only after close resolves; POSIX does not handle SIGHUP; a second signal, a failed close and a stuck close each exit 1; uninstall. **Real SIGINT** to a `baton-hub` child after 20 of 300 concurrent publishes have answered: exit 0, every 201 is on disk, every log line parses, no `.tmp` left. Loop 2b made the in-flight check deterministic.
- `code/test/robustness.test.ts` (5): config temporary sweep (orphan removed, 5 look-alikes or fresh kept), `baton_publish` of a 2 GB sparse file is refused with only `GET /v1/hub` sent, `baton push` refuses an oversized file, gateway 413 above 4 MB plus slow-loris 408 plus prompt close, shutdown helper identical to the hub's.

Mutation checks (each change reverted, the target test fails, then restored and diffed): no truncate → disk #3 and #6; no newline prefix → #3; no sweep, or a sweep ignoring mtime and type → #1 and #2; compaction rethrows → #5; prune rethrows → #6; backlog cap disabled → the stalled-stream test times out; the old `close()` (cut everything, exit) → the SIGINT test failed 2 of 3 runs (280/300 resets).

### Benchmarks

The first version of the append-undo did open + `fstat` + write + close. In an A/B (A = this loop's build with the old `appendFile` append), `node infra/bench.mjs 10000` showed publish A 3,568 / 3,515 / 3,411 /s against B 2,475 / 3,167 / 3,021 /s, B slower in all 3 pairs. Moving `fstat` onto the failure path fixed that: A 2,796 / 3,656 / 3,260 against B 3,400 / 2,888 / 3,516 /s (medians 3,260 vs 3,400, which is noise). Restart/replay including the new sweep was 29–39 ms for both (the earlier baseline was 27–32 ms).

### Verification

- `npm run verify` exit 0, last run after all edits: **backend 86/86** (64 + 22 new), **frontend 46/46** (UI stream), **code 31/31** (26 + 5 new), typecheck including protocol, web UI e2e ok, MCP App e2e ok (14 host tool calls). Both runs this loop were green on the first try.
- **Docker: not built.** `node:20-alpine` is not in the local image cache (only `node:20-slim` and `node:22-bookworm-slim` are), and Docker Hub is unreachable, so the build was skipped as instructed.

### Still open

- Nothing calls `fsync`. The log and blobs are durable against a process crash, but not against power loss or a kernel crash. Adding `fsync` on append is a throughput trade-off worth an A/B and a decision record.
- Delayed write errors that only surface on `close()` (NFS and some network filesystems) are ignored.
- The waiter and stream caps are per space. Every listener is on one store emitter, so event fan-out is O(all listeners on the hub). A per-space emitter would bound it.
- The gateway keeps the MCP SDK's 4 MB body limit, while the hub accepts 25 MB. A remote agent sending more than about 4 MB inline gets a JSON-RPC 413. This is documented in `GatewayOptions`; whether to raise it is a product call.
- Still nothing has run on real Windows. The SIGBREAK/SIGHUP behaviour is unit-tested against a fake process.
- The Docker build is unverified (needs `node:20-alpine` or network).
- `docs/hosting.md` and `docs/api.md` could mention `disk_full`, `shutting_down`, `too_many_waiters` and the kill-timeout advice; `docs/` is outside this stream's scope.

## Loop 2b: deterministic tests, a cross-platform runner, gallery counts

Owner: this engine stream, now the sole editor of `backend/`, `code/`, `protocol/` and `infra/` (baton-engine stood down).

### Red and flaky tests, made deterministic

- **`code/test/robustness.test.ts:152` (red for baton-ui-2).** This was a test bug. The raw socket had no `data` listener, so it never read the gateway's 408 and never saw the FIN; it hung until the 5 s guard. Fixed by keeping the socket reading. The test also no longer compares elapsed times. Close uses a 120 s grace period and the test has a 30 s timeout, so a close that waited for the grace fails instead of racing.
- **`backend/test/connections.test.ts` flake (13:53).** Two sleeps were races:
  - The waiter-cap test slept 50 ms before the 201st poll, so the 200 in-process waiters might not have registered yet and the poll returned 200 instead of 503.
  - The close test slept 100 ms before `close()`, so the long-poll might not have reached the hub.

  Both now wait for `store.listenerCount('event')` (each waiter or stream holds one listener). The "outlives the request timeout" test no longer sleeps 1.2 s: it opens a trickled-body request after the stream and long-poll, and waits for that request's 408. That proves the timeout check ran past their deadlines. The stalled-stream test awaits a close promise. No `setTimeout` or `Date.now()` is left in the file, and each test has a 30 s timeout. The suite went from 7.7 s to 1.7 s.
- **`backend/test/shutdown.test.ts`.**
  - The stuck-close case uses `mock.timers` (7,999 ms: still waiting; 8,000 ms: exit 1).
  - The SIGINT test no longer uses the probabilistic "half of in-flight completed" check. One request is now provably in flight: its headers carry `Expect: 100-continue`, the hub answers `100 Continue`, and the body is sent only after the hub has logged `SIGINT received`. It must get `201`. With the old `close()` this fails 3 of 3 runs, up from 2 of 3. A finding along the way: a client that half-closes (`socket.end(body)`) makes Node abort the request, so the test writes the body without ending.
- **Stress check:** the backend and code suites ran 3 times each, all 6 concurrently: 6 × green (86 and 32 tests).

### Cross-platform test runner

`backend/scripts/run-tests.mjs` and `code/scripts/run-tests.mjs` copy `frontend/scripts/run-tests.mjs`: they build the `test/*.test.ts` list in Node and run `node --import tsx --test`. The `test` scripts now call them, since cmd.exe and PowerShell do not expand the old `tsx --test test/*.test.ts` glob.

### Gallery counts

`baton_gallery` structuredContent is now typed as `GalleryContent` in `baton-protocol`: `{ space, artifacts, limit, inbox, inbox_total, seq, query }`.
- `limit` is the page size of both lists (`GALLERY_LIMIT` = 100).
- `inbox_total` is the real open-handoff count. The inbox page is now requested with an explicit limit.
- The tool's text reports the true total, plus "(newest 100 shown)" when the inbox is capped. Before, it printed the page length as the total.
- `protocol/test/contract.ts` asserts that both fields are required numbers and that both lists are `ArtifactSummary[]`. Making `inbox_total` optional fails the typecheck, which I checked.
- New code test: 105 handoffs give `inbox.length` 100, `inbox_total` 105, `limit` 100, and listing-shaped rows.
- baton-ui-2 has the field names. The frontend `Snapshot` uses camelCase `inboxTotal`/`listLimit`, so it needs a mapping in `frontend/src/data/mcp-source.ts`; that is theirs.

### Verification

`npm run verify` exit 0, about 28 s: backend 86/86, frontend 49/49, code 32/32 (6 in `robustness.test.ts`), protocol contract typecheck, web UI e2e ok, MCP App e2e ok. The MCP App e2e now reports 11 host tool calls instead of 14, which is from frontend changes, not this stream.

The Loop 2 "Still open" list above is unchanged.

### Loop 2b addendum: chat cap note end to end, STATUS.md

- baton-ui-2 had already mapped the fields (`toSnapshot()` in `frontend/src/data/mcp-source.ts`, unit-tested). The one gap was an end-to-end proof, so this stream (frontend editing allowed by the lead once baton-ui-2 finished) added a step at the end of `frontend/e2e/mcp-app.e2e.mjs`, after the docs screenshot. Alice hands bob 101 jobs; the chat frame, through the real `baton_gallery`, shows the "For me" count `101`, 100 rows and "Showing the newest 100 of 101." With the built server reporting the page length as the total (the old behaviour), the step times out.
- `STATUS.md` was updated in place with both loop-2 results, the gaps and the owner questions (gateway 4 MB vs hub 25 MB, `fsync`, `--baton-*` prefix).
- Final `npm run verify` at 14:21: exit 0, 28 s. Backend 86/86, frontend 50/50, code 32/32, typecheck, web UI e2e ok, MCP App e2e ok (12 host tool calls). Bundles: hub 56.1 KB / 18.1 KB gz, app 287.2 KB / 77.2 KB gz.
