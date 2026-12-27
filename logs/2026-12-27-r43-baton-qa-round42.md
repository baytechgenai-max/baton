# 2026-12-27 round 43: audit of the round-42 docs claims and a handoff-parser probe (branch `r43/baton-qa-round42`)

Base: main `9216c01` (round 42, docs only: `6a4ae05` QA log, `9216c01` docs QA, merged as `9216c01`).
Task: a focused audit of the round-42 docs claims against the code, plus one more adversarial
probe of the areas they describe (the `log.cut.json` sidecar and the handoff parser).

## Round-42 docs claims checked against the code

- **`docs/hosting.md`, Operations → Failed writes** (and the Backups file list). Each clause is
  backed by `backend/src/store.ts`:
  - "A write that could not be saved is cut back off `log.jsonl`": failed append truncates back to
    `start` (`append`, catch at 1741–1781); a failed durable flush `ftruncate`s to
    `commit.group.durableMark` (`recoverSpace`, 1903–1913).
  - "If a failed append left only part of a record and that cut-back fails too, the next record
    starts behind a `#` line": `state.tornTail = true` (1761), next `append` writes
    `TORN_BREAK` (`#\n`, 93–94) before the record (1711); replay drops the unterminated tail
    (`replay`, 1050, 1064) and a restart sets `tornTail` from the last byte (932).
  - "When the cut-back fails after a durable flush (`ftruncate` and the rewrite both fail), or
    after an append whose whole record had landed, the space's `log.cut.json` sidecar names the
    byte ranges … with a sha256 of those bytes, before the caller is told": `recoverSpace`
    third chance `addLogCut` (1915–1931) runs before `recoverSpace` resolves and `commitQueued`
    throws `storageFailed` (1846–1849); `append` writes the cut when
    `written === line.length` (1767–1777) before throwing `diskError`; `addCut` stores
    `{ cuts: [{ from, to, sha256 }] }` via `writeAtomic`, which in durable mode syncs the temp
    file and the directory (1684–1697).
  - "Replay removes the union of every range whose bytes still match (each removed range becomes a
    `#` line …), ignores ranges that are reversed, out of range or no longer match":
    `withoutCuts` (441–460) filters `from >= 0 && from < to && to <= log.length` and a matching
    `sha256`, sorts, removes the union of every overlapping range, and pushes `TORN_BREAK_BUFFER`
    for each range not wholly inside an earlier one; `readLogCuts` (411–422) drops non-integer
    entries and unreadable sidecars.
  - "keeps the sidecar working until the next start's compaction drops the bytes and deletes it":
    `init` adds a space whose cuts applied to `compactable` and `cut` (926–937); compaction runs
    after the durable flush and the sidecar is removed only when `compact` succeeds (960–974); a
    failed compaction keeps it (964–968).
  - "A durable start (`BATON_FSYNC=1`) flushes a sidecar found on disk right after the log":
    `flushExisting` flushes `space.json`, `log.jsonl`, `log.cut.json` if present, then the
    directory (1007–1015).
  - "Only if the sidecar cannot be written either does the hub warn …": the two `console.warn`s
    (1773–1775, 1927–1930).
- **`docs/api.md`, Durability** paragraphs (both the durable-mode paragraph and the sidecar
  paragraph): the same code paths; the sidecar is written "before the error is returned" in both
  the failed-flush path (awaited in `recoverSpace` before `storageFailed`) and the whole-record
  append path (awaited in `append` before `diskError`).
- **`key_decisions/2026-12-11-007-fsync-durability.md`** failed-flush step 3 (line 85) and the
  loop-5 flush order (line 162): match the code above (`ftruncate` → rewrite via `writeAtomic` →
  sidecar; blobs (8 at a time), shard dirs, `blobs/`, per space `space.json`, `log.jsonl`,
  `log.cut.json` when present, space dir, `spaces/`, marker last; `flushExisting` runs before the
  compaction loop).
- **README, handoff paragraph** (line 153): `parseHandoff` and `handoffNote` call `stripBom`;
  `block` reads CRLF vs LF from each block's own opening fence line and strips `\r\n` only from
  a CRLF block; `handoffNote` normalises `\r\n?` to `\n`.
- **README CLI `baton resume`** (line 916) lists `[--version N]`: `resume` reads `versionFlag()`
  (`code/src/cli.ts`, `case 'resume'`), `code/src/args.ts` allows `--version` for pull, resume,
  send and export-handoff, and the built CLI refuses `resume --version 0` with
  `baton: --version must be a positive whole number.` HELP's resume entry leaves the flag in its
  global note ("pull, resume, send and export-handoff take --version N"), which names resume —
  accurate, kept as the round-42 docs run left it.

**No round-42 docs statement needed changing.**

## Probes

