# 2026-12-27 round 41: adversarial QA of round 40's CLI option validation, handoff line endings and store log cuts (branch `r41/baton-qa-round40`)

Hostile-user audit of three round-40 changes:

- **CLI option validation** (`code/src/args.ts`: `commandFlagError` / `GLOBAL_OPTIONS` /
  `COMMAND_OPTIONS`, wired into `code/src/cli.ts`): options on the wrong command, short aliases,
  repeated options, short clusters, `--`, `--opt=value`, unknown/missing values, tag strings with
  spaces, tabs, newlines, unicode and control characters.
- **Handoff CR-LF handling** (`code/src/handoff.ts`: `handoffLines` / `parseHandoff` /
  `handoffNote`): archived handoffs saved with CRLF or mixed line endings, a UTF-8 BOM (a Windows
  editor), handoffs with documents inside a patch, and resume into a fresh clone.
- **Store log-cut fixes** (`backend/src/store.ts`: `withoutCuts` union + `TORN_BREAK`): a
  `log.cut.json` sidecar with overlapping, nested, duplicate, reversed, negative, zero-length,
  out-of-range and wrong-hash cuts and non-cut entries; corrupt or unreadable sidecars; and the
  durable-start flush of a sidecar left by an earlier run without fsync.

## Bugs fixed

1. **A value option given twice silently kept the last value (`repeatedOptionError`).**
   Node's `parseArgs` accepts a repeated single-valued option and returns only the last value.
   So `baton activity --limit abc --limit 5` ran with 5 (the bad first value was dropped),
   `baton bundles --repo /missing --repo .` listed the current folder, `baton archive export
   -o a --out b` wrote b, `baton pin --space typo --space local ...` passed, and `baton handoff
   --from-session a --from-session b` used b — all with exit 0 and no word. Now a value option
   given more than once is refused in one `baton:` line with exit 1 and empty stdout:
   `Option '--limit' is given more than once; give it a single value. Run \`baton --help\` for
   usage.` The check runs in `main()` after `commandFlagError`, before the command reads a hub,
   a file or git. `--tag` (`multiple: true`) still repeats for each tag; repeated switches
   (`--json --json`, `-y --yes`, `-f -f`, `-yf -f`) still mean one; tokens after `--` are
   positionals and never counted; short clusters are scanned as `parseArgs` reads them
   (`-yn bob` = `-y -n bob`, `-tplan` = `--tag plan`, `-t=plan` = `--tag '=plan'`). The
   `parseArgs` option table moved from `cli.ts` into `args.ts` as `CLI_OPTIONS` (a const literal,
   so `parseArgs` keeps its precise inferred value types) so the table, the per-command allow
   lists and the value options cannot drift apart.
2. **A refused foreign option did not name the short alias for most short options.**
   `OPTION_LABELS` said "the short alias too, for the ones that have one" but listed only
   `tag` and `out`: `baton pin -n x` said `Option '--name' does not go with ...`. The labels now
   cover every option with a short alias: `-n, --name`, `-m, --message`, `-t, --tag`,
   `-o, --out`, `-f, --force`, `-y, --yes` (`-h` never reaches the check: `--help` prints help
   first).
3. **A UTF-8 BOM broke the handoff note.** A handoff saved by a Windows editor with a BOM
   (`\uFEFF<!-- baton-handoff:v1 ...`) did not match `handoffNote`'s anchored header strip, so
   the extracted note was the header comment line (the whole remote/base/tree JSON) followed by
   the real note. `baton resume` then put the header into the brief as "The note:", and a
   handoff with no note (the placeholder) was not recognised as empty, so `baton lint` did not
   raise `missing-summary` for it. `handoffNote` now strips the BOM (the shared `stripBom` from
   `config.ts`) before matching; `parseHandoff` strips it too.
