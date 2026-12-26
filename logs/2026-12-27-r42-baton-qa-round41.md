# 2026-12-27 round 42: adversarial QA of the round-41 changes (branch `r42/baton-qa-round41`)

Hostile-user re-check of the round-41 changes on `main` (`git log --oneline f84ff7d..main`:
`49b3d1d` — repeated CLI value options refused, foreign short aliases named, handoff BOM /
mixed line endings, log-cut sidecar flushed on a durable start; `2d8e9c3` — fuzz log only;
merge `3c71f41` of `r41/baton-fuzz-extend`).

**No bug was found. No source, test or doc claim needed changing**; this branch adds only
this log and a STATUS.md entry.

## What was checked

### 1. CLI: repeated value options (`code/src/args.ts`: `CLI_OPTIONS`, `repeatedOptionError`, `SHORT_NAMES`, `OPTION_LABELS`; `code/src/cli.ts`)

- `CLI_OPTIONS` (51 options) compared field by field with the `parseArgs` table it replaced
  (`git show f84ff7d:code/src/cli.ts`): identical names, types, short aliases and the single
  `multiple: true` (`tag`); no option dropped, added or altered. Every short-alias option but
  `help` (which never reaches the check: `--help` prints help first) has a label.
- Direct probes of `repeatedOptionError`: space and `=` forms (`--limit 1 --limit 2`,
  `--limit=abc --limit=2`), mixed (`--limit 5 --limit=6`, `--limit= 1 --limit 2`), short and
  long aliases (`-o a --out b`, `-oa -o b`, `-o=a -o=b`, `-n`/`--name`, `-m`/`--message`),
  short clusters (`-yn a -n b`), `--from-session` with the `withSessionDefault` value inserted
  (`--from-session --from-session codex`, `--from-session= --from-session=codex`), repeated
  switches allowed (`--json --json`, `-y --yes`, `-f -ff --force`, `-yf -f`), repeated `--tag`
  and `-tb` allowed, everything after `--` ignored (`ack art_1 -- --limit 1 --limit 2`,
  `bundles --tag a -- --tag b`), a dash-looking value consumed as a value (`--message=--limit
  --limit 2`), and the `-o` value not taken for a flag (`-oo`, `-o=y`).
- Differential fuzz against Node 24.22.0 `parseArgs` as the reference: argv generated from
  long names, `--name=value`, short aliases, attached values, clusters, switches, `--`, `-`,
  positionals and values; kept only argv the real table accepts; the reference counted string
  options by re-parsing with every string option `multiple: true`. 22,628 random argv (88
  duplicate cases) and a duplicate-heavy second run of 13,689 argv (506 duplicate cases): no
  missed duplicate, no false positive, every refusal named a duplicated option.
- Real CLI (`node code/dist/cli.js` in the cache copy): `activity --limit=5 --limit 6`,
  `activity --limit 5 --limit=6`, `activity --limit abc --limit 5`, `archive export -o a --out b`,
  `archive export -oa -o b`, `pin -n a --name b notes`, `handoff -m a --message b`,
  `handoff -yn a -n b`, `handoff --from-session= --from-session=codex`, `activity --limit -1
  --limit 2`, `activity --days -1 --days 2`, `activity --limit= 1 --limit 2` all exit 1, empty
  stdout, one `baton: ...` line. `bundles --tag a --tag b --repo <missing>` runs (tag list
  accepted); `activity --json --json --limit 1` runs (reaches the hub); `activity -- --limit 1
  --limit 2` is refused as extra positionals, not as a repetition.
- Foreign-option labels for every short alias on `pin` (`-n`, `-m`, `-t`, `-o`, `-f`, `-y`,
  `--force`) and `archive import -o x`, `bundles -y`: each names both spellings
  (`-n, --name`, `-m, --message`, `-t, --tag`, `-o, --out`, `-f, --force`, `-y, --yes`).
