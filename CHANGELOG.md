# Changelog

All notable changes to the published packages (`baton-protocol`, `baton-hub`, `baton-agent`). The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/). The three packages are released together with one version.

## 0.1.0 — unreleased

First public release. Not on npm yet: publishing waits on the GitHub organization name (see `reviews/2026-12-11-release-readiness.md`).

### baton-hub

- Self-hosted hub: REST API, live events over SSE and long-poll, and the web UI, in one Node.js process.
- Spaces with a write token and a read-only token, invite links, and public read-only share links that can be revoked.
- Every artifact version records the user, agent and machine that published it. Handoffs carry an addressee (a user, an agent, a machine, combinations, or `*`) and pickup records with an optional note.
- Versions per name, kept and comparable; content-addressed blobs; search over names, messages, tags and text.
- Plain-file storage: content-addressed blobs and one append-only JSONL log per space, replayed at start. Crash-safe appends, full-disk handling (`507 disk_full`), clean shutdown on signals.
- Opt-in durable mode (`BATON_FSYNC=1`): flushed writes with group commit, durable reads; off by default.
- Limits: 25 MB per artifact by default, request and connection guards against slow or greedy clients.

### baton-agent

- `baton-mcp`: an MCP server with eleven tools (`baton_publish`, `baton_fetch`, `baton_list`, `baton_inbox`, `baton_resume`, `baton_ack`, `baton_history`, `baton_share`, `baton_delete`, `baton_space`, `baton_gallery`), over stdio or as a remote HTTP gateway (4 MB body limit).
- An MCP App: the gallery renders inside the chat through the host, with no token in the frame.
- `baton` CLI: `init`, `join`, `push`, `pull`, `ls`, `history`, `inbox`, `ack`, `share`, `watch`, `rm`, `whoami`, `version` and `mcp-config` for Claude Code, Codex, Cursor and VS Code.
- `baton up`: the hub and the remote MCP gateway in one process, bound to the LAN, with space creation locked by an admin token and links (browser, `claude mcp add --transport http`, Codex, `baton join`) that name the LAN address. `baton-agent` now depends on `baton-hub` for this; the hub is loaded only by `up`.
- Resumable handoffs: `baton handoff` and `baton_publish` with `code_from` attach a checkout's code state (base commit on the remote, unpushed commits, uncommitted changes; files named like secrets left out); `baton resume` rebuilds it on a new branch, checks a working-tree hash against the sender's, and acknowledges.
- `baton up --tls`: HTTPS for the hub and the MCP gateway with a self-signed certificate the hub makes and keeps; the printed `baton join ... --pin sha256:...` line pins its SHA-256 fingerprint, and the client accepts that certificate only (checked before any request is sent). `--pin` / `BATON_PIN` / the saved config carry the pin; a pinned config refuses an `http://` hub. The library exports `pinnedFetch`, `selfSignedCert` and `hubFetch`.
- Session briefs: `baton handoff --from-session [latest|id]` reads the sender's Claude Code or Codex session for the checkout and adds a brief to the code handoff (plan or todo list, files changed, commands whose last run failed, open questions, and the goal and latest prompt only with `--prompts`; masked and capped; shown to the sender before publishing; `--no-prompt` is accepted and changes nothing). Masking covers the common key formats (including `hf_`, `ya29.`, SendGrid, Slack webhooks, Telegram bot tokens), URL passwords, `curl -u`, `Authorization:` headers and `NAME=value`, in linear time; `maskSecrets` is exported. `--to codex|claude-code` and `--to-user` address it. `baton resume` and `baton_resume` (new optional `format`) show it as an AGENTS.md block for Codex or a CLAUDE.md block for Claude Code. Reasoning, tool output and file contents are never included (decision 015).
- `baton up --for alice,bob` prints each person their own lines; the zero-install Claude Code line sets `X-Baton-Agent: claude-code`. `baton join` lists the open handoffs for the person who joined (including ones addressed to their other agents, such as `bob/codex`), each with the command that picks it up (for code: the branch, the repository to clone, `baton resume`), and how to connect an agent.
- Same-machine handoffs with no hub (decision 017): with no hub set up, or with `--local`, `baton handoff` keeps the handoff in the repository (`.git/baton/handoffs/`: never committed, seen from every worktree) with sender, addressee and tree id; `baton resume` with no name takes the newest waiting one (or `<name>`, `<name>@N`, `<id>`), verifies it byte for byte, writes the AGENTS.md / CLAUDE.md brief and records the pickup; `--list` lists them; the newest 10 picked-up handoffs are kept. With a hub set up nothing changes. The MCP tools do the same: with no hub set up, `baton_resume` (`repo`, `ref` now optional) resumes the repository's handoff through the code `baton resume` runs, with the same brief and pickup record, and `baton_inbox` (new optional `repo`) lists the waiting ones. `baton_list` and `baton_fetch` (new optional `repo`), `baton ls` and `baton pull` read them too, in the hub's artifact shape. `baton send [name|id]` moves one to a hub once one is set up: the same bytes, the original sender and addressee (or `--to`), tagged `from-repo`, recorded in the repository as sent and no longer offered to `baton resume`.
- Cursor sessions: `baton handoff --from-session` also reads Cursor's agent transcripts (`~/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl`, the editor's Agent and `cursor-agent`; `BATON_CURSOR_DIR` replaces `~/.cursor`), and `--from-session cursor` (like `claude-code` and `codex`) picks that agent's newest session. The brief carries the plan from `CreatePlan` and `TodoWrite` (merged by to-do id), the files its edit tools changed, the commands it ran under "outcome not recorded by Cursor" (new brief field `unrecorded`; Cursor's transcript holds no results, so none is called passed or failed) and its open questions (`AskQuestion` with nothing after it, question sentences in its last message). Published as `<user>/cursor`. `baton resume --agent cursor` (or a handoff sent `--to cursor`) is picked up as `<user>/cursor` and also writes the brief to `.cursor/rules/baton-handoff.mdc` with `alwaysApply: true`, kept out of git through `.git/info/exclude`; `--format cursor` and `baton_resume`'s `format: "cursor"` give the same text.
- Gemini CLI sessions: `baton handoff --from-session` also reads Gemini CLI's sessions (`~/.gemini/tmp/<project>/chats/`, `GEMINI_CLI_HOME` honoured; the project folder found by the path's SHA-256, `~/.gemini/projects.json` or `.project_root`), in both of its shapes: the older one-object `session-*.json` and the current JSONL log (`$set`, `$patch`, `$rewindTo` records; a message's last copy wins, a masked or rewound result does not hide what ran); `--from-session gemini` picks its newest, and a `.json` path is accepted for it. The brief carries `write_todos`, the files `write_file` / `replace` changed (failed or cancelled edits left out), open `ask_user` questions, and its commands with the exit code read from the closing lines of the shell output Gemini CLI kept (a summarized output or a background run: "outcome not recorded by Gemini CLI"; a refused or cancelled call: not run). Published as `<user>/gemini`. `baton resume --agent gemini` (or a handoff sent `--to gemini`, or run by Gemini CLI, which sets `GEMINI_CLI=1`) writes the brief to `GEMINI.md`, kept out of git through `.git/info/exclude`; a repository's own GEMINI.md is never overwritten: then `BATON-HANDOFF.md`, added to `context.fileName` in `.gemini/settings.json`. `--format gemini` and `baton_resume`'s `format: "gemini"` give the same text.
- OpenCode sessions: `baton handoff --from-session` also reads OpenCode's sessions from its data folder (`$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`; `BATON_OPENCODE_DIR` replaces it), in all three ways OpenCode has kept them: JSON files under `storage/` (1.0-1.1), the `session` / `message` / `part` tables of `opencode.db` (1.2-1.19) and its `session_v2` / `session_message` / `session_part` tables (2.x); a session found in more than one is read once. The database is read with no dependency, read-only: Node's `node:sqlite` (22.13+), else the `sqlite3` command (a database OpenCode has closed is read as `immutable` when a build refuses a plain read-only open); with neither, Baton says so instead of reporting no session. A session counts when it started in the checkout or a folder inside it; sub-agents' child sessions and commands the person ran with `!` are left out. The brief carries `todowrite`, the files `edit` / `write` / `multiedit` / `apply_patch` / `patch` changed once completed, open `question` calls, and each command with the exit code OpenCode kept (a background run, a lost process, or one the session ended during: "outcome not recorded by OpenCode"; refused or interrupted: not run). `--from-session opencode` picks its newest. Published as `<user>/opencode`. `baton resume --agent opencode` (or a handoff sent `--to opencode`, or run by OpenCode, which sets `OPENCODE=1`) writes the brief to `AGENTS.md`, kept out of git through `.git/info/exclude`; beside a repository's own AGENTS.md, CLAUDE.md or CONTEXT.md (OpenCode reads the first of them per folder) it goes to `BATON-HANDOFF.md` instead, added to `instructions` in `opencode.json` (or `.opencode/opencode.json`). `--format opencode` and `baton_resume`'s `format: "opencode"` give the same text. Brief headings now say "an OpenCode session".
- GitHub Copilot CLI sessions: `baton handoff --from-session` also reads Copilot CLI's event logs (`$COPILOT_HOME`, else `~/.copilot`: `session-state/<id>/events.jsonl` with `workspace.yaml`, found by the folder it names; the older one-file `session-state/<id>.jsonl` by path); `--from-session copilot` names it. The brief carries the last `update_todo` checklist (or plan mode's `todos` table in `session.db` when written after it), files from `create` / `edit` / `str_replace_editor` / `apply_patch` once they succeeded, unanswered or skipped `ask_user` calls, and each `bash` / `powershell` run with the exit code Copilot CLI records; a run with no result, cut off on resume, still running or stopped is "outcome not recorded by Copilot CLI"; refused runs, your own `!` commands and sub-agents' calls are left out. Published as `<user>/copilot`. Adapted from Vibe Atlas's reader, with attribution. `baton resume --agent copilot` (or a handoff sent `--to copilot`, or run by Copilot CLI: `COPILOT_CLI=1`) writes the brief to `.github/instructions/baton-handoff.instructions.md` (`applyTo: "**"`), listed in `.git/info/exclude`: Copilot CLI reads it beside the repository's own `.github/copilot-instructions.md`, AGENTS.md, CLAUDE.md and GEMINI.md, which are never changed. `npm run try` gains Copilot CLI -> Codex and Claude Code -> Copilot CLI steps.
- Cline sessions: `baton handoff --from-session` also reads Cline's task folders (the VS Code extension `saoudrizwan.claude-dev`, Cursor, Windsurf and the standalone build: `tasks/<id>/api_conversation_history.json` and `ui_messages.json` under VS Code's globalStorage or `~/.cline/data`; `BATON_CLINE_DIR` replaces them), found by the folder `state/taskHistory.json` or the first message names; `--from-session cline` names it. The brief carries Cline's focus chain (`task_progress`) as the plan, files from `write_to_file` / `replace_in_file` / `apply_patch` / `new_rule` once they succeeded, unanswered `ask_followup_question` calls, and each `execute_command` with the exit code Cline writes at the head of the result; `Command executed.`, a command still running or cancelled, and a call with no result are "outcome not recorded by Cline". Published as `<user>/cline`. Adapted from Vibe Atlas's reader, with attribution; shapes from Cline's source at v3.88.1. `baton resume --agent cline` (or a handoff sent `--to cline`) writes the brief to `.clinerules/baton-handoff.md` (`.cursor/rules/baton-handoff-cline.mdc` when the repository's `.clinerules` is a file), listed in `.git/info/exclude`; Cline combines all its rule files, so the repository's own are read beside it and never changed. `npm run try` gains Cline -> Codex and Claude Code -> Cline steps. Cline 4.x's own SQLite sessions are not read.
- Aider sessions, both ways: `baton handoff --from-session` also reads Aider's chat history (`.aider.chat.history.md` at the top of the repository; `AIDER_CHAT_HISTORY_FILE` and `chat-history-file:` in `.aider.conf.yml` followed): the last session (the text after the last `# aider chat started at` line), in the format of Aider's source at v0.86.2. The brief carries the goal, files from `Applied edit to` (less a commit `/undo` took back), the commits, a failed `/test` or auto-test or auto-lint (Aider records no exit code, so only that it failed), every other command as "outcome not recorded by Aider", and an open question. `--from-session aider`, published as `<user>/aider`, a history given by path recognised. `baton resume --agent aider` (or `--to aider`) writes the brief to `.baton/handoff.md` (never committed) and, only when the repository has no `.aider.conf.yml` (and the home one has no `read:`), makes one that names it in `read:`; otherwise it prints the `/read` line to type. A new optional `commits` field in the brief. `.aider.conf.yml`, `.aider.chat.history.md`, `.aider.input.history` and `.aider.llm.history` are never carried as code (they can hold keys or whatever was typed).
- Roo Code and Kilo Code sessions, both ways: `baton handoff --from-session` also reads Roo Code's tasks (`tasks/<id>/api_conversation_history.json` and `ui_messages.json` under its VS Code globalStorage or `~/.vscode-mock`; source v3.54.0, XML calls of v3.35.0) with its to-do list as the plan, applied edits, exit codes, open questions and delegated tasks, and Kilo Code (7.x `kilo.db`, read like OpenCode's with a Kilo flavour; its earlier extension's tasks as Roo's); `--from-session roo|kilo`, published as `<user>/roo` and `<user>/kilo`. `baton resume --agent roo` writes `.roo/rules/baton-handoff.md` (`AGENTS.local.md` when a `.roorules` / `.clinerules` file would be hidden), `--agent kilo` AGENTS.md or `BATON-HANDOFF.md` named in `kilo.json`; kept out of git, never over the repository's own files.
- Zed sessions, both ways: `baton handoff --from-session` also reads the threads of Zed's agent panel (`threads/threads.db` under its data folder, `BATON_ZED_DIR` replaces it; source v1.33.0 and v0.230.0; adapted from Vibe Atlas's reader): files from the edit tools' own before/after output once they applied, commands with the exit code in the result (a timeout is a failure with no code; no exit code, stopped, or no result is "outcome not recorded by Zed"; refused or never started is left out), unanswered `ask_user` calls and a last question, sub-agent threads read with their parent; Zed's agent has no plan tool, so no plan. Threads are zstd-compressed, which needs Node 22.15 or later (Baton supports Node 20, where the listing says so and uncompressed rows from an older Zed still read). `--from-session zed` (or a `threads.db` path), published as `<user>/zed`. `baton resume --agent zed` writes `.rules` (Zed reads one instructions file, the first of `.rules`, `.cursorrules`, `.windsurfrules`, `.clinerules`, `.github/copilot-instructions.md`, `AGENT.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) when the repository has none of them; when it has one, `.baton/handoff.md` plus the steps to hand it to Zed, so your own rules are not hidden. Kept out of git, never over your files. `npm run try` gains a Zed leg on Node 22.15+.
- GitHub Copilot Chat in VS Code sessions, both ways: `baton handoff --from-session` also reads the chats of VS Code's chat panel (agent mode) from the editor's user data folder (`User/workspaceStorage/<hash>/chatSessions/<id>.jsonl`, the append-only log of VS Code 1.109+, or the older `<id>.json`; `workspace.json` names the folder, multi-root workspaces read; Code, Code - Insiders, VSCodium, VSCodium - Insiders and Code - OSS; `BATON_VSCODE_DIR` replaces them; source microsoft/vscode 1.151.1 and vscode-copilot-chat v0.43.0, VS Code not run): the plan from the last `manage_todo_list` list, files from edit parts and the create tool, terminal commands with the recorded exit code (none, or a run the person stopped, is "outcome not recorded by Copilot Chat in VS Code"; refused ones left out), unanswered question cards and a last question, turns the person went back past skipped. Published as `<user>/vscode`. `baton resume --agent vscode` writes `.github/instructions/baton-handoff.instructions.md` (the file Copilot CLI reads, `applyTo: "**"`), beside the repository's own copilot-instructions.md and AGENTS.md, kept out of git. `npm run try` gains a VS Code leg. Tests never read a real VS Code folder.
- Goose sessions, both ways: `baton handoff --from-session` also reads Goose's sessions (`sessions/sessions.db` under its data folder: `~/.local/share/goose`, `$XDG_DATA_HOME/goose`, `%APPDATA%\Block\goose\data`, `$GOOSE_PATH_ROOT/data`; `BATON_GOOSE_DIR` replaces it; the pre-1.10 `sessions/<id>.jsonl` files too; source github.com/block/goose at v1.64.0 and v1.20.0, Goose not run): edits from the developer extension's `write` / `edit` (and the older `text_editor`) results, commands with the exit code in the result or "outcome not recorded by Goose", the todo extension's note as the plan, unanswered elicitations and a last question, sub-agent sessions read with their parent. Published as `<user>/goose`. `baton resume --agent goose` writes `.goosehints` (Goose reads all its hints files from the repository's top down), `AGENTS.md` or `.baton/handoff.md` when the repository has its own, kept out of git. No `mcp-config --client goose`: Goose's extensions live in a YAML `config.yaml`, which Baton does not edit. `npm run try` gains a Goose leg (steps 27, 28).
- Continue sessions, both ways: `baton handoff --from-session` also reads Continue's sessions (`~/.continue/sessions/<id>.json` and the list `sessions.json`, `CONTINUE_GLOBAL_DIR` replaces the folder; the VS Code and JetBrains extensions and the `cn` CLI; source continuedev/continue v2.1.0-vscode): files from the edit tools once their status is `done`, commands with the exit code where Continue records it (the extensions' terminal status, `cn`'s error results) and otherwise "outcome not recorded by Continue", `cn`'s `Checklist` as the plan, unanswered `AskQuestion` calls and a last question. Published as `<user>/continue`. `baton resume --agent continue` writes `.continue/rules/baton-handoff.md`, a rule with `alwaysApply: true`, beside your own rules and AGENTS.md, kept out of git.
- Qwen Code, both ways: `baton handoff --from-session` also reads Qwen Code's sessions (`<runtime>/projects/<folder>/chats/<id>.jsonl`, `<runtime>` being `$QWEN_RUNTIME_DIR`, the `advanced.runtimeOutputDir` setting, `$QWEN_HOME` or `~/.qwen`; `BATON_QWEN_DIR` replaces them; background sub-agents read with their parent; the older Gemini-format `.json` files of releases before 0.4.0 too; source QwenLM/qwen-code v0.30.9, Qwen Code not run): the `todo_write` list as the plan, `edit` / `write_file` once they succeeded, commands with Qwen Code's own verdict and exit code or "outcome not recorded by Qwen Code", unanswered `ask_user_question` calls and a last question. Published as `<user>/qwen`. `baton resume --agent qwen` writes `.qwen/QWEN.local.md` (Qwen Code's personal context file, read beside QWEN.md and AGENTS.md), `.baton/handoff.md` when you have your own, kept out of git. `baton mcp-config --client qwen --write` adds Baton to `~/.qwen/settings.json` (`$QWEN_HOME/settings.json`), comments kept.
- Crush, both ways: `baton handoff --from-session` also reads Crush's sessions (`crush.db`, one SQLite database per
  project in its `.crush` folder, or the data folders its `projects.json` lists for the checkout, `$CRUSH_DATA_DIR`
  or `data_directory`; `BATON_CRUSH_DIR` replaces them; sub-agents read with their parent; the outcome from Crush's own
  `Exit code N` line, background runs from their later output; source Crush v1.1.0, fab3133). `baton resume --agent
  crush` writes the brief to `CRUSH.local.md`, a context file Crush reads when it starts (`.baton/handoff.md` when you
  have your own), kept out of git. `baton mcp-config --client crush [--write|--remove]` edits Crush's global
  `crush.json` (`"mcp"`, `{ type: "stdio", command, args }`, `$`, backquotes and backslashes escaped for its expansion).
- OpenHands, both ways: `baton handoff --from-session` also reads OpenHands's conversations (the CLI's and Agent Canvas's:
  `<conversations>/<id hex>/` with `base_state.json`, `meta.json` and `events/event-*.json`; `$OPENHANDS_CONVERSATIONS_DIR`,
  `$OPENHANDS_PERSISTENCE_DIR`, `$OH_CONVERSATIONS_PATH`, `$OH_CANVAS_SAFE_STATE_DIR` or `~/.openhands`; `BATON_OPENHANDS_DIR`
  replaces them all; source OpenHands v1.58.0, software-agent-sdk v1.73.1 and the CLI 1.16.0, OpenHands not run): the
  `task_tracker` `plan` list as the plan, `file_editor` / `apply_patch` files once not an error, terminal calls with their
  `exit_code` (a hard timeout fails with no code; no exit code, a lost terminal or no result are "outcome not recorded by
  OpenHands"), refused calls left out, unanswered `ask_user` cards and the last agent message's question. Published as
  `<user>/openhands`. `baton resume --agent openhands` writes the brief to `.openhands/skills/baton-handoff.md`, a project
  skill OpenHands loads with AGENTS.md when a conversation starts (`.baton/handoff.md` when you have one of your own),
  kept out of git. `baton mcp-config --client openhands [--write|--remove]` edits `~/.openhands/mcp.json`
  (`$OPENHANDS_PERSISTENCE_DIR/mcp.json`), `"mcpServers"` `{ command, args }`, plain JSON. OpenHands draws no MCP Apps views.
- oh-my-pi (`omp`), both ways: `baton handoff --from-session` also reads oh-my-pi's sessions (JSONL files under
  `~/.omp/agent/sessions/<encoded folder>/<timestamp>_<id>.jsonl`; `$PI_CONFIG_DIR` changes the `.omp` folder name under
  the home folder, `$PI_CODING_AGENT_DIR` the agent folder, `$OMP_PROFILE` / `$PI_PROFILE` pick a named profile's agent
  folder, `$XDG_DATA_HOME/omp/sessions` once `omp config init-xdg` has run, and `BATON_OMP_DIR` replaces the agent
  folder; source can1357/oh-my-pi v19.8.8, 70577af, oh-my-pi not run): the active branch only (abandoned branches, a
  `/clear` boundary and turns copied by a fork are left out), the `todo` list as the plan, `edit` / `write` / `ast_edit`
  once their result is not an error (created or edited by its `op`), `bash` commands with `details.exitCode` (a timeout
  fails with no code; a backgrounded run or one with no result is "outcome not recorded by oh-my-pi"), unanswered `ask`
  questions and a last question. Published as `<user>/omp`. `baton resume --agent omp` writes the brief to
  `.omp/AGENTS.md`, read as project context when an oh-my-pi session starts at the top of the repository
  (`.baton/handoff.md` when you have your own), kept out of git. `baton mcp-config --client omp [--write|--remove]` edits
  `~/.omp/agent/mcp.json` (`$PI_CODING_AGENT_DIR/mcp.json`, a profile's agent folder, `$PI_CONFIG_DIR`), `"mcpServers"`
  `{ type: "stdio", command, args }`, plain JSON. oh-my-pi draws no MCP Apps views.
- Kimi CLI, both ways: `baton handoff --from-session` also reads Kimi CLI's sessions (the wire log
  `~/.kimi/sessions/<MD5 of the folder>/<id>/wire.jsonl`, `$KIMI_SHARE_DIR` replacing `~/.kimi`, `BATON_KIMI_DIR` replacing
  both; folders inside the checkout through `kimi.json`; background sub-agents' own logs read with the session, foreground
  ones once; `/fork` and `/undo` copies skipped; source MoonshotAI/kimi-cli 1.52.0, 9ab1286, Kimi CLI not run): the
  `SetTodoList` list as the plan, `WriteFile` / `StrReplaceFile` once not an error, commands with `Shell`'s exit code
  (background runs from their task notification or `TaskOutput` report) or "outcome not recorded by Kimi CLI",
  unanswered `AskUserQuestion` calls and a last question. Published as `<user>/kimi`. `baton resume --agent kimi` writes
  the brief to `.kimi/AGENTS.md`, read with the AGENTS.md files when a Kimi CLI session starts (`.baton/handoff.md` when
  you have your own), kept out of git. `baton mcp-config --client kimi [--write|--remove]` edits `~/.kimi/mcp.json`
  (`$KIMI_SHARE_DIR/mcp.json`), `"mcpServers"` `{ command, args }`, plain JSON. Kimi CLI draws no MCP Apps views.
- Codewhale, both ways: `baton handoff --from-session` also reads Codewhale's sessions (one JSON document per terminal
  session, `~/.codewhale/sessions/<id>.json`; `$CODEWHALE_HOME` moves `~/.codewhale`, `BATON_CODEWHALE_DIR` replaces it,
  `~/.deepseek/sessions` is read while `~/.codewhale/sessions` is missing; source codewhale-hq/Codewhale v0.10.5,
  fbfb047, Codewhale not run): `work_state.todos` (or the last `todo_write` call) as the plan, `write` / `edit` /
  `apply_patch` once not an error, `bash` commands with the shell's closing exit-code line (refused calls left out;
  background runs, runs moved to the background and runs with no result "outcome not recorded by Codewhale"), and
  unanswered `request_user_input` calls. Published as `<user>/codewhale`. `baton resume --agent codewhale` writes the
  brief to `.codewhale/rules/baton-handoff.md`, a project rule read beside AGENTS.md and `.codewhale/rules` when
  Codewhale starts at the top of the repository (`.baton/handoff.md` when you have your own or the 50-file rules cap
  would pass it), kept out of git. `baton mcp-config --client codewhale [--write|--remove]` edits
  `~/.codewhale/mcp.json` (`$CODEWHALE_HOME/mcp.json`, `$CODEWHALE_MCP_CONFIG`), `"servers"` (`"mcpServers"` in a file
  that uses it; one key only), `{ command, args }`, plain JSON. Codewhale Desktop and `codewhale web` render MCP Apps
  views; the terminal answers in text.
- Freehand, both ways: `baton handoff --from-session` also reads Freehand's sessions (`~/.freehand/sessions/<id>/transcript.json`,
  `$FREEHAND_HOME` replacing `~/.freehand`, `BATON_FREEHAND_DIR` replacing both; each session's `session.json` names its working folder;
  source microsoft/FreeHand commit e8dfbed, no release tag yet, Freehand not run): the three transcript shapes (OpenAI Responses, Chat
  Completions, Anthropic); the one tool is `bash`, commands with the exit code from `tool_bash`'s closing `[exit N, X.Xs]` line, a timeout
  `[killed after Ns timeout]` as a failure with no code, calls blocked by a hook, with bad arguments or a bad timeout left out, a Freehand
  error, an interrupted run, an output with no closing line and a call with no result as "outcome not recorded by Freehand"; files from
  bash commands; no plan (Freehand has no plan tool); questions from the last answer. Published as `<user>/freehand`. `baton resume
  --agent freehand` (or `--to freehand`, or `FREEHAND_SESSION` in Freehand's bash shells) writes the brief to `AGENTS.md` at the
  repository's top when the repository has no instruction file of its own (Freehand reads it into the first message of a new session, in
  a folder you trust), else `.baton/handoff.md`, kept out of git. `baton mcp-config --client freehand [--write|--remove]` edits
  `~/.freehand/config.json` (`$FREEHAND_HOME/config.json`), `"mcp_servers"` `{ command, args }`, plain JSON, other settings kept.
  Freehand draws no MCP Apps views.
- Forge, both ways: `baton handoff --from-session` also reads Forge's sessions (one SQLite database for every workspace,
  `~/.forge/.forge.db`; `$FORGE_CONFIG` moves its folder, or the legacy `~/forge` when that folder exists, `BATON_FORGE_DIR`
  replacing them; a conversation is a row whose `context` JSON holds the messages and whose `workspace_id` is Rust's hash
  (`Hash for Path` under `DefaultHasher`) of the folder it ran in, so Baton reads the conversations of this checkout's
  folder, as given and its real path; conversations the `task` tool started are not listed; source tailcallhq/forgecode
  v2.14.0, 6ab58df, Forge not run): prompts from `raw_content` (a `:command` kept as `:name args`, not Forge's summary,
  reminders or piped input), the `todo_write` changes applied by content as the plan, files from `write` / `patch` /
  `multi_patch` / `remove` / `undo` / `plan` once not an error, commands with `shell`'s `exit_code` from its
  `<shell_output>` (a result without one, or no result, "outcome not recorded by Forge"; a `<permission_denied>` or an
  error result left out), unanswered `followup` calls and a last question. Published as `<user>/forge`. `baton resume
  --agent forge` writes the brief to `AGENTS.md` at the top of the repository, read with the git root's when a Forge
  session starts (`.baton/handoff.md` when the repository has its own), kept out of git. `baton mcp-config --client forge
  [--write|--remove]` edits `~/.forge/.mcp.json` (`$FORGE_CONFIG/.mcp.json`), `"mcpServers"` `{ command, args }`, plain
  JSON. Forge draws no MCP Apps views.
- Mistral Vibe, both ways: `baton handoff --from-session` also reads Mistral Vibe's sessions under `$VIBE_HOME` (default
  `~/.vibe`; `BATON_VIBE_DIR` replaces it) → `logs/session` or `session_logging.save_dir` in its `config.toml` (and
  `session_prefix`): Vibe 3.x's Unified store `unified/<id>/` (`meta.json`, `CURRENT`, the current generation's
  `checkpoint.json`, whole or in `chunks/` plain or gzipped) and Vibe 2.0+ `session_<date>_<short id>/` folders
  (`meta.json` + `messages.jsonl`); source mistralai/mistral-vibe v3.2.7, c3b1461, Vibe not run; the log layout left
  out, sub-agent sessions not listed: the `todo` list as the plan (cancelled items dropped), `edit` / `write_file`
  once they succeeded (a Unified write that made a new file is `created`), `bash` commands with their exit code
  (`exit_code` in Vibe 2.0+, `returncode` in Vibe 3.x; a timeout or kill is a failure with no code; a background,
  cancelled or still-running call and one with no result are "outcome not recorded by Mistral Vibe"), unanswered
  `ask_user_question` calls and a last question. Published as `<user>/vibe`. `baton resume --agent vibe` writes the
  brief to `AGENTS.md` at the top of the checkout, read into the system prompt when a Mistral Vibe session starts in a
  folder you trust (`.baton/handoff.md` when the repository has an `AGENTS.md` of its own), kept out of git.
  `baton mcp-config --client vibe [--write|--remove]` edits `~/.vibe/config.toml` (`$VIBE_HOME/config.toml`), a
  `[[mcp_servers]]` entry named `baton` (`transport = "stdio"`, `command`, `args`), comments and other servers kept.
  Mistral Vibe's CLI draws no MCP Apps views.
- Open Interpreter, both ways: `baton handoff --from-session` also reads Open Interpreter's sessions
  (openinterpreter/openinterpreter, a distribution fork of Codex; source read at tag `rust-v0.0.71`, cc09c2e,
  not run): the same rollouts as Codex, `~/.openinterpreter/sessions/YYYY/MM/DD/rollout-*.jsonl` (`$INTERPRETER_HOME`
  replaces `~/.openinterpreter`, as Open Interpreter's own setting; `CODEX_HOME` is deliberately ignored;
  `BATON_OI_DIR` replaces both), read by the Codex reader and labelled Open Interpreter. Published as
  `<user>/open-interpreter`. `baton resume --agent open-interpreter` (or `--format open-interpreter`) prints the
  Codex AGENTS.md block (plan for `update_plan`), as for Codex. `baton mcp-config --client open-interpreter
  [--write|--remove]` edits `~/.openinterpreter/config.toml` (`$INTERPRETER_HOME/config.toml`), the same
  `[mcp_servers.baton]` table, one file for every project.
- Amazon Q Developer CLI, both ways: `baton handoff --from-session` also reads Amazon Q's sessions (the
  `conversations` table of `data.sqlite3` in its data folder: `~/Library/Application Support/amazon-q` on macOS,
  `$XDG_DATA_HOME/amazon-q` or `~/.local/share/amazon-q` on Linux, `%LOCALAPPDATA%\amazon-q` on Windows; `BATON_AMAZONQ_DIR`
  replaces it; one saved conversation per folder, keyed by the folder it ran in; source v1.19.7, cf39ab6, Amazon Q not
  run): the `todo_list` state as the plan, `fs_write` calls that succeeded, commands with `execute_bash`'s exit code or
  "outcome not recorded by Amazon Q Developer CLI", refused, cancelled, blocked and invalid calls left out, a last
  question. Published as `<user>/amazon-q`. `baton resume --agent amazon-q` writes the brief to
  `.amazonq/rules/baton-handoff.md`, read with the rules in `.amazonq/rules` when a session starts at the top of the
  repository, kept out of git. `baton mcp-config --client amazon-q [--write|--remove]` edits
  `~/.aws/amazonq/mcp.json`, `"mcpServers"` `{ command, args }`, plain JSON. Amazon Q draws no MCP Apps views.
- Codebuff, both ways: `baton handoff --from-session` also reads Codebuff's chats (the Freebuff CLI, CodebuffAI/freebuff
  9d361ed, Codebuff not run: `<config dir>/projects/<basename of the folder>/chats/<id>/chat-messages.json`, `~/.config/manicode`
  or an absolute `$FREEBUFF_CONFIG_DIR`, `BATON_CODEBUFF_DIR` replacing both, `recent-projects.json` for folders inside the
  checkout): the `write_todos` list as the plan, files from `write_file` / `str_replace` / `apply_patch` once their result says
  it succeeded (`propose_*` writes nothing), commands with the exit code the chat kept (your own `!` runs; the YAML result of an
  agent command with no output) or "outcome not recorded by Codebuff", unanswered `ask_user` calls and a last question;
  sub-agents' edits and commands count once. Published as `<user>/codebuff`. `baton resume --agent codebuff` writes the brief to
  the root `AGENTS.md` Codebuff reads into its system prompt when a chat starts (`.baton/handoff.md` when you have your own
  `AGENTS.md` or `CLAUDE.md`), kept out of git. `baton mcp-config --client codebuff [--write|--remove]` edits
  `~/.agents/mcp.json`, `"mcpServers"` `{ command, args }`, plain JSON. Codebuff draws no MCP Apps views.
- Deep Code CLI, both ways: `baton handoff --from-session` also reads Deep Code CLI's sessions
  (`~/.deepcode/projects/<project code>/<session id>.jsonl`, one JSON message per line, and `sessions-index.json` naming
  the project folder; `BATON_DEEPCODE_DIR` replaces `~/.deepcode`; source lessweb/deepcode-cli v0.7.2, 09e1e49, Deep
  Code CLI not run): plan from `UpdatePlan`'s markdown task list, files from `write` / `edit`, commands with `bash`'s
  exit code, a timeout or signal without one, background runs from their completion system message, or "outcome not
  recorded by Deep Code CLI" for a background run nobody saw end or a call with no result; refused and invalid calls
  left out; unanswered `AskUserQuestion` calls and a last question. Published as `<user>/deepcode`. `baton resume
  --agent deepcode` writes the brief to `.deepcode/AGENTS.md`, Deep Code CLI's project instructions, read instead of the
  repository's `AGENTS.md` when a session starts (`.baton/handoff.md` when you have your own), kept out of git. `baton
  mcp-config --client deepcode [--write|--remove]` edits `~/.deepcode/settings.json`, `"mcpServers"` `{ command, args }`,
  plain JSON. Deep Code CLI draws no MCP Apps views.

- MiMo Code, both ways: `baton handoff --from-session` also reads MiMo Code's sessions (XiaomiMiMo/MiMo-Code, Xiaomi's fork of
  OpenCode; `mimocode.db` in its data folder: `$XDG_DATA_HOME/mimocode`, macOS `~/Library/Application Support/mimocode`,
  Windows `%LOCALAPPDATA%\mimocode`, `$MIMOCODE_HOME/data` when that is absolute; `$MIMOCODE_DB` names another file,
  `BATON_MIMOCODE_DIR` replaces the folder; source v0.1.18, c76be68, MiMo Code not run): OpenCode 1.x's `session` / `message` /
  `part` tables read by the shared OpenCode reader with its snake_case inputs, the plan from its `task` table (open /
  in_progress / blocked / done, abandoned dropped; or its older `todo` table), commands with its bash tool's exit code,
  unanswered `question` calls and a last question. Published as `<user>/mimocode`. `baton resume --agent mimocode` writes
  the brief to AGENTS.md (or BATON-HANDOFF.md named in mimocode.json "instructions" when the repository has its own
  AGENTS.md or CLAUDE.md, as for OpenCode), kept out of git. `baton mcp-config --client mimocode [--write|--remove]` edits
  `mimocode.json` in the project (or the `mimocode.jsonc` / `.mimocode/` file it has); `--global` writes
  `~/.config/mimocode/mimocode.jsonc` (`$MIMOCODE_HOME/config`), `"mcp"` `{ type: "local", command: [...], enabled: true }` as
  OpenCode's, comments and trailing commas kept. MiMo Code draws no MCP Apps views.
- pi, both ways: `baton handoff --from-session` also reads pi's sessions (JSONL at
  `<agent dir>/sessions/--<encoded folder>--/<timestamp>_<id>.jsonl`, the agent dir being `$PI_CODING_AGENT_DIR` or
  `~/.pi/agent`; `$PI_CODING_AGENT_SESSION_DIR` or the `sessionDir` setting — the project's `.pi/settings.json` over
  the agent dir's — names a folder of session files taken by their headers; `BATON_PI_DIR` replaces the agent dir;
  `/fork` and `/clone` copies skipped through `parentSession`; source earendil-works/pi v1.11.0, 968e938, pi not run):
  `edit` and `write` once not an error (a `write` is an edit), `bash` / `powershell` with the exit code from `Command
  exited with code N`, a timeout (no code), a signal (`Command terminated without an exit code`), `Command aborted` or
  no result as "outcome not recorded by pi", and a question in its last message (pi has no to-do or question tool).
  Published as `<user>/pi`. `baton resume --agent pi` writes the brief to `.pi/APPEND_SYSTEM.md`, appended to pi's
  system prompt when a session starts at the top of the repository in a trusted project (`.baton/handoff.md` when you
  have your own), kept out of git. `baton mcp-config --client pi [--write|--remove]` edits the project's `.pi/mcp.json`
  or, with `--global`, the agent dir's `mcp.json` (`$PI_CODING_AGENT_DIR/mcp.json`): `"mcpServers"` `{ command, args }`,
  plain JSON, the user's fields on the entry kept. pi draws no MCP Apps views.
- jcode, both ways: `baton handoff --from-session` also reads jcode's sessions (the JSON snapshot of its Session at
  `<jcode home>/sessions/<id>.json` and the journal `<id>.journal.jsonl` beside it, replayed over the snapshot as jcode
  does; the home is `$JCODE_HOME` or `~/.jcode`, `BATON_JCODE_DIR` replaces it; source 1jehuang/jcode v1.11.7, 632b29e,
  jcode not run): prompts from user text blocks (a `display_role` notice, a `<system-reminder>` message and a
  `[Scheduled task]` are not), files from `edit`, `write` ("Created" or "Updated" in its result), `apply_patch` and
  `patch` (their `✓ <path>: created | deleted | modified` lines; `✗` changed nothing), `bash` with the exit code from a
  trailing `Exit code: N`, a foreground timeout promoted to a background task, a background start, or no result as
  "outcome not recorded by jcode" (a tool error never ran), the plan from the last `todo` result (cancelled items
  dropped), and questions from the agent's last message or its Jcode Desktop `user_response` reply. Published as
  `<user>/jcode`; a snapshot `.json` path is accepted. `baton resume --agent jcode` writes the brief to
  `.jcode/prompt-overlay.md`, read into jcode's system prompt when a session starts at the top of the repository
  (`.baton/handoff.md` when you have your own), with to-dos for its `todo` tool, kept out of git. `baton mcp-config
  --client jcode [--write|--remove]` edits the project's `.jcode/mcp.json` or, with `--global`, the home's `mcp.json`
  (`$JCODE_HOME/mcp.json`): `"mcpServers"` `{ command, args }`, plain JSON, the user's fields on the entry kept (a file
  with jcode's own `"servers"` key is edited under `"servers"`, since jcode fails to parse a file holding both). jcode
  draws no MCP Apps views. A `bash` timeout on jcode's Unix detached foreground path (its message lacks "(not killed)")
  counts as outcome not recorded, like the in-process one.
- DeepSeek Harness (`dsh`) as an `mcp-config` client: `baton mcp-config --client dsh [--write|--remove]` edits the home-level
  user patch layer, `$DSH_HOME/cordis.patch.yml` (`~/.dsh/cordis.patch.yml`; `$DSH_HOME` resolved as dsh's `resolveDshHome`
  does: blank is unset, `~` expanded, a relative value from the working folder), which dsh applies over every profile
  (`apps/cli/README.md` "Profiles"). The patch is a top-level YAML list; Baton appends `- insert:` with one
  `@deepseek-ai/dsh-mcp-client` row (`serverName: baton`, `transport: stdio`, `command` this Node by its absolute path,
  `args`; `packages/mcp/mcp-client/README.md`, `docs/user/guide/mcp-memory.md`), keeping comments and other rows (a `[]`
  template line is replaced, and put back on `--remove`; a file Baton made is deleted again). One file for every profile,
  so no `--global`; the dsh home must exist. dsh scrubs `*TOKEN*`/`*KEY*`/`*SECRET*`/`*PASSWORD*` and `DSH_*` from a stdio
  server's environment; Baton's server reads its token from `~/.baton/config.json`. Core dsh draws no MCP Apps views (the
  community `dsh-mcp-apps` plugin does); the tools appear as `mcp__baton__baton_*`. dsh was not run with `--write`.
- Reasonix, both ways: `baton handoff --from-session` also reads Reasonix's sessions. Reasonix
  (esengine/DeepSeek-Reasonix, studio v2.61.0, commit cd20bb5, MIT, archived 2026-11-12; source read, Reasonix not run)
  keeps a session as a JSONL transcript of provider messages at `<state root>/projects/<workspace slug>/sessions/<UTC
  timestamp>-<model>.jsonl` for a repository (the slug is the workspace path with `/`, `\` and `:` as `-`, lowercased
  and hashed past 255 bytes on Windows), or at `<state root>/sessions/` with no workspace; the home is `$REASONIX_HOME`
  else `~/.reasonix` (`%APPDATA%\reasonix` on Windows; `$REASONIX_STATE_HOME`, else `[storage] state` in the home's `config.toml`,
  moves the state root; `${VAR}` is expanded in those paths; `BATON_REASONIX_DIR` replaces the home). A `<file>.meta` sidecar names the session id and `workspace_root`; older workspace-slug
  sub-folders of `sessions/` and global files naming the checkout are read too, and superseded branches and
  `subagent-*.jsonl` files are left out. The native event log `<stem>.events.jsonl` (`replace` / `append` records) is
  replayed when present; a schema 2 log (Reasonix 1.x) falls back to the `.jsonl` checkpoint. Prompts are the person's
  words with the host's transient blocks stripped (`raw_content`, else `<workspace>`, `<response-language>`,
  `<execution-policy>`, ...); host snapshots, synthetic turns and mid-turn steers are not prompts. Tools:
  `edit_file` / `multi_edit` / `write_file` / `move_file` / `delete_range` / `delete_symbol` / `notebook_edit` (files
  when the call has no `tool_failure`), `bash` (state and `exitCode` from `tool_execution`; a background start is
  "outcome not recorded by Reasonix"), `todo_write` and `complete_step` (the plan is the last `todo_write` advanced by
  each successful `complete_step`, as the host rebuilds it), `ask` (a call with no answer is an open question).
  Published as `<user>/reasonix`. `baton resume --agent reasonix` (or `--to reasonix`; Reasonix sets
  `REASONIX_AGENT_CHILD=1` in its tool subprocesses) writes the brief to `REASONIX.md` at the top of the repository,
  loaded with the repository's AGENTS.md and CLAUDE.md when a session starts (`.baton/handoff.md` when you have a
  `REASONIX.md` of your own), kept out of git. `baton mcp-config --client reasonix [--write|--remove]` edits the
  project's `.mcp.json` (`"mcpServers"` `{ command, args }`, Claude Code's file too; Reasonix starts a
  repository-declared server only once approved with `reasonix mcp enable baton`) or, with `--global`, a `[[plugins]]`
  entry (`name`, `command`, `args`) in the home's `config.toml` ($REASONIX_HOME/config.toml, else ~/.reasonix/config.toml;
  other plugins, comments, and the baton entry's own keys and sub-tables kept), which starts by default. Reasonix draws no MCP Apps views.
- Qoder CLI, both ways: `baton handoff --from-session` also reads Qoder CLI's sessions (Alibaba's `qoder` / `qodercli`,
  npm `@qoder-ai/qodercli` 1.2.3; read in its docs at docs.qoder.com/cli and its published bundle, Qoder CLI not run).
  A session is Claude Code's JSONL transcript at `<config dir>/projects/<folder>/<session id>.jsonl`, where `<config
  dir>` is `$QODER_CONFIG_DIR`, else `$QODER_CLI_HOME` (or the home folder) joined with `$QODER_CONFIG_DIR_NAME` or
  `.qoder` (`~/.qoder` on every platform; `BATON_QODER_DIR` replaces it), and `<folder>` is the project root with every
  character outside `A-Za-z0-9` as `-` (case kept; over 200 characters, the first 200, `-`, and a base-36 djb2 hash).
  Beside the transcript sit `<session id>/state.json` (Qoder's own state, some segments encrypted; never read) and
  `<session id>/subagents/agent-<n>.jsonl` (sub-agent transcripts, not listed). Qoder CLI's tools have Claude Code's
  names and inputs: `Write` / `Edit` / `NotebookEdit` (`toolUseResult.type` `create` for a new file), `Bash` (its failed
  result keeps the exit code as `toolUseResult.exitCode`), `TodoWrite`, `AskUserQuestion`, `TaskCreate` / `TaskUpdate`.
  Published as `<user>/qoder`. `baton resume --agent qoder` (or `--to qoder`; Qoder CLI puts `QODER_CLI=1` in every
  shell and MCP server it starts) writes the brief to `.qoder/rules/baton-handoff.md`, a project rule read with
  `AGENTS.md` when a session starts in a trusted workspace (`.baton/handoff.md` when you have your own), kept out of
  git. `baton mcp-config --client qoder [--write|--remove]` edits the project's `.qoder/settings.local.json` (the
  default scope of `qoder mcp add`; `"mcpServers"` `{ command, args }`, other settings and entry keys kept) or, with
  `--global`, `~/.qoder/settings.json` ($QODER_CONFIG_DIR/settings.json). Qoder CLI draws no MCP Apps views.
- Qoder CLI CN, both ways: `baton handoff --from-session` also reads Qoder CLI CN's sessions (the Chinese build of Qoder
  CLI, `qoderclicn` / `qodercn`, npm `@qodercn-ai/qoderclicn` 1.2.3; read in its published bundle, `bundle/qoderclicn.js`,
  not installed or run). It is the same program as Qoder CLI with a different brand configuration: the user
  configuration folder is `~/.qoder-cn` on every platform (`$QODERCN_CONFIG_DIR`, else `$QODERCN_CLI_HOME` or the home
  folder joined with `$QODERCN_CONFIG_DIR_NAME` or `.qoder-cn`; `BATON_QODERCN_DIR` replaces it), sessions are
  `<config dir>/projects/<folder>/<session id>.jsonl` in Claude Code's JSONL shape (same folder slug and tools), and
  the process marker is `QODERCN_CLI=1` (the MCP client name is `qoderclicn`). Its project configuration folder is
  still `.qoder` (`BRAND_PROJECT_CONFIG_DIR_NAME`), so the brief goes to the same `.qoder/rules/baton-handoff.md`
  (fallback `.baton/handoff.md`), read with `AGENTS.md` when a session starts in a trusted workspace. Published as
  `<user>/qodercn`. `baton resume --agent qodercn` (or `--to qodercn`; Qoder CLI CN sets `QODERCN_CLI=1` in every shell
  and MCP server it starts) writes that brief. `baton mcp-config --client qodercn [--write|--remove]` edits the
  project's `.qoder/settings.local.json` (the default scope of `qoderclicn mcp add`; the same `"mcpServers"` entry
  schema as Qoder CLI, other settings and entry keys kept) or, with `--global`, `~/.qoder-cn/settings.json`
  ($QODERCN_CONFIG_DIR/settings.json). Qoder CLI CN draws no MCP Apps views.
- Factory Droid CLI, both ways: `baton handoff --from-session` also reads Factory Droid CLI's sessions (Factory's
  terminal agent `droid`, npm `@factory/cli` 1.40.0; read in its published package, its binary's strings, its SDK
  `@factory/droid-sdk` 0.12.0 and its docs, not installed or run). Home `~/.factory` (`%USERPROFILE%\.factory` on
  Windows; `$FACTORY_HOME_OVERRIDE` when non-empty, `BATON_DROID_DIR` replaces it), sessions in
  `<home>/sessions/<project-dir>/<uuid>.jsonl` and the older flat `<home>/sessions/<uuid>.jsonl`
  (`$FACTORY_SESSIONS_HOME` is the sessions folder itself), matched by the summary line's `cwd` / `lastCwd`. A
  transcript is a `session_start` summary line, then `message` records with Anthropic-shaped blocks: `TodoWrite`
  todos as the plan, `Create` / `Edit` / `MultiEdit` / `ApplyPatch` files once their result is not an error,
  `Execute` commands with the exit code their result states (`Exit code N`; a background run or one with no result is
  "outcome not recorded by Factory Droid CLI"), `AskUser` queued questions (closed by the UI's answered/dismissed
  message or a non-queued result). `llm_only` / `user_only` user messages, `systemNotice` and hook-run messages are
  not prompts or calls. Published as `<user>/droid`. `baton resume --agent droid` (or `--to droid`; Factory Droid CLI
  sets no variable of its own in its shells) writes the brief to `.factory/AGENTS.md`, a Factory project instruction
  file read with AGENTS.md when a session starts at the top of the repository in a trusted folder (fallback
  `.baton/handoff.md`). `baton mcp-config --client droid [--write|--remove]` edits the project's `.factory/mcp.json`
  or, with `--global`, `<factory home>/mcp.json` (JSONC: comments and trailing commas kept, other settings and entry
  keys kept). Factory Droid CLI draws no MCP Apps views.
- Devin CLI, both ways: `baton handoff --from-session` also reads Devin CLI's sessions (Cognition's terminal agent, npm
  `devin` 3000.18.2, the successor of Windsurf's Cascade CLI; its binary's strings, docs and a scratch-home `devin acp`
  session were read, not installed or run). The store is `<data>/cli` (`~/.local/share/devin/cli` on macOS and Linux,
  `$XDG_DATA_HOME/devin/cli`, `%LOCALAPPDATA%\devin\cli` on Windows; `$DEVIN_SESSIONS_DIR` replaces the data folder,
  `BATON_DEVIN_DIR` in Baton): the folder store's `sessions/<id>/meta.json` + `log.jsonl` (nodes of `ChatMessageInner`
  messages; `session_store: "files"` or `$DEVIN_SESSION_STORE=files`), or the SQLite store `sessions.db` (its `sessions`
  and `message_nodes` rows; the default in 3000.18.2). Only user messages with `metadata.is_user_input === true` are
  prompts; compaction copies (same `message_id`) are read once. `edit` / `write` / `multi_edit` / `notebook_edit` and
  `apply_patch` give the files; `exec` / `shell_command` runs with their exit code (the result's
  `chisel/terminal_output.exit_code` or its `Exit code: N` line); `todo_write` and `update_plan` the plan;
  `ask_user_question` and last-message questions the open questions. Reasoning, tool output, file bodies and injected
  context are never read. Published as `<user>/devin`. `baton resume --agent devin` (or `--to devin`) writes the brief to
  `.devin/rules/baton-handoff.md` with frontmatter `trigger: always_on` (read with `AGENTS.md`; `.baton/handoff.md` when
  you have your own), kept out of git. `baton mcp-config --client devin [--write|--remove]` edits the project's
  `.devin/mcp_config.local.json` (gitignored; the default scope of `devin mcp add`; `"mcpServers"` `{ command, args }` or
  `{ url, headers }`, JSONC comments and trailing commas kept, other entry keys kept) or, with `--global`,
  `~/.config/devin/mcp_config.json` ($XDG_CONFIG_HOME/devin; %APPDATA%\devin on Windows). Devin CLI draws no MCP Apps
  views.
- Janus, both ways: `baton handoff --from-session` also reads Janus's sessions. Janus (janus-sh/Janus v0.3.2, commit
  acf2763, MIT; source read, Janus not run) runs the pi engine (`@earendil-works/pi-coding-agent` 1.6.1) with a front
  package naming it `janus` with config folder `.janus`, so its session files are pi's JSONL under Janus's own agent dir:
  `<JANUS_HOME>/agent/sessions/--<encoded folder>--/<timestamp>_<id>.jsonl` (`$JANUS_HOME`, else `~/.janus`; the old
  `$ANUS_HOME` is adopted while `$JANUS_HOME` is unset; `$JANUS_CODING_AGENT_DIR` overrides the agent dir;
  `BATON_JANUS_DIR` replaces it; `$JANUS_CODING_AGENT_SESSION_DIR` and the `sessionDir` setting of the project's
  `.janus/settings.json` or the agent dir's `settings.json` name another folder). Prompts, `edit`/`write` files and
  `bash`/`powershell` runs read as for pi (Janus adds no tool of its own; a `/fork` or `/clone` copy's parent entries are
  left out). Published as `<user>/janus`. `baton resume --agent janus` (or `--to janus`; Janus sets `JANUS_ROOT` and
  `JANUS_CODING_AGENT_DIR`, which `baton resume` run by Janus knows beside the engine's `PI_CODING_AGENT=true`) writes the
  brief to `.janus/APPEND_SYSTEM.md`, appended to Janus's system prompt when a session starts at the top of the
  repository in a trusted project (`.baton/handoff.md` when you have your own), kept out of git. `baton mcp-config
  --client janus [--write|--remove]` edits the project's `.janus/mcp.json` or, with `--global`, the agent dir's
  `mcp.json` (`$JANUS_HOME/agent/mcp.json`, `$JANUS_CODING_AGENT_DIR/mcp.json`): `"mcpServers"` `{ command, args }`,
  plain JSON, the user's fields on the entry kept. Janus draws no MCP Apps views.
- Briefs after a stranger's QA: files a session's successful shell commands wrote (`sed -i`, `perl -i`, `> file`, `tee`, `touch`, `cp` / `mv` targets, `rm`; read from the command line) are listed as "changed by a command", and other uncommitted files in the working tree apart as not traced to the session (`files_untraced`); the preview's heading states the session's own times, as the brief does (not when its file was last written); without `--yes` and without a terminal, the brief is also kept in `.git/baton/review.md` to read; `baton resume` run by a person adds one line saying how to give the AGENTS.md / CLAUDE.md block to the agent.
- `baton diff <sessionA> <sessionB> [--json]`: compare two agent sessions across every agent Baton reads (a session is looked up as `baton handoff --from-session` looks it up: newest, an agent's newest, an id or id prefix, or a transcript path). The text output has one section per kind — prompts only in A, only in B and shared; files only in A, only in B, shared and the same path with a different status (created / edited / deleted / changed by a command); commands only in A, only in B and shared; plan steps only in A, only in B, shared and at a different status — a heading per side and a summary line. `--json` prints `{ a, b, prompts, files, commands, plan }` (plus `summary`, `same`, `masked`, `truncated`). The same session twice says "No differences." Files outside the repository are counted, not named; only the brief's fields are read (never reasoning, tool output or file contents), and every string is masked and capped as in the brief. The library exports `buildDiff`, `renderDiff`, `DIFF_LIMITS` and their types.
- `baton search <query> [--agent A] [--repo DIR] [--limit N] [--json]`: search this folder's agent sessions across every agent Baton reads (found as `baton handoff --from-session` finds them) for prompts, repository-relative file paths and shell command lines, case-insensitively (Unicode included). Only the brief's fields are read (never reasoning, tool output or file contents); every string is masked and capped as in the brief before it is matched or printed, so secrets and home directories cannot be found through the search. Each result is one matching item — session id, agent, time, kind (`prompt` | `file` | `command`), snippet and match count — ranked by match count then newest session; `--agent` filters by agent id or label, `--limit` caps results (default 20; `total` keeps the full count). `--json` prints `{ query, total, sessions, results, masked, truncated }` (plus `agent` when filtered); no matches prints `No matches for "…" in N sessions.` The library exports `searchSessions`, `renderSearch`, `searchAgent`, `SEARCH_LIMITS` and their types.
- `baton timeline [--agent A] [--repo DIR] [--days N] [--json]`: this folder's agent sessions across every agent Baton reads (found as `baton handoff --from-session` finds them), oldest first, one line each: time, agent, short session id, title, prompt count, files changed inside the repository (files outside it counted apart) and commands run. The title is the agent's own when it keeps one (Claude Code's rename, AI title or summary; Codex's thread name from `session_index.jsonl`), else one made from the files changed; it is masked and capped, and the output carries no prompt text, command lines, outputs or file contents. Sessions with a handoff kept in the repository (`.git/baton/handoffs/`, no hub) are marked with the handoff id and state (`waiting` | `picked_up` | `sent`, newest first); sessions with a bundle kept there (`.git/baton/sessions/`, from `baton import`) are marked `bundle`, and a session kept only as a bundle there (no agent store on this machine) is listed too. `--agent` filters by agent id or label, `--days N` keeps sessions that ran in the last N days (a session straddling the window counts); `--json` prints an array of entries (empty `[]` in a folder with no sessions). The library exports `buildTimeline`, `renderTimeline`, `readRepoMarks`, `TIMELINE_LIMITS` and their types.
- `baton stats [--agent A] [--repo DIR] [--days N] [--json]`: per-agent totals for this folder's agent sessions across every agent Baton reads (found as `baton handoff --from-session` finds them, plus sessions kept only as bundles in the repository, as `baton timeline` reads them): one row per agent with sessions, prompts, files changed inside the repository (files outside counted apart, never named), commands run, first and last activity and average session length (the mean of sessions that recorded both a start and an end, as `45s` / `2m 5s` / `1h 12m` / `2d 3h`), ordered busiest first (most prompts, then sessions, files, commands, agent id), a `Total` row summing the rows (its average over every session) and `Busiest agent: Claude Code (3 prompts in 2 sessions).` Text is an aligned table; `--json` prints `{ agents, totals, busiest }` (plus `agent` and `days` when filtered). `--agent` filters by agent id or label, `--days N` keeps sessions that ran in the last N days (a session straddling the window counts); a folder with no sessions prints `No sessions found here.` (`No Codex sessions found here.`, `No sessions in the last 7 days.`) and `--json` prints empty `agents` with `busiest: null`. Counts and times only: no prompt text, title, command line, file path, tool output or session id. The library exports `buildStats`, `renderStats`, `formatDuration` and their types.
- An Agent Skill (`skills/baton/SKILL.md`).
- Portable handoff bundles (`baton export`, `baton import`, `baton brief --from-bundle`): `baton export <session-id|latest|AGENT> --out FILE.baton.json` writes one versioned JSON file (`format: "baton-handoff-bundle"`, `version: 1`, sha256 `checksum`) with everything a brief is built from — id, agent, cwd, start/end, prompts, plan, files changed (paths relative to cwd), commands with outcome, open questions and counts — masked (`maskSecrets`) and capped, never reasoning, tool outputs or file contents. `baton import FILE.baton.json` checks the size (2 MB), format, version, checksum, field types and caps (clear errors for malformed, oversized, wrong-version or altered files) and registers the bundle in `.git/baton/sessions/` (never committed), so `baton handoff --from-session <id|agent|latest>` falls back to it when the local session store has no match and `baton resume` then works as usual. `baton brief --from-bundle FILE.baton.json --agent <target> [--prompts] [--write]` builds the brief straight from a bundle for the target agent's format (`formatBrief`), with no session store and no hub. `makeBundle`, `parseBundle`, `bundleToRecord`, `bundleChecksum`, `serializeBundle` and the bundle types are exported.
- `baton report <session-id|latest|AGENT|bundle.baton.json> [--repo DIR] [--html FILE | --md FILE] [--no-prompt] [--json]`: write the session brief as a readable handoff report — the goal (and latest prompt), what was done (completed plan steps and commits), the files changed, the commands that failed or whose outcome was not recorded, and what is left (open plan steps and the agent's open questions). Reads a session the way `baton handoff --from-session` does (falling back to a bundle imported into the repository) or a bundle file written by `baton export`; both give the same report. Markdown goes to stdout by default (`--md FILE` writes it to a file); `--html FILE` writes one self-contained, print-friendly HTML file (inline CSS, no scripts or external requests, escaped text, agent/session/time header); `--json` prints the structured `SessionReport`. Same material and masking as the brief (reasoning, tool output and file contents never included); `--no-prompt` leaves the goal and latest prompt out. The library exports `buildReport`, `renderReportMarkdown`, `renderReportHtml`, `escapeHtml` and their types.
- `baton verify <FILE.baton.json> [--json]`: check a handoff bundle without importing or writing anything. Reads the file, checks its size, JSON shape, `format` and `version`, recomputes the sha256 checksum the way `baton export` writes it (`bundleChecksum` over the canonical JSON) and validates every field, enum and cap through `parseBundle`, then prints `OK` and a masked summary of what the bundle holds: session id, agent, title (made from the files changed, as in `baton timeline`), time, files changed count, commands count, next steps count (plan steps not completed), prompts, open questions, exported at, masked count and whether it was truncated. Exit code 1 with a clear message on a missing or unreadable file, bad JSON, wrong format or version, checksum mismatch, field error or oversize; `--json` prints `{ ok, errors, summary }` (`summary` is `null` when the file is not a bundle of this format and version, and on a checksum mismatch still describes what the file claims to hold, masked, with `checksum_ok: false`). Nothing is imported into `.git/baton` and no file is written. The library exports `verifyBundleFile`, `verifyBundleText`, `renderVerify`, `VERIFY_LIMITS` and their types.
- `baton doctor [--repo DIR] [--json]`: check this machine's Baton setup, read-only, in one pass: the config file exists and parses (`warn` if missing, `fail` if unreadable, bad JSON or a wrong field type); the hub address, when one is configured, answers `GET /v1/hub` within 2 seconds over plain HTTP or pinned TLS as the client does, without sending the token (a hub that is not running is a `warn` with a fix, never a failed command; a non-Baton answer, pin mismatch or untrusted certificate is a `fail`); a pinned certificate matches the config shape (a SHA-256 fingerprint, with an `https://` hub; a pin saved for another hub is a `warn` that it does not apply); the repository's `.git/baton/handoffs` parse (count, waiting / picked up / sent, any unreadable file named with a fix); and the current identity (`baton whoami`: the space and access from `GET /v1/space` when the hub is reachable and a token saved, else the local `user/agent@machine`; a rejected token is a `fail`). Each check is `{ name, state, detail, fix? }` with `state` `ok`, `warn` or `fail`; text is an aligned table with fix hints under their row and a summary line, `--json` prints `{ ok, checks }` (`ok` is true when no check failed) and the command exits 1 when a check fails. Never writes, imports or changes anything. The library exports `runDoctor`, `renderDoctor` and their types.
- `baton status [--repo DIR] [--json]`: one screen, read-only — where am I? Short labelled lines: `You` (user/agent@machine from the config), `Space` (the space name on the hub, `none` with no hub, `unknown` when the hub did not answer), `Hub` (address and `reachable`/`unreachable`, or `no hub`), `Waiting for you` (the handoffs waiting for you — the hub's inbox plus open handoffs addressed to one of your other agents, as `baton inbox` and `baton join` read them; or, with no hub or an unreachable hub, the handoffs waiting in this repository — count and the newest three names), `Repository handoffs` (every handoff kept in `.git/baton/handoffs`), `Bundles` (bundles exported into this folder, `*.baton.json` at its top) and `Latest session` (the newest session of this folder across every agent Baton reads, and bundles kept in the repository: agent and start time). The hub is asked in one round — the space, the inbox and the open-handoff listing — sent together and each cut off after 2 s, so the command never waits more than 2 s on the hub; a hub that does not answer (closed port, or a silent one) still prints the screen. `--json` prints `{ whoami: { user, agent, machine, space }, hub: { address, reachable }, inbox: { count, items: [{ name, version, from, created_at }] }, repoHandoffs, bundles, latestSession: { agent, label, time } | null }` (the "No Baton config yet" hint is text only). Never writes, imports, publishes or acknowledges. The library exports `hubStatus`, `localStatus`, `newestSession`, `countExportedBundles`, `buildStatus`, `renderStatus`, `hasBatonConfig`, `STATUS_LIMITS` and their types.
- `baton bundles [--repo DIR] [--json]`: the handoff bundles in this folder, with their verify state. Finds the regular `*.baton.json` files at the top of the folder and one level down (skipping `node_modules` and `.git`, so an imported copy in `.git/baton/sessions` is never listed), checks each the same way `baton verify` does (format, version, the sha256 checksum recomputed the way `baton export` writes it, fields and caps) and lists them newest export first: file (relative to the folder), short session id, agent, export time, title and `ok` or `broken`, with the error (the checksum mismatch, or what else is wrong) under any broken row. Text is a small table and a summary line (`Summary: N bundles, M ok, K broken.`); a folder with no bundles prints `No handoff bundles (*.baton.json) found here.`. `--json` prints the array `[{ file, ok, error?, session, agent, exportedAt, title }]` (`error` only when broken, `session` the full id, strings masked and capped as in `baton verify`; `[]` when none). Read-only: never imports a bundle or writes a file. The library exports `findBundleFiles`, `inspectBundles`, `renderBundles`, `BUNDLE_SUFFIX`, `BUNDLE_SKIP_DIRS` and their types.
- `baton gc [--days N] [--space S] [--repo DIR] [--json] [--apply]`: clean up old handoffs and imported sessions in this repository's local store (`.git/baton/handoffs/` and `.git/baton/sessions/`). A record is a candidate when its own timestamp (a handoff's `created_at`, a session bundle's export time) is strictly older than the cutoff (`now - days`, default 30), so recent items — waiting, picked up, sent or freshly imported — are never candidates; `--days 0` means older than now. Dry run by default: text gives the count by kind, total bytes and the oldest five with age (and `... and N more`), or `Nothing to remove: …`; `--json` prints `{ days, candidates: [{ kind, id, ageDays, bytes }], totals: { count, handoffs, sessions, bytes }, removed? }` (oldest first; `removed` is the same shape as `totals` and only with `--apply`). `--apply` deletes only those files (both files of a handoff, the one bundle file of a session); the hub, other machines, the folder's own config and unrelated files are never touched. `--space` accepts only the local store's space (`local`) and refuses any other name. The library exports `runGc`, `renderGc`, `GC_DEFAULT_DAYS`, `GC_DAY_MS`, `GC_OLDEST_SHOWN` and their types; `listBundleFiles` is exported from `bundle.ts`.
- `baton digest [--days N] [--space S] [--repo DIR] [--json] [--md FILE]`: a period digest of what happened in this folder over the last N days (default 7), read from the same records `baton list`, `baton history`, `baton timeline` and `baton stats` read (the local handoffs in `.git/baton/handoffs/` and the folder's sessions, including sessions kept only as bundles in the repository). Handoffs are in the window by `created_at`, pickups by pickup time, sessions by when they started. The digest gives the handoffs published in the window with their states (`waiting` / `picked up` / `sent`), the agents active in the window (any that published or picked up a handoff or started a session), busiest first, with handoffs published, picked up, sessions started and each agent's most recent handoff; the number of handoffs picked up in the window; and `Open now`, the handoffs still waiting (any age, newest first, the five newest listed and the rest counted). Text is Markdown-shaped (headings and lists) to stdout; `--md FILE` writes the same text as a Markdown file; `--json` prints `{ days, from, to, handoffs: { total, waiting, picked_up, sent, items }, sessions: { started }, agents: [{ agent, label, published, picked_up, sessions, latest }], pickedUp, open: { count, items } }`. `--space` accepts only the local store's space (`local`) and refuses any other name. An empty period prints `Nothing happened in the last N days.` and exits 0. Read-only; names, identities and agent ids are masked (`maskSecrets`, home folders as `~`) and capped; never prompt text, command lines or file contents. The library exports `buildDigest`, `renderDigest`, `runDigest`, `DIGEST_DEFAULT_DAYS`, `DIGEST_DAY_MS`, `DIGEST_LIMITS` and their types; `readFolderSessions` is exported from `timeline.ts`.

### baton-protocol

- The wire format as TypeScript types only (no JavaScript), used by the hub, the agent and the web UI.