4. **Mixed line endings lost or corrupted handoff patches.** The round-40 `handoffLines` decided
   from the header line alone whether to turn every `\r\n` into `\n`:
   - header LF, body CRLF (e.g. a file whose sections were joined by tools with different
     ending settings): nothing was converted, so `block()` found no markers and returned empty
     `commitsPatch` / `workPatch`; `parseHandoff` still returned a state with zero patches, so
     `baton resume` reported success, rebuilt the base commit only (uncommitted work missing) and
     warned only that the tree differs (`matches: false`);
   - header CRLF, body LF (e.g. only the first line converted): the global `\r\n` -> `\n` stripped
     the `\r` that is the content of every CRLF text file line in the patch, so `windows.txt`
     was rebuilt with LF;
   - a copy saved wholly with CRLF and a CRLF file in its patch worked, and LF worked.

   `block()` now reads each patch block on its own terms: the marker line, the opening fence
   line and the closing fence line may end in LF or CRLF; the opening fence line's ending says
   whether the block was CRLF-converted (`\r\n`: one `\r` is taken back from every line ending,
   so `+line one\r\r\n` becomes `+line one\r\n` and every content `\r` stays), otherwise the
   bytes between the fences are kept exactly as written (`+line one\r\n` stays that). The closing
   fence is a line of its own holding the opening fence's backticks. `handoffNote` strips the BOM
   and normalises `\r\n` / `\r` to `\n` (a note has no content `\r`: `renderHandoff` strips them).
   A CRLF-saved header over an LF body, an LF header over a CRLF body, CRLF only above or only
   below the code state table, CRLF from the patch fence on, a BOM, and the round-40 full-CRLF
   copy all parse, note and resume to the exact sender tree (byte-for-byte `windows.txt`, `café.md`
   and `server.js`). A handoff in lone-CR (classic Mac) endings is still not read.
5. **A durable start did not flush `log.cut.json` (`flushExisting`).** The round-40 cut fix made
   the sidecar's cuts what keeps a failed write from replaying, but `flushExisting` (which makes
   what an earlier run without fsync left in the page cache durable before acknowledging new
   writes) flushed `space.json`, `log.jsonl` and the space directory, not the sidecar file: after
   a non-fsync run left a matching `log.cut.json`, a durable start could acknowledge new writes
   having never `fsync`ed the sidecar's bytes. It is now flushed when present, after the log and
   before the space directory (and a sidecar that fails to flush refuses the durable start, like
   an unflushable log). The startup compaction that follows removes the sidecar when it can.

## Audited, no bug found

- **Foreign options, exhaustively.** For every round-39 command (`space-stats`, `bundles`, `tag`,
  `untag`, `tags`, `activity`, `archive export`, `archive import`, `pin`, `unpin`) and every
  option in `CLI_OPTIONS` not allowed for it (plus short aliases `-t`, `-o`, `-n`, `-m`, `-f`,
  `-y`), the CLI exits 1, writes nothing to stdout and prints exactly one `baton: Option ...
  does not go with ...` line, with no Node error. Allowed options reach the command; `--json`,
  `--hub`, `--token`, `--user`, `--agent`, `--machine`, `--pin` are accepted everywhere.
- **Unknown options and malformed forms.** `--bogus`, `-x`, `-xy` (first unknown short),
  `--=x`, `---tag`, `--TAG`, `--json=true`, `--limit`, `--limit=`, `--limit -1` (ambiguous, says
  to write `--limit=-1`), `--limit=-1` (checked by the command), `--tag` missing value,
  `--version` missing value; `--repo=` and `--space ''` (empty repo reads the current folder,
  empty space is refused by `space-stats`/`pin`); `baton archive bogus`; extra positionals on
  every round-39 command, including after `--`; `-t=plan` passes `=plan` as the tag (refused,
  named).
- **Tag strings.** Spaces, tabs and newlines inside a tag are refused as one line with
  whitespace collapsed (`"a b"`), surrounding whitespace trimmed and lowercase applied
  (`" PLAN"` -> `plan`), unicode (`日本`) refused, 41 characters refused and shown whole (up to
  60), empty and whitespace-only refused as `""`; duplicates collapse in `tag` / `untag` /
  `bundles --tag`; 21 tags refused without touching the file; `--tag` repeated dedupes and
  lowercases; a bundle file's own `tags` array is validated the same way.
- **`withoutCuts` union.** Overlapping ranges that touch, nest, share a start (wider first),
  chain, duplicate or come reversed/negative/zero-length/past the end/wrong hash are handled:
  the bytes removed are the union of every matching range, each replaced by `TORN_BREAK` (`#\n`),
  the gap between disjoint cuts is kept, a valid narrower cut still applies when a wider cut at
  the same start has a wrong hash, a cut covering the whole log empties the space, a cut in the
  middle keeps earlier records (and their acks) and later records. Non-cut entries and
  non-integer/float `from`/`to` are filtered by `readLogCuts`.
