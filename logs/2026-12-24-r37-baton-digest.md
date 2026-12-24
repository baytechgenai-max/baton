# 2026-12-24 round 37: what happened in this folder over the last N days — `baton digest` (branch `r37/baton-digest`)

The repository's local store (`.git/baton/handoffs/`) and the folder's sessions already answer "what
is here now" (`baton timeline`, `baton stats`, `baton status`, `baton gc`). This round adds a
period digest of the last N days: `baton digest [--days N] [--space S] [--repo DIR] [--json] [--md FILE]`.
Read-only, no new storage.

## What landed

- `code/src/digest.ts` (new):
  - `DIGEST_DEFAULT_DAYS = 7`, `DIGEST_DAY_MS`, `DIGEST_LIMITS` (`name` 100, `who` 100,
    `publishedShown` 20, `openShown` 5).
  - `buildDigest(inputs, handoffs, { days?, now?, space? })`: pure. The window is
    `[now - days, now]` (inclusive); `days` must be a positive whole number (default 7).
    - Handoffs published in the window: `created_at` in the window, newest first, each
      `{ id, name, version, state, from, to?, created_at }`; `state` is `waiting`, `picked_up`
      or `sent` (as `baton timeline` reads a local handoff: picked up wins over sent). Counts
      `handoffs: { total, waiting, picked_up, sent, items }`.
    - Pickups in the window: `picked_up.at` in the window; `pickedUp` is the count, and each
      pickup counts towards the picking agent (`picked_up.by.agent`).
    - Sessions started in the window: `start ?? end ?? modified` in the window (a session that
      started before the window and ran into it did not start in it); `sessions.started`.
    - Active agents: anyone who published or picked up a handoff or started a session in the
      window; busiest first (published + picked up + sessions, then published, picked up,
      sessions, agent id); each `{ agent, label, published, picked_up, sessions, latest }`, where
      `latest` is its most recent handoff published in the window (`{ id, name, version, state,
      created_at }`) or `null`. Unknown agent ids keep their masked id as `label`.
    - `open`: every handoff still waiting in the store (any age, but not one stamped in the
      future), newest first: `{ count, items }` with the newest `openShown` items
      `{ id, name, version, from, to?, created_at }`.
  - `runDigest(repoDir, { days?, now?, space? })`: reads `listLocal` (handoffs, as `baton resume
    --list`, `baton ls` and `baton history` read them) and `readFolderSessions` (the folder's
    sessions, including bundle-only ones, as `baton timeline` and `baton stats` read them), then
    `buildDigest`. A folder outside a git checkout has no handoffs (as `baton gc` treats it). Never
    writes, imports, publishes or acknowledges anything.
  - `--space` accepts only the local store's space (`local`); any other name is refused.
  - Masking: `name`, `from`, `to` and unknown agent ids are collapsed, masked (`maskSecrets`,
    home folders as `~`) and capped in the report itself, so text, `--json` and `--md` all carry
    masked strings. No prompt text, command lines, file contents or session ids are read or
    printed.
  - `renderDigest(report)`: Markdown-shaped text (headings and lists) — header with the window
    bounds in UTC, a summary list (handoffs published by state, sessions started, picked up, open
    now), `## Handoffs published`, `## Agents active` (published / picked up / sessions started and
    the latest handoff, or `no handoff published`), `## Open now` (newest five, `... and N more`
    when there are more, or `No handoffs waiting.`). Lists cap at `publishedShown` with
    `... and N more`. A period with nothing published, picked up or started prints
    `Nothing happened in the last N days.` (the N of `--days`, singular for 1 day), even when older
    handoffs are still waiting.
- `code/src/timeline.ts`: `readFolderSessions` moved here from `cli.ts` and exported, so `baton
  timeline`, `baton stats` and `baton digest` share the same folder-session reader.
- `code/src/cli.ts`: `digest` command (`--days` through the shared `daysFlag`, `--space`, `--repo`,
  `--json`, `--md FILE`); `--md FILE` writes the same text stdout prints (with `--json`, the file
  gets the Markdown and stdout the JSON); help block.
