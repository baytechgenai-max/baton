# 2026-12-21 round 11: Cursor sessions in a handoff (branch `r11/baton-cursor`)

Cursor is a large share of coding-agent users. Until now `baton handoff --from-session` read only
Claude Code and Codex sessions, and `baton resume` wrote the brief only as AGENTS.md or CLAUDE.md.

## What changed

- **Reading Cursor sessions** (`code/src/session.ts`, `CursorSession`). Cursor's agent (the editor's
  Agent and `cursor-agent`) keeps one transcript per chat in
  `~/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl`; `<folder>` is the workspace path
  with each run of non-alphanumerics turned into one `-`. `findSessions` lists them next to Claude
  Code's and Codex's, newest first; `--from-session cursor` picks Cursor's newest, as `claude-code`
  and `codex` already did; a path to a transcript is recognised by its first line. Sub-agent
  transcripts (`subagents/`) are not sessions. `BATON_CURSOR_DIR` replaces `~/.cursor` (tests, sandboxes).
- **What the brief takes from it**: the plan from `CreatePlan` and `TodoWrite` (merged by to-do id;
  `merge: false` replaces; cancelled to-dos dropped), files from `StrReplace`, `Write`, `ApplyPatch`
  (the patch envelope) and `Delete`, every `Shell` command, open questions (`AskQuestion` with no tool
  call after it, and question sentences in the last message), prompts from `<user_query>` (only with
  `--prompts`), times from Cursor's `<timestamp>` to the minute. Cursor's transcript holds no tool
  results, so: no command is called passed or failed; they go in a new brief field `unrecorded`, shown
  as "outcome not recorded by Cursor"; edits are listed as asked for (the receiving brief says the
  working tree is what counts); files a command may have written are not read off its command line
  (git's uncommitted list has them, as "not traced to the session").
- **Labels**: published as `<user>/cursor`; a Cursor session goes to `codex` unless `--to` says otherwise.
- **Receiving as Cursor** (`baton resume --agent cursor`, or a handoff sent `--to cursor`): picked up as
  `<user>/cursor`, and the brief is also written to `.cursor/rules/baton-handoff.mdc` with
  `alwaysApply: true`. Cursor's rules page (read 2026-12-21): project rules are `.mdc` files in
  `.cursor/rules/` (a plain `.md` there is ignored by the editor), an `alwaysApply: true` rule is
  included in every chat, and the Terminal UI reads them too; AGENTS.md is the plain alternative but
  is the repository's own file, so Baton does not write it. The rule path goes into the repository's
  `info/exclude` (shared by worktrees): never committed, never in a later handoff's code state, and an
  in-place pickup still matches byte for byte. A tracked file of that name is not overwritten.
  `--format cursor` and `baton_resume`'s `format: "cursor"` give the same text.
- **`npm run try`**: steps 6 to 8 are new: a synthetic Cursor transcript in the sandbox, handed to Codex
  by name (`--from-session cursor`) and picked up in place (the AGENTS.md brief with the commands marked
  "outcome not recorded by Cursor"), then a Codex session handed to Cursor, whose `baton resume` writes
  the rule; the hub steps are now 9 and 10.

## Shapes, checked read-only

The parser follows Vibe Atlas's Cursor reader (`backend/src/cursor-session.ts` there; nothing imported).
Tool names and input field names were counted, nothing else read, over the local Cursor transcripts:
`TodoWrite { merge, todos: [{ id, content?, status }] }` (statuses pending, in_progress, completed,
cancelled), `CreatePlan { name, overview, plan, todos: [{ id, content }] }`,
`AskQuestion { title?, questions: [{ id, prompt, options }] }`, `Shell { command, working_directory?, ... }`,
`ApplyPatch` with a string input; line kinds `{ role, message }` and `turn_ended`. The synthetic
transcripts in the tests and the try use these shapes. No real agent ran and no account was used.

## Gates

At `nice -n 19`, from a copy under the cache folder, load 13 to 48:

- `npm run verify`: exit 0, 11.1 s (concurrent); `npm run verify -- --serial`: exit 0, 27.5 s.
  Backend 110/110, frontend 73/73, code **115/115** (+5), gallery DOM 7/7, web UI e2e ok, MCP App e2e
  ok, `check:pack` ok, typecheck ok, `npm run try` ok (2.2 s, now ten steps).
- On `main`'s `code/src` with the new tests: `session.test.ts` cannot load (no Cursor exports), the
  Cursor end-to-end test fails, and `npm run try` stops at step 6 ("did not do what it should").

## Not done

- Not run inside Cursor (or Claude Code, Codex): Cursor reading the rule is from its documentation.
- A Cursor workspace opened on a folder inside the repository is not found (the transcript does not
  name its folder, and the project name cannot be reversed).
- A receiver older than this change finds no brief in a Cursor handoff (`agent: "cursor"` is refused
  by its check); the code state still resumes.