- **Corrupt sidecars.** Invalid JSON, an empty file, `null`, a list, `cuts` not a list, garbage
  entries, and a directory in the sidecar's place: the log replays as written (all records
  kept), the sidecar is removed when it is a file and ignored when it cannot be removed, and the
  hub still starts and serves the space.
- **Round-40 regression scenarios.** Seeds of the two deterministic durability tests (overlapping
  cut behind an earlier cut; cut starting at a TORN_BREAK) still pass; the CI fault fuzz seeds
  1–12 pass in the backend suite.

## Files

- `code/src/args.ts`: `CLI_OPTIONS` (moved from `cli.ts`), `repeatedOptionError`, `SHORT_NAMES`,
  full `OPTION_LABELS`.
- `code/src/cli.ts`: uses `CLI_OPTIONS`; `cliArgs` kept for `repeatedOptionError(cliArgs)` in
  `main()`; refuses a repeated value option before the command switch.
- `code/src/handoff.ts`: `block` rewritten line-aware (per-block fence line endings, CRLF block
  decoded, LF block kept byte for byte); `stripBom` from `config.ts`; `handoffNote` normalises;
  `parseHandoff` no longer normalises the whole text; `handoffLines` removed.
- `backend/src/store.ts`: `flushExisting` flushes `log.cut.json` when present; `withoutCuts` doc
  says `applied` counts ranges removed and names what is ignored.
- Tests: `code/test/handoff.test.ts` (+1), `code/test/lint.test.ts` (+1),
  `code/test/cli-args.test.ts` (+2), `code/test/cli-args-round39.test.ts` (4 label assertions; newline and tab inside a tag),
  `backend/test/durability.test.ts` (+3).
- `CHANGELOG.md`, `STATUS.md`, this log.

## Gates (cache copy `~/.cache/vibe-r13/r41/baton-qa-round40`, Node 24.22.0, `nice -n 19`)

- `npm run typecheck`: **exit 0** — protocol, hub, frontend (import boundaries ok, design tokens
  ok), agent; `check-scripts: 42 scripts parse`.
- Targeted before/after: `handoff.test.ts` 12/12 (new test fails on round-40 source: `BOM + LF:
  note` leaked the header); `lint.test.ts` 24/24; `cli-args.test.ts` 16/16 (+2 new);
  `cli-args-round39.test.ts` 9/9; `backend/test/durability.test.ts` 19/19 (+3 new; the sidecar
  flush test fails on round-40 source with `sync spaces/<id>/log.cut.json` missing).
- `npm test -w backend`: **133 pass, 0 fail** (was 130).
- `npm test -w frontend`: **92 pass, 0 fail**.
- `npm test -w code`: **901 pass, 0 fail** (+4 new tests; run after `npm run build -w backend`
  and `npm run build -w code` in the cache copy, as `entry.test.ts` requires a current
  `backend/dist` and `programArgs` uses `code/dist` when built).
- `npm run check:pack` / browser suites / `npm run verify` as a whole: not run (no packaging or
  browser surface changed; the code suite and typecheck cover the changed code).

## Not done / notes

- Lone-CR line endings (classic Mac, never Windows) are not read by `parseHandoff`; a single
  mixed block whose opening fence is LF but whose body was CRLF-converted is not decoded
  (the block's first line decides).
- `readLogCuts` / `addCut`: a corrupt sidecar is ignored (hash cannot be checked) and overwritten
  on the next cut; `init` removes it as stale. A log-cut sidecar that a durable start's earlier
  step removed as stale/corrupt before `flushExisting` is not flushed (it is gone).
- After a triple cut-back failure (truncate, rewrite and sidecar write all fail), `GET
  /v1/activity` still reads the raw `log.jsonl` and can show the failed events that `list()`
  does not; the hub says writes are refused until restart. Pre-existing edge, not changed here.
- A handoff/JSON record edited by hand to UTF-8-with-BOM in `.git/baton/handoffs/<id>.json`
  (or a `*.baton.json` bundle with a BOM) is still rejected/skipped; only the handoff markdown
  strips the BOM (the records are written by Baton, not edited by hand).
- Repeated boolean switches are allowed on purpose (`--json --json` = `--json`); repeating a
  value option is refused for every command, inside and outside the round-39 table. `baton
  --version 2` with no command still prints `--help` (pre-existing); `--version` with no value
  says `Option '--version' needs a value` (parseArgs error, before the command is known).
