# Round 46 — Baton wall-clock / timezone / date-dependent test audit

Date: 2026-12-27. Branch `r46/flaky-audit` (worktree `.claude/worktrees/r46-baton-flaky-audit`, base local main
`6d44794`). Not pushed. Test-only changes: no product code changed.

## What was checked

- Every test under `code/test`, `backend/test` and `frontend/test` (115 files) searched for `new Date()`,
  `Date.now()`, `toISOString()`, `toLocaleDateString` / `toLocaleTimeString` / `toLocaleString`,
  `Intl.*`, local date getters, relative-time wording ("today", "N days old", "just now", "Nm ago"),
  `setTimeout` / `setInterval` / `sleep`, elapsed-time assertions and server/client timeouts. The browser
  e2e scripts under `frontend/e2e` and `infra/two-machine` were read for the same patterns.
- The round-4 policy (`logs/2026-12-19-r4-flaky.md`: elapsed time is a hang guard or a lower bound, never a
  speed budget) was used as the yardstick; that log's `code/test/errors.test.ts` note ("under load the 300 ms
  deadline fired before the request reached the silent server") is the same failure shape as the server
  deadlines below.
- Source date handling was read where tests compare days or formatted times: `code/src/todo.ts`
  (`ageDays` floor), `code/src/board.ts`, `code/src/gc.ts`, `code/src/digest.ts`, `code/src/space-stats.ts`,
  `code/src/aider-session.ts` (local-time header parsed with `new Date(y, mo-1, ...)`, matched by the test's
  local constructor), `code/src/connect.ts` (`stamp`, local time, matched by `new Date(2026, 11, 21, 3, 4, 5)`),
  `frontend/src/render.ts` (`timeAgo`; the date fallback is only asserted not to end in "ago").
- Time zones: the whole suite was run under `TZ=Pacific/Kiritimati` (UTC+14). Backend 133/133 and frontend
  92/92 passed; code was **903 pass, 1 fail** — the one failure is the real timezone bug below. After the fix
  the affected test passes under `UTC`, `Pacific/Kiritimati`, `Pacific/Auckland`, `Pacific/Honolulu` and
  `America/Los_Angeles`.

## Real bug found and fixed: the Aider brief's UTC start assumed a UTC machine

`code/test/session-handoff.test.ts:691` (now 691-696) asserted the Aider brief's session span with a literal
date: `/Brief from your Aider session 20261220 \(2026-12-20 \d\d:\d\d to [^)]+ UTC\), for codex:/`. The Aider
chat-history header `# aider chat started at 2026-12-20 10:00:00` is local time with no zone and is read as
this machine's local time (`code/src/aider-session.ts:87`), while the brief prints UTC
(`code/src/brief.ts:255-260`). On a UTC machine 10:00 local is `2026-12-20 10:00`; at UTC+11 and east it is the
previous UTC day. Reproduced: `TZ=Pacific/Kiritimati npm test -w code` failed this test with input
`Brief from your Aider session 20261220 (2026-12-19 20:00 to 2026-12-27 07:32 UTC), for codex:`. The test now
computes the expected UTC start from `new Date(2026, 11, 20, 10, 0, 0).toISOString()` (the same local reading
the parser uses) and matches the rest as before. The Aider session id (`20261220-100000`) is the header text and
does not change. Verified in five time zones (above).


## Hazards found and fixed: wall-clock ceilings on loaded / slow runners

All of these were upper bounds on how long an operation may take, on a machine that may give the process no CPU
for a second or more. Lower bounds that prove a timeout was waited out were kept.

- `code/test/status.test.ts:126-134` — `hubStatus(hang.client, 50)` waited ~100 ms for two rounds of 50 ms
  timeouts, then asserted `elapsed < 1500`. A stall of 1.4 s in the event loop fails a correct run. The ceiling
  is now 20 s (a hang guard); `aborted === 3` still proves every request was ended by the injected 50 ms
  timeout.
- `code/test/status.test.ts:535-537` — the spawned CLI `baton status` against a silent hub asserted
  `res.ms < 8000` (2 s production timeout + CLI startup); on a slow Windows runner the spawn alone can take
  several seconds. Ceiling now 30 s; the lower bound `>= 1500` is unchanged.
