# 007 — `fsync` on write: opt-in durability, measured

- **Status:** Accepted (2026-12-11, owner). The opt-in flag is implemented and in the gate (default **off**), with group commit since loop 4, and since loop 5 durable reads and a startup flush.
- **Decision:** `fsync` stays off by default for 0.1, as a documented opt-in (`BATON_FSYNC=1`, `HubOptions.fsync`). After a failed log flush, the hub pauses writes to that space until a restart, as built; it does not exit. Any default-on (for example for the Docker or Fly image) waits for Linux numbers.
- **Record:** ADR 007
- **Stream:** engine, loop 3, loop 4 for group commit (log: [`../logs/2026-12-11-loop3.md`](../logs/2026-12-11-loop3.md), sections 4 and "Loop 4"), and loop 5 for durable reads and the startup flush ([`../logs/2026-12-11-loop5.md`](../logs/2026-12-11-loop5.md))
- **Builds on:** engine loop 2 (crash-safe append, full-disk handling: [`../logs/2026-12-11-engine-stream.md`](../logs/2026-12-11-engine-stream.md)); the owner question "`fsync` on append: pay some publish throughput for power-loss durability?" in `STATUS.md`

## Context

The hub stores a content-addressed blob per version and one JSONL log per space. Since loop 2, an acknowledged write survives a process crash, a kill and a full disk: partial records are cut back off or isolated, temporaries are swept, and shutdown drains writes. Nothing calls `fsync`, though. After a `201`, the record and the blob can still be sitting in the OS page cache, so a power cut or a kernel crash in the next few seconds can lose a publish the agent was told had succeeded. Losing the log record and the blob together is the benign case. The bad case is a record that reaches the disk while its blob does not: the version is then listed, but its content is gone.

The owner asked for numbers before deciding. This record gives them, from a working prototype.

## What was built (opt-in, default off)

