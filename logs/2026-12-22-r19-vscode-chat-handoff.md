# 2026-12-22 round 19: GitHub Copilot Chat in VS Code in a handoff, both ways (branch `r19/baton-vscode-chat`)

After Zed (round 17): `baton handoff --from-session` read eleven agents' sessions; it now reads the chats of Copilot
Chat in VS Code (agent mode) too (twelve), and `baton resume --agent vscode` writes the brief where VS Code reads custom
instructions. VS Code and every other agent were not installed, run or signed in to; no real VS Code folder was read
(every test and manual run set `BATON_VSCODE_DIR` and HOME to scratch folders). The format was established from public
source only (the sources are cited below, fetched with plain HTTP, nothing signed in):

- github.com/microsoft/vscode, tag `1.151.1` (commit 5333c1d, the newest release at the time), under
  `src/vs/workbench/contrib/chat/common/`: `model/chatSessionStore.ts`, `model/chatSessionOperationLog.ts`,
  `model/objectMutationLog.ts`, `model/chatModel.ts`, `chatService/chatService.ts`, `tools/toolInvocationSummary.ts`,
  `tools/builtinTools/manageTodoListTool.ts`; `src/vs/workbench/contrib/terminalContrib/chatAgentTools/browser/tools/
  runInTerminalTool.ts`; `src/vs/platform/environment/node/userDataPath.ts`, `environment/common/environmentService.ts`,
  `storage/electron-main/storageMain.ts`; for instructions `chat/common/promptSyntax/config/promptFileLocations.ts`,
  `utils/promptFilesLocator.ts`, `computeAutomaticInstructions.ts`, `chat/common/chatService/chatServiceImpl.ts`.
- github.com/microsoft/vscode-copilot-chat, tag `v0.43.0`: `src/extension/tools/common/toolNames.ts`,
  `src/extension/tools/node/createFileTool.tsx`.
- github.com/VSCodium/vscodium `prepare_vscode.sh` (product names), and VS Code's documentation page on custom
  instructions (code.visualstudio.com/docs/copilot/customization/custom-instructions).

The reader is written from that source alone. A sibling agent adds a reader to Vibe Atlas in parallel; none of its code
is used and Atlas was not changed.

## Reading (`code/src/vscode-session.ts`)

- Where: `<user data>/User/workspaceStorage/<hash>/chatSessions/<session id>.jsonl` (VS Code 1.109+: "`>=1.109` append
  log" in `getStorageLocation`) or `<id>.json` (before 1.109, a flat JSON file). `<hash>/workspace.json` is
  `{ "folder": "<uri>" }` or `{ "workspace": "<uri of a .code-workspace>" }` (`ensureWorkspaceStorageFolderMeta`). The user
  data folder is `<app data>/<product name>` (`getDefaultUserDataPath`: `~/Library/Application Support`,
  `$XDG_CONFIG_HOME` or `~/.config`, `%APPDATA%`): `Code`, `Code - Insiders`, `VSCodium`, `VSCodium - Insiders`, `Code - OSS`.
  `BATON_VSCODE_DIR` replaces all of them (also the way to name a `--user-data-dir` or portable install).
  A window with no folder keeps chats in `globalStorage/emptyWindowChatSessions/`: not found from a folder, but a path
  given to `--from-session` reads them. Releases from before the `chatSessions` folder kept chats in the workspace's
  `state.vscdb` (`migrateDataIfNeeded`): not read.
- The log (`objectMutationLog.ts`): one JSON entry per line: `{kind:0,v}` first, then `{kind:1,k,v}` set, `{kind:2,k,v,i}`
  push (with `i`: the array is cut to `i` first), `{kind:3,k}` delete. Replayed exactly as `read()` does; a line that
  is not JSON ends the replay (a crash-truncated log still gives what came before). The `.json` file holds the same object.
- Chats found for a checkout: the workspace's folder (or one folder of a multi-root `.code-workspace`, read as JSONC) is the
  checkout or inside it; remote folders (`vscode-remote://`) are not on this disk and are left out; a chat with no request
  (VS Code leaves the file of a chat opened and not used) is left out; a chat with both files is listed once, by the
  newer. Found by path as well (`--from-session <file>`), told by its folder or its first entry.
- Prompts: `message.text` of each request; requests flagged `shouldBeRemovedOnSend` (the person went back past them) and
  `isSystemInitiated` ones are not the person's prompts, and the first kind's edits are not counted.
- Plan: **the todo tool is there.** `manage_todo_list` puts `{ kind: "todoList", todoList: [{ id, title, status:
  not-started | in-progress | completed }] }` in the tool invocation's `toolSpecificData` (`manageTodoListTool.ts`,
  `prepareToolInvocation`); every call carries the whole list, so the last one is the plan. Its input as the model gave it
  is not kept; this is what VS Code keeps.
- Files: edit parts, in order: `textEditGroup` and `notebookEditGroup` (with at least one edit in them; an empty group only
  marks the end), `externalEdit` (`editKind` create | delete | rename | edit), `workspaceEdit` (`oldResource`/`newResource`:
  deletion, creation or rename); the create tool (`copilot_createFile`/`create_file`) names its file in
  `pastTenseMessage` (`Created [](file:///...)`, also in its `uris` table) and is "created" whatever an edit part
  says; a tool whose `summary` is `edit` with resources, when it did not fail. A tool that failed (`resultError`, summary
  `failed`) or never ran (`isConfirmed` `{type: 0 | 5}` or `false`, summary `denied | skipped | blockedByHook`) counts for
  nothing. URIs are `UriComponents`: `fsPath` when it is absolute here, else `path` through `fileURLToPath`; anything that
  is not a file (remote, `untitled:`, `git:`) is ignored.