- `code/test/doctor.test.ts:568-570` — in-process `runDoctor` against a closed port asserted `elapsed < 3000`.
  Ceiling now 20 s; the check's own `connection refused` detail still proves it did not wait for a timeout.
- `code/test/doctor.test.ts:595-597` — a silent hub with `timeoutMs: 150` asserted `took >= 100 && took < 5000`.
  Lower bound kept; the ceiling is now 20 s (hang guard).
- `code/test/doctor.test.ts:786-788` — the spawned CLI `baton doctor --json` against a closed port asserted
  `elapsed < 10000`; multi-spawn CLI tests elsewhere in this repo use 30 s hang guards. Ceiling now 30 s.

### Short server deadlines raced by the client's own write
`backend/test/connections.test.ts:71-91` set the hub's `headersMs` / `requestMs` to 200–600 ms. The client
has to connect and deliver its request headers inside `headersMs`; if the test process is descheduled for
that long (a loaded runner), the hub times out an *intended* request first:

- `slow-loris` (`headersMs: 300`): if the raw socket's write lands after the server's headers timeout, the
  server closes before/while the client writes and the reply can be empty instead of the 408 the test expects.
- `trickled body` (`headersMs: 300, requestMs: 600`): same race before the first write; 408 expected either way,
  but the headers deadline is the same hazard.
- `event streams and long-polls outlive the request timeout` (`headersMs: 200, requestMs: 300`): the
  `/v1/events` fetch must deliver its headers inside 200 ms, or it gets a 408 instead of a stream and
  `untilSeen('event: hello')` throws "stream ended".

Raised to `headersMs: 2000` (slow-loris) and `{ headersMs: 2000, requestMs: 2500 }` (the other two). The
properties tested are unchanged: the stalled clients still get 408, the stream and long-poll (wait 30 s) still
outlive the 2.5 s request timeout, and the 408 still proves the hub cut the stalled request. Cost: ~5 s more
backend test time (verified: the three tests took 2.56 s, 3.02 s, 3.01 s).

## Judged false positives / left alone

- Date of run / relative-day tests: `code/test/todo.test.ts:510-541` (created 1 h and 2 d 1 h ago, expects
  "today" and "2 days old"), `code/test/board.test.ts:311-320,355-370` (ages 0.8, 1.9, 2.1, 3 days),
  `code/test/pins.test.ts:466-482,594-595`, `code/test/gc.test.ts:386-402,550-551`, `code/test/digest.test.ts:499-530`
  — all restamp relative to `Date.now()` with at least 1.9 h (most 5 h+) of slack before any day bucket changes;
  none lands on a tested `--days` boundary: digest `--days 1` checks 0.8 d in / 1.9 d out, `--days 2` checks
  1.9 d in / 3.0 d out, and the only `--days 3` runs against an empty store; gc `--days 1` checks the 1-day
  session, which the CLI (started after the stamp) always sees as strictly older than 1 day, against a 2-day
  handoff, and `--days 3` against 2-day and 1-day items. The fractional-day fixtures mean they pass on any
  calendar date. Left.
- `code/test/activity.test.ts:273-288`, `backend/test/activity.test.ts:232` — event order comes from the log,
  not timestamp order, and the timestamp assertion is `>=` on consecutive events; two operations in the same
  millisecond are fine. Left.
- `backend/test/access.test.ts:21-38` — the rate limiter's 60 s window is measured from the first write; six
  in-process local publishes would have to span 60 s to reset. Very unlikely even at load 100+; the limiter
  has no injectable clock and adding one is a product change. Left.
- `frontend/test/components.test.ts:26,43,141` — the fixture's `created_at` is `new Date().toISOString()` and
  the row/version title expects "just now" (a 45 s window after fixture creation; the test asserts within
  milliseconds). The 45 s window is a ceiling for a stalled test, not a date/zone issue. Left.
- `frontend/test/render.test.ts:57-69` and `frontend/test/last-updated.test.ts` — `timeAgo` / `updatedText`
  called with an explicit `now`; the date fallback (`toLocaleDateString`) is only checked for not ending in
  "ago", so it is timezone-independent. Left.
