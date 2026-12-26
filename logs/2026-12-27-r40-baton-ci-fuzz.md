# 2026-12-27 round 40: store fault fuzz, overlapping and mid-line log cuts (branch `r40/baton-ci-fuzz`)

CI (macos-15-intel) failed round 39's fuzz test:

```
not ok 118 - store fault-injection fuzz: seeds 1-12, fsync off and on
seed 5 fsync on (rate 0.125): space 83nnae9gbv seq 1 before restart, 2 after
  last steps: … ack art_1ghqo22p7paj @83nnae9gbv → 503 storage_failed … restart 2
```

No "could not cut back the log" warning was printed, so the store believed the failed ack
had been cut back and named by `log.cut.json`.

## Not deterministic across machines

`BATON_FUZZ_SEEDS=5` passed here on arm64, and repeated runs of the same seeds injected
slightly different fault counts. The plan is seeded, and each operation's own I/O draws
from `(seed, operation, call)` through `AsyncLocalStorage`, but work shared between
operations — a group flush (`FlushGroup`), a failed flush's recovery, a read barrier —
runs in the async context of whichever operation started it. Which operation that is
depends on I/O completion order. Adding a small random delay (`0–2 ms`) before each I/O
call in a cache copy of `backend/test/store-faults.test.ts` reproduced the CI failure on
the first try (`space … seq 1 before restart, 2 after`, same last steps and same store
messages).

## Bug 1: overlapping cuts in `log.cut.json` (`withoutCuts`)

The kept failing directory (`spaces/<id>/`) before the failing restart:

- `[0, 812)`: `put` data.json, seq 1 (acknowledged).
- `[812, 1600)`: a `put` plan.md record that landed whole, whose close failed (delayed
  ENOSPC → 507 `disk_full`) and whose cut-back failed too, so it stayed in the log and a
  sidecar cut `[812, 1600)` named it.
- `[1600, 1731)`: the next append behind a `TORN_BREAK` (`#\n`): an ack. Its durable flush
  failed (503 `storage_failed`); `ftruncate` and the rewrite both failed, so recovery added
  a second sidecar cut from the last durable byte `812` to the end of the log `1731`,
  covering the first cut and the ack.

`withoutCuts` sorted the cuts by `from` and skipped any cut starting before the end of the
previous one (`if (c.from < at) continue`). The first cut `[812, 1600)` was applied and
the wider second cut `[812, 1731)` was skipped as overlapping, leaving `[1600, 1731)` —
the `#\n` and the ack — to be replayed on restart (and the startup compaction then folded
the ack into the artifact's `acks`). In memory the reload had read only the durable prefix
`[0, 812)`, so nothing was applied before the restart: seq 1 before, 2 after.

Fix: `withoutCuts` removes the union of every matching cut (sorted by `from`, wider first
for equal starts; a cut ending at or before the current end is already covered; a cut
ending beyond it extends the removed range).

## Bug 2: a cut starting at a `TORN_BREAK` glued a torn line to the next record

Found by the same seed under another jittered schedule, after fix 1: `acknowledged
art_… (notes/run.log v1) is gone`.

The log held a short-written record (whole JSON, no trailing newline) that had been
reported failed and could not be cut off; the next append's `#\n` and record were cut by
the sidecar from that `#\n` (mid-line). A later start replayed with the cut, could not
compact (ENOSPC), saw the raw log ending in a newline (so `tornTail` was false), and the
next publish appended directly after the cut, with no `TORN_BREAK` of its own. On the
following restart, deleting the cut range joined the unterminated line to that publish's
record; replay parsed them as one broken line and dropped both — an acknowledged publish
was silently lost.

Fix: every removed cut range is replaced by `TORN_BREAK` (`#\n`), a line no record parses:
the bytes before the cut (a torn record) stay an unparseable line, and the bytes after it
start on their own line. `activityFromLog` already skips `#` lines.

## Tests

- `backend/test/durability.test.ts`:
  - "fsync on: overlapping log cuts are all skipped on replay, so a failed write behind an
    earlier cut never comes back (round 40)": fsync on, put, a put whose close fails
    (ENOSPC → 507) with the cut-back failing (sidecar cut 1), then an ack behind a
    `TORN_BREAK` whose flush fails (503) with `ftruncate` and the rewrite failing (wider
    cut 2); restart keeps seq 1, drops the ack, compacts and removes the sidecar.
  - "a log cut that starts at a TORN_BREAK does not glue the unterminated line to the next
    record on replay (round 40)": fsync off, short-written record without its newline,
    cut-back failing, then an ack whose close fails and becomes the sidecar cut; a start
    that cannot compact keeps the sidecar; a publish lands directly after the cut; the
    next restart lists both acknowledged publishes and not the failed ack.
  - `Recorder` gained `closeFault` (delayed close error), `appendFault` (short write or
    ENOSPC), `failWrites` (whole-file write failure) and an `open` that wraps handles; its
    `append` now recognises a record behind `TORN_BREAK`.
  - Both tests fail against the old `withoutCuts` (first: "a restart does not apply the
    ack that answered 503"; second: `['a.md']` instead of `['a.md', 'c.md']`).
- `backend/test/store-faults.test.ts`: its determinism comment now says what is seeded and
  what varies with the timing of shared work.

## Numbers (Node 24.22.0, arm64 Mac, worktree with `node_modules` symlinked from the main checkout)

- `node scripts/run-tests.mjs` in `backend/`: **130/130** pass, 0 fail (was 128).
- `npm run typecheck` at the root: exit 0 (`check-scripts: 42 scripts parse`).
- Fuzz, repo copy: seeds 1–12 ×2 = 24 runs pass.
- Fuzz, cache copy with random I/O jitter (`~/.cache/vibe-r13/r40/fuzzlab`): before the
  fixes, seed 5 fsync on reproduced bug 1 twice in two iterations and bug 2 once in the
  first seeds 1–40 pass; after fix 1, seeds 1–12 ×2 = 24 runs × 6 iterations (144 runs)
  green; after fix 2, seeds 1–40 ×2 = 80 runs × 3 iterations (240 runs) and seeds 41–80 ×2
  = 80 runs green.

## Still open

- The fuzz's fault schedule still depends on I/O timing (shared flush / recovery work
  inherits the context of whichever operation started it); seeds reproduce on one machine
  but can draw a different schedule on another. The invariants hold for every schedule
  seen, and the two bugs found here now have deterministic tests.
- `ambiguous` remains the accepted triple-failure edge (cut-back, rewrite and sidecar all
  fail → the space is reconciled from what a restart replays).