- `code/src/index.ts`: exports `buildDigest`, `renderDigest`, `runDigest`, `DIGEST_DEFAULT_DAYS`,
  `DIGEST_DAY_MS`, `DIGEST_LIMITS`, the digest types, and `readFolderSessions`.
- Docs: README intro sentence, a `## Digest of the last N days` section (example, window rules,
  `--json` shape, `--md`, masking, empty period), the CLI list block; `code/README.md` CLI line;
  CHANGELOG's `baton-agent` list; STATUS.md's round-37 row.
- `code/test/digest.test.ts`: 11 tests (5 unit + 6 real CLI, scratch `HOME` and git identity):
  - unit: synthetic store across two agents (claude-code, codex) and two dates — handoffs waiting
    / picked up / sent in the window, older and future handoffs left out, sessions started (old
    and straddling ones left out), pickup count, active agents and their latest handoffs, open
    now, exact text lines;
  - unit: `--days` 2, 1 and 30 move the window (inclusive edges, pickups, sessions, an agent with
    no published handoff); bad days refused;
  - unit: empty period message (default and custom days, an old waiting handoff and old session
    still "nothing happened"), sessions-only agent line;
  - unit: masking of secrets and home folders in text and JSON, published cap (20 + `... and 2
    more`), open cap (5 + `... and 2 more`);
  - unit: handoff without `to`, unknown agent id;
  - CLI: text digest, counts only the window, read-only; `--json` key order and values; `--md`
    file equals stdout (also with `--json`), `--days`, `--repo`; empty period text, `--md`,
    `--json`, `--space local`, bad space, bad days; masking in text, JSON and `--md`; `--help`
    lists `digest` and its flags.

## Design notes

- **Same records, same helpers.** Handoffs come from `listLocal` and sessions from
  `readFolderSessions` (`findSessions` + `readSession` + bundles kept in `.git/baton/sessions`),
  exactly what `baton timeline`, `baton stats`, `baton resume --list` and `baton ls` read. No new
  storage, nothing written.
- **Window by the event's own time.** A handoff is published in the window by `created_at`, a
  pickup by `picked_up.at`, a session by when it started — so a handoff sent on or picked up later
  still counts as published when it was, and a pickup of an older handoff counts when it happened.
- **States are as stored now.** `waiting` / `picked up` / `sent` read the same way `baton timeline`
  does; the open list is every handoff still waiting, whatever its age.
- **`--md FILE` is the same text.** The stdout text is Markdown-shaped (headings, lists), so the
  file written by `--md` is byte-for-byte what stdout printed.
- **`--space`.** Baton's hub spaces are not read; the local store is the space `local`, the only
  name accepted (as `baton gc`).

## Gates (cache copy `~/.cache/vibe-r13/r37-baton-digest`, Node 24.22.0, `heavy.sh baton` / `nice -n 19`)

- `npm run build`: pass (exit 0; backend, frontend, code, bundle-ui).
- `npm run typecheck`: pass (exit 0; import boundaries ok, design tokens ok, `check-scripts: 42
  scripts parse`).
- `node --import tsx --test test/digest.test.ts`: 11 pass, 0 fail.
- `npm test -w code`: **751 pass, 0 fail, 0 cancelled, 0 skipped** (740 before this round + the
  11 digest tests; run after the build, so the CLI tests used `dist`).
- `npm test -w backend`: 110 pass, 0 fail.
- `npm test -w frontend`: 83 pass, 0 fail.
- `npm run check:pack`: pass (`baton-agent` 133 files, 629.7 KB packed; `check-version: ok
  (0.1.0)`).

## Not done / notes

- Local and CLI-only: no MCP tool, no web view; not published.
- `readFolderSessions` moved from `cli.ts` to `timeline.ts` (re-exported from `index.ts`); `baton
  timeline` and `baton stats` behave as before.
- Digest reads the repository's local handoffs and the folder's sessions; a hub space's artifacts
  are not read (`--space` accepts only `local`).