- Commands (`toolSpecificData.kind === "terminal"`): what ran is `commandLine.userEdited ?? toolEdited ?? original`
  (`runInTerminalTool.ts` line 1910). `terminalCommandState.exitCode` is the exit code, recorded when the run ended with
  one. No exit code (no shell integration, still running, background), or `-1` (what VS Code writes when the person stopped
  the run: `CancellationError` branch), or a run still incomplete when saved: "outcome not recorded by Copilot Chat in VS
  Code". A refused or skipped run is left out. A real exit code of -1 (Windows) cannot be told from a stop: listed as not recorded.
- Open questions: `questionCarousel` parts of the last turn that are neither used nor answered (`isUsed`, `data`), plus
  question sentences in the last turn's text.
- Not known / not read: a command's output and the model's tool arguments (not kept), whether the person undid an edit
  afterwards (the chat has the edits that were offered), `multiDiffData` summaries, the Plan agent's `planReview`, thinking,
  images, chats of remote windows, chats in `state.vscdb` of old releases, other chat participants' sessions that VS Code lists
  in the same panel (Copilot CLI sessions are Copilot CLI's: `copilot` reader).

## Writing (`baton resume --agent vscode`)

VS Code reads custom instructions from `.github/copilot-instructions.md` or `AGENTS.md` (project instructions; CLAUDE.md
too), and `.github/instructions/*.instructions.md` with an `applyTo` pattern (documentation, "custom instructions": "Copilot
`.github/copilot-instructions.md` or `AGENTS.md`"; "save it as `.github/instructions/python-tests.instructions.md`"). Source
at 1.151.1: `DEFAULT_INSTRUCTIONS_SOURCE_FOLDERS` starts with `.github/instructions`; `resolveFilesAtLocation` lists the folder
through the file service (so a `.git/info/exclude` entry does not hide the file); `_matches` attaches a file whose `applyTo`
is `**` "even if no files are attached"; `chatServiceImpl.ts` builds the instructions with `ComputeAutomaticInstructions.collect`
for each request, so a chat already open reads the brief with its next message.

**That is the path Baton already writes for Copilot CLI, `.github/instructions/baton-handoff.instructions.md` with
`applyTo: "**"`, so it is reused as it is** (same file, same function `writeCopilotInstructions`, kept out of git through
`.git/info/exclude`, never over a file git tracks or Baton did not write). Only the brief's heading and to-do wording differ
(`vscode` format: "for Copilot Chat in VS Code", the todo tool `manage_todo_list`), and the line printed names VS Code. The
repository's own copilot-instructions.md and AGENTS.md sit beside it and are left alone.

Wired in: `--from-session vscode`, `--to vscode`, `--format vscode`, `formatFor`/`knownAgent` (`vscode`, `Visual Studio Code`
(VS Code's MCP client name is `productService.nameLong`, `mcpServerRequestHandler.ts`), `VSCodium`, `Code - OSS`), the MCP
`baton_resume` `format` enum, `SessionAgent`/`AGENT_LABEL` ("Copilot Chat in VS Code"), auto-detection in `findSessions`,
`pickSession` for a chat file path, the published label `<user>/vscode`. `baton mcp-config --client vscode` already named it
`vscode`, so the label and the format agree.

## Gates

- `npm test -w code` (through the heavy queue, built first with `npm run build`): Node 20.19.4, 301 tests: 298 pass, 3 skip,
  0 fail (baseline 287 pass + 3 skip: ten new reader tests in `vscode-session.test.ts` and one end-to-end handoff in
  `session-handoff.test.ts`). A first run had two failures, `cli.test.ts` "join, push, inbox..." and `connect.test.ts` "--write
  for every client": both are 75 s hub timeouts while the machine's load was over 120 (the heavy queue paused the job
  twice); they passed on the rerun. The first run before the build also failed the CLI tests that need `dist/` and the
  "backend/dist is older than backend/src" check, because the scratch copy had no build: not related to this work.
- Tests never read a real VS Code folder: `run-tests.mjs` points `BATON_VSCODE_DIR` at a missing folder, the end-to-end home
  sets it too, the try runner, `export-demo` and `git-install-check` sandboxes set it. Paths are built with `path` and
  `pathToFileURL` (Windows CI was not run here).
- `npm run typecheck` clean (both tsconfigs, run as `tsc -p tsconfig.json --noEmit` and `tsc -p tsconfig.test.json` in `code/`).
- `npm run try` clean on Node 20: a VS Code leg (labelled "VS Code (a)" and "(b)", not numbered, so the Goose and Continue legs
  do not collide on step numbers: VS Code chat to Codex with the plan and exit codes; Claude Code to VS Code, the brief in
  `.github/instructions/baton-handoff.instructions.md` beside the project's AGENTS.md, git sees neither). The Zed leg was skipped
  on Node 20 as before.
- The work ran in a scratch copy (`~/.cache/vibe-r19/baton-vscode-chat`) with the dependencies of an earlier scratch install;
  files were copied back to the worktree by editing there first.

## Limits

No real VS Code chat was seen; the shapes are the source's (tag 1.151.1: a newer release may add parts the reader ignores).
VS Code collects instructions per request in source; this was not watched happen. The reader keys on `toolSpecificData`
shapes and tool ids (`copilot_createFile`); a tool that records its file elsewhere is not seen. If VS Code was opened on a
subfolder of the repository, it reads `.github/instructions` from that folder, not the repository top (Baton writes at the
top). Remote and dev-container windows are not read. The extension's own Copilot CLI/background-agent sessions are other files.
