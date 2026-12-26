# 2026-12-26 round 39: store fault-edge hardening (branch `r39/baton-qa-store`)

Audit of `backend/src/store.ts`, `backend/src/flush-group.ts` and `backend/src/shutdown.ts`
against STATUS.md's Known gaps (store fault edges; delayed write errors on close) and the
round's fault list: partial writes, crash recovery, concurrent writers, corrupt files,
delayed write errors.

## What landed

- **Delayed write errors on `close()` are no longer ignored** (`store.ts`). On NFS and some
  network filesystems a write's error can surface only when its handle is closed; every
  hub handle closed after a write or flush used to swallow that error (`catch(() => {})`):
  - `append`: the log handle is now closed inside the guarded block, after the whole record
    landed. A close error fails the append (cut back to where the record started, ENOSPC →
    507 `disk_full`), applies nothing and emits no event.
  - `newCommit.flush` (durable mode): a close error after the fsync fails the flush, so
    waiters get 503 `storage_failed`, the space pauses and recovery runs as for a failed sync.
  - `recoverSpace`'s cut-back and the append cut-back: a close error on the `r+` handle now
    counts as a failed truncate (rewrite / sidecar fallback in recovery; `tornTail` + sidecar
    for an append).
  - `NODE_IO.syncPath`: sync and close errors are both reported (sync error wins if both).
  - A whole record that landed but failed on close and could not be cut off is named in
    `log.cut.json` (the existing sidecar), so replay skips it; `pendingCuts` keeps the same
    ranges in memory so a failed flush's reload in the same run skips them too if the
    sidecar write also failed. A partial line keeps relying on `TORN_BREAK`.
- **A zero-progress append fails at once** (`store.ts`): `io.append` returning 0 used to make
  the append loop spin forever; it now throws EIO and cuts back what already landed.
- **Corrupt `space.json` no longer stops the hub from starting** (`store.ts` `init`): a
  record that is valid JSON but not a space (`null`, a list, missing or non-hex hashes, wrong
  field types, or an `id` that is not its directory's name) is skipped with a warning; it
  used to throw during startup (or write the log into a directory that does not exist).
- **An unreadable log no longer stops the hub** (`store.ts` `init`): e.g. `log.jsonl`
  replaced by a directory or a permission error → that space is skipped with a warning, its
  files untouched, the other spaces load.
- **Malformed log records are skipped whole** (`store.ts` `replay` + `isLogRecord`): a line
  that is valid JSON of the wrong shape (missing `size`, `name`, `sha256`, `author`, bad
  `acks`, wrong `space`, `t: "ack"` without an ack, …) used to be half-applied (state
  `bytes`/`seq` became NaN, an artifact with no name was listed). Records are validated
  before `apply`.
- **Corrupt blobs are reported, not served** (`store.ts` `readBlob`): bytes must match the
  artifact's `size` and `sha256` (content-addressed); otherwise 500 `blob_corrupt`
  (`docs/api.md` error table updated).
- **`FlushGroup`** (`flush-group.ts`): a sticky group whose flush rejects with `null` or
  `undefined` stays failed (separate `hasFailed` flag; `failed` is never null once failed);
  `wait(ticket)` with a ticket that was never issued throws `RangeError` instead of
  starting flushes in an endless loop.
- **`onShutdown`** (`shutdown.ts`, mirrored into `code/src/shutdown.ts` for the parity
  test): a `close` that throws synchronously exits 1 and logs "shutdown failed" (it used to
  throw out of the signal handler); exits happen once, so a close finishing after the
  deadline or after a second signal cannot exit 0 as well.
- **Fault fuzz** (`backend/test/store-faults.test.ts`): new `stat` and handle `close` seams
  (faults after the handle is really closed, like a delayed write error), on both fsync
  settings.

## Tests added

- New `backend/test/store-hardening.test.ts` (10 tests): delayed close error on append
  (ENOSPC → 507, EIO), on the cut-back too, on the durable flush (503 `storage_failed`, no
  event, space paused, restart clean), on a directory flush (507, blob removed), on
  `space.json` creation (no half-made space); zero-byte append; six corrupt `space.json`
  variants; unreadable log; 20 malformed log lines; corrupt/truncated blob.
- `backend/test/flush-group.test.ts` +2; `backend/test/shutdown.test.ts` +1.
- Old-code behaviour was confirmed by direct probes before the fixes: `space.json = null`
  made `init` throw; the malformed `put` gave `bytes: null` (NaN), `seq: NaN` and a
  `undefined` name in `list`; `log.jsonl` as a directory made `init` throw EISDIR; a
  failing close on the append handle and on the durable flush handle both acknowledged the
  publish as saved.

## Numbers (cache copy `~/.cache/vibe-r13/r39-baton-qa-store`, Node 24.22.0)

- `npm run build`: exit 0.
- `npm run typecheck`: exit 0 (protocol, hub, frontend incl. boundaries/tokens, agent;
  `check-scripts: 42 scripts parse`).
- `npm test -w backend`: **123/123** pass, 0 fail, 0 skipped (was 110: +10 store-hardening,
  +2 flush-group, +1 shutdown); includes the CI fuzz seeds 1–12.
- Fuzz with the new seams: seeds 1–12 ×2 = 48 runs and seeds 13–40 = 56 runs, all green
  (104 runs; 20–56 runs per set; `ambiguous` = accepted triple-failure edge only).
- `npm test -w frontend`: **83/83** pass.
- `npm test -w code`: **813/813** pass (first run 812/813: the shutdown parity test caught
  the hub helper change; `code/src/shutdown.ts` was mirrored and the suite re-run after a
  fresh build).
- `code/test/robustness.test.ts`: 7/7 pass (includes the parity test).
- `npm run check:pack`: pass (`check-version: ok (0.1.0)`).
- `npm run verify` (run directly, `nice -n 19`, under `lockf /tmp/headless-browser.lock`):
  **exit 1**, 158.0 s at load 115–155 — 6 of 9 checks ok: `npm test -w code` 813/813
  (154.1 s), `npm test -w backend` 123/123 (26.0 s), `npm test -w frontend` 83/83,
  `check:pack`, `typecheck`, `npm run try` (125.6 s). The 3 failures are the Chrome e2e
  checks (`test:dom`, `test:app`, `test:ui`), each at `chromium.launch({ channel: 'chrome' })`
  with `Chromium distribution 'chrome' is not found at /Applications/Google Chrome.app/Contents/MacOS/Google Chrome`
  — this machine's `/Applications/Google Chrome.app` bundle is empty; they are not touched
  by this branch. The shared heavy queue never got load below 80 (load 100–155 all
  session), so the suites were run directly in the cache copy.

## Still open

- The fuzz still does not inject reads or the `rm` that undoes a half-made space, and
  simulates no power loss.
- Triple-failure edge remains (accepted, reported on the console): cut-back + sidecar both
  fail → a restart may replay a whole record reported as failed. Within the run
  `pendingCuts` prevents its resurrection by a later failed-flush reload; across a restart
  the fuzz reconciles those spaces.
- An unreferenced blob whose `unlink` failed is still left on disk (no startup collector).
- `readBlob`'s integrity check hashes each served blob (small cost on every content read;
  not benchmarked here).