- Unknown and malformed forms: `--bogus`, `-x`, `-xy`, `--=x`, `---limit 1`, `--json=true`,
  `--limit`, `--limit=`, `--tag`, `--version`, `--toString`, `--constructor`, `--__proto__`,
  `--hasOwnProperty`, `--valueOf` (prototype names: `parseArgs` refuses them as unknown; the
  scan never reaches them). `activity --help --limit 1 --limit 2` prints help (exit 0);
  `-V` prints the version; `--limit= 1 --limit 2` refuses the repetition.
- Ordering: `commandFlagError` runs before `repeatedOptionError` (`pin -n a --name b notes`
  reports the foreign option; `activity --days=-1 --days=-1` reports the foreign option), as
  the round-41 log states.

### 2. Handoff BOM and mixed CRLF/LF patches (`code/src/handoff.ts`: `block`, `handoffNote`, `parseHandoff`)

- Differential probe against handoffs rendered by `renderHandoff` from real git repositories
  (a CRLF file, an LF file, a file with no final newline, a file with a fenced code block in
  it, a lone-CR file, a file mixing CRLF/LF/CR on one file, and a binary file), across:
  LF as written; all CRLF; BOM + LF; BOM + all CRLF; no trailing newline (LF and CRLF, leaving
  the closing fence as the last line, CRLF ending with a lone `\r`); commits-only handoff (no
  work patch) in LF / CRLF / BOM / no-final-CRLF; work-only handoff (no commits patch) in
  LF / CRLF / no-final / CRLF-no-final; only the work block CRLF; only the commits block
  CRLF. Every variant parsed to the sender's exact `state`, `commitsPatch` and `workPatch`,
  `handoffNote` gave the note, and `resumeHandoff` into a fresh clone matched the sender tree
  (`matches: true`) with `mixed.txt`, `cr-only.txt`, `mixed2.txt`, `win2.txt` (CRLF), `bin.dat`
  and the no-final-newline file byte-identical.
- `baton lint` (`lintHandoff`) on a handoff with a session brief, an LF work patch and a CRLF
  file line: LF, CRLF, BOM, BOM+CRLF and no-final-CRLF give identical findings.
- Fence/marker endings: marker LF + fence CRLF (CRLF block decodes), marker CRLF + fence LF
  (LF block kept byte for byte) both round-trip. A CRLF-saved block whose opening fence is
  CRLF but whose body is an original LF body with content `\r` loses that content `\r`, as
  the round-41 log documents ("the block's first line decides"); not a regression (such a
  file is not a product of a whole-block CRLF save).

### 3. Store log cuts (`backend/src/store.ts`: `withoutCuts`, `readLogCuts`, `flushExisting`)

- Restart probes through a real `Store` (cache copy):
  - cut at end-of-file over a torn record (log truncated mid-JSON, no newline) and over a
    complete record including its newline: the failed record stays gone, earlier records and
    their acks are kept, `seq` is right, `activity()` shows no event for the cut record, the
    sidecar is removed on compact, and a new publish after the cut gets the next seq and
    survives a further restart;
  - several cuts in one sidecar: duplicate, nested inside another, a wider range over
    `put b` + `ack b`, and a cut starting mid-line in `put c` running to EOF: replay keeps
    only `a.md` with 0 acks, `seq` 1; with compaction forced to fail (`ENOSPC`) the sidecar
    stays and `activity()` there already omits the cut acks and `b.md`/`c.md`; after a start
    with room the sidecar is gone, a new `d.md` gets seq 2, both survive the next restart;
  - whole-log cut `[0, len)`: the space is empty, `seq` 0, the sidecar is removed, a new
    publish takes seq 1; a cut of the last record to EOF leaves the space empty;
  - a cut of two middle records (line-aligned) keeps the first and the later record
    (`seq` 4 from the later `put`), no events for the cut record.
- Durable `flushExisting`: the round-41 test and the full backend suite pass; the sidecar is
  synced after `log.jsonl` and before the space directory and before `durable.json.TMP`.
  A directory placed at `log.cut.json` with fsync on does not stop a durable start on this
  platform (the sidecar is `fsync`ed as a directory and a directory cannot be unlinked; the
  space loads).
