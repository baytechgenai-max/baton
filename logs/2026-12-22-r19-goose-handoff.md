# 2026-12-22 round 19: Goose in a handoff, both ways (branch `r19/baton-goose`)

After Zed (round 17) and its `mcp-config` (round 18): `baton handoff --from-session` read eleven agents' sessions; it now
reads Goose's too (twelve), and `baton resume --agent goose` writes the brief where Goose reads project hints. Goose
and every other agent were not installed, run or signed in to; no real Goose folder was read (every test and manual run
set `BATON_GOOSE_DIR` and HOME to scratch folders). A sibling agent wrote a Goose reader for Vibe Atlas in parallel; this
reader is Baton's own, written from the source below (no code shared or copied).

## Sources (public, github.com/block/goose, which now redirects to aaif-goose/goose)

Tag `v1.64.0` (360f14e, newest release, 17 Dec 2026), a shallow sparse clone read offline of the clone; for older tool shapes
`v1.20.0` (`crates/goose-mcp/src/developer/rmcp_developer.rs`), and `v1.30.0`, `v1.40.0`, `v1.50.0` (`shell.rs` only, to
see since when the shell result carries its exit code).

- Where sessions live: `crates/goose/src/session/session_manager.rs` (`SESSIONS_FOLDER = "sessions"`, `DB_NAME =
  "sessions.db"`, `SessionStorage::new(Paths::data_dir())`, schema version 18) and `crates/goose/src/config/paths.rs`
  (`GOOSE_PATH_ROOT` absolute -> `<root>/data`; else etcetera `choose_app_strategy("Block", "Block", "goose")`: XDG on
  macOS and Linux, `%APPDATA%\Block\goose\data` on Windows). `documentation/docs/guides/logs.md` confirms
  `~/.local/share/goose/sessions/sessions.db` and `%APPDATA%\Block\goose\data\sessions\sessions.db`, and that "Prior to
  version 1.10.0, goose stored session records in individual `.jsonl` files". `session/legacy.rs` is the old reader (a
  metadata line with `working_dir`, then one message per line). So: SQLite `sessions.db` today, `.jsonl` before 1.10.
  `$BATON_GOOSE_DIR` is Baton's own override for the data folder.
- Tables: `sessions (id, name, description, session_type, working_dir, created_at, updated_at, extension_data, ...,
  parent_session_id)`, `messages (id, message_id, session_id, role, content_json, created_timestamp, timestamp, tokens,
  metadata_json)`. `session_type`: user, scheduled, sub_agent, hidden, terminal, gateway, acp; sub-agents carry
  `parent_session_id` (`summon.rs`, `ops_subagent.rs`). `updated_at` is SQLite `datetime('now')`, UTC.
- Message shapes: `crates/oi-kit-provider-types/src/conversation/message.rs`, `tool_request.rs`, `tool_result_serde.rs`:
  `role` user | assistant; blocks camelCase tagged by `type` (`text`, `toolRequest { id, toolCall: { status, value: {
  name, arguments } } }`, `toolResponse { id, toolResult: { status: success, value: { content, isError,
  structuredContent } } | { status: error, error } }`, older `value` = the content array, `actionRequired { data: {
  actionType } }`, ...). `metadata_json` `{ userVisible, agentVisible }`.
- Tools: developer extension (`platform_extensions/developer/{mod,edit,shell}.rs`): `write { path, content }`, `edit {
  path, before, after }`, `shell { command, timeout_secs }`, `tree`, `read_image`; result texts `Created ...`, `Wrote ...`,
  `Edited ...`. Before about v1.30 (goose-mcp, v1.20.0): `text_editor { command, path, file_text, old_str, new_str,
  insert_line, diff }`, `shell { command }` whose exit status is dropped. **There is no `text_editor` in v1.64.0**, the
  task's guess was right for the older releases only.
- Exit codes: `shell.rs` (v1.30 through v1.64) returns `structuredContent { stdout, stderr, exit_code?, timed_out? }` and
  text ending `Command exited with code N` / `Command timed out after N seconds`, `isError` set for both. A declined
  call's result is `DECLINED_RESPONSE` (`tool_execution.rs`): it never ran.
- Plan: **there is one**: `platform_extensions/todo.rs` `todo__todo_write { content }`, ONE free-text note rewritten whole
  (also in `sessions.extension_data["todo.v0"]`). Not a status list. The brief takes its checklist lines
  (`- [ ]`, `- [x]`, `- [-]`, `~~struck~~`, numbered), else its lines (at most 12); the receiving side is told it is one
  note.
- Working dir: `sessions.working_dir` (legacy: `working_dir` in the metadata line).
- Hints (for `resume`): `hints/load_hints.rs` `load_hint_files`, `get_context_filenames` (default `["AGENTS.md",
  ".goosehints"]`, `CONTEXT_FILE_NAMES` setting/env), `prompt_manager.rs` `with_hints`;
  `documentation/docs/guides/context-engineering/using-goosehints.md`: Goose reads EVERY configured file in each folder
  from the repository's top (`.git`) down to the working directory, plus `~/.config/goose/.goosehints` and
  `~/.agents/AGENTS.md`, at session start, "Project Hints" in the system prompt. `hints/import_files.rs`: `@path`
  mentions of files inside the repository are expanded in place (unresolved ones stay as written).

## Reading (`code/src/goose-session.ts`, no dependency, Node 20 fine)

