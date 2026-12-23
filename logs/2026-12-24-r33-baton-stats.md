# 2026-12-24 round 33: per-agent totals for this folder's sessions — `baton stats` (branch `r33/baton-stats`)

Baton already reads a folder's sessions for `baton handoff --from-session`, compares two with
`baton diff`, searches them with `baton search` and lists them oldest first with `baton timeline`.
This round adds the totals: for this folder's sessions, one row per agent with how much each one
did, a `Total` row and the busiest agent. Read-only, local, and counts and times only — no prompt,
title, command line, file path or session id is printed.

## What landed

- `code/src/stats.ts` (new):
  - `buildStats(inputs, { agent, days, now })`: `FolderStats` — `agents` (one `AgentStats` per
    agent: `agent`, `label`, `sessions`, `prompts`, `files` changed inside the repository,
    `files_outside` counted apart, `commands`, `first` and `last` activity as ISO or `null`,
    `avg_session_ms` as a whole number of ms or `null`), `totals` (the same count and time fields,
    summed; its average is over every session, not an average of rows) and `busiest` (the first
    agent's id, or `null`). Rows are ordered busiest first: most prompts, then sessions, files
    changed, commands, agent id. `days` and `agent` are echoed when those filters were given.
  - File split and time window are the same as `baton timeline`: files resolved against
    `folderAliases(root)` and counted once by their repository-relative path, anything outside
    counted in `files_outside` and never named; `--days N` keeps a session whose interval
    `[start (else end, else modified), max(that, end)]` starts by now and does not end before the
    window opened, so a session that straddles the boundary counts and future or untimed sessions
    are left out. A bad `days` throws `--days must be a positive whole number.`
  - First activity is the earliest session time (start, else end, else transcript last write);
    last activity is the latest end (else start, else last write). A session length is known only
    when the record has both a start and an end (and `end >= start`), so a session with only one
    time still counts in the totals but not in the average; with no known length the average is
    `null` (`—` in text).
  - `renderStats(stats)`: an aligned table with a header (`Agent`, `Sessions`, `Prompts`, `Files`,
    `Outside`, `Commands`, `First`, `Last`, `Avg session`), a rule, one row per agent, a rule, the
    `Total` row and `Busiest agent: Claude Code (3 prompts in 2 sessions).` Times are
    `YYYY-MM-DD HH:MM UTC` (`—` when unknown); counts and the average are right-aligned. Empty:
    `No sessions found here.` (`No Codex sessions found here.` with an agent, `No sessions in the
    last 7 days.` with days, both combined) — the timeline's wording.
  - `formatDuration(ms | null)`: `45s`, `2m 5s`, `1h 12m`, `2d 3h`, `—` for `null` (whole seconds,
    zero parts left out).
  - No caps are needed: the only strings printed are fixed agent labels and numbers/times.
- `code/src/cli.ts`:
  - `baton stats [--repo DIR] [--days N] [--agent A] [--json]` beside `timeline`, `search`,
    `diff`, `handoff` and `resume`. `--agent` takes an agent id or label (`searchAgent`); `--days`
    is validated as a positive whole number (`baton:` error).
  - The session collection that `timeline` had inline is now `readFolderSessions(repo, agent)`:
    `findSessions` across every agent Baton reads, `readSession`, the repository's handoff and
    bundle marks (`readRepoMarks`), and sessions kept only as bundles (`baton import`, through
    `bundleToRecord` with the repository as root). `timeline` and `stats` both use it, so they
    count exactly the same sessions; unreadable stores and sessions still warn on stderr. A new
    `daysFlag()` holds the shared `--days` validation.
  - `--json` prints the `FolderStats` object (`{ agents, totals, busiest }`, plus `agent` / `days`
    when filtered); text prints `renderStats`. Help block added under `timeline`.
- `code/src/index.ts`: exports `buildStats`, `renderStats`, `formatDuration` and the
  `AgentStats`, `FolderStats`, `StatsInput`, `StatsOptions`, `StatsTotals` types.
- Docs: README intro sentence (the duplicated `baton timeline` sentence there is fixed too), a
  `## Stats for your sessions` section (examples, columns, ordering, average, filters, privacy,
  empty wording, JSON shape) and a `baton stats` block in the CLI list; `code/README.md` CLI
  line; CHANGELOG's `baton-agent` list; STATUS.md's round-33 row.
- `code/test/stats.test.ts`: 10 tests (4 unit + 6 real CLI):
  - two Claude Code transcripts and one Codex rollout (known counts): per-agent rows, totals equal
    the row sums, totals' average over every session, first / last, busiest, ordering, and no
    prompt, title, command, path, session id or secret in the JSON;
  - `--agent` and `--days` filters (window boundary, straddling session, future and untimed
    sessions, the Codex tie-break on files), sessions with only a start or no time at all, and bad
    `days` errors;
  - the file split: the same file written two ways counts once inside, outside files counted apart;
  - `formatDuration` values and the exact aligned table, the `—` cells for an untimed session, and
    every empty message;
  - CLI: the exact text table and totals row, `--repo` from another folder, `--json` shape and
    values (agent row keys, totals keys, sums), `--agent` by id and label, unknown agent error,
    `--days` against sessions dated relative to now (`--days 1`, `2`, `5`), `--days` validation
    (`0`, `abc`, `1.5`, `-1`), empty folder text and JSON, a session kept only as an imported
    bundle in a second repository, and `--help`. Masked secrets and `LEAK-*` strings never appear.
  The CLI cases run the real binary through `programArgs` with a scratch `HOME`,
  `CLAUDE_CONFIG_DIR`, `XDG_DATA_HOME` and git identity, so no real agent store is read; the
  transcripts are written with `writeClaude` and `writeCodex` and given explicit mtimes.

## Not done / notes

- Local and CLI-only: not published, not in an artifact, and the MCP server has no stats tool; no
  web view.
- Sessions kept only as bundles in the repository are counted, as `baton timeline` lists them; a
  bundle's `created_at` is its last write when it has no times.
- The average session length is the mean over sessions that recorded both a start and an end, and
  the total's average is the mean over all of them (not the mean of the agents' averages).
- "Busiest" is the agent with the most prompts (ties: more sessions, then more files inside the
  repository, then more commands, then agent id), which is simply the first table row; a row's
  `files` is the count inside the repository, and `files_outside` is not part of the ordering.
- `--agent` is the filter here (an agent id or label), not the publishing identity the global
  option means for hub commands (as with `baton search` and `baton timeline`).

## Gates (cache copy `~/.cache/vibe-r13/r33-baton-stats`, Node 24.22.0, `nice -n 19`)

- `npm run typecheck`: pass (exit 0; `check-scripts: 42 scripts parse`).
- `npm run build`: pass (exit 0; backend, frontend, code, bundle-ui).
- `node --import tsx --test test/stats.test.ts`: 10 pass, 0 fail.
- `node --import tsx --test test/stats.test.ts test/timeline.test.ts`: 21 pass, 0 fail (against the
  built `dist/`).
- `npm test -w backend`: 110 pass, 0 fail (11.3 s).
- `npm test -w frontend`: 83 pass, 0 fail (0.4 s).
- `npm test -w code`: **688 pass, 0 fail, 0 cancelled, 0 skipped** (98.3 s, and again 185.9 s under
  load after the last test edit; 678 before this round + the 10 stats tests).
- `npm run check:pack`: pass (packaging checks passed; `baton-agent` 121 files, 598.8 KB packed;
  `check-version: ok (0.1.0)`).