- The round-41 commands `BATON_FUZZ_SEEDS=80 node --import tsx --test test/store-faults.test.ts`
  (160 runs, fsync off and on): pass (injected totals in this run
  `{"append":752,"truncate":129,"write":339,"sync":197,"syncPath":605,"rename":344,"open":1242,"mkdir":344,"unlink":435,"stat":813,"close":1159,"ambiguous":54,"sidecars":154}`;
  the round-41 fuzz log recorded slightly different counts, e.g. `append` 758 and `sidecars` 155,
  which matches its own note that shared-work fault draws vary with I/O timing — 160/160 pass
  either way). Default seeds 1–12: 1/1 pass. `test/fuzz.test.ts` + `test/store-hardening.test.ts`:
  14/14 pass.

## Notes / observations (not bugs, no code changed)

- `withoutCuts` sorts equal starts with `x.to - y.to`, i.e. the narrower cut first, while the
  comment above it says "the wider cut first, so its range is taken whole". The union removed
  is identical either way (the wider cut adds a second `#\n`, harmless); the comment (from
  round 40) is inaccurate, and the round-41 log's "share a start (wider first)" repeats it.
  Left untouched (no behaviour difference; not round-41 code).
- There is no new fuzz test file in `f84ff7d..main`: `backend/test/store-faults.test.ts` came
  in round 40; the jitter harness of `r41/baton-fuzz-extend` was a cache-only patch that was
  not committed, and the round-41 jitter caches are gone, so the jittered numbers in
  `logs/2026-12-27-r41-baton-fuzz-extend.md` were not re-run; the plain seeds 1–80 claim was
  reproduced here (160 runs pass).
- Documented limits re-confirmed, not regressions: lone-CR (classic Mac) handoffs are not read
  by `parseHandoff`; a CRLF-saved body under an LF opening fence is kept byte for byte; a
  hand-edited JSON record/bundle with a BOM is still rejected/skipped; a triple cut-back
  failure can still leave `activity` reading raw failed bytes.

## Gates (cache copy `~/.cache/vibe-r13/r42-baton-qa`, Node 24.22.0, `nice -n 19`)

Builds: `npm run build` in the source checkout (main), then rsync of the worktree into the cache
copy, `node_modules` symlinked from the checkout, and `npm run build` again in the cache copy.

- `npm run typecheck`: **exit 0**; `check-scripts: 42 scripts parse`.
- `npm test -w backend`: **133 pass, 0 fail**.
- `npm test -w frontend`: **92 pass, 0 fail**.
- `npm test -w code`: **901 pass, 0 fail**.
- Targeted: `code` (`handoff.test.ts`, `lint.test.ts`, `cli-args.test.ts`,
  `cli-args-round39.test.ts`): **49 pass, 0 fail**; `backend` `durability.test.ts`:
  **19 pass, 0 fail**; `store-faults.test.ts` default **1/1**, `BATON_FUZZ_SEEDS=80` **1/1
  (160 runs)**; `fuzz.test.ts` + `store-hardening.test.ts`: **14 pass, 0 fail**.
- `node infra/check-pack.mjs`: **exit 0** — `baton-protocol` 4 files 4.7 KB, `baton-hub`
  20 files 67.2 KB, `baton-agent` 155 files 710.4 KB; packaging checks passed.
- `node infra/check-version.mjs`: **exit 0** — `check-version: ok (0.1.0)`.
- `npm run demo:static`: **exit 0** (`export-demo: 9 steps, 4 bodies, replay.json 52117 bytes`).
- `node infra/check-demo.mjs frontend/dist-demo/site`: **exit 0** — `leak check: ok (3 files)`,
  `story check: ok (opens on the no-hub handoff: brief, kept in .git/baton for codex, resumed
  in place with AGENTS.md and the pickup; then to a teammate through a hub)`.

## Files

- `logs/2026-12-27-r42-baton-qa-round41.md` (this log).
- `STATUS.md`: one entry at the top of the recent-changes list, and the "Last updated" line.
- `CHANGELOG.md`: not changed (no user-visible change, as with the round-41 fuzz log-only commit).
- No source or test file changed.
