# 2026-12-22 round 19: Continue in a handoff, both ways (branch `r19/baton-continue`)

After the Zed, VS Code Copilot Chat and Goose rounds: `baton handoff --from-session` read thirteen agents' sessions; it now reads Continue's too
(continue.dev: the VS Code and JetBrains extensions and the `cn` CLI), and `baton resume --agent continue` writes the brief
where Continue reads project rules. Continue and every other agent were not installed, run or signed in to; no real
Continue folder was read (every test and manual run set `CONTINUE_GLOBAL_DIR` and HOME to scratch folders). Source:
Continue's public repository, github.com/continuedev/continue, tag `v2.1.0-vscode` (b238c1f, 2026-06-18; the newest
tag with the extension code; the CLI is in the same tree, `extensions/cli`), read in a sparse clone under `~/.cache`. Baton's
reader is its own (`code/src/continue-session.ts`), not adapted from Vibe Atlas's sibling reader.

## Reading (`code/src/continue-session.ts`)

- Where (`core/util/paths.ts`, `core/util/history.ts`): `<home>/sessions/<id>.json` and the list
  `<home>/sessions/sessions.json` (`[{ sessionId, title, dateCreated (ms as a string), workspaceDirectory, messageCount }]`,
  oldest first; entries with a `session_id` are the pre-1.0 format and Continue itself skips them). `<home>` is
  `$CONTINUE_GLOBAL_DIR` (a relative one resolved against the working directory), else `~/.continue`. The `cn` CLI writes
  the same files through the same `HistoryManager`; its own `loadSession` lists `*.json` but `sessions.json`, so Baton also
  reads a session file the list does not name.
- Working directory: `workspaceDirectory` is `window.workspacePaths[0]` in the extension, which is
  `vscode.workspace.workspaceFolders[].uri.toString()` (`extensions/vscode/src/ContinueGUIWebviewViewProvider.ts`): a
  folder URI (`file:///home/me/app`, `file:///c%3A/Users/me/app`; a remote window's is `vscode-remote://...`); `cn`
  writes `process.cwd()`, a path. Both are handled (percent-decoding, the Windows drive letter). Only the first workspace
  folder of a multi-root window is recorded.
- Shapes (`core/index.d.ts`): `Session { sessionId, title, workspaceDirectory, history, mode?, usage? }`; each `history`
  item is `{ message, contextItems, toolCallStates?, ... }`; an assistant item with tool calls carries
  `toolCallStates: [{ toolCallId, toolCall: { function: { name, arguments } }, status, parsedArgs, output: [{ content,
  status? }] }]`, status `generating | generated | calling | errored | done | canceled`. The extensions add a `tool`
  message after each call (`gui/src/redux/thunks/streamResponseAfterToolCall.ts`); `cn` records results only in
  `toolCallStates` (`ChatHistoryService.addToolResult`). Both are read.
- Tools: extensions (agent mode, `core/tools/builtIn.ts`): `edit_existing_file`, `single_find_and_replace`, `multi_edit`
  (`filepath`), `create_new_file` (`filepath`, `contents`), `run_terminal_command` (`command`, `waitForCompletion`),
  `read_file`, ...; `cn` (`extensions/cli/src/tools`): `Edit`, `MultiEdit` (`file_path`), `Write` (`filepath`), `Bash`
  (`command`), `Checklist` (`checklist`: the markdown list is the result too), `AskQuestion` (`question`, `options`).
- Files: those edit tools, once the status is `done`; canceled, errored, waiting for approval (`generated`) or started
  (`calling`) are not counted. `create_new_file` is created, the rest edited.
- Plan: `cn`'s last `Checklist` that ran (`- [ ]` / `- [x]`). The extensions have **no plan or to-do tool** (checked
  across `core/tools/definitions/*`), so none from them.
