# 2026-12-26 round 38: the folder's handoffs as a board by state — `baton board` (branch `r38/baton-board`)

The local store (`.git/baton/handoffs/`) already answers "what is here now" one handoff at a time
(`baton resume --list`) or over a period (`baton digest`). This round adds a board view by state:
`baton board [--space S] [--repo DIR] [--json]`. Read-only, no new storage.

## What landed

- `code/src/board.ts` (new):
  - `BOARD_STATES = ['waiting', 'picked_up', 'sent']` (the exact states the store records, in
    board order), `BOARD_DAY_MS`, `BOARD_DEFAULT_WIDTH = 80`, `BOARD_LIMITS` (`name` 100, `who`
    100, `id` 80, `gap` 2).
  - `buildBoard(handoffs, { now?, space? })`: pure. Groups local handoffs into the three state
    columns as `baton timeline` and `baton digest` read a local handoff's state (`picked_up` wins
    over `sent`, else `waiting`). Each column is newest first by `created_at` (ties by id, the
    order `listLocal` gives). Each card is `{ id, name, from, to?, ageDays, createdAt }`: `id`
    the full handoff id, `name`/`from`/`to` masked and capped, `to` present only when the handoff
    names an addressee, `from` as `user/agent@machine`, `ageDays` whole days since `created_at`
    floored and clamped at 0 (a future timestamp is 0), `createdAt` the stored ISO string.
    `columns` always has all three states in order, each `{ state, count, items }`; `total` is
    every card.
  - `shortBoardId(id)`: the short id shown on a text card — the id without its `lh_` prefix
    (`m1a2b01_00a001`), capped with `…` past 14 characters.
  - `runBoard(repoDir, { space?, now? })`: reads the repository's local handoffs with `listLocal`
    (the same helper `baton resume --list`, `baton ls`, `baton pull`, `baton timeline`, `baton
    digest` and `baton gc` read). A folder outside a git checkout, a missing folder or a file is
    an empty board (as `baton gc` and `baton digest` treat it). `--space` accepts only the local
    store's space (`local`); any other name is refused. Read-only: never writes, picks anything
    up or sends anything.
  - `renderBoard(report, { width? })`: text output. An empty board prints `No handoffs.` Each
    column is a header `Waiting (N)` / `Picked up (N)` / `Sent (N)` followed by a three-line card
    per handoff — short id and age (`  m1a2b01_00a001  0d`), name, and `from -> to` (`-> anyone`
    when no addressee is named) — with a blank line between cards inside a column; an empty
    column shows `  (none)`. Columns sit side by side (padded, two spaces apart) when every
    column's widest line fits the width; otherwise the columns are stacked as sections under
    each other with a blank line between them. The width defaults to `BOARD_DEFAULT_WIDTH` (80)
    when not given; the CLI passes the terminal width only when stdout is a terminal, so piped
    output is deterministic at 80.
  - Masking: `name`, `from`, `to` and `id` go through `capForMasking` + `maskSecrets` (secrets
    as `***`, home folders as `~`) and are capped in the report itself, so text and `--json` both
    carry masked strings. The note, brief and message are never read or printed.
- `code/src/cli.ts`: `board` command (`--space`, `--repo`, `--json`); `--json` prints the report,
  text goes to `renderBoard` with the terminal width when stdout is a TTY; help block.
- `code/src/index.ts`: exports `buildBoard`, `renderBoard`, `runBoard`, `shortBoardId`,
  `BOARD_STATES`, `BOARD_LIMITS`, `BOARD_DEFAULT_WIDTH`, `BOARD_DAY_MS` and the board types.
- Docs: README intro sentence, a `## Handoffs as a board` section (example, card fields, size and
  stacked layouts, `--json` shape, empty store, `--space`, masking), the CLI list block;
  `code/README.md` CLI line; CHANGELOG's `baton-agent` list; STATUS.md's round-38 row.
- `code/test/board.test.ts`: 10 tests (5 unit + 5 real CLI, scratch `HOME` and git identity):
  - unit: `buildBoard` columns/counts/order, newest first, ages, total, exact key order of the
    report, columns and cards, `to` absent when unaddressed;
  - unit: ties by id, floored ages, future timestamp 0, picked-up wins over sent, empty store
    keeps three empty columns;
  - unit: masking of secrets and home folders in name, sender, addressee and id (masked and
    capped), plus a 500-character name capped with `…`;
  - unit: `renderBoard` empty message, side-by-side layout on a wide width (headers and cards on
    the same rows), stacked layout on narrow and default 80 widths, blank line between cards and
    sections, `(none)` column, zero width falls back to 80;
  - unit: `runBoard` over a real git store (unrelated files and a broken record ignored), plain
    folder, missing folder and file as empty, `--space local` accepted and `team` refused;
  - CLI: text board (stacked at piped 80), header and card lines, newest first, read-only
    (store bytes and `git status` unchanged);
  - CLI: `--json` exact shape and values, key order of columns and cards, `to` absent, `--repo`
    from another folder;
  - CLI: empty store (`No handoffs.`, exit 0) for an empty repo, a non-git folder and a missing
    folder; `--json` empty columns; `--space local` and refused `team`;
  - CLI: masking in text and JSON (secret and `/Users/me` never appear, `gh_***`, `~/notes.txt`,
    `alice/claude-code@~/laptop`, `-> ~/gh_***`);
  - CLI: `--help` lists `board`, its flags and the JSON shape.

## Design notes

- **Same records, same helpers.** Handoffs come from `listLocal` / `localDir`, exactly what
  `baton resume --list`, `baton ls`, `baton timeline`, `baton digest` and `baton gc` read. No new
  storage, nothing written.
- **Only the states the store records.** The local record has `picked_up` and `sent`; there is no
  separate "acked" or "done" field, so the board has the three states the store can hold:
  `waiting`, `picked_up`, `sent`.
- **Short id on the card, full id in JSON.** Text shows the id without `lh_` (12 characters for a
  normal id); `--json` keeps the full masked id for scripts.
- **Width.** Side by side only when it fits; a narrow terminal (and any non-terminal output,
  which uses 80) gets the stacked sections, as documented in the README.
- **Masking.** The id, name, sender and addressee are the only text a card carries; all four go
  through the same masker and caps as the brief, digest and lint.

## Gates (cache copy `~/.cache/vibe-r13/r38-baton-board`, Node 24.22.0, `heavy.sh baton` / `nice -n 19`)

- `npm run build`: pass (exit 0; backend, frontend, code, bundle-ui).
- `npm run typecheck`: pass (exit 0; import boundaries ok, design tokens ok, `check-scripts: 42
  scripts parse`).
- `node --import tsx --test test/board.test.ts`: 10 pass, 0 fail (after the build, so the CLI
  tests used `dist`).
- `npm test -w code` (through `scripts/run-tests.mjs`): **772 pass, 0 fail, 0 cancelled, 0
  skipped** (762 before this round + the 10 board tests; run after the build, so the CLI tests
  used `dist`).
- `npm test -w frontend`: 83 pass, 0 fail.
- `npm run check:pack`: pass (`baton-agent` 137 files, 640.3 KB packed; `check-version: ok
  (0.1.0)`).

## Not done / notes

- Local and CLI-only: no MCP tool, no web view; not published.
- Board reads the repository's local handoffs; a hub space's artifacts are not read (`--space`
  accepts only `local`).
- The machine was heavily loaded all round (load average 100–220): `npm test -w backend` did not
  finish in about 17 minutes and was stopped; the change touches only `baton-agent` (`code/`) and
  docs (`npm test -w frontend`: 83 pass, 0 fail).
