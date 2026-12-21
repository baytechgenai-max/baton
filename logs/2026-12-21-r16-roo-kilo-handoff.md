# 2026-12-21 round 16: Roo Code and Kilo Code in a handoff, both ways (branch `r16/baton-roo`)

After Aider (round 16) and Cline (round 15): `baton handoff --from-session` read eight agents' sessions and
`baton resume` wrote briefs for eight. Roo Code (`rooveterinaryinc.roo-cline`) and Kilo Code
(`kilocode.kilo-code`), the two best-known Cline forks, are the ninth and tenth, with `--from-session roo|kilo`,
`baton resume --agent roo|kilo` and the handoff `--to roo|kilo`, published as `<user>/roo` and `<user>/kilo`.

Neither product, VS Code nor any other agent was installed, run or signed in to; no real task or session was
captured. Fixtures are written by hand from the sources' types.

## Sources

- Vibe Atlas's readers and its log (`backend/src/roo-session.ts`, `backend/tests/roo-recap.test.ts`, the Kilo
  flavour in `backend/src/opencode-session.ts`, `logs/2026-12-21-r16-roo-kilo.md`). Adapted with attribution in the
  comments; nothing imported, nothing changed in that repository.
- Roo Code, github.com/RooCodeInc/Roo-Code, tag `v3.54.0` (commit 27001b2) and `v3.35.0` (bb39bdb, XML tool calls),
  and Kilo Code, github.com/Kilo-Org/kilocode, tag `v7.10.0` (e615748): the shallow clones Atlas had already made in
  a scratch folder (`~/.cache/vibe-r16/src/{roo,roo-old,kilo}`), read only, never run. Read here beyond what Atlas
  cites, for the rules and the calling agent: Roo `src/core/prompts/sections/custom-instructions.ts`,
  `src/services/roo-config/index.ts`, `src/core/task/Task.ts` (`attemptApiRequest`),
  `src/integrations/terminal/Terminal.ts`, `src/core/tools/{UpdateTodoListTool,AskFollowupQuestionTool,ExecuteCommandTool}.ts`,
  `src/core/prompts/tools/native-tools/update_todo_list.ts`; Kilo `packages/opencode/src/session/instruction.ts`,
  `session/prompt.ts`, `config/config.ts`, `config/paths.ts`, `kilocode/config/config.ts`, `kilocode/cli/setup.ts`,
  `kilocode/rules-migrator.ts` and its `docs/rules-migration.md`, `packages/kilo-docs/pages/customize/custom-rules.md`.

## Reading

### Roo Code (`code/src/roo-session.ts`, new)

Where: VS Code's `User/globalStorage/<id>` for each id Roo has used (`rooveterinaryinc.roo-cline`, `roo-code`,
`roo-code-nightly`, `roovscode.roo-cline`, `roo-code`) in Code, Code - Insiders, VSCodium, Cursor and Windsurf, and
the Roo CLI's `~/.vscode-mock/global-storage`. `BATON_ROO_DIR` (ours) replaces all of them. Files and shapes as in
Atlas's log: `tasks/<id>/api_conversation_history.json` (Anthropic messages with `ts`), `ui_messages.json`,
`history_item.json`, `tasks/_index.json`; native `tool_use` calls (3.54) and the XML era (3.35, best effort).

What the brief carries:

