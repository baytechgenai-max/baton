# 2026-12-27 round 41: store fault fuzz, wide and jittered run (branch `r41/baton-fuzz-extend`)

No store bug and no invariant failure was found: every run below passed on this
platform (Node 24.22.0, arm64 Mac, worktree with `node_modules` symlinked from the main
checkout). No source file changed; this branch only records the run.

## What was run

1. Normal schedule, repo copy (`BATON_FUZZ_SEEDS=80`, 40 batches, no jitter):
   seeds 1–80, fsync off and on = **160 runs**, all pass. Injected totals:
   `{"append":758,"truncate":133,"write":346,"sync":200,"syncPath":616,"rename":335,"open":1222,"mkdir":346,"unlink":447,"stat":815,"close":1163,"ambiguous":51,"sidecars":155}`.
   The gate command (default seeds 1–12, 24 runs) also passes on its own.
2. Jittered cache copy (`~/.cache/vibe-r13/r41/baton-fuzz-extend/backend`): the repo
   test was patched in the cache copy only, so the repo test's timing is unchanged.
   Each FaultIO call sleeps before it (or, in a second copy
   `~/.cache/vibe-r13/r41/baton-fuzz-after`, after it) for a seeded delay of `0..FUZZ_JITTER`
   ms (15% of calls skip the delay), drawn from
   `mix(FUZZ_JITTER_SEED, seed, operation, call)`; a call's delay counter lives beside the
   fault-draw counter, so the fault schedule is not disturbed. Deterministic per
   (seed, fsync, jitter seed); different jitter seeds give different interleavings.
   - before-I/O jitter, seeds 1–80, 40 batches, 3 ms, jitter seeds 0–11: 12 × 160 = **1920 runs**, pass.
   - before-I/O jitter, seeds 1–40, 100 batches, 4 ms, jitter seeds 12–13: 2 × 80 = **160 runs**, pass.
   - before-I/O jitter, seeds 81–160, 40 batches, 3 ms, jitter seeds 0–1: 2 × 160 = **320 runs**, pass.
   - before-I/O jitter, the 20 seeds with the highest fault rate
     (124, 94, 53, 115, 54, 159, 67, 142, 20, 132, 126, 63, 145, 133, 27, 81, 136, 107, 76, 98),
     200 batches: 6 ms (jitter seed 20), 15 ms (21), 3 ms (22): 3 × 40 = **120 runs**, pass
     (most injected ~1,200 append, ~2,200 close, ~1,300 stat faults per 40 runs).
   - after-I/O jitter, seeds 1–80, 40 batches, 3 ms, jitter seeds 0–5: 6 × 160 = **960 runs**, pass.
   - after-I/O jitter, the same 20 high-rate seeds, 200 batches: 6 ms (jitter seed 20),
     3 ms (22): 2 × 40 = **80 runs**, pass; 15 ms (21) run in two halves of 10 seeds
     (20 runs each) after one combined run hit the test's own 600 s timeout under
     6-way parallel load: **40 runs**, pass. (Timeout, not an invariant failure.)
   Total jittered: **3600 runs**. Grand total: **3760 runs**, 0 invariant failures.

## Store-hardening and suite

- `node --import tsx --test test/store-hardening.test.ts`: 10/10 pass.
- `node scripts/run-tests.mjs` (full backend): **130/130** pass.
- Gate: `cd backend && node --import tsx --test test/store-faults.test.ts`: 1/1 (24 runs) pass.

## Still open

- Unchanged from round 40: the fault schedule of shared work (group flush, recovery, read
  barrier) still inherits the async context of whichever operation started it, so the
  jittered cache copy explores schedules that a plain repo run does not; the invariants
  held for every schedule seen here.
- `ambiguous` (cut-back, rewrite and sidecar all failing) remains the accepted edge.