- SQLite through `sqlite-read.ts` (immutable-first; `node:sqlite` on 22.13+, else the `sqlite3` command), so Node 20
  reads it with `sqlite3` and says so when neither is there (`unreadable`). Columns are looked up with `pragma_table_info`
  so an older schema (no `session_type`, no `parent_session_id`) lists and reads too.
- Listed: sessions whose `working_dir` is the checkout or inside it, with at least one message, not `sub_agent` /
  `hidden`, no `parent_session_id`. A sub-agent's tool calls (edits, commands) join its parent; its prompts and
  questions do not. Pre-1.10 `.jsonl` files are listed too unless the database has the id; `--from-session <file>.jsonl`
  tells a Goose one (first line has `working_dir`, no `type`, no `role`) from Claude Code's, Codex's and Copilot's;
  `--from-session <path>/sessions.db` reads its newest session.
- Files: only from results that say they ran (`write`/`edit`/`text_editor`, not `isError`, not `status: error`); `Created`
  is a new file. Commands: exit code, timeout (failed, no code), declined or refused (left out), no result or no exit
  code in an older release's success (outcome not recorded by Goose).
- Prompts: visible user text only (`userVisible: false` compaction summaries and `/commands` skipped). Questions:
  `actionRequired` elicitations without a response, plus question sentences in the last message.
- Never kept: reasoning, outputs, file bodies (tests check `LEAK-*` strings).

## Resume (`writeGooseHints` in `code/src/handoff.ts`)

`.goosehints` at the repository's top, listed in `.git/info/exclude` (never committed or handed on). Goose reads all its
hints files, so unlike Zed the repository's own AGENTS.md is not hidden by a new `.goosehints`. If the repository has a
`.goosehints` of its own (tracked or not, or one with no Baton mark): the brief goes to `AGENTS.md` when that is absent or a
Baton brief (Goose reads it by default); with both of its own: `.baton/handoff.md` and the printed line says to tell
Goose "read .baton/handoff.md". A tracked file of the chosen name is never rewritten. The repository's own files are never
overwritten.

## Not done / limits

- `mcp-config --client goose`: **skipped.** Goose's extensions live in `config.yaml` (YAML, `extensions:` map with
  `type: stdio`, `cmd`, `args`, `envs`, `timeout`); `connect.ts` has JSON and TOML splicers with diffs and backups but no
  YAML one, and adding a safe one (comments, flow style, backup) is not cheap. The README says how to add Baton by hand
  (`goose session --with-extension "baton:node .../mcp.js --agent goose"`, per `goose-cli-commands.md`), not run.
- Not known from source: whether a Goose session already open re-reads the hints files (the docs say "at session start");
  the brief and the printed line say to start a new session. Not read: the sessions of Goose's gateway/ACP integrations
  beyond what `sessions.db` lists, undo of an edit, images, MCP extensions' own file tools (only the developer
  extension's), `GOOSE_PATH_ROOT` set only in the app's own launcher.
- `@path` mentions in a brief are expanded by Goose when the file exists in the repository (in its prompt only).
- Goose has a `type: acp` session path and a v2 release line (tags `v2.0-rc`); only v1.64.0 was read.

## Tests

Run in a scratch copy under `~/.cache/vibe-r19/baton-goose`, through the heavy queue, Node 20.19.4 (macOS, `sqlite3` command as the
SQLite reader), machine load 110-165 during the runs:

- New: `goose-session.test.ts` (8 tests: the story from `sessions.db` with a sub-agent and unlisted sessions, an older schema with
  millisecond times and a database given by path, pre-1.10 `.jsonl`, no folder, data folder per platform, times and the todo
  checklist, the briefs, `.goosehints` / `AGENTS.md` / `.baton/handoff.md` and git), one end-to-end test in
  `session-handoff.test.ts` (Goose to Codex, Claude Code to Goose in the three places), one `formatFor` line.
- `npm test -w code`: 299 tests, 295 pass, 3 skipped (the baseline's), 1 failed: `robustness.test.ts` "baton_gallery reports the real
  inbox total" timed out reaching its hub under load (31 s); alone it passes. Baseline 287 + 3 skipped, plus 9 new = 296 passing.
  A first run, before `npm run build` had finished in the scratch copy, had 7 failures from a missing `code/dist` and a stale
  `backend/dist`, none about Goose.
- `npm run typecheck -w code`: clean.
- `npm run try`: exit 0 after a full build, Goose leg steps 27 and 28 included (Goose to Codex with the plan, exit codes and the open
  question; Claude Code to Goose as `.goosehints`, git sees nothing). An earlier run stopped at step 28 with exit 1 and no stderr
  shown (the helper's 60 s command limit under load is the likely cause; the same run passed when repeated). The helper now shows
  the first lines of stderr when a command fails.
- Not run: `npm test` for backend and frontend (not touched), the browser tests, Windows (paths are built with `path`, the data folder per
  platform is unit-tested, nothing else is platform specific), Node 22+ (`node:sqlite` branch shared with OpenCode's reader).

## After the rebase onto main a975347 (VS Code Copilot Chat)

16 files conflicted (lists, brief formats, README tables, the try script); both agents are kept everywhere. In the try script the Goose
steps are labelled "Goose (a)" and "Goose (b)", beside the VS Code (a) and (b) of the other branch, and the hub steps are 27 and 28
as on main. Through the heavy queue, scratch copy, Node 20.19.4: `npm run build` exit 0; `npm run typecheck -w code` exit 0;
`npm test -w code` 310 tests, 307 pass, 3 skipped, 0 failed (includes `session-handoff.test.ts` with both the VS Code and the Goose
end-to-end tests); `npm run try` exit 0 (Goose and VS Code legs included).