- Plan: `update_todo_list { todos }`, the last call that ran, `[ ]` pending, `[-]` in progress, `[x]` done (the
  source's `parseMarkdownChecklist`); what the person edited is the list (the result then starts `User edits todo:`);
  a declined or failed update is skipped. `planTool` "the Roo Code to-do list (update_todo_list)".
- Files: `write_to_file`, `apply_diff` (also the XML multi-file `<args>`, a file the result says was not approved is
  skipped), `edit`, `edit_file`, `search_replace`, `search_and_replace`, `insert_content`, `apply_patch`, once the
  result shows they applied; `operation: "created"`, an empty `old_string` in `edit_file` and `*** Add File` mark new
  files; `No changes needed`, a refusal, `is_error` and a call with no result changed nothing.
- Commands: `execute_command`, with the code from `Exit code: N` in the result. "Outcome not recorded by Roo Code":
  `Exit code: <undefined, notify user>`, `Command is still running...`, no result. Never ran (left out): a refusal,
  `Working directory '...' does not exist`, a shell-integration error, `is_error`. A signal and the user-set timeout
  are failures with no code.
- Open questions: `ask_followup_question` with no result, refused or interrupted, cleared when the agent goes on
  with another tool; questions in a last `attempt_completion` nobody replied to.
- Prompts: UI `say: text` (the first message, the task) and `user_feedback`; else `<task>` / `<user_message>` /
  `<feedback>` text blocks of the API file. Reasoning, outputs and file bodies are never kept (LEAK markers in the
  fixtures).
- Delegation: a task with `parentTaskId` (`new_task`) is not listed; its files and commands are read with the
  parent's, its own first message, plan and questions are not.
- Folder: `workspace` in `history_item.json` / `_index.json`, else the first message's `# Current Workspace Directory
  (...) Files`. A task given by path is told apart from Cline's (same file names) by its storage folder, a
  `history_item.json` beside it, or a first message with a `ts` or that heading.

### Kilo Code

- Kilo 7 is a fork of OpenCode: `code/src/opencode-session.ts` gained an `OpenCodeFlavor` (`OPENCODE_FLAVOR`,
  `KILO_FLAVOR`: data folder `kilo`, `kilo*.db`, `$KILO_DB`, `$BATON_KILO_DIR`, agent `kilo`), and the shell block
  regexes take `<shell_metadata>` as well as `<bash_metadata>`. `findOpenCodeSessions(root, env, flavor)`,
  `opencodeDir(env, flavor)`; OpenCode's own calls are unchanged.
- Its earlier extension (4.x to 5.x, a Roo fork, same extension id) left tasks in `kilocode.kilo-code`'s globalStorage:
  read as Roo tasks, labelled Kilo Code. Its own result texts are not in the sources: assumed to be Roo's (as in
  Atlas). `BATON_KILO_DIR` is both Kilo 7's data folder and the earlier extension's storage folder (tests).
- `SessionAgent` is now ten values; `findSessions` lists all three Kilo/Roo sources newest first;
  `unreadableBy` is now built from OpenCode, Cline and Kilo (Kilo's `kilo.db` with no SQLite reader says so the way
  OpenCode's does).

## Writing: where each reads its rules (`baton resume --agent roo|kilo`)

### Roo Code: `.roo/rules/baton-handoff.md`

From the source (v3.54.0 `custom-instructions.ts`, `Task.attemptApiRequest`): every model request rebuilds the
custom instructions from every file (any extension except cache and system files, subfolders too, in file-name
order) of `~/.roo/rules/` and the project's `.roo/rules/`; only when none of those folders has a file does it fall
back to ONE of `.roorules` / `.clinerules` (a file; a folder reads as empty); AGENTS.md (or AGENT.md) and
`AGENTS.local.md` are loaded beside them whatever the rules folders hold (`useAgentRules`, default on). So the brief
is `.roo/rules/baton-handoff.md`, applied from the next message, with the repository's rules and AGENTS.md untouched
(the output names them).

The one catch, found in the source: a repository with only a `.roorules` or `.clinerules` file would stop having it
read the moment a `.roo/rules/` file appears. Never displace the repository's rules: then the brief goes to
`AGENTS.local.md` (Roo reads it even when there is no AGENTS.md), and the output says why. An existing
`AGENTS.local.md` of the person's, a tracked file of either name, or a file Baton did not write: left alone, the
brief is printed, and the error says that putting it in `.roo/rules/` would hide the legacy file. Listed in
`.git/info/exclude`. `~/.roo/rules` content (read from `$HOME`) counts as already hiding a legacy file.

The calling agent: Roo's terminals set `ROO_ACTIVE=true` (`integrations/terminal/Terminal.ts`), so
`baton resume` run by Roo says "applies from your next message"; the MCP client name is `Roo Code`.

### Kilo Code 7: AGENTS.md, else `BATON-HANDOFF.md` in `kilo.json` `instructions`

From the source (v7.10.0 `session/instruction.ts`, `prompt.ts`): the loader reads the first of `AGENTS.md`,
`CLAUDE.md`, `CONTEXT.md` found from the folder it starts in up to the worktree top (again for every step), plus the
files `instructions` in the merged config names (`kilo.jsonc`, `kilo.json`, `opencode.jsonc`, `opencode.json`, also
in `.kilo/`, `.opencode/`; a project config's relative paths are confined to the project). Exactly OpenCode's logic:
`writeOpenCodeInstructions(repo, text, 'kilo')` writes AGENTS.md when the checkout has none of the three, else
`BATON-HANDOFF.md` named in `instructions` of `kilo.json` (made with Kilo's `$schema`, else `.kilo/kilo.json`; a tracked
config or one with comments is not changed, `todo` says what to add). The setting is read with the config at start; AGENTS.md at
the next message (the output says so).

Not used: `.kilocode/rules/*.md` (the documented backward-compatible location; the legacy migrator injects it into
`instructions` at start-up only, so it would not apply to a running session) and `.kilo/rules/` (only loaded when
`instructions` names it). The calling agent: Kilo 7 sets `KILO=1` (`kilocode/cli/setup.ts`) and also `OPENCODE=1`
(`index.ts`): `callingAgent` now says `kilo` when `KILO=1`, not `opencode` (and `roo` for `ROO_ACTIVE=true`); its MCP
client name is `kilo`.

Brief formats `roo` (to-dos `- [x]`, `- [-]` in progress, `- [ ]`, for `update_todo_list`) and `kilo` (OpenCode's, to-dos
for `todowrite`), `formatFor('roo', 'Roo Code', 'roo-code')`, `formatFor('kilo', 'Kilo Code', 'kilocode')`. Roo's and
Kilo's project `mcp.json` (`.roo/mcp.json`, `.kilocode/mcp.json`) joined the untracked files a handoff never
carries as code (they can hold keys).

## Checks

- Baseline after the rebase (main at c618588 = this branch's start): `npm test -w code` 236 pass, 1 skip (in a copy
  under `~/.cache/vibe-r16/baton-roo`, `npm ci` and `npm run build -w backend -w code` there; the CLI tests need a
  current `code/dist`).
- After: 250 tests, 249 pass, 0 fail, 1 skip (+13: `code/test/roo-session.test.ts` has 11 (the story, an edited
  to-do list, the XML era, delegation, finding by folder, the earlier Kilo extension, Kilo 7 from JSON files, Kilo 7's
  `kilo.db` / `kilo-<channel>.db` / `$KILO_DB`, the briefs and the calling agent, the Roo rules writer, the Kilo
  writer), and two end-to-end tests in `session-handoff.test.ts`: Roo to Codex and Claude Code to Roo (with a
  `.roorules` fallback), Kilo to Codex and Claude Code to Kilo). Fixtures: `code/test/roo-fixtures.ts`; Kilo 7's reuse
  the OpenCode 1.x story with `<shell_metadata>`.
- `npm run typecheck` (all workspaces) and `node infra/check-scripts.mjs` clean; `npm run try` passes with steps 21 to
  24 (Roo to Codex, Claude Code to Roo, Kilo to Codex, Claude Code to Kilo; the hub steps are now 25 and 26).
- Isolation: `run-tests.mjs` sets `BATON_ROO_DIR` / `BATON_KILO_DIR` to folders that do not exist and clears
  `KILO_DB`; the e2e tests use a temp HOME (`~/.vscode-mock/global-storage` and `~/.local/share/kilo` under it, not
  platform paths); the infra sandboxes set both. Paths in expectations are built with `path`; no CRLF assumptions.
- Not run: `npm run verify`, `npm run check:pack` (machine load stayed above 50); no browser.

## Not covered

- Roo's `customStoragePath`, VS Code's state database (older versions' task list), checkpoints, MCP calls,
  `generate_image`, `skill`, `read_command_output`; a multi-file native `apply_patch`'s per-file result.
- Kilo 7's other stores (Agent Manager worktree pools, cloud sessions) and v2 tables (`session_message`; 7.10 writes
  the v1 tables). The earlier Kilo extension's own result texts are assumed to be Roo's.
- `mcp-config --client roo|kilo` (not asked); `baton resume` for Kilo's older extension's `.kilocode/rules/`.
- Not seen on a real install: every shape follows the source.
