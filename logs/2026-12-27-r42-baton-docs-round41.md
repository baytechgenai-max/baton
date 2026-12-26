# 2026-12-27 round 42: docs QA after round 41 (branch `r42/baton-docs-round41`)

Base: main `3c71f41` (round 41: `49b3d1d` QA, `2d8e9c3` fuzz, merged). Task: check README.md,
CHANGELOG.md, STATUS.md, docs/* and decision 007 against the code on main for the round-41
changes (repeated CLI value options refused, foreign-option messages naming short aliases,
handoff BOM and mixed line endings, `log.cut.json` sidecar flush) and the gate numbers. Docs,
STATUS and this log only; no code changed.

## Checked against the code

- **CLI options.** `code/src/args.ts` `CLI_OPTIONS` (all 51 options, value vs boolean, short
  aliases, `tag` multiple) compared with the `HELP` array in `code/src/cli.ts` and with README's
  CLI block, command by command. Every option token in HELP appears in README (the only HELP-only
  tokens are `mcp-config`'s `--client` / `--global` / `--editor` / `--remote` / `--vscode-file` /
  `--remove` and the global `--user` / `--machine` / `-h`, all summarized on README's one-line
  `mcp-config` entry as before); every README option is in HELP. Per-command option lists match:
  `--limit N` on `search` and `activity`; `--days N` on `gc` (0 or more), `timeline`, `stats`,
  `digest` (positive); `--space S` on `gc`, `pin`, `unpin`, `lint`, `todo`, `digest`, `board`,
  `space-stats`; `--version N` on `pull`, `send`, `export-handoff` and (HELP's global note only)
  `resume`. One README gap found: the CLI `baton resume` line did not list `[--version N]`
  though `resume` reads it (`versionFlag()` in the `resume` case); added. HELP's resume entry
  leaves it in the global note, which already names `resume` — kept as is (no code edit).
- **Round-41 messages on the built CLI** (`~/.cache/vibe-r13/r42-baton-docs-round41`):
  - `search foo --limit abc --limit 5` → one stderr line
    `baton: Option '--limit' is given more than once; give it a single value. Run \`baton --help\` for usage.`,
    exit 1, stdout empty (matches `repeatedOptionError` in `code/src/args.ts`).
  - `pull x --version 1 --version 2` → the same refusal for `--version`.
  - `activity -n bob` → `baton: Option '-n, --name' does not go with \`baton activity\`. Run \`baton --help\` for usage.`,
    the short alias from `OPTION_LABELS` (`-n`, `-m`, `-f`, `-y`, plus `-t`/`-o`).
  - `gc -f --apply` was ignored as before (only the round-39 command table has
    `COMMAND_OPTIONS`; already in STATUS "Not done" for round 41).
- **Handoff BOM / line endings** (`code/src/handoff.ts`): `parseHandoff` calls `stripBom`; `block`
  finds the marker at a line start, reads CRLF/LF from the block's own opening fence line, and
  for a CRLF block turns `\r\n` back to `\n` (so a CRLF text file's own `\r` stays in the patch);
  an LF block is kept byte for byte; `handoffNote` strips a BOM and normalises `\r\n` and lone
  `\r` to `\n`. Lone-CR handoff files are not decoded and a block whose LF opening fence has a
  CRLF body is not decoded (round-41 log notes). README's "Hand off unfinished code" paragraph
  (the handoff format description, line 153) had no line-ending/BOM statement: added one
  sentence with exactly the code's behaviour.
- **`log.cut.json` sidecar** (`backend/src/store.ts`): `addLogCut` / `addCut` write
  `{ "cuts": [{ from, to, sha256 }] }` atomically (`writeAtomic`) before the 503 when a failed
  durable flush cannot `ftruncate` or rewrite the log, and on a failed append that landed a whole
  record whose truncate failed; `withoutCuts` keeps only cuts in range whose sha256 matches,
  removes the union of every matching range (same start: wider first; a range inside an already
  removed range adds none), replaces each removed range with `TORN_BREAK` (`#\n`), ignores
  reversed, empty, past-the-end and mismatched cuts; `readLogCuts` ignores corrupt sidecars;
  replay compacts a space whose cuts applied and then removes the sidecar, marks a stale/corrupt
  sidecar for removal; `flushExisting` (durable start) now flushes `log.cut.json` after
  `log.jsonl` and before the space directory when it exists. This was documented only in
  CHANGELOG line 17 and decision 007 line 85 (without the union/`#`/ignore rules and without
  the startup flush). Added: a "Failed writes" paragraph in `docs/hosting.md` Operations (and
  `log.cut.json` in the Backups file list), a paragraph in `docs/api.md` Durability, and the two
  lines in decision 007 (failed-flush step 3 and loop-5 flush order).
- **CHANGELOG.** Line 365 (repeated value options + short aliases), line 366 (BOM / mixed
  endings) and line 17 (sidecar union / `#` / durable flush) match the code; no change.
- **STATUS.**
  - Recent changes: round-41 QA (`r41/baton-qa-round40`) at line 3 and the fuzz entry
    (`r41/baton-fuzz-extend`) at line 4, once each (the merge kept both, no duplicate).
  - `Verified` first bullet still had backend 109, frontend 70, code 36, gallery DOM 7 (from
    round 12 time); updated to backend 133, frontend 92, code 901, gallery DOM 13, plus
    `check:pack` (`baton-agent` 155 files, 710.4 KB) and `check-version` 0.1.0. `Snapshot`
    already says Version 0.1.0 and eleven MCP tools.
  - `Latest loop` top row was round 39 (frontend view); added the round-41 QA row (backend
    133/133, frontend 92/92, code 901/901, typecheck ok) and the round-42 docs run (check:pack,
    agent-consistency).
  - "Last updated" line now says round 42; new round-42 entry at the top.
  - Round-40 entries keep their own round-40 numbers (130/128/896/887, 707.6/704.6 KB) as
    history.

## Fixed files

- `README.md`: handoff BOM/mixed line-ending sentence (line 153); `[--version N]` in the CLI
  `baton resume` line.
- `docs/hosting.md`: Operations Backups lists `log.cut.json`; new **Failed writes** paragraph.
- `docs/api.md`: Durability paragraph on the sidecar, replay and durable-start flush.
- `key_decisions/2026-12-11-007-fsync-durability.md`: failed-flush step 3 (union / `#` / invalid
  ranges / startup flush) and loop-5 flush order (`log.cut.json` when present).
- `STATUS.md`: round-42 entry, Last updated, Verified counts, Latest loop row.
- `logs/2026-12-27-r42-baton-docs-round41.md`: this log.

## Gates (cache copy `~/.cache/vibe-r13/r42-baton-docs-round41`, Node 24.22.0, `nice -n 19`)

- `npm run build`: exit 0 (hub, frontend, agent; `index.html` 61,976 B, `mcp-app.html` 287,592 B).
- `npm run typecheck`: exit 0 — import boundaries ok, design tokens ok (20 text pairs at 4.5:1,
  focus ring 3:1 in 3 themes), `check-scripts: 42 scripts parse`.
- `npm run check:pack`: exit 0 — `baton-protocol` 4 files 4.7 KB, `baton-hub` 20 files 67.2 KB,
  `baton-agent` 155 files 710.4 KB packed; `packaging checks passed`; `check-version: ok (0.1.0)`.
- `cd code && node --import tsx --test test/agent-consistency.test.ts test/cli-args.test.ts`:
  21 pass, 0 fail (agent-consistency 5/5 on the edited README / docs/api.md; cli-args 16/16).
- Full backend/frontend/code suites and browser suites: not run (docs only; counts above are
  from round 41's gate log, read in the code and the cache build).
- Leak scan on `git diff main...HEAD` (own home path, account name, org handle, email-like
  tokens; the documented placeholder paths allowed): no matches.
