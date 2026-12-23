# 2026-12-23 round 31: search this folder's sessions — `baton search` (branch `r31/baton-search`)

Baton already reads the sessions of a folder for `handoff --from-session` and compares two of
them with `baton diff`. This round adds the read-only search across all of them, so a person can
find which session asked for something, changed a file or ran a command: only what a brief
already exposes, on this machine only.

## What landed

- `code/src/search.ts`:
  - `searchSessions(inputs, query, { agent, limit })`: searches prompts, repository-relative file
    paths and shell command lines of the given session records, case-insensitively (Unicode
    included). Only the fields a brief exposes are read; never reasoning, tool output or file
    contents. Files outside the repository are not named (as in the brief). Repeated prompts,
    commands and file paths are searched once per session.
  - Every string goes through `capForMasking` + `maskSecrets` and the brief's own caps before it
    is matched or printed (`prompt` 2,000, `file` 300, `command` 400, `id` 100), so secrets and
    home directories cannot be found through the search and a snippet shows them masked;
    `masked` and `truncated` say how much was hidden or cut.
  - Results are one matching item each (`SearchHit`: `session`, `agent`, `label`, `time`,
    `kind` `prompt` | `file` | `command`, `snippet`, `matches`), ranked by match count, then the
    newest session (start, else end, else transcript mtime), then session id, kind and original
    order. `snippet` is a one-line excerpt around the first match, at most 160 characters with `…`
    where text was cut. `SearchResult` adds `query`, `total` (before `limit`), `sessions` (after
    the filter) and, when filtered, `agent`.
  - `renderSearch(r)`: a heading (`baton search: "health" (9 results in 3 sessions)`, or
    `2 of 9 results` when limited), the masked / shortened note when relevant, then one line per
    hit with the session id prefix, agent label, session time, kind and match count, and the
    snippet below it. No matches: `No matches for "…" in N sessions.`; no sessions:
    `No sessions found here.` (`No Codex sessions found here.` with an agent filter).
  - `searchAgent(name)`: `--agent` takes an agent id (`claude-code`, `codex`, …) or its label
    (`Claude Code`), case-insensitively; anything else is an error naming the agent ids.
  - `SEARCH_LIMITS`: default limit 20, snippet 160, and the brief's per-item caps.
- `code/src/cli.ts`: `baton search <query> [--agent A] [--repo DIR] [--limit N] [--json]`. Finds
  the folder's sessions the way `baton handoff --from-session` does (`findSessions` across every
  agent Baton reads), reads each one (`readSession`), and searches them; `--agent` filters the
  sessions, `--limit` is validated as a positive whole number (bad values are `baton:` errors),
  an empty query is an error naming the usage. Unreadable stores and sessions that fail to read
  warn on stderr. `show()` prints `renderSearch` as text or the result object with `--json`.
  `limit` is a new CLI option.
- `code/src/index.ts`: exports `searchSessions`, `renderSearch`, `searchAgent`, `SEARCH_LIMITS`
  and the search types.
- Help (`code/src/cli.ts` `HELP`) under the handoff commands: a `search <query>` block beside
  `diff`, `handoff` and `resume`.
- README: a sentence in the intro, a `## Search your sessions` section (examples, what is
  searched, ranking, filters, limit, masking, no matches) and a `baton search` line in the CLI
  block. code/README's CLI block gains the one-line form. CHANGELOG's `baton-agent` list gains
  the feature bullet; STATUS.md gets the round-31 row.
- `code/test/search.test.ts`: 12 tests (7 unit + 5 real CLI):
  - three synthetic sessions across two agents (two Claude Code transcripts and a Codex rollout)
    with prompts, files and commands: kinds, relative file paths, outside files left out,
    ranking by match count then newest, match counts, time and labels, and no reasoning, tool
    output or file body in any result;
  - case-insensitivity and Unicode (`Café`, `Ünïcode`, Cyrillic `ПРИВЕТ`, `日本語`);
  - `--agent` filter (id and label), `limit` with `total` kept, `searchAgent` and its error;
  - no matches, empty query error, bad limit error, and reasoning / tool output / file body
    strings never matching;
  - masking before matching: a home directory is not searchable by user name but its masked
    form is; a secret token is not searchable and a matching command shows `gh_***`;
  - regex characters are literal, repeated items are reported once, and long prompts are cut to
    a one-line snippet of at most 160 characters with `…`, `truncated` set;
  - `renderSearch` text: heading, hit line, snippet, limited heading, no-matches and no-sessions
    lines, masked note;
  - CLI: text and `--json` (exact top-level and per-result keys), `--repo` from elsewhere, `--agent`
    by id and by label, unknown agent error, `--limit` capping and validation (`0`, `abc`,
    `1.5`, `-1`), no matches (text and JSON), no sessions, missing query error, and masked output.
  The CLI cases run the real binary through `programArgs` with a scratch `HOME`,
  `CLAUDE_CONFIG_DIR` and `XDG_DATA_HOME` (and `BATON_*` / `CODEX_*` / `CLAUDE*` cleared), so no
  real agent store is read; the transcripts are written with `writeClaude` and `writeCodex` and
  given explicit mtimes.

## Not done / notes

- Local and CLI-only: not published, not in an artifact, and the MCP server has no `baton_search`
  tool, keeping it a read of the person's own machine with no token involved.
- `--agent` is the filter here (an agent id or label), not the publishing identity the global
  option means for hub commands.
- Matching runs on the masked, capped text: a secret or home directory cannot be found through
  the search, and two items that differ only inside a masked secret or after the cap look alike.
- A result is one matching item, not one session: a session with three matching items appears
  three times; identical prompts or commands in one session appear once.
- Session time is the record's start, else end, else the transcript's last write; a record with
  none has no `time` in JSON and ranks oldest (`time unknown` in text).

## Gates (cache copy `~/.cache/vibe-r13/r31-baton-search`, Node 24.22.0, `nice -n 19`)

- `npm run typecheck`: pass (exit 0; `check-scripts: 42 scripts parse`).
- `npm run build`: pass (exit 0; backend, frontend, code, bundle-ui).
- `node --import tsx --test test/search.test.ts`: 12 pass, 0 fail.
- `node --import tsx --test test/search.test.ts test/diff.test.ts test/agent-consistency.test.ts test/mask.test.ts`: 28 pass, 0 fail (before the 12th search test was added).
- `node --import tsx --test test/entry.test.ts test/connect.test.ts`: 232 pass, 0 fail (after the rebuild).
- `npm test -w backend`: 110 pass, 0 fail (17.7 s).
- `npm test -w frontend`: 83 pass, 0 fail (0.9 s).
- `npm test -w code`: **653 pass, 0 fail, 0 skipped** (182.3 s; 641 before this round + the 12 search tests).
- `npm run check:pack`: pass (packaging checks passed; `baton-agent` 113 files, 574.8 KB packed; `check-version: ok (0.1.0)`).
- Note: the first full `npm test -w code` was started before the last rebuild in the cache copy,
  after an `rsync` refreshed the source files' ctimes: `builtIsCurrent` saw the build as stale, so
  the connect CLI tests ran tsx from a temporary project and the hub freshness test failed; one
  `baton up` test timed out at 120 s while the heavy queue paused the job at load > 120. That run
  was stopped; after `npm run build`, `entry.test.ts connect.test.ts` passed 232/232. The clean
  full suites above were then run directly at `nice -n 19` (as round 30 did) while the heavy
  queue waited on load > 80 (load was 115-160 from other projects).