- Commands, with the exit code only where Continue records it (never guessed):
  - extensions: the terminal tool's output item `status` (`core/tools/implementations/runTerminalCommand.ts`): `Command
    completed` is exit 0 (a command killed by a signal gets it too, `!code`), `Command failed with exit code N` is N,
    `Command failed with: ...` failed to start (no code), the background and timeout statuses are "not recorded".
  - `cn`: `extensions/cli/src/tools/runTerminalCommand.ts` rejects with `Error (exit code N): <stderr>` only when the exit
    code is non-zero **and** stderr is non-empty; a non-zero exit with empty stderr is returned as a normal result. So a
    normal result does not prove the command passed and is "outcome not recorded by Continue"; an error result carries
    N. This makes most of `cn`'s commands "not recorded"; that is the honest reading of what it keeps.
  - Not runs: `canceled` (refused by the person, or blocked by policy) and calls that never left `generating` /
    `generated`. Started with no end (`calling`): not recorded.
- Questions: `cn`'s `AskQuestion` calls whose status is not `done`, and question sentences in the agent's last message
  after the last prompt.
- Never kept: outputs, file contents, context items (files the person attached), reasoning (`thinking`), system messages.
- Limits: no per-message timestamps exist, so a brief's span is the list's `dateCreated` to the file's mtime; an edit
  applied from a chat code block ("Apply") and `cn` sub-agent runs leave no tool call in the session; the MCP tools
  Continue calls are not read.
- Wiring: `SessionAgent` `continue` (label "Continue"); `findSessions` adds `findContinueSessions`; `pickSession` takes a
  `<id>.json` (told apart by `sessionId` + `history`; before the Cline/Roo task-file checks); `--from-session continue`;
  auto-detection (newest of any agent); `formatFor` / `knownAgent` match `continue*` (the MCP clients call themselves
  `continue-client` and `continue-cli-client`); published as `<user>/continue`.

## Resuming (`baton resume --agent continue`, `writeContinueRules`)

- Continue reads project rules from `.continue/rules/*.md` (docs `customize/deep-dives/rules.mdx` at the tag: "create a
  folder called `.continue/rules` at the top level of your workspace", "rules files are loaded in lexicographical
  order"; `core/config/markdown/loadMarkdownRules.ts` for the extensions, every workspace folder plus `~/.continue/rules`;
  `extensions/cli/src/systemMessage.ts` for `cn`: `<cwd>/.continue/rules` and `~/.continue/rules`, always-applied ones).
  Also, at the workspace top, the first of `AGENTS.md`, `AGENT.md`, `CLAUDE.md`. Frontmatter (`packages/config-yaml`
  `markdownToRule`): `name`, `description`, `globs`, `regex`, `alwaysApply`, `invokable`; `alwaysApply: true` puts it in
  every chat, agent and edit request (not autocomplete). Created files make the extension reload its config
  (`core/core.ts` `files/created`); `cn` reads rules at start.
- So the brief is `.continue/rules/baton-handoff.md` with `name`, a one-line `description` and `alwaysApply: true`
  (nothing from the session in the frontmatter), then Baton's marker line and the brief. It sits beside the repository's own
  rules and AGENTS.md, which are never touched, so unlike Zed no case needs a fallback file. The rules folder is walked
  with `ide.listDir` and only the `.gitignore` / `.continueignore` files inside it, so `.git/info/exclude` (where Baton
  lists the file; never committed, never handed on) does not hide it.
- Never overwritten: a file of that name that git tracks, or that Baton did not write (marker in its first lines),
  stays; an error is shown and the brief is printed. The printed line names the repository's own rules it is read beside.
  `cn` looks in its working directory: the line and the README say to start it in the repository's top folder.

## Tests and gates

- `code/test/continue-session.test.ts` (6 tests) with `code/test/continue-fixtures.ts`: an extension session (folder URI)
  and a `cn` session, every command ending, edits by status, plan, questions, no leaks; finding by `sessions.json`, by
  file, a URI or a path, other folders, old-format entries; where the folder is (env, relative, `~`); the brief and its
  frontmatter; `writeContinueRules` (own rules, tracked, foreign file, subfolder). `session-handoff.test.ts` gains the
  end-to-end Continue test (Continue to Codex with exit codes where recorded, Claude Code to Continue as a rule kept out of
  git beside an AGENTS.md). `run-tests.mjs` points `CONTINUE_GLOBAL_DIR` at a folder that does not exist. Paths are built
  with `path` and `pathToFileURL`; the Windows drive-letter URI is tested by its expected `path.resolve`.
- `npm run try`: legs Continue (a) (Continue to Codex) and Continue (b) (Claude Code to Continue), labelled as the VS Code
  and Goose legs are; the hub steps keep 27 and 28. They run on any Node (plain JSON).
- Gates (Node 20.19.4, through the heavy queue, in a scratch copy with built `backend/dist` and `code/dist`), after the
  rebase onto main (VS Code Copilot Chat and Goose): build and typecheck clean; `npm test -w code` 317 tests, 313 pass, 3
  skip, 1 fail: `tls.test.ts` "baton up --tls prints one line ..." timed out under a machine load of 100 to 150, and
  passes (the file's 11 tests) run alone. `npm run try` exits 0: legs Continue (a) and (b) pass after the VS Code and
  Goose legs (Zed's legs are skipped on Node 20, as before). This round adds 7 tests (6 + 1 end-to-end).