- `code/test/status.test.ts:383` — `tick()` sleeps 3 ms between publishes; ordering comes from the log/seq and
  created_at ties are harmless; no clock assertion. Left.
- `code/test/tls.test.ts:76-77,97` — the certificate is generated per run with 825 days of validity and the
  test asserts more than 800 days remain (25 days of margin) and renews at +820 days. Not a fixed date. Left.
- `code/test/mask.test.ts:57-86` and `frontend/test/render-budget.test.ts:53` — CPU-time budgets
  (`process.cpuUsage`), not wall time. Left.
- `code/test/entry.test.ts:47` — the busy loop waits for `Date.now()` to move 2 ms; round 4 left it as racing
  nothing. Left.
- `code/test/aider-session.test.ts:43`, `code/test/connect.test.ts:107,344` — local-time formats parsed and
  expected with local `new Date(y, m, d, ...)` on both sides; timezone-independent. Left.
- `code/test/space-stats.test.ts:809` — `last_activity <= new Date().toISOString()` against a 2026-12-24
  fixture; timestamps are UTC and the assertion holds for any run after that date. Left.
- `frontend/e2e/*.mjs` — the browser checks are outside the unit-test gates; the time-sensitive ones were
  hardened in round 4 (the `Updated (just now|Nm ago)` regex in `mcp-app.e2e.mjs:279`, the demo's
  shifted-relative times and its `days? ago` negative check in `demo.e2e.mjs:328`). Left.

## Gates (cache copy `~/.cache/vibe-r13/r46-baton-flaky-audit`, Node 24.22.0, `nice -n 19`)

The build ran in the cache copy (the worktree has no node_modules; same as rounds 44/45). The 1-minute load
was 82–99 at the start of each gate (it rose to 138 mid-run on one, below).

- `npm run build`: exit 0, run twice (before the first gates, and again after the final re-sync because
  `rsync --delete` had removed the cache copy's `dist/`): `frontend/dist/index.html -> backend/dist/ui/index.html`
  61,976 bytes; `frontend/dist/mcp-app.html -> code/dist/ui/mcp-app.html` 287,592 bytes.
- `npm run typecheck`: exit 0, both before and after the Aider test edit (`import boundaries: ok`,
  `design tokens: ok`, `check-scripts: 42 scripts parse`).
- `npm test -w backend`: **133 pass, 0 fail** (9.4 s; the three `connections.test.ts` tests now 2.56 s /
  3.02 s / 3.01 s; repeated under `TZ=Pacific/Kiritimati`: 133/133).
- `npm test -w frontend`: **92 pass, 0 fail** (repeated under `TZ=Pacific/Kiritimati`: 92/92).
- `npm test -w code`: **904 pass, 0 fail** (175 s before the Aider edit; 98.7 s final run after it, load 84).
  Includes `status.test.ts` 2.44 s for the silent hub and `doctor.test.ts` 0.29 s for the unreachable-hub
  test.
- Time-zone runs of `npm test -w code` under `TZ=Pacific/Kiritimati`: before the Aider fix **903 pass, 1 fail**
  (the test above, at `session-handoff.test.ts`); after the fix the Aider test passes under `UTC`,
  `Pacific/Kiritimati`, `Pacific/Auckland`, `Pacific/Honolulu` and `America/Los_Angeles` (run alone with
  `--test-name-pattern`), and the rest of the suite was unchanged by the fix. The full code suite was not
  rerun under a non-UTC zone after that one-line test change.
- One intermediate code run failed 7 tests in `connect.test.ts` and `entry.test.ts` ("Cannot find package
  'tsx'", "backend/dist is older than backend/src"): the cache copy's `dist/` had been deleted by a
  `rsync --delete` re-sync and not rebuilt. After `npm run build -w ...` / `npm run build` the run above is the
  result; not a test or product failure.

## Left open

- No product code changed. The rate-limit window test and the "just now" fixture window above are the only
  remaining wall-clock-adjacent tests judged acceptable; neither depends on a calendar date or time zone.
- `frontend/test/components.test.ts` / `gallery.dom.mjs`'s "just now" could be made exact by injecting a clock
  into `artifactRowModel` / `versionModel`; that is a component signature change and was not needed here.