### Log-cut sidecar restart probe (no bug)

A fresh probe through a real `Store` (cache copy): three records with multibyte UTF-8 messages
(`café ☕ 日本語`, byte offsets 417 / 894 / 1037), a sidecar naming the 3rd record (the ack) twice
plus a shifted `[from+1, to+1)` cut with its own matching hash, restart: only the named ack was
skipped (list `a.md`, `b.md`; acks 0; `seq` 2), the sidecar was removed after the startup
compaction dropped its bytes (the failed ack is gone from `log.jsonl`), a new publish took
`seq` 3 and a third start replayed all three artifacts. The existing suites already cover
compaction removing the sidecar and a stale range being ignored (`durability.test.ts` 681),
overlapping / nested / duplicate / reversed / out-of-range cuts (786), corrupt sidecars (864),
the durable-start flush order and a sidecar flush failure (731), overlapping cuts found by the
fault fuzz (515), a cut starting at a `TORN_BREAK` (594), and the "nothing works" warning (449).

### Handoff parser probe (one real bug found and fixed)

- **Lone `\r` patch line and a `diff --git` line inside a hunk**: end to end with real git —
  uncommitted files containing a line `a\rb`, a bare `\r` line, a line `diff --git a/x b/x`
  inside a hunk and mixed CRLF/LF lines; rendered handoff saved as LF, CRLF and BOM + CRLF; each
  parsed to the exact patches and resumed into a fresh clone with `matches: true` and every
  file byte-identical. No bug.
- **Marker lines in the note or a commit message (bug)**: `block()` took the first line-start
  occurrence of `<!-- baton:work -->` / `<!-- baton:commits -->` anywhere in the document and
  returned `''` if the line after it was not an opening fence. So:
  - a note with a bare line `<!-- baton:work -->` made `parseHandoff` return `workPatch: ''`
    (the uncommitted changes were silently dropped from the resume);
  - a note with `<!-- baton:work -->` followed by an example ```` ```diff ```` block made it
    return the example's patch as the real work patch (the same for `<!-- baton:commits -->`);
  - the same markers inside an unpushed commit message — `git format-patch` carries message
    lines at column 0 — shadowed the real work block.
- **Fix** (`code/src/handoff.ts`): `block()` collects every line-start marker followed by a
  fenced block (a marker line with no fence after it is skipped) and picks the block where
  `renderHandoff` places it: the work block last (only whitespace after its closing fence), the
  commits block ending at the end of the file or right before `## Uncommitted changes`; when
  nothing is placed that way (hand-edited file) the last candidate wins, and `parseHandoff`
  searches for the work block only from the end of the commits block. Test added in
  `code/test/handoff.test.ts` ("a marker line in the note or a commit message does not shadow
  the real patch blocks (round 43)"): failed first (`+fake` patch instead of the real one), now
  passes for LF, BOM + CRLF, a bare marker in the note and a marker in a commit message.

## Gates (cache copy `~/.cache/vibe-r13/r43-baton-qa`, Node 24.22.0, `nice -n 19`)

- `npm run build`: exit 0.
- `npm run typecheck`: exit 0 (`check-scripts: 42 scripts parse`).
- `npm test -w backend`: **133 pass, 0 fail**.
- `npm test -w frontend`: **92 pass, 0 fail**.
- `npm test -w code`: **902 pass, 0 fail** (425 s, load average 16–38). Two earlier runs of the
  same suite at load average 35–90 were not clean: one hit the 300 s timeout in `connect.test.ts`
  "the CLI: --write for every client…" (that file alone passed 229/229 in 18 s at load 19), one
  hit the same timeout plus `app-check.test.ts`'s temporary-folder cleanup check
  (`existsSync(dir)` still true right after `client.close()`; the file alone passed in 0.5 s), and
  one failed `builtIsCurrent(backend)` after a cache rsync touched `backend/src` without
  rebuilding `backend/dist` (fixed by a full `npm run build`). None touches the changed code.
- `node infra/check-pack.mjs`: exit 0 — `baton-protocol` 4 files 4.7 KB, `baton-hub` 20 files
  67.2 KB, `baton-agent` 155 files 710.9 KB packed.
- `node infra/check-version.mjs`: exit 0 — `check-version: ok (0.1.0)`.

## Files

- `code/src/handoff.ts`: `block()` candidate selection (placed block, marker with no fence
  skipped); `parseHandoff` passes the commits block end to the work search.
- `code/test/handoff.test.ts`: one new test (the failing-first regression for marker lines).
- `CHANGELOG.md`: one bullet under `baton-agent`.
- `STATUS.md`: round-43 entry, `Last updated`, Verified counts (code 902, `baton-agent` 710.9 KB),
  Latest loop row.
- `logs/2026-12-27-r43-baton-qa-round42.md`: this log.
