# 2026-12-21 round 13: OpenCode sessions in a handoff (branch `r13/baton-opencode`)

After Cursor (round 11) and Gemini CLI (round 12), OpenCode: `baton handoff --from-session` read four
agents' sessions, and `baton resume` wrote no brief OpenCode would read on its own.

## Where OpenCode keeps sessions, and where it reads instructions (from its source)

OpenCode was not installed or run. Its storage format is not documented; it comes from OpenCode's
source (github.com/anomalyco/opencode, formerly sst/opencode) at v1.1.65, v1.2.0, v1.19.6 and v2.6.6
(the newest release, 2026-12-20), by way of Vibe Atlas's reader of the same store
(`backend/src/opencode-session.ts` and `sqlite-read.ts` there, round 13; adapted, with attribution in
the comments, nothing imported and nothing changed in that repository).

- Data folder: `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`, on every system.
- 1.0-1.1: JSON files under `storage/` (`session/<project>/<id>.json`, `message/<session>/<id>.json`,
  `part/<message>/<id>.json`). 1.2-1.19: SQLite `opencode.db` (WAL), tables `session`, `message`,
  `part`. 2.x: the same file, `session_v2`, `session_message`, `session_part` (2.4+); 1.x sessions are
  copied in under the same id. Other channels: `opencode-<channel>.db`; `OPENCODE_DB` names another.
- Tools: `todowrite { todos: [{ content, status }] }` (1.1.65 `tool/todo.ts`, 2.6.6
  `tool/plugin/todo.ts`); `question { questions: [{ question, ... }] }`, answers in its metadata
  (`tool/question.ts`, `question/index.ts`; 2.6.6 `tool/plugin/question.ts`); `edit` / `write` /
  `multiedit` / `apply_patch` (1.x, `filePath`) and `edit` / `write` / `patch` (2.x, `path`, metadata
  `files[]`); `bash` (1.x, metadata `exit`, null for a signal, timeout and abort in a
  `<bash_metadata>` block) and `shell` (2.x, metadata `exit`, `signal`, `timeout`, `killed`,
  `interrupted`, `status: "running"` for a background run).
- Instructions: 1.1.65 `packages/opencode/src/session/instruction.ts` reads the first of
  `AGENTS.md`, `CLAUDE.md`, `CONTEXT.md` found from the starting folder up to the worktree (and once
  one name is found, not the others), again for every message (`session/prompt.ts` builds the system
  prompt in its loop), plus every file the config's `instructions` names (relative names found
  upward from the starting folder to the worktree). 2.6.6 `packages/core/src/config/plugin/instruction.ts`
  with `session/instructions.ts` and `instruction-discovery.ts`: per folder the first of `AGENTS.md`,
  `CLAUDE.md` ("CLAUDE.md stands in for AGENTS.md in a directory that has none"), watched for changes,
  plus `instructions` from every config document. Project config: `opencode.json` / `opencode.jsonc`
  in the folders up from the start, and in `.opencode/` (1.1.65 `config/config.ts`, 2.6.6
  `config/discovery.ts`, `config.ts`); `instructions` lists are merged across them. 1.x writes
  `$schema` back into a config file that lacks it. OpenCode sets `OPENCODE=1` for the commands it
  runs (1.1.65 `src/index.ts`; 2.6.6 `tool/plugin/shell.ts`).

## What changed