- `StoreOptions.fsync` (the `Store` constructor's fourth argument), `HubOptions.fsync`, and the `BATON_FSYNC=1` environment variable for `baton-hub`, which prints `fsync: on` at start. It is documented in `docs/hosting.md`.
- With the flag on, each write is flushed before it is acknowledged, in an order a power cut cannot invert:
  1. blob bytes (the temporary file) are flushed before the rename;
  2. the rename (the shard directory) is flushed before the log record that points at it;
  3. the log record is flushed before the publish, ack, delete or share returns;
  4. a new directory entry is flushed once: a new shard (`blobs/`), a new space (`spaces/`), and the log file's own entry in its space directory, once per space per process.
  `space.json` and compaction rewrites go through the same atomic-write path.
- A failed flush is handled like a failed write: the record is cut back off, nothing is applied in memory, and the caller gets the error. The log stays byte-for-byte as it was. (Loop 3. With group commit one flush covers many records, so loop 4 changed this: see "Loop 4: group commit".)
- The flushes go through two new optional `DiskIO` members, `sync` and `syncPath`, so tests can observe and fail them. `NODE_IO` implements both; on Windows a directory flush is skipped, because Windows cannot open a directory for flushing.
- With the flag off, nothing changes except three `if (this.fsync)` checks. `durability.test.ts` asserts that zero flush calls happen.

Tests (`backend/test/durability.test.ts`, 3, in the gate):

- off means no flushes;
- the exact order of writes and flushes for a space create, a first publish, an ack, a duplicate-bytes publish, and a share after a restart;
- a failed log flush leaves the log unchanged, applies nothing in memory, and the next write replays correctly.

Each test was mutation-checked by removing the log flush, flushing the temporary after the rename, and dropping the undo on flush failure. Each mutation turned at least one test red.

## Measurements

The machine was the development laptop: Apple M5 Max, macOS 26.5.1, APFS on the internal SSD, Node 20.19.4. Load average was 6–8 throughout. On macOS, libuv implements both `fsync` and `fdatasync` as `F_FULLFSYNC`, which also flushes the drive's write cache. That is the only honest flush on that platform, and the most expensive one.

**1. Over HTTP**: `node infra/bench.mjs 2000 [--fsync]`, 2,000 publishes, 16 concurrent, one space. The runs alternated as ABBA (off, on, on, off, off, on, on, off), so drift hits both arms equally:

| Run | off (publishes/s) | on (publishes/s) |
| --- | --- | --- |
| 1 | 2,669 | 94 |
| 2 | 2,842 | 97 |
| 3 | 2,836 | 103 |
| 4 | 2,876 | 97 |
| **median** | **~2,839** | **~97** |

With `fsync` on, publish throughput is about **29× lower** (about 10 ms per publish instead of 0.35 ms). Reads, search, the inbox and restart did not change, since they do no flushing.

**2. Where the cost goes**: the `Store` called directly, without HTTP, 600 puts, 16 concurrent. Three rounds alternated in order and reverse: `node infra/bench-fsync.mjs 600`.

| Variant | Round 1 | Round 2 | Round 3 | Median |
| --- | --- | --- | --- | --- |
| off | 8,817 | 10,742 | 11,587 | 10,742 |
| full (`fsync: true`) | 102 | 97 | 102 | **102** |
| log flush only | 244 | 243 | 247 | 244 |
| blob/dir flushes only | 139 | 146 | 138 | 139 |

A single `append` + `datasync` on one file took p50 3.9 ms and p95 4.1 ms, measured before and after the runs.

Reading the numbers:

- **Log flush only** gives 244/s ≈ 1 / 3.9 ms. Records in one space are appended one at a time, so one flush per record sets the ceiling.
- **Blob flushes** do not overlap across concurrent publishes either. 139/s matches two flushes per publish (file and directory) at about 3.6 ms each.
- On this platform, `F_FULLFSYNC` acts like a device-wide barrier. Throughput is therefore roughly 1 / (flushes per publish × 3.9 ms), whatever the concurrency.

**Not measured:** Linux, the deployment target (Docker, Fly). There, `fdatasync` on ext4/xfs does not normally force a drive-cache flush the way `F_FULLFSYNC` does, and NVMe drives with power-loss protection complete it in well under a millisecond. The cost on Linux is therefore likely several times smaller than the 29× seen here, but that is an expectation, not a measurement. The local Docker daemon points at a remote host whose disk is 99% full, so it was neither usable nor representative. That run is the first thing to do before any default changes.

## Loop 4: group commit (implemented, still opt-in)

Recommendation 3 below, built. Nothing changes with the flag off.

**How it works.**

- **The log.** A record is appended under the space's queue but not flushed there. It takes a ticket from a per-space `FlushGroup` (`backend/src/flush-group.ts`), and the queue moves on to the next writer. Outside the queue, the writer waits until a flush that *started after* its ticket has finished. An idle group flushes at once, so a lone writer pays exactly one flush and no delay. Writers that land while a flush runs share the next one, so 16 concurrent writers cost two flushes, not 16.
- **What waits for that flush.** The reply, the live event, and the removal of a blob a delete or a retention prune released. Events are queued with their ticket and emitted in sequence order once a flush covers them, so subscribers never see a record that is not on stable storage.
- **Records are applied in memory when appended.** The next writer's checks need them: version numbers, idempotent re-publish, ack limits. A reader can therefore see a record a few milliseconds before it is durable. That is the same as with the flag off, but it is a dirty read: if the flush then fails, the record disappears again (below). An idempotent re-publish that returns such a record waits for its flush before answering.
- **Directories.** Shard directories, `blobs/` and `spaces/` each get a `FlushGroup`, so concurrent renames into one directory share a flush. The per-blob data flush cannot be shared: each file needs its own.
- **Same bytes, published twice (the gap in the Risks section, now closed).** A blob being written in durable mode is registered until both its data and its name are flushed. A second publish of the same bytes waits on that registration instead of trusting `existsSync`. If the first publish failed, the second flushes the existing file and its directory itself.
- **A failed log flush.** This is a change from loop 3, where a failed flush cut back one record and the space kept taking writes. With one flush shared by many records, the group fails *sticky*:
  1. every writer the flush covered, and every writer queued behind it, gets 503 `storage_failed`;
  2. pending events are dropped (since the 2026-12-13 review: at the moment the reloaded state replaces the old one, so `seq` and a new stream's `hello` stay at the flushed record during the cut-back's I/O too);
  3. the log is cut back to its last flushed byte (since 2026-12-12 round 3: if `ftruncate` fails, the file is rewritten as its flushed prefix; since the 2026-12-13 review: if that fails too, a small sidecar, `log.cut.json`, records the byte range of the failed writes and a hash of those bytes. It is written atomically, and flushed, before any writer hears 503. Replay skips a recorded range only while the log still holds exactly those bytes — the union of every matching range since round 40, each replaced by a `#` line so a torn record never joins the next one, ignoring reversed, out-of-range or stale ranges — the next start's compaction drops them, and the sidecar is then removed. Since round 41 a durable start flushes a sidecar left on disk right after the log. Only if the sidecar cannot be written either does the hub say that a restart may replay writes reported as failed);
  4. the space is reloaded from the file's flushed prefix (minus any earlier recorded cuts), so memory again matches what the writers were told, even when the cut-back failed;
  5. the space refuses writes until the hub restarts, while reads keep working.

  After a failed `fsync` the state of the page cache is unknown ("fsyncgate"), so retrying the flush could report success for bytes that were dropped. A restart replays what the disk really holds.
- `NODE_IO.syncPath` now opens files read-write on Windows. `FlushFileBuffers` needs write access, so the loop-3 version would have failed there on the first flush. This was found by review; there is still no Windows run.

**Tests.**

- `backend/test/durability.test.ts` has 3 tests rewritten or added → 6, and `backend/test/flush-group.test.ts` has 5. Flushes are held open with gates, and nothing is timed:
  1. 16 concurrent publishes cost exactly 2 log flushes, and the events come out in sequence order after them; a lone ack costs 1.
  2. Over HTTP, no 201 and no event are sent while the record's flush is held, even after a second publish has appended behind it. A delete keeps the blob until its record is flushed.
  3. A publish of bytes whose directory flush is held appends only after that flush, and the bytes are written once.
  4. A failed shared flush answers 503 `storage_failed` to all four waiters. The log is byte-identical to before, memory matches it, no event is sent, and no orphan blob is left. Further writes get 503, reads still work, and a restart takes writes again.
- **Mutation check.** Each mutant was applied to a copy, the suite was run, and the file was restored and confirmed byte-identical. Every mutant turned at least one test red:
  - replying before the flush;
  - ignoring the same-bytes registration;
  - emitting events at append time;
  - dropping blobs before the flush;
  - skipping the recovery;
  - flushing once per record (the loop-3 behaviour).

**Measurements.** Same laptop as above (Apple M5 Max, macOS 26.5.1, APFS, Node 20.19.4), load average 4.7–7.0.

`node --import tsx infra/bench-fsync.mjs 600 --old <loop-3 store.ts>` calls the `Store` directly: 600 puts, 16 concurrent, three rounds alternating in forward and reverse order. `old-full` is the loop-3 store, loaded in the same process. Flush counts are real flushes per publish (a variant's no-op stand-ins are not counted):

| Variant | Run A (5 variants) | Run B (old/new only) | Flushes per publish |
| --- | --- | --- | --- |
| off | 7,212 / 9,961 / 11,188 (median 9,961) | — | 0 |
| **full, group commit** | 110 / 119 / 121 (**119**) | 118 / 120 / 119 (**119**) | log 0.73 + files 2.35 |
| full, loop 3 (`old-full`) | 98 / 99 / 96 (**98**) | 101 / 98 / 102 (**101**) | log 1.00 + files 2.39 |
| log flush only | 760 / 841 / 836 (**836**; loop 3: 244) | — | log 0.28 |
| blob/dir flushes only | 145 / 145 / 145 (**145**; loop 3: 139) | — | files 2.35 |

The raw `append` + `datasync` latency was p50 3.7–4.0 ms and p95 4.1–4.3 ms throughout.

Over HTTP: `node infra/bench.mjs 2000 [--fsync]`, 16 concurrent, ABBA ×2 (off, on, on, off, off, on, on, off):

| | Run 1 | Run 2 | Run 3 | Run 4 | Median |
| --- | --- | --- | --- | --- | --- |
| off | 2,692 | 3,227 | 3,112 | 2,498 | ~2,900 / s |
| on | 117 | 119 | 118 | 123 | **~118 / s** (loop 3: ~97) |

An idempotent re-publish costs p50 0.18 ms in both arms.

Reading the numbers:

- **Group commit removes the log ceiling.** The log-only variant went from 244 to 836 per second (~3.4×), at 0.28 log flushes per publish instead of 1.
- **With everything flushed, the gain is ~20%** (98–101 → 119 per second; 97 → 118 over HTTP). On macOS, the per-blob flushes now set the ceiling: about 2.35 per publish, each a device-wide `F_FULLFSYNC` of ~3.9 ms, so roughly 1 / (2.35 × 3.9 ms) ≈ 110–145 per second. Group commit cannot share a flush of a different file, which is what 007 predicted. About 0.3–0.4 of the 2.35 is the first-use flush of `blobs/` for each of the 256 new shards, so a long-running hub pays somewhat less.
- **In full mode the log flush is shared less** (0.73 per publish) than in log-only mode, because the blob flushes space the writers out before they reach the log.
- **The soak passes in both modes.** `node infra/soak.mjs 30 [--fsync]`: 6 workers, 3 event streams and 3 restarts, with 40 of 40 live names identical byte for byte in each. The off run did 52,884 publishes, the on run 6,576.

**Still not measured: Linux.** There, `fdatasync` on different files can proceed in parallel and costs far less than `F_FULLFSYNC`. The serialized log flush, which group commit removes, is then likely the main cost, so the gain should be larger. That is still an expectation, not a measurement.

**Residual gaps.**

- Dirty reads in the flush window, described above. *Closed in loop 5* (below).
- Switching an existing data directory from off to on does not flush what the earlier, non-durable run wrote and the OS has not written back yet. That is seconds of exposure at the switch. *Closed in loop 5* (below).
- The bench's `old-full` arm loads TypeScript through `tsx`, while the other arms load the compiled `dist/`. Run B alternates the two in one process, so their gap is not a loader effect.

## Loop 5: durable reads, and a startup flush

Both residual gaps of loop 4, closed. Nothing changes with the flag off.

**Reads wait for durability.** A record is still applied in memory when it is appended, because the next writer's checks need it. Reads no longer see it before its flush.

- Every read route of the hub runs through `Store.view(spaceId, read)`: list, inbox (both before and after a long-poll), resolve, history, get, raw, the space overview, and the public share routes.
- `view` checks whether any record of the space is still waiting for its flush. If one is, the reader joins a **barrier**: a job in the space's write queue that waits until a flush covers everything appended so far. While the barrier holds the queue, nothing new is appended, so when it ends the check passes and `read` runs synchronously after it, against flushed state only. Concurrent readers share one barrier.
- Without the queue, a reader could be starved, since writers keep appending during every flush. A mutation test confirms the queue is needed: without it, a writer that arrived after the reader appended during the held flush.
- After a failed flush, a read waits for the space to be reloaded from the disk (the loop-4 recovery), so it never sees a record the failure took back.
- `Store.seq()` now reports the last sequence number on stable storage: one below the oldest event still waiting for its flush. Every record announces an event, and events already waited for their flush, so this needs no new state. The `seq` of a listing and of a stream's `hello` therefore never points past what a restart would replay, and the event stream needs no barrier.
- `full()` in the HTTP layer copies the acknowledgement list, so an ack applied while a response is being built cannot make `acks` disagree with `ack_count`. This applies with the flag off too.

**Cost.** Only reads that overlap a flush pay: at most one flush of waiting (about 4 ms on macOS). Writers queued behind a barrier start their own flush instead of joining the running one. With fsync off, `view` is one extra `await`: list p50 0.54 ms in `bench.mjs 10000` (loop 4: 0.57 ms). Durable publish over HTTP: 117/s (loop 4: ~118/s). The soak with fsync on passed with 3,823 reads among 6,050 publishes and three restarts.

**A durable start flushes what came before.** A run with fsync off can leave records, blobs and directory entries in the page cache. Loop 4 would then acknowledge durable writes on top of them, and its first log flush would make old records durable before their blobs were.

- At `init`, before compaction, a durable store flushes everything once, in write order: every referenced blob (8 at a time), the shard directories, `blobs/`, then each space's `space.json`, `log.jsonl`, `log.cut.json` when present (since round 41) and directory, then `spaces/`. It then writes `durable.json` atomically: `{"fsync": true, "flushed_at": ...}`.
- When `durable.json` exists, every run since that flush was durable, so the next durable start skips the flush.
- A start with fsync off removes the marker, so switching on again flushes again. After a power cut the marker might reappear, but then everything that survived is on the disk anyway.
- A flush that fails at startup refuses the start, with a message naming `BATON_FSYNC`. A marker that cannot be written only logs a warning, since the next durable start flushes again.
- The same reasoning applies at runtime. A durable publish that reuses a blob file no live record references (left by a crash between a rename and its flush) now flushes that file and its directory once, before its record is appended. Before, it trusted `existsSync`.

**Caveats.**

- A data directory written by a pre-loop-5 hub has no marker, so the first durable start flushes it.
- A pre-loop-5 hub started without fsync does not remove a marker. It only matters if such a run comes between two durable runs of the new code.
- With many blobs on macOS the one-time flush takes a while: about 2–4 ms per file with `F_FULLFSYNC`, so 10,000 blobs take tens of seconds. The hub prints how long it took.
- A revoked share link 404s from the moment the revoke is applied, a few milliseconds before the revoke is flushed. If that flush fails, the link works again after the reload.
- A writer's own reply is serialized after its flush, and can include another writer's change to the same artifact that is still being flushed (for example a concurrent ack). Making write replies wait too would hold the queue once per write and undo group commit.

**Tests.** `backend/test/durability.test.ts` 6 → 9; backend 97 → **100**.

1. A read waits for the flush that covers what it would see (`view` and `GET /v1/artifacts`). A writer that arrives meanwhile appends only after it. `seq` stops at the flushed record. After a failed flush, a read and `GET /v1/resolve` never see the record the failure took back.
2. The first durable start after a run without fsync flushes blobs before their shards, before `blobs/`, before each space's files, before `spaces/`, and writes the marker last. A second durable start flushes nothing. A run without fsync removes the marker, so the next durable start flushes again. A failed flush refuses the start.
3. A durable publish reusing an unreferenced blob flushes it first, once. A referenced blob is trusted.

**Mutation check.** Each mutant was applied to a copy of `store.ts` and the file restored afterwards (`cmp`). All 7 were killed:

- `view` without the barrier;
- a barrier that does not hold the queue (killed only once the test's late writer reused a referenced blob, so that it reached the queue without blob I/O);
- `seq` not durable;
- no startup flush;
- marker never removed;
- orphan blob trusted;
- logs flushed before blobs.

## Linux: first numbers (2026-12-20, round 6)

Run on the same laptop, in Linux: a `node:24-bookworm-slim` container on colima's VM (Apple Virtualization framework, 4 vCPUs, kernel 6.8.0-50, Node 24.24.0), the data directory on a Docker volume that is the VM's own ext4 root (`/dev/root ... ext4 rw,relatime,discard,commit=30`), the repository's build mounted read-only. The VM's disk is a file on the Mac's SSD, so whether a guest `fdatasync` reaches the drive depends on the hypervisor's cache mode: this is Linux's flush path (ext4 `fdatasync`, not `F_FULLFSYNC`), not a server's disk. The host's load average was 100–147 throughout (other sessions), so absolute rates are low and noisy; compare the arms within a run.

Store, no HTTP (`node infra/bench-fsync.mjs 600`, 16 concurrent, rounds alternated):

| Variant | Run 1 rounds | Run 1 median | Run 2 rounds (6, alternated with off) | Run 2 median | Flushes per publish |
| --- | --- | --- | --- | --- | --- |
| off | 1,031 / 1,667 / 1,646 | 1,646 | 633 / 428 / 742 / 383 / 1,184 / 868 | 428 (mean 706) | 0 |
| full (`fsync: true`) | 557 / 692 / 683 | **683** | 191 / 368 / 265 / 189 / 380 / 298 | **191** (mean 282) | log 0.67 + files 2.33 |
| log flush only | 880 / 619 / 1,092 | 880 | — | — | log 0.42 |
| blob/dir flushes only | 359 / 355 / 394 | 359 | — | — | files 2.33 |

Raw `append` + `datasync` on one file: p50 1.0–2.5 ms, p95 2.9–11 ms (macOS `F_FULLFSYNC`: p50 3.7–4.0 ms, p95 4.1–4.3 ms).

Over HTTP (`node infra/bench.mjs 2000 [--fsync]`, ABBA ×2): off 650, 121, 229, 250 per second; on 250, 189, 180, 95. The off arm, which is CPU-bound, swung 5× between runs with the host's load, so this run gives no usable ratio over HTTP; it is recorded, not used.

Reading the numbers:

- **On Linux the durable store costs about 2.2–2.4× (store level), not 100×.** On macOS the same store-level comparison was ~10,700 vs ~100–120 per second, because each of the ~3 flushes per publish is a device-wide `F_FULLFSYNC` of ~3.9 ms. Here a flush is ~1–2.5 ms and flushes of different files overlap: 2.33 blob flushes per publish still allow 359/s, about 2.5× what the same flushes allow on macOS (139–145/s).
- **The blob flushes are still the larger cost** (files-only 359/s against log-only 880/s), as on macOS: group commit already shares the log flush (0.42–0.67 per publish); the next gain would be batching the blob and directory flushes.
- **What this does not show:** a quiet machine, a real server disk (cloud block storage or NVMe with power-loss protection), or the HTTP ratio. These numbers support an opt-in that costs about half the throughput on Linux; they are not yet enough to make durable mode the default in the Docker image (owner question 2). A run on a quiet Linux host or a small cloud VM, over HTTP, is still the step before that decision.

## Recommendation

1. **Keep the default off for 0.1.** Baton is a handoff space, and almost every artifact also exists on the publisher's machine (a file, an agent's output). Losing the last few seconds of publishes in a power cut costs a re-publish. A 29× slower publish would be visible every day on laptops, where most self-hosters run the hub.
2. **Ship the flag as implemented** (`BATON_FSYNC=1`, `HubOptions.fsync`) for operators who want power-loss durability, documented with its cost. Even at ~100 publishes/s on the slowest platform, it is far above the default write rate limit (300 per space per minute = 5/s).
3. **Before considering a default-on durable mode, do group commit** (done in loop 4, see above; this item is kept as written): concurrent writers to one space share one log flush. Records are appended under the queue, and the flush happens after the queue is released, with every writer whose bytes landed before it started waiting on the same flush. Blob flushes can similarly be batched behind one directory flush. Measured locally, the log flush alone caps one space at ~244/s; group commit removes that cap for concurrent agents. The blob flushes remain, and only batching them changes the macOS figure much. Group commit changes the failure semantics: a failed shared flush must fail every waiter and stop the space accepting writes (after a failed `fsync`, the page cache state is unknown; see PostgreSQL's 2018 "fsyncgate"). Today's undo-on-failure is only correct because there is one record per flush.
4. Re-run section 1 on a Linux host (`node infra/bench.mjs 2000 --fsync`, ABBA) and add the numbers here before the owner decides on any default. (2026-12-20: first Linux numbers above, store level, in a VM on a loaded laptop; the quiet-host HTTP run is still to do.)

## Consequences

- Easier: operators can opt into power-loss durability today without a code change. Every durable write has a tested flush order.
- Harder: `DiskIO` gained two optional members. Custom implementations keep working, because the store falls back to `NODE_IO` for both.
- Unchanged: the default behaviour and its throughput. The off-path cost is three boolean checks; the off arm above (median ~2,839/s) is inside the range logged before this change (2,661–3,400/s).

## Risks and mitigations

- **A publish of bytes another publish is still flushing.** *Fixed in loop 4* (a per-digest registration; tested). Original text: in durable mode, a publish whose blob already exists skips the blob write, so it does not wait for the first publisher's directory flush. A power cut in that window (milliseconds) could keep the record but lose the blob's name. Mitigation if this goes default-on: keep a per-digest "durable" promise and wait on it. This is noted in the code path and not implemented, since the flag is opt-in.
- **Flush errors.** Since loop 4, a failed log flush answers 503 `storage_failed` and stops writes to that space until a restart (see recommendation 3). A failed blob or directory flush still answers 500 (or 507 `disk_full`), and fails only that publish.
- **Delayed write errors on `close()`** (NFS) are still ignored. With `fsync` on, they surface at flush time instead, which is an improvement.

## Open questions for the owner

1. Keep `fsync` off by default for 0.1, with the flag documented? (recommendation: yes; group commit is now in place)
2. Should durable mode become the default for the Docker image or Fly deployment only, once Linux numbers exist? (recommendation: decide after the Linux A/B; build group commit first if yes)
3. Is ~120 durable publishes/s per hub on macOS acceptable for an opt-in mode? (recommendation: yes; it is 24× the default rate limit)
4. With durable mode on, a failed log flush pauses writes to that space until a restart. Is that the right trade, or should the hub exit so a supervisor restarts it? (recommendation: pause the space; one bad flush should not take down reads for every space)

**Answered 2026-12-11 (owner):** the recommendations. 1. Off by default, flag documented. 2. Decide after the Linux A/B. 3. Yes. 4. Pause the space.

## Links

- Code: `backend/src/store.ts` (`StoreOptions`, `DiskIO.sync`/`syncPath`, `append`, `commitWrite`, `recoverSpace`, `writeAtomic`, `writeBlob`; loop 5: `view`, `seq`, `flushExisting`, `DURABLE_MARKER`), `backend/src/app.ts` (read routes through `view`), `backend/src/flush-group.ts`, `backend/src/server.ts` (`HubOptions.fsync`), `backend/src/cli.ts` (`BATON_FSYNC`), `infra/bench.mjs --fsync`, `infra/bench-fsync.mjs`.
- Tests: `backend/test/durability.test.ts`, `backend/test/flush-group.test.ts`; soak: `node infra/soak.mjs 30 --fsync`.
- Raw output: `logs/2026-12-11-loop3.md`, the fsync section and "Loop 4".