- **Reading OpenCode sessions** (`code/src/opencode-session.ts`, new): `OpenCodeSession` (a 1.x
  message and its parts, or a 2.x `session_message` row with its `session_part` rows),
  `findOpenCodeSessions` (sessions whose recorded folder is the checkout or inside it; child sessions
  left out; one copy per id: 2.x tables, else 1.x tables, else files), `readOpenCodeSession`. The
  brief takes `todowrite` (cancelled dropped), files from the edit tools once completed (a move is a
  delete and a create), open `question` calls and question sentences in the last message, and every
  command with the exit code OpenCode kept. Unknown, never guessed ("outcome not recorded by
  OpenCode"): a run moved to the background, a process OpenCode lost, a call the session ended
  during, a 1.x release that kept no `exit`. Not runs: a refused or interrupted call, and a command
  the person ran with `!` (1.x: a synthetic "The following tool was executed by the user" message and
  the bash part after it; 2.x: a `shell` message). Sub-agents' child sessions are not the session's
  own record, as for Claude Code's sidechains.
- **SQLite with no dependency** (`code/src/sqlite-read.ts`, new): `node:sqlite` on Node 22.13+, its
  experimental warning kept off stderr; else `sqlite3 -readonly -json` with parameters inlined as
  quoted literals. Found here: macOS's own `/usr/bin/sqlite3` (3.51) refuses a read-only open of a
  WAL database OpenCode has closed (no `-wal`/`-shm` beside it: "unable to open database file");
  Atlas's reader has the same gap. With no `-wal` file there is nothing outside the main file, so the
  read is retried as `file:...?immutable=1`. With no reader at all, `findSessions` returns the list
  with `unreadable` set, `pickSession` puts it in its error, and `baton handoff` prints it as a
  warning when it picked another agent's session: "OpenCode keeps its sessions in opencode.db
  (SQLite); reading it needs Node 22.13 or later, or the sqlite3 command on the PATH, so they are not
  read." JSON-file sessions are still read.
- **Wiring** (`session.ts`): `opencode` in `SESSION_AGENTS` ("OpenCode"), found with the others,
  `--from-session opencode`, a 1.x session `.json` accepted as a path, `readSession(session, env)`.
  `BATON_OPENCODE_DIR` replaces the data folder (Baton's own setting); `BATON_SQLITE=cli|none` and
  `BATON_SQLITE3` choose the reader (tests).
- **Labels**: published as `<user>/opencode`; an OpenCode session goes to Codex unless `--to` says
  otherwise; `callingAgent` knows `OPENCODE=1`. Brief headings say "an OpenCode session" (an article
  helper; "a Claude Code session" unchanged).
- **Receiving as OpenCode** (`writeOpenCodeInstructions` in `handoff.ts`; `baton resume --agent
  opencode`, a handoff sent `--to opencode`, or run by OpenCode): the brief (first line the Baton
  mark, to-dos for `todowrite`) goes to `AGENTS.md` at the top of the checkout when there is no
  AGENTS.md, CLAUDE.md or CONTEXT.md there, listed in `.git/info/exclude`. Otherwise a new AGENTS.md
  would be read in place of the repository's CLAUDE.md, so the brief goes to `BATON-HANDOFF.md` and
  that name is added to `instructions` in `opencode.json` at the top (made with `$schema` if missing,
  and excluded), else in `.opencode/opencode.json`; a tracked config or one with comments is left
  alone and the output says what to add. `--format opencode`, `baton_resume` `format: "opencode"`.
- **`npm run try`**: steps 13 and 14 are new. OpenCode works on in the project (its session in
  `opencode.db` under the sandbox's `XDG_DATA_HOME`, written with `node:sqlite` or `sqlite3`; with
  neither, the same session as 1.x JSON files) and is handed to Claude Code with its exit codes; then
  a Codex session is handed to OpenCode as an AGENTS.md git does not see. Hub steps are 15 and 16.
- **Never the real store**: `code/scripts/run-tests.mjs` points `XDG_DATA_HOME` at a folder that does
  not exist and drops `OPENCODE*`; the e2e test, `npm run try`, `export-demo.mjs` and
  `git-install-check.mjs` give their sandbox an `XDG_DATA_HOME`. Every manual run here used a temp
  home under the cache folder.

## A brief from the try's OpenCode session (2.x `opencode.db`, Node 20, macOS's `/usr/bin/sqlite3`)

```
From an OpenCode session (`ses_5f1a`, 2026-12-20 21:15 to 21:16 UTC; 1 prompt(s), 4 tool call(s)), for codex.
The sender left the prompts out. Secrets masked: 0. Reasoning, tool output and file contents are not included.

**Plan** (from todowrite):
- [x] Make test.js expect hello for an empty GREETING
- [~] Cover GREETING=hi in test.js

**Files the session changed:**
- `test.js` (edited)

**Commands whose last run failed:**
- `GREETING=hi node test.js` (exit 1)

**Open questions the agent asked:**
- Should the test set GREETING itself?
```

## Gates

In the worktree, `nice -n 19`, load 52 to 57: `npm run verify` exit 0, 20.8 s (build, then 9 checks
concurrently): code **173/173** (baseline 162; +10 in `code/test/opencode-session.test.ts`, +1 OpenCode
end-to-end test in `session-handoff.test.ts`), backend 110/110, frontend 73/73, gallery DOM 7/7, web UI
e2e ok, MCP App e2e ok, `check:pack` ok, typecheck ok, `npm run try` ok (16 steps). The OpenCode unit
tests also pass on Node 24.22 (`node:sqlite`). `npm run try` also passes with no `sqlite3` on the PATH
under Node 20 (the try then writes the 1.x JSON layout). Before the `immutable` retry, the same read with macOS's
`/usr/bin/sqlite3` failed by hand ("unable to open database file"); the new test runs that binary on macOS.

## Not done

- Not run inside OpenCode: that it reads the AGENTS.md or the `instructions` entry rests on its source
  at v1.1.65 and v2.6.6.
- `baton_resume` (the MCP tool) returns the OpenCode text but writes no file, as for Cursor and Gemini CLI.
- A brief written beside an earlier Baton AGENTS.md: if a CLAUDE.md appears after Baton wrote
  AGENTS.md, the old AGENTS.md (Baton's) stays until deleted.
- With `node:sqlite`, a read-only open of a closed database leaves empty `-wal`/`-shm` files beside it
  (SQLite's own behaviour); the database itself is never written. (Fixed later the same day: see the last section.)
- Pre-1.0 OpenCode (`project/<id>/storage/...`) is not read; a session that later switched folder
  (2.x `location-switched`) is found under the folder it started in.
- A receiver older than this change finds no brief in an OpenCode handoff; the code state still resumes.

## 2026-12-21 (later): nothing added beside a closed `opencode.db` (branch `r13/baton-sqlite`, from `main` ef638f2)

Vibe Atlas improved the shared reader design (its `backend/src/sqlite-read.ts`); this ports it.

**Before.** A read of a database OpenCode has closed (WAL mode, no `-wal` or `-shm` beside it) by
`node:sqlite` (Node 22.13 and later) or by a non-Apple `sqlite3` (here 3.41 on the PATH) left a new
`-wal` (0 bytes) and `-shm` (32 KB) beside the person's database. macOS's `/usr/bin/sqlite3` refused the
plain read-only open and was retried as `immutable`, so it left nothing. A query the database could not
answer, through `node:sqlite`, also left both files.

**Change** (`code/src/sqlite-read.ts`, one `readFile` used by both readers): with no `-wal` beside the
file there is nothing outside the main file, so it is read first as an `immutable` `file:` URI
(read-only, no locks, no `-shm`, nothing created; spaces, `%`, `#` and `?` in the path escaped by
`pathToFileURL`). If a `-wal` appears during that read (OpenCode opened the database meanwhile), or the
URI read fails for any reason but the query's own (no such table or column, syntax error), it is read
the usual way; the existing rule stays as the last fallback (a plain read-only open that fails with
"unable to open database file" and no `-wal` is retried as `immutable`). With a `-wal` (OpenCode
running) nothing changes: the read goes through the `-wal` and `-shm` OpenCode already has. Removing the
files after a read was not chosen: the `-shm` is not empty, and OpenCode could start and adopt them in
between. `node:sqlite` gets a `file:` URL object; a Node without URL support falls back to the usual
read. `immutable`, `retryImmutable`, `queryError` and `readFile` are the same as Vibe Atlas's, and both
files say so.

**Tests** (`code/test/opencode-session.test.ts`, +6; `besideFile` in `opencode-fixtures.ts`). Each read
compares the folder's names and sizes before and after, and the database byte for byte:
- a closed database read by `node:sqlite` (skipped where there is none, so on Node 20);
- by the `sqlite3` on the PATH (skipped where there is none);
- by macOS's `/usr/bin/sqlite3` (skipped off macOS, where that path is not Apple's build);
- a query the database cannot answer fails with its own error ("no such column", "no such table") by
  every reader here, and adds nothing;
- the `immutable` URI escapes spaces, `%`, `#`, `?`, and turns back into the same resolved path;
- an open database (a writer holding it with `wal_autocheckpoint = 0`, every row still only in its
  `-wal`; `node:sqlite` in the process, or a `sqlite3` process on Node 20) is read through the `-wal` by
  every reader here.

On the old code (with only `immutable` exported for the test to import): Node 20, 2 fail (the PATH
`sqlite3` leaves `opencode.db-shm 32768` and `opencode.db-wal 0`; the bad-query test); Node 24, 3 fail
(`node:sqlite` and the PATH `sqlite3` leave both files; the bad-query test). The bad-query test also
fails with the query-error guard removed (the URI read's own error then falls through to the usual
read, which leaves both files).

**Gates** (`nice -n 19`, load 15-28): `npm run build` ok; `npm run typecheck` exit 0; `npm test -w code`
**184 pass, 1 skip** on Node 20.19.4 (185 tests; baseline 179) and **185/185** on Node 24.22.0; the
OpenCode file 16/16 on Node 22.16.0; `npm run try` exit 0; `npm run verify` exit 0, 25.6 s (code 184 + 1
skip, backend, frontend, DOM, UI, MCP App, pack, typecheck, try all ok).

**Not checked here:** Windows (CI runs these tests there: the URI is `pathToFileURL`'s, and the
expected path in the URI test is `path.resolve`d, as the code resolves it).
