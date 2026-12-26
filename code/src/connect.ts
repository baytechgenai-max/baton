/**
 * `baton mcp-config --client <c> --write` / `--remove`: add (or take out) Baton's MCP server in one
 * client's own config file, after showing the exact change as a diff and asking. Only the `baton`
 * entry is touched: everything else in the file keeps its bytes (the edit is one splice of the
 * original text, checked afterwards by parsing both versions and comparing everything but that
 * entry). The original is copied to `<file>.baton-<time>.bak` first. A file that does not parse is
 * refused and left as it is. Without a terminal to ask in, nothing is written unless `--yes` is
 * given. The entry holds no token: the server reads it from Baton's own config file
 * (`~/.baton/config.json`, written by `init`, `join` or `up`).
 *
 * The JSON and TOML splicing, the diff and the backup are adapted from the same owner's TripCanvas
 * and Vibe Atlas `setup --write`.
 *
 * Where each client keeps its servers, from its own documentation (read 2026-12-21; none of the
 * apps was started here):
 *
 * - Claude Code: the project's `.mcp.json` (project scope, top-level `mcpServers`; the file the
 *   printed snippet has always named), or with `--global` the user scope in `~/.claude.json`
 *   (`CLAUDE_CONFIG_DIR` moves it). https://code.claude.com/docs/en/mcp (scopes). For the user
 *   scope, when the `claude` CLI is on PATH the change is made by its own documented command,
 *   `claude mcp add-json --scope user baton <json>` (and `claude mcp remove --scope user baton`):
 *   Claude Code rewrites `~/.claude.json` itself while it runs, so its own command is the safe
 *   writer there. It refuses a name that exists, so a stale entry is removed first. On Windows a
 *   `claude.cmd` shim cannot take a JSON argument through cmd.exe safely, so there the file is
 *   edited directly unless `claude.exe` is found. `.mcp.json` is a file in your project that Claude
 *   Code only reads, so it is spliced directly, which keeps its indentation and lets `--remove`
 *   give it back byte for byte.
 * - Claude Desktop: `claude_desktop_config.json`, top-level `mcpServers` with `command` and `args`,
 *   in `~/Library/Application Support/Claude/` on macOS, `%APPDATA%\Claude\` on Windows and
 *   `~/.config/Claude/` on Linux ("Connect to local MCP servers",
 *   https://modelcontextprotocol.io/docs/develop/connect-local-servers, which also says to quit
 *   Claude Desktop completely and restart it after saving). Linux is an official beta
 *   (https://support.claude.com/en/articles/10065433-install-claude-desktop); `$XDG_CONFIG_HOME`
 *   replaces `~/.config` there, as VS Code's discovery table for Claude Desktop says
 *   (https://code.visualstudio.com/docs/agents/reference/mcp-configuration). Claude Desktop starts
 *   servers without the shell's PATH, so the entry names this Node by its absolute path. The
 *   documented file is plain JSON, so comments are refused.
 * - Codex: `~/.codex/config.toml`, a `[mcp_servers.baton]` table with `command` and `args`
 *   (`CODEX_HOME` replaces `~/.codex`, and Codex refuses a `CODEX_HOME` that does not exist).
 *   https://developers.openai.com/codex/mcp
 * - Open Interpreter (github.com/openinterpreter/openinterpreter, a distribution fork of Codex; tag `rust-v0.0.71`,
 *   commit cc09c2e; not run here): the same `[mcp_servers.baton]` table in `~/.openinterpreter/config.toml`
 *   (`docs/config.md`: user config; project config `.openinterpreter/config.toml`), read by the same TOML loader
 *   (`codex-rs/config/src/loader/mod.rs`). Its home is `$INTERPRETER_HOME` as given, else `~/.openinterpreter`
 *   (`codex-rs/utils/home-dir/src/lib.rs`); `CODEX_HOME` is deliberately ignored, and a `INTERPRETER_HOME` that does
 *   not exist is refused. The agent label is `open-interpreter`, the name a handoff `--to open-interpreter` is
 *   addressed to (and `<user>/open-interpreter` in the roster).
 * - Cursor: the project's `.cursor/mcp.json`, or `~/.cursor/mcp.json` for every project
 *   (`--global`), top-level `mcpServers`. https://cursor.com/docs/context/mcp
 * - VS Code: the workspace's `.vscode/mcp.json`, top-level `servers`, entries with
 *   `"type": "stdio"`, `command`, `args`. VS Code edits it as JSON with comments, which are kept.
 *   https://code.visualstudio.com/docs/copilot/customization/mcp-servers
 * - Gemini CLI: `~/.gemini/settings.json`, top-level `mcpServers` with `command` and `args`
 *   (`GEMINI_CLI_HOME` replaces the home folder). It strips comments when it reads the file, so
 *   comments are accepted and kept.
 *   https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md
 * - OpenCode: read in its source, github.com/anomalyco/opencode (formerly sst/opencode) at tag
 *   v2.6.6 (commit bd15a6c), and at v1.1.65 (34ebe81) for 1.x; OpenCode itself was not run here.
 *   `opencode mcp add` picks the first of `opencode.json`, `opencode.jsonc`, `.opencode/opencode.json`
 *   and `.opencode/opencode.jsonc` that exists in the project, else `opencode.json`; `--global` does
 *   the same in the global config folder (packages/cli/src/commands/handlers/mcp/add.ts,
 *   `resolveConfigPath`). That folder is `$OPENCODE_CONFIG_DIR` (packages/util/src/global.ts; 1.x
 *   reads it as one more folder), else `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`, on
 *   every platform (packages/util/src/global-roots.ts). Both files are JSONC: comments and trailing
 *   commas are allowed, and kept. The entry is the 1.x form, `"mcp": { "<name>": { "type": "local",
 *   "command": [command, ...args], "enabled": true } }` (packages/core/src/v1/config/mcp.ts), which
 *   1.x reads as it is and 2.x converts (packages/core/src/config/normalize.ts, `normalizeMcp`, and
 *   v1/config/migrate.ts, `migrateMcp`). 2.x's own form, `mcp.servers.<name>` (services/site/src/
 *   docs/content/mcp-servers.mdx), would be read by 1.x as a server named "servers" and refused.
 *   When a file holds both forms under one name, 2.x keeps `mcp.servers.<name>`: that is pointed
 *   out, not edited. As with Cursor, the project file is the default and `--global` writes the
 *   global file; the command is this Node by its absolute path (OpenCode also has a desktop app).
 *   MCP Apps: the terminal does not draw them; 2.x's desktop app can, behind the experimental
 *   `mcp_apps` flag (packages/schema/src/config/flag.ts; packages/desktop/features/mcp-apps).
 *
 * - GitHub Copilot CLI: `$COPILOT_HOME/mcp-config.json`, else `~/.copilot/mcp-config.json`, the servers
 *   under a top-level `mcpServers`, each `{ "type": "local", "command", "args", "tools": ["*"] }`
 *   (docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers, "Editing the
 *   configuration file"; docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference,
 *   "COPILOT_HOME replaces the entire ~/.copilot path"). Checked in the published npm package
 *   `@github/copilot` 1.0.40 by the same owner's TripCanvas (read, never run): a server is `{ command,
 *   args, cwd?, env?, timeout?, tools, type?: "local" | "stdio" }`; a missing `tools` is `["*"]`; the
 *   file is read as JSON with comments (kept here); a file Copilot creates is private (mode 0600), and
 *   one made here is too. Copilot expands `${NAME}` and `$NAME` in the command and arguments, so a
 *   path with a `$` in it is refused, not written wrongly. A terminal: it draws no MCP Apps view, the
 *   tools answer in text. The agent label is `copilot`, the name a handoff `--to copilot` is
 *   addressed to. Not run here: no Copilot CLI is installed and none was signed in.
 * - VS Code's project-root `.mcp.json` (`--vscode-file root`, off by default): VS Code's docs mark
 *   `.vscode/mcp.json` deprecated ("removed in February 2027") and list the workspace-root
 *   `.mcp.json` ("Portable configuration": top-level `mcpServers`, entries `{ "type": "stdio",
 *   "command", "args" }`, `${NAME}` expanded), https://code.visualstudio.com/docs/agents/reference/mcp-configuration
 *   (read 2026-12-21). Claude Code and Copilot CLI read that file too, as plain JSON, so there the
 *   entry is VS Code's (type stdio, this Node by its absolute path), in `mcpServers`, comments
 *   refused, and a `$` in the command refused. It is the same file `--client claude-code` writes: the
 *   one `baton` entry there is replaced by this one, and a re-run of either replaces it back.
 * - Cline, read in github.com/cline/cline at tag v4.1.30 (commit 9989d14, the newest release) and
 *   v3.88.1 (4bb93ee, the last before the SDK rewrite), by the same owner's Vibe Atlas; Cline was not
 *   run here. The file is `cline_mcp_settings.json`, key `mcpServers` (apps/vscode/src/services/mcp/
 *   schemas.ts), read with `JSON.parse`: plain JSON, comments refused. Cline 4.x (the VS Code
 *   extension too; its CLI and JetBrains share the file): `$CLINE_MCP_SETTINGS_PATH`, else
 *   `$CLINE_DATA_DIR/settings`, else `$CLINE_DIR/data/settings`, `$CLINE_DIR` being `~/.cline`
 *   (sdk/packages/shared/src/storage/paths.ts, `resolveMcpSettingsPath`). Cline 3.x:
 *   `<globalStorage>/settings/` of the extension `saoudrizwan.claude-dev` in VS Code's user data
 *   (`~/Library/Application Support/Code` on macOS, `$XDG_CONFIG_HOME` or `~/.config` + `/Code` on
 *   Linux, `%APPDATA%\Code` on Windows; `Code - Insiders`, `VSCodium`, `Cursor`, `Windsurf` in the
 *   other editors: `--editor`). 4.x copies the 3.x file's servers into the shared file once and never
 *   looks again. Without `--editor`: the shared file if it exists, else the first 3.x file that
 *   exists, else the shared one. The entry is the flat form both read, `{ "type": "stdio", "command",
 *   "args" }` with this Node by its absolute path (an editor's extension host may not see the shell's
 *   PATH); 4.x's CLI also writes `{ "transport": {...} }`, which counts as the same entry here.
 *   `disabled`, `autoApprove`, `timeout` and `metadata` are the user's: left as they are, kept when
 *   the entry is updated. Only `${env:NAME}` is expanded (utils/envExpansion.ts): a path with that is
 *   refused. MCP Apps: neither 3.88.1 nor 4.1.30's VS Code extension reads `ui://` resources into its
 *   chat, so Baton's gallery does not draw there; the tools answer in text. The agent label is
 *   `cline`, the name a handoff `--to cline` is addressed to (and `<user>/cline` in the roster).
 * - Roo Code (`rooveterinaryinc.roo-cline`), read in github.com/RooCodeInc/Roo-Code at tag v3.54.0
 *   (commit 27001b2, 2026-05-15, the newest release), by the same owner's Vibe Atlas; Roo Code was not
 *   run here. Two files, both `{ "mcpServers": { "<name>": {...} } }`, read by `McpHub`
 *   (src/services/mcp/McpHub.ts) with `JSON.parse`, so plain JSON: comments are refused. The
 *   project's is `.roo/mcp.json` (read only when it exists, watched for creation and change; "Roo Code
 *   automatically detects and loads this file", apps/docs/docs/features/mcp/using-mcp-in-roo.mdx), and
 *   wins over the global file for a server of the same name. The global one is `mcp_settings.json`
 *   (`GlobalFileNames.mcpSettings`, src/shared/globalFileNames.ts) in the `settings/` folder of the
 *   extension's global storage (`getSettingsDirectoryPath`, src/utils/storage.ts):
 *   `<VS Code user data>/User/globalStorage/rooveterinaryinc.roo-cline/settings/` (the id is
 *   `publisher.name`, `RooVeterinaryInc`, `roo-cline`; VS Code lowercases it for the folder), user data
 *   being `~/Library/Application Support/Code` on macOS, `$XDG_CONFIG_HOME` or `~/.config` on Linux,
 *   `%APPDATA%\Code` on Windows (also `Code - Insiders`, `VSCodium`, `Cursor`, `Windsurf`, as for
 *   Cline). The setting `roo-cline.customStoragePath` moves that folder (`getStorageBasePath`) and is
 *   not read here. The entry (`ServerConfigSchema`): stdio is `{ "type": "stdio" (optional), "command",
 *   "args", "env", "cwd" (default: the first workspace folder), "disabled", "timeout" (1 to 3600
 *   seconds, default 60), "alwaysAllow" (tool names), "watchPaths", "disabledTools" }`; the user's
 *   `disabled`, `alwaysAllow`, `timeout`, `watchPaths` and `disabledTools` are kept, `cwd` is not. Roo
 *   expands `${env:NAME}` and `${workspaceFolder}` over the whole entry (`injectVariables`,
 *   src/utils/config.ts): a path with either is refused. The project file is the default and
 *   `--global` writes the user file; the entry is the same in both (Baton is not tied to a project),
 *   with this Node by its absolute path, the token never in it. `--editor code|insiders|vscodium|
 *   cursor|windsurf` picks the editor; without it the first of them whose file exists, else VS Code's.
 *   The Roo CLI keeps the same file under `~/.vscode-mock/global-storage/` and is not written here.
 *   MCP Apps: Roo's `use_mcp_tool` turns a tool's result into text and images
 *   (src/core/tools/UseMcpToolTool.ts); the source has no `ui://` handling, so Baton's gallery does
 *   not draw there; the tools answer in text. The agent label is `roo`, the name a handoff
 *   `--to roo` is addressed to (and `<user>/roo` in the roster).
 * - Kilo Code (`kilocode.kilo-code`), read in github.com/Kilo-Org/kilocode at tag v7.10.0 (commit
 *   e615748, 2026-12-18, the newest release); Kilo Code was not run here. Kilo 7 is a fork of
 *   OpenCode (VS Code extension, CLI `kilo`, desktop app on one engine), so its config is OpenCode's
 *   with Kilo's names: `kilo.jsonc` or `kilo.json` (also `opencode.jsonc` / `opencode.json`), key
 *   `mcp`, entries `{ "type": "local", "command": [command, ...args], "environment", "cwd",
 *   "enabled", "timeout" }` (packages/core/src/v1/config/mcp.ts; `env` is accepted for
 *   `environment`). `kilo mcp add` picks the first of `kilo.jsonc`, `kilo.json`, `opencode.jsonc`,
 *   `opencode.json` in `.kilo/`, then `.kilocode/`, then the project folder that exists, else
 *   `kilo.json` in the project; with `--global` (and in its non-interactive form) the first of those
 *   four in the global folder, else `kilo.json` (packages/opencode/src/cli/cmd/mcp.ts,
 *   `resolveConfigPath`). The global folder is `$KILO_CONFIG_DIR`, else `$XDG_CONFIG_HOME/kilo`, else
 *   `~/.config/kilo` on every platform (packages/core/src/global.ts with xdg-basedir; the extension
 *   lists the same folder in packages/kilo-vscode/src/kilo-provider/config-file.ts). Files are read as
 *   JSONC with trailing commas allowed (`ConfigParse.jsonc`): comments and trailing commas are kept
 *   here, though `kilo mcp add` itself rewrites a `.json` file without comments
 *   (`KilocodeMcpConfig.format`). A local server starts in the workspace folder with the engine's
 *   environment plus the entry's `environment` (packages/opencode/src/mcp/index.ts, `connectLocal`).
 *   The entry is OpenCode's 1.x one with this Node by its absolute path, `enabled: true`; the user's
 *   `timeout` is kept. As for OpenCode the project file is the default and `--global` the user file.
 *   `{env:NAME}` and `{file:path}` are substituted in the config text: a path with either is
 *   refused. MCP Apps: neither the extension nor the engine reads `ui://` resources into the chat, so
 *   Baton's gallery does not draw there; the tools answer in text. The agent label is `kilo`, the
 *   name a handoff `--to kilo` is addressed to (and `<user>/kilo` in the roster).
 * - Zed (the editor's built-in agent panel), read in github.com/zed-industries/zed at tag v1.33.0
 *   (commit 3b41dc2, the newest release) with the docs at that tag; Zed was not run here. MCP servers are
 *   `context_servers` in `settings.json` (docs/src/ai/mcp.md, "Settings -> AI -> MCP Servers"), a map of
 *   name to entry (`ContextServerSettingsContent`, crates/settings_content/src/project.rs: untagged,
 *   `Stdio { enabled (default true), remote, command, args, env, timeout }`, `Http { url, headers, ... }`,
 *   `Extension { settings }`). The stdio entry is the flat form, `{ "command": "<path>", "args": [...],
 *   "env": {...} }`. Older Zed wrote `{ "source": "custom", "command": { "path", "args", "env" } }`
 *   (the nested form, migrated to this one when Zed starts: crates/migrator, m_2025_11_25 and the
 *   flatten migration), so an old-shaped entry is replaced here, not kept. The user file is
 *   `settings.json` in Zed's config folder (crates/paths/src/paths.rs `config_dir()`): `~/.config/zed`
 *   on macOS (not `$XDG_CONFIG_HOME`), `$XDG_CONFIG_HOME/zed` on Linux and FreeBSD (`$FLATPAK_XDG_CONFIG_HOME`
 *   first under Flatpak), `%APPDATA%\Zed` on Windows. A project's is `.zed/settings.json` in a worktree root
 *   (`local_settings_file_relative_path`); the context server store reads each visible worktree's merged
 *   settings (crates/project/src/context_server_store.rs `resolve_all_context_server_settings`), but
 *   Zed starts no server from a project's file until the worktree is trusted (docs/src/worktree-trust.md:
 *   Restricted Mode stops "MCP servers from being installed and spawned"; global ones start regardless).
 *   Settings are JSONC (`parse_json_with_comments`, crates/settings_json, serde_json_lenient): comments
 *   and trailing commas are allowed, and kept. Zed starts a stdio server through the system shell with
 *   its own environment plus `env` (`ContextServer::stdio`, crates/context_server/src/transport/
 *   stdio_transport.rs), program and arguments quoted for that shell: so, as for Cursor, the entry is
 *   this Node by its absolute path (Zed started from the Dock has no shell PATH). As with Cursor, the
 *   project file is the default and `--global` writes the user file; the entry is the same in both
 *   (Baton is not tied to a project). The user's `enabled`, `remote` and `timeout` on the entry are
 *   kept. The token is never in the entry: the server reads it from the Baton config file. MCP Apps:
 *   Zed's MCP client (crates/context_server) declares only sampling, roots and experimental capabilities
 *   and has no `ui://` handling, so Baton's gallery does not draw there; the tools answer in text. The
 *   agent label is `zed`, the name a handoff `--to zed` is addressed to (and `<user>/zed` in the roster).
 * - Continue (continue.dev: the VS Code and JetBrains extensions and the `cn` command line), as read in
 *   github.com/continuedev/continue at tags v1.5.45 and v2.1.0-vscode with its docs for the same owner's
 *   FounderKit and Vibe Atlas `setup --write continue` (adapted from those); Continue was not run here. A
 *   server is a "block" file in a `mcpServers/` folder: the project's `.continue/mcpServers/`, or the one in
 *   Continue's global folder (`~/.continue`, or `$CONTINUE_GLOBAL_DIR`, core/util/paths.ts). A block file has
 *   `name`, `version`, `schema` and one `mcpServers` entry (docs/customize/deep-dives/mcp.mdx, "Quick Start";
 *   `blockSchema` in packages/config-yaml), `{ name, type: stdio, command, args, env, connectionTimeout }`.
 *   So Baton writes a file of its own, `baton.yaml`, whole: no file of the user's is edited. A file of that
 *   name that is not Baton's (no `name: Baton` block with a `baton` server) is refused, not overwritten; the
 *   user's `connectionTimeout` is kept; `--remove` deletes the file after the usual backup. `${{ ... }}` in a
 *   block file is a template (secrets, inputs): a path with one is refused. A relative `$CONTINUE_GLOBAL_DIR`
 *   is resolved by Continue from the folder it starts in, which is not known here: `--global` is refused then.
 *   The project file is the default and `--global` the user one, the same entry in both; this Node by its
 *   absolute path (the extension host may not see the shell's PATH). MCP tools work only in Agent mode.
 *   MCP Apps: Continue's chat view renders a tool's `ui://` resource in a sandboxed frame (read in its
 *   source for those ports), so Baton's gallery should draw there; not run with Baton. The `cn` command line
 *   reads `~/.continue/config.yaml` and not these folders, which the reply says. The agent label is
 *   `continue`, the name a handoff `--to continue` is addressed to (and `<user>/continue` in the roster).
 * - Goose (Block's open-source agent: the `goose` CLI and Goose Desktop, one engine), as read in
 *   github.com/block/goose at tag v1.64.0 with the docs at that tag for the same ports; Goose was not run
 *   here. MCP servers are "extensions" in `config.yaml`, key `extensions`, a map of key to entry
 *   (documentation/docs/guides/config-files.md; the stdio variant: `type: stdio`, `name`, `cmd`, `args`,
 *   `envs` (alias `env`), `env_keys`, `timeout` (default 300), `description`, `cwd`, `available_tools`;
 *   `enabled` has no default, an entry without it is skipped as malformed). The file is
 *   `Paths::config_dir()/config.yaml`: `$GOOSE_PATH_ROOT/config` when that is an absolute path, else
 *   `~/.config/goose` (`$XDG_CONFIG_HOME/goose`) on macOS and Linux and `%APPDATA%\Block\goose\config` on
 *   Windows (the same rule Baton's Goose session reader follows for the data folder). There is no project
 *   file (so no `--global`). Goose itself rewrites the whole file through serde_yaml when an extension
 *   changes, so its comments do not last; this edit (goose-yaml.ts) keeps them while the file is Goose's own
 *   plain block style, and refuses anything else with the line. A missing file is not created: Goose's first
 *   run (`goose configure`: provider, default extensions) makes it. The user's `enabled`, `timeout`,
 *   `description`, `display_name`, `env_keys`, `available_tools` and `bundled` on the entry are kept. This
 *   Node by its absolute path (Goose Desktop started from the Dock has no shell PATH). MCP Apps: Goose
 *   Desktop is a host since 1.19 (it renders a tool's `_meta.ui.resourceUri` resource in a sandboxed
 *   iframe, read in its source for those ports), so Baton's gallery should draw there; not run with Baton.
 *   The CLI is a terminal: the tools answer in text. The agent label is `goose`, the name a handoff
 *   `--to goose` is addressed to (and `<user>/goose` in the roster).
 * - Qwen Code (QwenLM's fork of Gemini CLI), as read in github.com/QwenLM/qwen-code at tag v0.30.9 (07cb75e) for the
 *   same owner's Vibe Atlas `setup --write qwen` (adapted from it); Qwen Code was not run here. The user settings
 *   file `~/.qwen/settings.json`, or `$QWEN_HOME/settings.json`: `QWEN_HOME` replaces `~/.qwen` itself (a leading `~`
 *   is the home folder, a relative path is taken from the current folder; `Storage.getGlobalQwenDir`,
 *   packages/settings/src/config/storage-paths-lite.ts). Top-level `mcpServers`, entries `{ command, args }`: Gemini
 *   CLI's shape (`settingsSchema.ts`, `commands/mcp/add.ts`, whose default scope is this file). Qwen Code strips
 *   comments when it reads the file (`strip-json-comments`), so comments are accepted and kept; no trailing commas.
 *   It connects no MCP server in a folder the person has not trusted (docs/users/features/mcp.md). The terminal
 *   does not draw MCP Apps views; its Web Shell (`qwen serve`) does (`McpApp.tsx`), not tried with Baton. The agent
 *   label is `qwen`, the name a handoff `--to qwen` is addressed to (and `<user>/qwen` in the roster).
 * - Crush (Charm's terminal agent), as read in github.com/charmbracelet/crush at tag v1.1.0 (fab3133); Crush was not run
 *   here. Its global JSON config: `$CRUSH_GLOBAL_CONFIG/crush.json`, else `crush/crush.json` in `$XDG_CONFIG_HOME`, else in
 *   `~/.config` (on Windows too: `internal/config/load.go` `GlobalConfig`, `internal/home/home.go`). Top-level `mcp`,
 *   entries `{ type: "stdio", command, args, env? }` (`config.go` `MCPConfig`, docs/integrations/01-mcps.md). Crush checks
 *   the file with `json.Valid`: plain JSON, no comments. Crush now prefers a Bash `crushrc` beside it and calls the JSON
 *   "legacy" but still reads it and merges both (a crushrc wins on the same key; docs/configuration/index.md); Baton edits
 *   the JSON, which it can change without running anyone's script. Crush runs `command` and each of `args` through its
 *   shell's here-document expansion when it starts the server (`createTransport`, `shell.ExpandValueInDir`): `$`, a
 *   backquote and a backslash before one of those three would change, so they are escaped ({@link crushLiteral}). The
 *   terminal draws no MCP Apps views (nothing in its source reads `ui://` resources): the tools answer in text and the
 *   gallery is a link. Its MCP client is `crush`; the agent label is `crush`, the name a handoff `--to crush` is addressed
 *   to (and `<user>/crush` in the roster).
 * - Freehand (Microsoft's MIT coding agent, github.com/microsoft/FreeHand at commit e8dfbed, 21 Dec 2026, no release tag
 *   yet), as read in its source; Freehand was not run here. Its one MCP file: `<home>/config.json` (`session.py`
 *   `settings_path`, `mcp.py`), `<home>` being `$FREEHAND_HOME` taken as given (`auth.py` `home`: no `~`; a relative path
 *   is from the folder Freehand starts in) or `~/.freehand`; no project file ("There is no project configuration": a
 *   repository cannot add servers). Top-level `mcp_servers`, entries `{ command, args, env? }` for a server started as a
 *   process or `{ url, headers? }` for one over HTTP (`docs/config.md`, `freehand mcp add`); `${NAME}` in env and header
 *   values is read from the environment at each call. Freehand reads the file with `json.loads` and writes it with
 *   `json.dumps(indent=1)`: plain JSON, no comments, no trailing commas, and the other settings in the file (model,
 *   projects, ...) are kept. Tools are all this client asks a server for; a `ui://` resource is never read (its terminal,
 *   `freehand web`, the desktop app and `freehand acp`): the tools answer in text and the gallery is a link. The agent
 *   label is `freehand`, the name a handoff `--to freehand` is addressed to (and `<user>/freehand` in the roster).
 * - Kimi CLI (Moonshot AI's terminal agent), as read in github.com/MoonshotAI/kimi-cli at tag 1.52.0 (9ab1286); Kimi CLI
 *   was not run here. Its one MCP file: `<share>/mcp.json` (`src/kimi_cli/cli/mcp.py` `get_global_mcp_config_file`),
 *   `<share>` being `$KIMI_SHARE_DIR` taken as given (no `~`; a relative path from the current folder) or `~/.kimi`
 *   (`share.py`); no project file (`--mcp-config-file` replaces it for one run). Top-level `mcpServers`, entries
 *   `{ command, args, env? }` as `kimi mcp add --transport stdio <name> -- <command> [args...]` writes them, checked with
 *   fastmcp's `MCPConfig`. Kimi CLI reads it with `json.loads` (and writes it with `json.dumps(indent=2)`): plain JSON,
 *   no comments, no trailing commas. It starts the servers after changing into its work folder (`app.py`). Nothing in
 *   Kimi CLI (its terminal, `kimi web`, `kimi vis`, the ACP server for editors) reads a `ui://` resource: the tools
 *   answer in text and the gallery is a link. The agent label is `kimi`, the name a handoff `--to kimi` is addressed to
 *   (and `<user>/kimi` in the roster).
 * - Codewhale (codewhale-hq/Codewhale, a Rust terminal/web/desktop agent), as read in github.com/codewhale-hq/Codewhale at
 *   tag v0.10.5 (commit fbfb047); Codewhale was not run here. Its one MCP file: `<codewhale home>/mcp.json`
 *   (`crates/runtime/src/config/paths.rs` `default_mcp_config_path`, `crates/mcp/src/config.rs` `McpConfig`),
 *   `<codewhale home>` being `$CODEWHALE_HOME` (an absolute path, `~` expanded; a relative one is refused), else
 *   `~/.codewhale`; `$CODEWHALE_MCP_CONFIG` (or the legacy `$DEEPSEEK_MCP_CONFIG`) naming an absolute file takes
 *   precedence (`crates/runtime/src/config.rs` `mcp_config_path`). When `~/.codewhale/mcp.json` does not exist but the
 *   legacy `~/.deepseek/mcp.json` does, Codewhale reads the legacy file. A project `.codewhale/mcp.json` loads only after
 *   workspace trust and `/mcp approve <digest>`, so Baton writes the user file only. Top-level `servers` (canonical, what
 *   `codewhale mcp init` writes) or `mcpServers` (alias); a file holding both fails to parse. Entries `{ command, args,
 *   env? }` for stdio. Codewhale Desktop and `codewhale web` render SEP-1865 MCP Apps views (`ui://`, `_meta.ui`) in a
 *   sandboxed host; the terminal TUI does not (docs/MCP.md, v0.10.5). The agent label is `codewhale`, the name a handoff
 *   `--to codewhale` is addressed to (and `<user>/codewhale` in the roster).
 * - Forge (Tailcall's `forge`; tailcallhq/forgecode, once antinomyhq/forge), as read in its source at tag v2.14.0 (6ab58df);
 *   Forge was not run here. Its one MCP file is `<base>/.mcp.json` (`Environment::mcp_user_config`, user scope;
 *   `Environment::mcp_local_config` is a project's `.mcp.json`, left alone): `<base>` is `$FORGE_CONFIG` (a path),
 *   else `~/forge` when that folder exists (legacy), else `~/.forge` (`ConfigReader::resolve_base_path`). Top-level
 *   `mcpServers` (`McpConfig`), entries stdio `{ command, args, env?, timeout?, disable? }` or remote `{ url, headers? }`
 *   (`McpStdioServer` / `McpHttpServer`; `forge mcp import <json> --scope user` writes the same file). The file is read
 *   with `serde_json` and `McpConfig` denies unknown fields: plain JSON, no comments, nothing else at the top. A
 *   user's `timeout` and `disable` on the entry are kept. Forge's terminal draws no MCP Apps views (its MCP client
 *   never reads a `ui://` resource): the tools answer in text and the gallery is a link. Its MCP client is `forge`;
 *   the agent label is `forge`, the name a handoff `--to forge` is addressed to (and `<user>/forge` in the roster).
 * - OpenHands (the CLI: github.com/All-Hands-AI/OpenHands-CLI at tag 1.16.0, 2963442, 8 May 2026), as read in
 *   `openhands_cli/locations.py`, `mcp/mcp_utils.py`, `argparsers/mcp_parser.py`; OpenHands was not run here. Its one
 *   MCP file: `<persistence>/mcp.json` (`MCP_CONFIG_FILE`), `<persistence>` being `$OPENHANDS_PERSISTENCE_DIR` taken as
 *   given (no `~`; a relative path from the current folder) or `~/.openhands` (`get_persistence_dir`). Top-level
 *   `mcpServers`, entries `{ command, args }` as `openhands mcp add <name> --transport stdio <command> -- <args...>`
 *   writes them, read and written with fastmcp's `MCPConfig`: plain JSON, no comments, no trailing commas. A user's
 *   `enabled` or `transport: "stdio"` on the entry is kept. Agent Canvas (the GUI) keeps its servers in
 *   `~/.openhands/settings.json` under `agent_settings.mcp_config` (agent-server `persistence/store.py`), which Baton
 *   does not edit. OpenHands draws no MCP Apps views (nothing in Agent Canvas's `src/`, `electron/` or the CLI reads a
 *   `ui://` resource): the tools answer in text and the gallery is a link. The agent label is `openhands`, the name a
 *   handoff `--to openhands` is addressed to (and `<user>/openhands` in the roster).
 * - Mistral Vibe (Mistral AI's terminal agent, the `vibe` CLI), as read in github.com/mistralai/mistral-vibe at tag v3.2.7
 *   (c3b1461); Vibe was not run here. Its user config: `<vibe home>/config.toml` (`vibe/core/config/layers/user.py`
 *   `UserConfigLayer`, `vibe/core/paths/_vibe_home.py` `VIBE_HOME`), `<vibe home>` being `$VIBE_HOME` (a leading `~`
 *   expanded, a relative path from where Vibe runs) or `~/.vibe`. `mcp_servers` is a list of tables (`vibe/core/config/
 *   vibe_schema.py`, `models.py` `MCPStdio`): `[[mcp_servers]]` with `name`, `transport = "stdio"`, `command`, `args`,
 *   optional `env`, `cwd`; names are normalized to letters, digits, `_` and `-`. Vibe's own writer (tomlkit, whole
 *   document) does not keep comments, so Baton edits the text itself (vibe-toml.ts), keeping comments and other
 *   servers. A project's `.vibe/config.toml` exists but only in a trusted folder and is not written here. The CLI draws
 *   no MCP Apps views (only the app server serves `_meta.ui` apps, to clients declaring `mcpServerApps: true`): the
 *   tools answer in text and the gallery is a link. The agent label is `vibe`, the name a handoff `--to vibe` is
 *   addressed to (and `<user>/vibe` in the roster).
 * - pi (earendil-works/pi), as read in github.com/earendil-works/pi at tag v1.11.0 (968e938); pi was not run here. Two
 *   `mcp.json` files: the project's `.pi/mcp.json`, read only after project trust (`src/extensions/mcp/config.ts`
 *   `loadMcpConfig`, `docs/mcp.md`), and the agent dir's `mcp.json`: `$PI_CODING_AGENT_DIR/mcp.json` (`~` expanded, a
 *   relative one from where pi runs; `src/config.ts` `getAgentDir`), else `~/.pi/agent/mcp.json`, for every project. Both
 *   hold top-level `mcpServers`, entries `{ command, args, env?, cwd? }` (pi's `pi mcp add baton -- node ...` writes
 *   `{ command, args }`; `-l` picks the project file). pi reads them with `JSON.parse` (plain JSON, no comments or
 *   trailing commas) and keeps other fields; the entry's `enabled`, `exposure`, `toolExposure`, `timeout`, `protocol`,
 *   `description`, `env` and `cwd` are the user's (set by `pi mcp add` or `/mcp`), kept on update. A project entry
 *   replaces a user-level one of the same name; `~` in `command`, an argument or `cwd` names the home folder, and `env`
 *   values expand `${NAME}`. pi does not render MCP Apps views: it omits `ui://` and `text/html;profile=mcp-app`
 *   resources (`docs/mcp.md`, `src/extensions/mcp/resources.ts`), so the tools answer in text and the gallery is a link.
 *   The agent label is `pi`, the name a handoff `--to pi` is addressed to (and `<user>/pi` in the roster).
 * - Janus (janus-sh/Janus, a fork of the pi engine), as read in github.com/janus-sh/Janus at tag v0.3.2 (acf2763); Janus
 *   was not run here. Janus runs `@earendil-works/pi-coding-agent` 1.6.1 with a front package naming it `janus` with
 *   config folder `.janus` (`lib/engine.mjs`), so its MCP files are pi's under Janus's names: the project's
 *   `.janus/mcp.json`, read only after project trust (`dist/extensions/mcp/config.js` `loadMcpConfig`), and the agent
 *   dir's `mcp.json` for every project, the agent dir being `$JANUS_CODING_AGENT_DIR` (`~` expanded, a relative one from
 *   where janus runs), else `<JANUS_HOME>/agent` (`$JANUS_HOME` expanded, else `~/.janus/agent`; `lib/main.mjs`), else
 *   `~/.janus/agent`. Top-level `mcpServers`, entries `{ command, args, env?, cwd? }`; plain JSON, other fields kept; the
 *   user's fields on the entry kept on update. Janus draws no MCP Apps views (the pi engine omits `ui://` resources): the
 *   tools answer in text and the gallery is a link. The agent label is `janus`, the name a handoff `--to janus` is
 *   addressed to (and `<user>/janus` in the roster).
 *
 * - Reasonix (esengine/DeepSeek-Reasonix, the coding agent `reasonix`, studio v2.61.0, commit cd20bb5, MIT), as read
 *   in its source; Reasonix was not run here. Its project MCP file is Claude Code's `.mcp.json` at the repository root
 *   (`internal/contract/config/mcpjson.go` `mcpJSONFile`, `loadMCPJSON`: top-level `mcpServers`, entries `{ command,
 *   args, env?, ... }`, plain JSON; also read by Claude Code), merged over the user's own servers. A server declared by
 *   the repository does not start until the person approves it: `reasonix mcp enable baton` (an undecided
 *   repository-declared server stays off, `internal/contract/config/activation_mcp.go`). The user-wide file is
 *   Reasonix's home `config.toml` (`$REASONIX_HOME/config.toml`, else `~/.reasonix/config.toml`; `%APPDATA%\reasonix\
 *   config.toml` on Windows), where an MCP server is a `[[plugins]]` array-of-tables entry with `name`, `command`,
 *   `args` (and `env`, `auto_start`, `load`, timeouts, ...; `internal/contract/config/plugin_entry.go`); such a server
 *   starts by default. The home is `$BATON_REASONIX_DIR` (Baton's own, for tests), else `$REASONIX_HOME`, else
 *   `~/.reasonix`; `config.toml` stays in the home even when `$REASONIX_STATE_HOME` moves sessions. Reasonix draws no
 *   MCP Apps views (its terminal and desktop answer in text): the tools answer in text and the gallery is a link. The
 *   agent label is `reasonix`, the name a handoff `--to reasonix` is addressed to (and `<user>/reasonix` in the roster).
 *
 * - Qoder CLI (Alibaba's terminal agent, `qoder` / `qodercli`, npm `@qoder-ai/qodercli` 1.2.3; docs.qoder.com/cli), as
 *   read in its docs and published bundle; Qoder CLI was not run here. Its user settings file `~/.qoder/settings.json`
 *   (under `$QODER_CONFIG_DIR` when set, else `$QODER_CLI_HOME` or the home folder joined with `$QODER_CONFIG_DIR_NAME`
 *   or `.qoder`; `si` in the bundle) holds `mcpServers` for every project (`docs.qoder.com/cli/mcp-reference`). Its
 *   project files: `.qoder/settings.local.json` (`mcpServers`, the default scope of `qoder mcp add`, loaded only in a
 *   trusted folder), `.qoder/settings.json` (`mcpServers`) and `.mcp.json` (`mcpServers`), both project-level files
 *   requiring approval (`mcp.enableAllProjectMcpServers` or `mcp.enabledProjectMcpServers`). Baton writes the user
 *   settings file with `--global`, and the default-scope `.qoder/settings.local.json` for a project. Top-level
 *   `mcpServers`, entries `{ command, args, env?, cwd? }`, plain JSON, other fields kept. Qoder CLI draws no MCP Apps
 *   views (its terminal answers in text): the tools answer in text and the gallery is a link. The agent label is
 *   `qoder`, the name a handoff `--to qoder` is addressed to (and `<user>/qoder` in the roster).
 *
 * - Qoder CLI CN (the Chinese build of the same CLI, `qoderclicn` / `qodercn`, npm `@qodercn-ai/qoderclicn` 1.2.3),
 *   as read in its published bundle (`bundle/qoderclicn.js`, brand `cn`); it was not installed or run here. Its user
 *   settings file `~/.qoder-cn/settings.json` (under `$QODERCN_CONFIG_DIR` when set, else `$QODERCN_CLI_HOME` or the
 *   home folder joined with `$QODERCN_CONFIG_DIR_NAME` or `.qoder-cn`; `si` in the bundle) holds `mcpServers` for
 *   every project. Its project files are Qoder CLI's, because the CN build's project configuration folder is still
 *   `.qoder` (`BRAND_PROJECT_CONFIG_DIR_NAME`): `.qoder/settings.local.json` (`mcpServers`, the default scope of
 *   `qoderclicn mcp add`, loaded only in a trusted folder), `.qoder/settings.json` and `.mcp.json` (both requiring
 *   approval). Baton writes the user settings file with `--global`, and the default-scope
 *   `.qoder/settings.local.json` for a project. Top-level `mcpServers`, entries `{ command, args, env?, cwd? }`,
 *   plain JSON, other fields kept (the same `MCPServerConfig` schema as Qoder CLI). It draws no MCP Apps views. The
 *   agent label is `qodercn`, the name a handoff `--to qodercn` is addressed to (and `<user>/qodercn` in the roster).
 *
 * - Factory Droid CLI (Factory's terminal coding agent, `droid`, npm `@factory/cli` 1.40.0; docs.factory.com/harness/mcp),
 *   as read in its published package, its binary's strings, its SDK and its docs; it was not installed or run here. Its
 *   user MCP file is `<factory home>/mcp.json` (`droid mcp add` writes it), the factory home being `$FACTORY_HOME_OVERRIDE`
 *   when non-empty (resolved; the binary's override, else `~/.factory`, `%USERPROFILE%\.factory` on Windows). Its
 *   project file is `.factory/mcp.json` in the project root (a `.factory/mcp.json` in an ancestor folder is read too; a
 *   project server of the same name is loaded instead of the user's). Top-level `mcpServers`, entries `{ type?:
 *   "stdio" | "http" | "sse", command, args, env?, url?, headers?, oauth?, disabled?, enabledTools?, disabledTools?,
 *   timeout?, connectTimeout? }` (`type` omitted means stdio); parsed with jsonc-parser (`parseJsoncText` in the
 *   binary): comments and trailing commas allowed and kept, other settings and entry keys kept. `${NAME}` is expanded in
 *   env values, headers values and oauth client fields only (not command, args or url). A stdio server starts in the
 *   folder droid runs in (no `cwd` key). Droid draws no MCP Apps views (no `ui://` handling in the binary): the tools
 *   answer in text and the gallery is a link. The agent label is `droid`, the name a handoff `--to droid` is addressed
 *   to (and `<user>/droid` in the roster).
 *
 * - Devin CLI (Cognition's terminal coding agent, `devin`, npm `devin` 3000.18.2; "Devin for Terminal", the Devin Local
 *   agent that carries over Windsurf/Cascade's controls; docs.devin.ai/cli, MCP Configuration), as read in its
 *   published package, its binary's strings and its docs, and tried in a scratch home; no account was used. Its user
 *   MCP file is `~/.config/devin/mcp_config.json` (`%APPDATA%\devin\mcp_config.json` on Windows; `$XDG_CONFIG_HOME`
 *   moves it on macOS and Linux). Its project files are `.devin/mcp_config.local.json` (gitignored; the default scope of
 *   `devin mcp add`) and `.devin/mcp_config.json` (shared); Baton writes the local one, and a shared server of the same
 *   name is loaded instead. Top-level `mcpServers`, entries `{ command, args, env?, disabled? }` for stdio or `{ url,
 *   transport?, headers?, oauthClientId?, oauthClientSecret?, oauthResource?, oauthScopes?, disabled?, disabledTools? }`
 *   for HTTP; JSONC (comments and trailing commas allowed), other settings and entry keys kept. Devin CLI draws no MCP
 *   Apps views (its terminal answers in text): the tools answer in text and the gallery is a link. The agent label is
 *   `devin`, the name a handoff `--to devin` is addressed to (and `<user>/devin` in the roster).
 *
 * - Amazon Q Developer CLI (AWS's terminal agent, `q`, github.com/aws/amazon-q-developer-cli), as read at tag v1.19.7
 *   (cf39ab6); Amazon Q was not run here. Its global MCP file: `~/.aws/amazonq/mcp.json` (`crates/chat-cli/src/util/paths.rs`
 *   `global::MCP_CONFIG`, `src/cli/mcp.rs` default scope); a project `.amazonq/mcp.json`
 *   (`workspace::MCP_CONFIG`) is read too and wins on a name clash (v1.19.7 `cli/agent/mod.rs`
 *   `load_legacy_mcp_config`), and `q mcp add --scope workspace` writes it; one global file for every project, so no
 *   `--global`. Top-level `mcpServers`, entries `{ command, args, ... }` (`cli/chat/tools/custom_tool.rs`
 *   `CustomToolConfig`, `type` defaulting to stdio, as `q mcp add --name <name> --command <cmd> --args <arg>` writes
 *   them; JSON read by serde_json: plain JSON, no comments). Baton writes the global file. The terminal draws no MCP
 *   Apps views (no `ui://` reading in its source): the tools answer in text and the gallery is a link. Its MCP client
 *   calls itself `Q DEV CLI` (`mcp_client/client.rs` `get_info`); the agent label is `amazon-q`, the name a handoff `--to amazon-q` is addressed to
 *   (and `<user>/amazon-q` in the roster).
 * - Codebuff (the Freebuff CLI, CodebuffAI/freebuff; `freebuff`), as read in github.com/CodebuffAI/freebuff at commit
 *   9d361ed (HEAD, 22 Dec 2026); Codebuff was not run here. Its user MCP file is `~/.agents/mcp.json`
 *   (`sdk/src/agents/load-agents.ts` `getUserAgentDir`, `sdk/src/agents/load-mcp-config.ts`)
 *   and a project's `.agents/mcp.json` is read too once the repository `.agents` folder is trusted (the CLI's trust gate,
 *   `cli/src/utils/agent-dir-trust.ts`; `CODEBUFF_TRUST_AGENT_DIRS=1` or `--trust-agents` in CI). Top-level
 *   `mcpServers`, entries `{ command, args, env? }` (the standard shape; `type` defaults to stdio). Plain JSON, checked
 *   by zod (`sdk/src/agents/load-mcp-config.ts`): no comments, no trailing commas. `$NAME` in an `env` value is an
 *   environment variable reference; command and args are passed as they are. The agent label is `codebuff`, the name
 *   a handoff `--to codebuff` is addressed to (and `<user>/codebuff` in the roster). Nothing in it reads a `ui://`
 *   resource: the tools answer in text and the gallery is a link.
 * - Deep Code CLI (lessweb's terminal agent tuned for DeepSeek models, `deepcode`), as read in
 *   github.com/lessweb/deepcode-cli at tag v0.7.2 (09e1e49); Deep Code CLI was not run here. Its user settings file is
 *   `~/.deepcode/settings.json` (`packages/core/src/settings.ts` `getUserSettingsPath`; a project `.deepcode/settings.json`
 *   may also exist, and both are merged by `mergeMcpServers`), top-level `mcpServers`, entries `{ command, args?, env? }`
 *   (`McpServerConfig`; docs/mcp_en.md). Read with `JSON.parse` (`readSettingsFile`): plain JSON, no comments, no trailing
 *   commas. The user's `env` block (model, key) and other settings are kept by the splice. Deep Code CLI adds `-y` to
 *   `npx` arguments itself and starts the server in the folder it runs in (`mcp/mcp-client.ts`: no `cwd`). No `ui://`
 *   resource or MCP Apps support in its source: the tools answer in text and the gallery is a link. The agent label is
 *   `deepcode`, the name a handoff `--to deepcode` is addressed to (and `<user>/deepcode` in the roster).
 * - MiMo Code (XiaomiMiMo/MiMo-Code, Xiaomi's fork of OpenCode), as read in github.com/XiaomiMiMo/MiMo-Code at tag v0.1.18
 *   (commit c76be68); MiMo Code was not run here. Its config is OpenCode's with MiMo's names: `mimocode.jsonc` or
 *   `mimocode.json` (also `config.json` for the global one), key `mcp`, entries `{ type: "local", command: [..], enabled }`
 *   (packages/cli/src/config/mcp.ts `Local`, `config/config.ts` `mcp`); comments and trailing commas allowed (jsonc-parser,
 *   `config/parse.ts`). Project files: `mimocode.jsonc` / `mimocode.json` in the project folder, and in `.mimocode/` (all
 *   found from the folder it starts in up to the top of the checkout are merged; `config/paths.ts` `files`, `directories`).
 *   Global: `mimocode.jsonc` (or `mimocode.json`) in `MIMOCODE_HOME/config` when `MIMOCODE_HOME` is an absolute path,
 *   else in `$XDG_CONFIG_HOME/mimocode`, else `~/.config/mimocode` (`packages/shared/src/global.ts`, xdg-basedir: the
 *   config folder is `~/.config` on every platform; only the data folder follows macOS's Library and Windows's LOCALAPPDATA).
 *   `mimo mcp` checks that a server connects (README). Nothing in its source reads a `ui://` resource: the tools answer
 *   in text and the gallery is a link. The agent label is `mimocode`, the name a handoff `--to mimocode` is addressed to
 *   (and `<user>/mimocode` in the roster).
 * - oh-my-pi (`omp`, github.com/can1357/oh-my-pi), as read at tag v19.8.8 (70577af); oh-my-pi was not run here. Its
 *   user MCP file: `<agent dir>/mcp.json` (`docs/mcp-config.md`, `discovery/builtin.ts`): `<agent dir>` is
 *   `<config root>/profiles/<profile>/agent` for a named profile (`$OMP_PROFILE`, else `$PI_PROFILE`; empty or
 *   `default` is none), else `$PI_CODING_AGENT_DIR` resolved, else `<config root>/agent`, `<config root>` being
 *   `~/<PI_CONFIG_DIR or ".omp">` (`dirs.ts`: `PI_CONFIG_DIR` is a folder name under the home folder). Baton writes the
 *   user file, which applies to every project (--global is not taken); the project file `.omp/mcp.json` is
 *   oh-my-pi's own and left alone. Top-level `mcpServers`, entries `{ type: "stdio", command, args }` (omitted `type`
 *   is stdio too; the explicit type is the schema-valid form), checked against `config/mcp-schema.json`. Plain JSON.
 *   oh-my-pi reads no `ui://` resource (docs/mcp-config.md): the tools answer in text and the gallery is a link. The
 *   agent label is `omp`, the name a handoff `--to omp` is addressed to (and `<user>/omp` in the roster).
 *

 * The desktop apps (Claude Desktop, VS Code, Cursor) get this Node by its absolute path, since an
 * app started from the Dock or Start menu may not see the shell's PATH; the terminal agents get
 * `node` when the PATH's `node` is this one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { replaceFileSync } from './config.js';
import { GOOSE_KEEP, planGooseConfig, removeGooseConfig, YamlError } from './goose-yaml.js';
import { planVibeConfig, removeVibeConfig, VibeTomlError } from './vibe-toml.js';
import { DshYamlError, planDshPatch, removeDshPatch } from './dsh-yaml.js';

export const SERVER_NAME = 'baton';
export const CLIENTS = ['claude-code', 'claude-desktop', 'codex', 'open-interpreter', 'cursor', 'vscode', 'gemini', 'opencode', 'copilot', 'cline', 'roo', 'kilo', 'zed', 'continue', 'goose', 'qwen', 'crush', 'kimi', 'codebuff', 'codewhale', 'freehand', 'forge', 'openhands', 'vibe', 'amazon-q', 'deepcode', 'mimocode', 'omp', 'pi', 'jcode', 'janus', 'reasonix', 'qoder', 'qodercn', 'droid', 'devin', 'dsh'] as const;
export type Client = (typeof CLIENTS)[number];
export const CLIENT_NAMES: Record<Client, string> = {
  'claude-code': 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  codex: 'Codex',
  'open-interpreter': 'Open Interpreter',
  cursor: 'Cursor',
  vscode: 'VS Code',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  copilot: 'GitHub Copilot CLI',
  cline: 'Cline',
  roo: 'Roo Code',
  kilo: 'Kilo Code',
  zed: 'Zed',
  continue: 'Continue',
  goose: 'Goose',
  qwen: 'Qwen Code',
  crush: 'Crush',
  kimi: 'Kimi CLI',
  codebuff: 'Codebuff',
  codewhale: 'Codewhale',
  freehand: 'Freehand',
  forge: 'Forge',
  openhands: 'OpenHands',
  vibe: 'Mistral Vibe',
  'amazon-q': 'Amazon Q Developer CLI',
  deepcode: 'Deep Code CLI',
  mimocode: 'MiMo Code',
  omp: 'oh-my-pi',
  pi: 'pi',
  jcode: 'jcode',
  dsh: 'DeepSeek Harness',
  janus: 'Janus',
  reasonix: 'Reasonix',
  qoder: 'Qoder CLI',
  qodercn: 'Qoder CLI CN',
  droid: 'Factory Droid CLI',
  devin: 'Devin CLI',
};
/** Clients with a second, user-wide file (`--global`). */
export const GLOBAL_CLIENTS: readonly Client[] = ['claude-code', 'cursor', 'opencode', 'roo', 'kilo', 'zed', 'continue', 'mimocode', 'pi', 'jcode', 'janus', 'reasonix', 'qoder', 'qodercn', 'droid', 'devin'];
/** Desktop apps that may start a server without the shell's PATH: they get an absolute Node (OpenCode as Cursor). */
const GUI_CLIENTS: readonly Client[] = ['claude-desktop', 'vscode', 'cursor', 'opencode', 'cline', 'roo', 'kilo', 'zed', 'continue', 'goose', 'dsh'];
/** Platforms Claude Desktop runs on (Linux as a beta). */
const CLAUDE_DESKTOP_PLATFORMS: readonly NodeJS.Platform[] = ['darwin', 'win32', 'linux'];

export const isClient = (name: string): name is Client => (CLIENTS as readonly string[]).includes(name);

export interface ConnectInput {
  /** The MCP server script, absolute (`.../dist/mcp.js`). */
  mcp: string;
  /** The agent label the server runs as (`--agent`). */
  agent: string;
  /** How a terminal agent should start Node: `node` when the PATH's node is this one, else an absolute path. */
  node: string;
  /** An absolute path to this Node, for desktop apps. */
  nodeAbsolute: string;
  /** The folder for project files (`.mcp.json`, `.cursor/`, `.vscode/`), absolute. */
  project: string;
  platform: NodeJS.Platform;
}

export interface StdioEntry {
  /** `stdio` (Claude Code, VS Code) or `local` (GitHub Copilot CLI's own word; it accepts both). */
  type?: 'stdio' | 'local';
  command: string;
  args: string[];
  /** GitHub Copilot CLI: the tools it may use; `["*"]` is all of them. */
  tools?: string[];
}

/** OpenCode's entry (its 1.x form, which 2.x also reads): the command is one array, the server switched on. */
export interface OpenCodeEntry {
  type: 'local';
  command: string[];
  enabled: true;
  environment?: Record<string, string>;
}

export interface TargetOptions {
  home: string;
  env: Record<string, string | undefined>;
  /** Claude Code's user scope (`~/.claude.json`), Cursor's `~/.cursor/mcp.json`, the global file of OpenCode, Roo Code (in an editor's storage), Kilo Code, Zed and Continue. */
  global?: boolean;
  /** Whether a file exists (OpenCode picks the first of its file names that does). */
  exists?: (file: string) => boolean;
  /** VS Code: `root` is the project's `.mcp.json` instead of `.vscode/mcp.json` (default `vscode`). */
  vscodeFile?: VscodeFile;
  /** Cline: which file (default: the shared one if it exists, else the first 3.x one that exists, else the shared one). Roo Code: which editor's storage (default: the first with a file, else VS Code's). */
  editor?: ClineEditor;
}

/** Where Cline 3.x kept `cline_mcp_settings.json`: that editor's user data folder. `shared` is the file Cline 4.x, its CLI and JetBrains share. */
export const CLINE_EDITORS = ['shared', 'code', 'insiders', 'vscodium', 'cursor', 'windsurf'] as const;
export type ClineEditor = (typeof CLINE_EDITORS)[number];
const CLINE_USER_DATA: Record<Exclude<ClineEditor, 'shared'>, string> = { code: 'Code', insiders: 'Code - Insiders', vscodium: 'VSCodium', cursor: 'Cursor', windsurf: 'Windsurf' };
/** The entry keys Cline's own screens and CLI write to a server: the user's, not ours. */
export const CLINE_KEEP = ['disabled', 'autoApprove', 'timeout', 'metadata'] as const;
/** Roo Code's global file lives in an editor's storage only: Cline's editors without `shared`. */
export type RooEditor = Exclude<ClineEditor, 'shared'>;
/** The entry keys Roo's own screens write to a server (and `watchPaths`, `disabledTools`): the user's, not ours. */
export const ROO_KEEP = ['disabled', 'alwaysAllow', 'timeout', 'watchPaths', 'disabledTools'] as const;
/** Kilo's `timeout` on the entry is the user's. */
export const KILO_KEEP = ['timeout'] as const;
/** Zed's `enabled` (switched off in its MCP Servers screen), `remote` and `timeout` on the entry are the user's. */
export const ZED_KEEP = ['enabled', 'remote', 'timeout'] as const;
/** OpenHands's `enabled` (switched off in the CLI) and a `transport: "stdio"` (`openhands mcp add` writes it) on the entry are the user's. */
export const OPENHANDS_KEEP = ['enabled', 'transport'] as const;
/** Goose's entry keys that are the user's (goose-yaml.ts). */
export { GOOSE_KEEP };
/** Forge's `timeout` and `disable` on the entry are the user's (McpStdioServer). */
export const FORGE_KEEP = ['timeout', 'disable'] as const;
/** pi's entry keys that are the user's (its `/mcp` screen and `pi mcp add` write them): not a difference, kept on update. */
export const PI_KEEP = ['enabled', 'exposure', 'toolExposure', 'timeout', 'protocol', 'description', 'env', 'cwd'] as const;
/** jcode's entry keys that are the user's (McpServerConfig): not a difference, kept on update. */
export const JCODE_KEEP = ['env', 'shared', 'type', 'headers', 'enabled', 'disabled', 'timeout_secs'] as const;
/** Reasonix's entry keys that are the user's (PluginEntry / mcpServerSpec): not a difference, kept on update. */
export const REASONIX_KEEP = ['env', 'type', 'auto_start', 'load', 'startup_timeout_seconds', 'call_timeout_seconds', 'tool_timeout_seconds', 'disabled_tools', 'alwaysLoad', 'always_load', 'concurrency', 'headers', 'url'] as const;
/**
 * Qoder CLI's entry keys that are the user's (docs.qoder.com/cli/mcp-reference and the `MCPServerConfig` schema in
 * `@qoder-ai/qodercli` 1.2.3: every field a server entry takes besides `command` and `args`): not a difference,
 * kept on update. `url`, `headers` and `tcp` are a remote server's; a stdio entry that has them still runs stdio
 * (Qoder CLI picks stdio whenever `command` is set), so they are kept too, as Reasonix's and jcode's are.
 */
export const QODER_KEEP = ['type', 'env', 'cwd', 'url', 'headers', 'tcp', 'timeout', 'description', 'trust', 'includeTools', 'excludeTools', 'toolOverrides', 'extension', 'disabled', 'headersHelper', 'alwaysAllow', 'deferred', 'protocolVersion', 'oauth', 'qoder_url'] as const;
/** Qoder CLI CN's entry keys that are the user's: the same `MCPServerConfig` schema as Qoder CLI's (`@qodercn-ai/qoderclicn` 1.2.3), kept on update. */
export const QODERCN_KEEP = QODER_KEEP;
/** Factory Droid CLI's entry keys that are the user's (docs.factory.com/harness/mcp: every field an entry takes besides `command` and `args`), kept on update. */
export const DROID_KEEP = ['type', 'env', 'url', 'headers', 'oauth', 'disabled', 'enabledTools', 'disabledTools', 'timeout', 'connectTimeout'] as const;
/** Devin CLI's entry keys that are the user's (docs.devin.ai/cli, MCP Configuration: every field an entry takes besides `command` and `args`), kept on update. */
export const DEVIN_KEEP = ['env', 'disabled', 'url', 'transport', 'headers', 'oauthClientId', 'oauthClientSecret', 'oauthResource', 'oauthScopes', 'disabledTools', 'enabledTools'] as const;

/** The file VS Code's entry goes in: its own `.vscode/mcp.json` (its docs: deprecated, removed February 2027) or the project's `.mcp.json`. */
export type VscodeFile = 'vscode' | 'root';

const isFile = (file: string): boolean => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** OpenCode's global config folder: `$OPENCODE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`. */
export function openCodeConfigDir(p: path.PlatformPath, home: string, env: Record<string, string | undefined>): string {
  return env.OPENCODE_CONFIG_DIR || p.join(env.XDG_CONFIG_HOME || p.join(home, '.config'), 'opencode');
}

/** The file `opencode mcp add` writes in a folder: the first of its names that exists, else `opencode.json`. */
export function openCodeFile(p: path.PlatformPath, folder: string, exists: (file: string) => boolean = isFile): string {
  const candidates = [p.join(folder, 'opencode.json'), p.join(folder, 'opencode.jsonc'), p.join(folder, '.opencode', 'opencode.json'), p.join(folder, '.opencode', 'opencode.jsonc')];
  return candidates.find((file) => exists(file)) ?? candidates[0]!;
}

/** What is wrong with the folders Cline's environment variables name (a relative one means its own working folder, not ours), or null. */
export function clineEnvProblem(p: path.PlatformPath, env: Record<string, string | undefined>): string | null {
  for (const name of ['CLINE_MCP_SETTINGS_PATH', 'CLINE_DATA_DIR', 'CLINE_DIR']) {
    const value = env[name]?.trim();
    if (value && !p.isAbsolute(value)) return `${name} is "${value}", a relative path: Cline would read it from its own working folder. Use an absolute path.`;
  }
  return null;
}

/** The folder that holds each VS Code family editor's own folder (`Code`, `Cursor`...). */
function vsCodeUserData(p: path.PlatformPath, platform: NodeJS.Platform, home: string, env: Record<string, string | undefined>): string {
  return platform === 'win32'
    ? env.APPDATA || p.join(home, 'AppData', 'Roaming')
    : platform === 'darwin'
      ? p.join(home, 'Library', 'Application Support')
      : env.XDG_CONFIG_HOME && p.isAbsolute(env.XDG_CONFIG_HOME)
        ? env.XDG_CONFIG_HOME
        : p.join(home, '.config');
}

/** Roo Code's `mcp_settings.json` in each editor's global storage. */
export function rooFiles(p: path.PlatformPath, platform: NodeJS.Platform, home: string, env: Record<string, string | undefined>): Record<RooEditor, string> {
  const userData = vsCodeUserData(p, platform, home, env);
  return Object.fromEntries(
    (Object.entries(CLINE_USER_DATA) as [RooEditor, string][]).map(([editor, folder]) => [editor, p.join(userData, folder, 'User', 'globalStorage', 'rooveterinaryinc.roo-cline', 'settings', 'mcp_settings.json')]),
  ) as Record<RooEditor, string>;
}

/** Which Roo Code global file: the editor named, else the first editor whose file exists, else VS Code's. */
export function rooSettings(p: path.PlatformPath, platform: NodeJS.Platform, home: string, env: Record<string, string | undefined>, editor?: RooEditor, exists: (file: string) => boolean = isFile): { file: string; editor: RooEditor; auto: boolean } {
  const files = rooFiles(p, platform, home, env);
  if (editor) return { file: files[editor], editor, auto: false };
  for (const [name, file] of Object.entries(files)) if (exists(file)) return { file, editor: name as RooEditor, auto: true };
  return { file: files.code, editor: 'code', auto: true };
}

/** Kilo's global config folder: `$KILO_CONFIG_DIR`, else `$XDG_CONFIG_HOME/kilo`, else `~/.config/kilo`, on every platform. */
export function kiloConfigDir(p: path.PlatformPath, home: string, env: Record<string, string | undefined>): string {
  return env.KILO_CONFIG_DIR || p.join(env.XDG_CONFIG_HOME || p.join(home, '.config'), 'kilo');
}

/** The file \`kilo mcp add\` writes: the first that exists of \`kilo.jsonc\`, \`kilo.json\`, \`opencode.jsonc\`, \`opencode.json\` in \`.kilo/\`, \`.kilocode/\` and the folder itself (the folder only, for the global one), else \`kilo.json\`. */
export function kiloFile(p: path.PlatformPath, folder: string, global: boolean, exists: (file: string) => boolean = isFile): string {
  const names = ['kilo.jsonc', 'kilo.json', 'opencode.jsonc', 'opencode.json'];
  const candidates = global ? names.map((n) => p.join(folder, n)) : ['.kilo', '.kilocode', ''].flatMap((dir) => names.map((n) => p.join(folder, dir, n)));
  return candidates.find((file) => exists(file)) ?? p.join(folder, 'kilo.json');
}

/** Cline's settings files: the shared one (4.x, its CLI, JetBrains) and each editor's 3.x one. */
export function clineFiles(p: path.PlatformPath, platform: NodeJS.Platform, home: string, env: Record<string, string | undefined>): { shared: string; editors: Record<Exclude<ClineEditor, 'shared'>, string> } {
  const name = 'cline_mcp_settings.json';
  const given = (key: string) => env[key]?.trim() || undefined;
  const shared = given('CLINE_MCP_SETTINGS_PATH') ?? p.join(given('CLINE_DATA_DIR') ?? p.join(given('CLINE_DIR') ?? p.join(home, '.cline'), 'data'), 'settings', name);
  const userData = vsCodeUserData(p, platform, home, env);
  const editors = Object.fromEntries(
    (Object.entries(CLINE_USER_DATA) as [Exclude<ClineEditor, 'shared'>, string][]).map(([editor, folder]) => [editor, p.join(userData, folder, 'User', 'globalStorage', 'saoudrizwan.claude-dev', 'settings', name)]),
  ) as Record<Exclude<ClineEditor, 'shared'>, string>;
  return { shared, editors };
}

/** Which Cline file, and whether `--editor` said so (`auto` false) or the files found did. */
export function clineSettings(p: path.PlatformPath, platform: NodeJS.Platform, home: string, env: Record<string, string | undefined>, editor?: ClineEditor, exists: (file: string) => boolean = isFile): { file: string; editor: ClineEditor; auto: boolean } {
  const files = clineFiles(p, platform, home, env);
  if (editor) return { file: editor === 'shared' ? files.shared : files.editors[editor], editor, auto: false };
  if (exists(files.shared)) return { file: files.shared, editor: 'shared', auto: true };
  for (const [name, file] of Object.entries(files.editors)) if (exists(file)) return { file, editor: name as ClineEditor, auto: true };
  return { file: files.shared, editor: 'shared', auto: true };
}

/** Zed's config folder (crates/paths `config_dir()`): `~/.config/zed` on macOS, `$XDG_CONFIG_HOME/zed` on Linux (`$FLATPAK_XDG_CONFIG_HOME` first; a relative one is ignored, as the XDG rule says), `%APPDATA%\Zed` on Windows. */
export function zedConfigDir(p: path.PlatformPath, platform: NodeJS.Platform, home: string, env: Record<string, string | undefined>): string {
  if (platform === 'win32') return p.join(env.APPDATA || p.join(home, 'AppData', 'Roaming'), 'Zed');
  if (platform === 'darwin') return p.join(home, '.config', 'zed');
  const absolute = (dir: string | undefined) => (dir && p.isAbsolute(dir) ? dir : undefined);
  return p.join(absolute(env.FLATPAK_XDG_CONFIG_HOME) ?? absolute(env.XDG_CONFIG_HOME) ?? p.join(home, '.config'), 'zed');
}

/** Where Zed keeps its user settings (and so its `context_servers`), as printed. */
export function zedShownFile(platform: NodeJS.Platform): string {
  return platform === 'win32' ? '%APPDATA%\\Zed\\settings.json' : '~/.config/zed/settings.json';
}

/**
 * Continue's global folder (core/util/paths.ts `CONTINUE_GLOBAL_DIR`): `$CONTINUE_GLOBAL_DIR` or `~/.continue`.
 * A relative `$CONTINUE_GLOBAL_DIR` is taken from the folder Continue was started in, which is not known here: see {@link continueEnvProblem}.
 */
export function continueConfigDir(p: path.PlatformPath, home: string, env: Record<string, string | undefined>): string {
  return env.CONTINUE_GLOBAL_DIR && p.isAbsolute(env.CONTINUE_GLOBAL_DIR) ? env.CONTINUE_GLOBAL_DIR : p.join(home, '.continue');
}

/** A relative `$CONTINUE_GLOBAL_DIR` (Continue resolves it from the folder it starts in) names no one folder: the user file is refused then. */
export function continueEnvProblem(p: path.PlatformPath, env: Record<string, string | undefined>): string | null {
  const given = env.CONTINUE_GLOBAL_DIR;
  if (given && !p.isAbsolute(given)) return `CONTINUE_GLOBAL_DIR is "${given}", a relative path: Continue reads it from the folder it was started in, which this cannot know. Use an absolute path.`;
  return null;
}

/** Where Continue keeps the block files of its global folder, as printed. */
export function continueShownFile(platform: NodeJS.Platform): string {
  return platform === 'win32' ? `%USERPROFILE%\\.continue\\mcpServers\\${SERVER_NAME}.yaml` : `~/.continue/mcpServers/${SERVER_NAME}.yaml`;
}

/** The block's own `name` in Baton's Continue file (Continue shows it); a file without it is not Baton's. */
const CONTINUE_BLOCK_NAME = 'Baton';

/**
 * Baton's own Continue block file: `name`, `version` and `schema` as Continue's docs say a block file needs
 * (docs/customize/deep-dives/mcp.mdx, "Quick Start"), and one `mcpServers` entry (a block holds exactly one,
 * `blockSchema` in packages/config-yaml), every string in JSON's quoting, which YAML reads as it is.
 * `connectionTimeout` (seconds) is the user's, kept when given.
 */
export function continueYaml(entry: { command: string; args: string[]; env?: Record<string, string> }, nl = '\n', connectionTimeout?: string): string {
  const q = (value: string) => JSON.stringify(value);
  const lines = [
    `name: ${CONTINUE_BLOCK_NAME}`,
    'version: 0.0.1',
    'schema: v1',
    'mcpServers:',
    `  - name: ${SERVER_NAME}`,
    ...(connectionTimeout !== undefined ? [`    connectionTimeout: ${connectionTimeout}`] : []),
    '    type: stdio',
    `    command: ${q(entry.command)}`,
    '    args:',
    ...entry.args.map((arg) => `      - ${q(arg)}`),
    ...(entry.env && Object.keys(entry.env).length > 0 ? ['    env:', ...Object.entries(entry.env).map(([key, value]) => `      ${key}: ${q(value)}`)] : []),
  ];
  return lines.join(nl) + nl;
}

/**
 * Goose's config folder (`Paths::config_dir()`, crates/goose/src/config/paths.rs): `$GOOSE_PATH_ROOT/config` when that is
 * an absolute path, else etcetera's app strategy for ("Block", "Block", "goose"): `%APPDATA%\Block\goose\config` on
 * Windows, `$XDG_CONFIG_HOME/goose` (absolute) or `~/.config/goose` elsewhere (macOS too).
 */
export function gooseConfigDir(p: path.PlatformPath, platform: NodeJS.Platform, home: string, env: Record<string, string | undefined>): string {
  if (env.GOOSE_PATH_ROOT && p.isAbsolute(env.GOOSE_PATH_ROOT)) return p.join(env.GOOSE_PATH_ROOT, 'config');
  if (platform === 'win32') return p.join(env.APPDATA || p.join(home, 'AppData', 'Roaming'), 'Block', 'goose', 'config');
  return p.join(env.XDG_CONFIG_HOME && p.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : p.join(home, '.config'), 'goose');
}

/** Where Goose keeps its config (and so its `extensions:`), as printed. */
export function gooseShownFile(platform: NodeJS.Platform): string {
  return platform === 'win32' ? '%APPDATA%\\Block\\goose\\config\\config.yaml' : '~/.config/goose/config.yaml';
}

/** Where Cline 3.x keeps its MCP settings (VS Code's storage), as printed. */
export function clineShownFile(platform: NodeJS.Platform): string {
  const tail = 'saoudrizwan.claude-dev/settings/cline_mcp_settings.json';
  if (platform === 'win32') return `%APPDATA%\\Code\\User\\globalStorage\\${tail.replace(/\//g, '\\')}`;
  if (platform === 'darwin') return `~/Library/Application Support/Code/User/globalStorage/${tail}`;
  return `~/.config/Code/User/globalStorage/${tail}`;
}

/** The entry a client gets: the same server and `--agent` the printed snippet has. */
export function entryFor(client: 'opencode' | 'kilo' | 'mimocode', input: ConnectInput): OpenCodeEntry;
export function entryFor(client: Exclude<Client, 'opencode' | 'kilo' | 'mimocode'>, input: ConnectInput): StdioEntry;
export function entryFor(client: Client, input: ConnectInput): StdioEntry | OpenCodeEntry;
export function entryFor(client: Client, input: ConnectInput): StdioEntry | OpenCodeEntry {
  const command = GUI_CLIENTS.includes(client) ? input.nodeAbsolute : input.node;
  const args = [input.mcp, '--agent', input.agent];
  if (client === 'opencode' || client === 'kilo' || client === 'mimocode') return { type: 'local', command: [command, ...args], enabled: true };
  if (client === 'copilot') return { type: 'local', command, args, tools: ['*'] };
  // Crush expands $, backquotes and backslashes in both: they are written so they come out as they are.
  if (client === 'crush') return { type: 'stdio', command: crushLiteral(command), args: args.map(crushLiteral) };
  // VS Code needs the type; Claude Code writes it itself (`claude mcp add-json`).
  // oh-my-pi: explicit `type: "stdio"` (its schema-valid form; a missing type is stdio too).
  return client === 'vscode' || client === 'claude-code' || client === 'cline' || client === 'roo' || client === 'omp' ? { type: 'stdio', command, args } : { command, args };
}

/** The file each client reads its MCP servers from, on the platform the input is for (docs cited above). */
export function configFile(client: Client, input: Pick<ConnectInput, 'platform' | 'project'>, options: TargetOptions): string {
  const p = input.platform === 'win32' ? path.win32 : path.posix;
  const { home, env } = options;
  switch (client) {
    case 'claude-code':
      return options.global ? p.join(env.CLAUDE_CONFIG_DIR || home, '.claude.json') : p.join(input.project, '.mcp.json');
    case 'claude-desktop': {
      const folder =
        input.platform === 'win32'
          ? env.APPDATA || p.join(home, 'AppData', 'Roaming')
          : input.platform === 'darwin'
            ? p.join(home, 'Library', 'Application Support')
            : // The XDG rule: a relative $XDG_CONFIG_HOME is ignored.
              env.XDG_CONFIG_HOME && p.isAbsolute(env.XDG_CONFIG_HOME)
              ? env.XDG_CONFIG_HOME
              : p.join(home, '.config');
      return p.join(folder, 'Claude', 'claude_desktop_config.json');
    }
    case 'codex':
      return p.join(env.CODEX_HOME || p.join(home, '.codex'), 'config.toml');
    case 'open-interpreter':
      // Open Interpreter's own override is $INTERPRETER_HOME (canonicalized against the folder it starts in); CODEX_HOME is deliberately ignored.
      return p.join(env.INTERPRETER_HOME ? p.resolve(input.project, env.INTERPRETER_HOME) : p.join(home, '.openinterpreter'), 'config.toml');
    case 'cursor':
      return options.global ? p.join(home, '.cursor', 'mcp.json') : p.join(input.project, '.cursor', 'mcp.json');
    case 'vscode':
      return options.vscodeFile === 'root' ? p.join(input.project, '.mcp.json') : p.join(input.project, '.vscode', 'mcp.json');
    case 'gemini':
      return p.join(env.GEMINI_CLI_HOME || home, '.gemini', 'settings.json');
    case 'opencode':
      return openCodeFile(p, options.global ? openCodeConfigDir(p, home, env) : input.project, options.exists);
    case 'copilot':
      return p.join(env.COPILOT_HOME || p.join(home, '.copilot'), 'mcp-config.json');
    case 'cline':
      return clineSettings(p, input.platform, home, env, options.editor, options.exists).file;
    case 'roo':
      return options.global ? rooSettings(p, input.platform, home, env, options.editor === 'shared' ? undefined : options.editor, options.exists).file : p.join(input.project, '.roo', 'mcp.json');
    case 'kilo':
      return kiloFile(p, options.global ? kiloConfigDir(p, home, env) : input.project, options.global === true, options.exists);
    case 'zed':
      return options.global ? p.join(zedConfigDir(p, input.platform, home, env), 'settings.json') : p.join(input.project, '.zed', 'settings.json');
    case 'continue':
      return p.join(options.global ? continueConfigDir(p, home, env) : p.join(input.project, '.continue'), 'mcpServers', `${SERVER_NAME}.yaml`);
    case 'goose':
      // One file for every project: --global is not taken.
      return p.join(gooseConfigDir(p, input.platform, home, env), 'config.yaml');
    case 'qwen':
      // One file for every project (the user scope): --global is not taken.
      return p.join(qwenConfigDir(p, home, input.project, env), 'settings.json');
    case 'crush':
      // One file for every project (Crush's global JSON config): --global is not taken.
      return p.join(env.CRUSH_GLOBAL_CONFIG || p.join(env.XDG_CONFIG_HOME || p.join(home, '.config'), 'crush'), 'crush.json');
    case 'kimi':
      // One file for every project (Kimi CLI's share folder): --global is not taken.
      return p.join(kimiConfigDir(p, home, input.project, env), 'mcp.json');
    case 'codebuff':
      // One file for every project (the user's ~/.agents folder, read without trust): --global is not taken.
      return p.join(home, '.agents', 'mcp.json');
    case 'codewhale':
      // One file for every project (Codewhale's home): --global is not taken.
      return codewhaleConfigFile(p, home, env, options.exists);
    case 'freehand':
      // One file for every project (Freehand's home): --global is not taken.
      return p.join(freehandConfigDir(p, home, input.project, env), 'config.json');
    case 'forge':
      // One file for every project (Forge's user scope, <base>/.mcp.json): --global is not taken.
      return p.join(forgeConfigDir(p, home, input.project, env), '.mcp.json');
    case 'openhands':
      // One file for every project (OpenHands's persistence folder): --global is not taken.
      return p.join(openhandsConfigDir(p, home, input.project, env), 'mcp.json');
    case 'vibe':
      // One file for every project (Mistral Vibe's home): --global is not taken.
      return p.join(vibeConfigDir(p, home, input.project, env), 'config.toml');
    case 'amazon-q':
      // One file for every project (Amazon Q's global MCP config): --global is not taken.
      return p.join(home, '.aws', 'amazonq', 'mcp.json');
    case 'deepcode':
      // One file for every project (Deep Code CLI's user settings): --global is not taken.
      return p.join(deepCodeConfigDir(p, home, env), 'settings.json');
    case 'mimocode':
      return mimocodeFile(p, options.global ? mimocodeConfigDir(p, home, env) : input.project, options.global === true, options.exists);
    case 'omp':
      // One file for every project (oh-my-pi's user agent folder): --global is not taken.
      return p.join(ompAgentDir(p, home, input.project, env), 'mcp.json');
    case 'pi':
      // The project's .pi/mcp.json (read in a trusted project); with --global the agent dir's mcp.json, for every project.
      return options.global ? p.join(piConfigDir(p, home, input.project, env), 'mcp.json') : p.join(input.project, '.pi', 'mcp.json');
    case 'jcode':
      // The project's .jcode/mcp.json (McpConfig::load_for_dir, before .mcp.json and .claude/mcp.json); with --global the jcode home's mcp.json ($JCODE_HOME/mcp.json), for every project.
      return options.global ? p.join(jcodeConfigDir(p, home, input.project, env), 'mcp.json') : p.join(input.project, '.jcode', 'mcp.json');
    case 'dsh':
      // The home-level user patch layer, $DSH_HOME/cordis.patch.yml, applied over every dsh profile: --global is not taken.
      return p.join(dshHomeDir(p, home, input.project, env), 'cordis.patch.yml');
    case 'janus':
      // The project's .janus/mcp.json (the pi engine read in a trusted project); with --global the agent dir's mcp.json, for every project.
      return options.global ? p.join(janusConfigDir(p, home, input.project, env), 'mcp.json') : p.join(input.project, '.janus', 'mcp.json');
    case 'reasonix':
      // The project's .mcp.json (Claude Code's file, read at the workspace root); with --global the Reasonix home's config.toml ([[plugins]]).
      return options.global ? p.join(reasonixHomeDir(p, home, input.project, env), 'config.toml') : p.join(input.project, '.mcp.json');
    case 'qoder':
      // The user settings.json under the Qoder home for every project; the project's .qoder/settings.local.json (the default scope of `qoder mcp add`, read in a trusted folder).
      return options.global ? p.join(qoderHomeDir(p, home, input.project, env), 'settings.json') : p.join(input.project, '.qoder', 'settings.local.json');
    case 'qodercn':
      // The user settings.json under the Qoder CLI CN home (~/.qoder-cn) for every project; the project's .qoder/settings.local.json (the CN build's project config folder is still .qoder; the default scope of `qoderclicn mcp add`, read in a trusted folder).
      return options.global ? p.join(qodercnHomeDir(p, home, input.project, env), 'settings.json') : p.join(input.project, '.qoder', 'settings.local.json');
    case 'droid':
      // The user mcp.json under the Factory home (~/.factory, $FACTORY_HOME_OVERRIDE) for every project; the project's .factory/mcp.json for one project.
      return options.global ? p.join(droidHomeDir(p, home, input.project, env), 'mcp.json') : p.join(input.project, '.factory', 'mcp.json');
    case 'devin':
      // The user mcp_config.json under the Devin config folder (~/.config/devin; %APPDATA%\devin on Windows) for every project; the project's .devin/mcp_config.local.json (gitignored; the default scope of `devin mcp add`).
      return options.global ? p.join(devinConfigDir(p, home, input.project, env), 'mcp_config.json') : p.join(input.project, '.devin', 'mcp_config.local.json');
  }
}

/**
 * A value for Crush's `mcp` `command` / `args`, which Crush expands as a here-document word (mvdan.cc/sh `expand.Document`,
 * v3.15.0): there a backslash escapes only `\`, `$` and a backquote, so escaping those three gives the value back as it is
 * written. Crush escapes the same three when its own `mcp add` turns a crushrc line into this JSON
 * (`internal/shellconfig/flags.go` `templateEscaper`). A value with none of them that has no backslash before one of
 * them comes back unchanged anyway, and is left so (a Windows path stays readable).
 */
export function crushLiteral(value: string): string {
  return /[$`]|\\[\\$`]/.test(value) ? value.replace(/[\\$`]/g, '\\$&') : value;
}

/**
 * Qwen Code's global folder (`Storage.getGlobalQwenDir`): `$QWEN_HOME`, where a leading `~` is the home folder and a
 * relative path is taken from the folder Qwen Code starts in (here: the project), else `~/.qwen`.
 */
export function qwenConfigDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  const value = env.QWEN_HOME;
  if (!value) return p.join(home, '.qwen');
  let out = value;
  if (out === '~' || out.startsWith('~/') || out.startsWith('~\\')) out = p.join(home, ...out.slice(2).split(/[/\\]+/).filter(Boolean));
  return p.isAbsolute(out) ? out : p.resolve(project, out);
}

/**
 * Kimi CLI's share folder (`get_share_dir`): `$KIMI_SHARE_DIR` as given (`Path(value)`: no `~`; a relative path is from
 * the folder Kimi CLI starts in, here the project), else `~/.kimi`.
 */
export function kimiConfigDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  return env.KIMI_SHARE_DIR ? p.resolve(project, env.KIMI_SHARE_DIR) : p.join(home, '.kimi');
}

/**
 * Codewhale's home (`crates/paths/src/lib.rs` `codewhale_home`): `$CODEWHALE_HOME` when it is an absolute path (a leading
 * `~` expanded), else `~/.codewhale`; a relative `$CODEWHALE_HOME` is refused by Codewhale, so it is ignored here too.
 */
export function codewhaleHomeDir(p: path.PlatformPath, home: string, env: Record<string, string | undefined>): string {
  const value = env.CODEWHALE_HOME?.trim();
  if (value) {
    const expanded = value === '~' || value.startsWith('~/') || value.startsWith('~\\') ? p.join(home, ...value.slice(2).split(/[/\\]+/).filter(Boolean)) : value;
    if (p.isAbsolute(expanded)) return expanded;
  }
  return p.join(home, '.codewhale');
}

/**
 * Codewhale's MCP file: `$CODEWHALE_MCP_CONFIG` (or the legacy `$DEEPSEEK_MCP_CONFIG`) when it is an absolute path (`~`
 * expanded; a relative one falls back to the user-global file, `Config::mcp_config_path`), else `<home>/mcp.json`. With
 * no explicit home or override, a legacy `~/.deepseek/mcp.json` is the file Codewhale reads when `~/.codewhale/mcp.json`
 * does not exist yet (`exists` says what exists).
 */
export function codewhaleConfigFile(p: path.PlatformPath, home: string, env: Record<string, string | undefined>, exists?: (file: string) => boolean): string {
  const value = env.CODEWHALE_MCP_CONFIG?.trim() || env.DEEPSEEK_MCP_CONFIG?.trim();
  if (value) {
    const expanded = value === '~' || value.startsWith('~/') || value.startsWith('~\\') ? p.join(home, ...value.slice(2).split(/[/\\]+/).filter(Boolean)) : value;
    if (p.isAbsolute(expanded)) return expanded;
  }
  const primary = p.join(codewhaleHomeDir(p, home, env), 'mcp.json');
  if (exists && !env.CODEWHALE_HOME?.trim() && !exists(primary)) {
    const legacy = p.join(home, '.deepseek', 'mcp.json');
    if (exists(legacy)) return legacy;
  }
  return primary;
}

/**
 * Freehand's home (`auth.home`): `$FREEHAND_HOME` as given (`Path(value)`: no `~`; a relative path is from the folder
 * Freehand starts in, here the project), else `~/.freehand`.
 */
export function freehandConfigDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  return env.FREEHAND_HOME ? p.resolve(project, env.FREEHAND_HOME) : p.join(home, '.freehand');
}


/**
 * oh-my-pi's active agent folder (`dirs.ts` `DirResolver`): a named profile's (`$OMP_PROFILE`, else `$PI_PROFILE`;
 * empty or `default` is none; an invalid name is ignored), else `$PI_CODING_AGENT_DIR` (a relative one from the
 * project), else `<config root>/agent`, `<config root>` being `~/<PI_CONFIG_DIR or ".omp">`.
 */
export function ompAgentDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  const root = p.join(home, env.PI_CONFIG_DIR || '.omp');
  const raw = (env.OMP_PROFILE !== undefined ? env.OMP_PROFILE : env.PI_PROFILE)?.trim();
  const valid = raw && raw !== 'default' && raw !== '.' && raw !== '..' && !raw.endsWith('.') && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(raw) && !/^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?$/i.test(raw);
  if (valid) return p.join(root, 'profiles', raw, 'agent');
  if (env.PI_CODING_AGENT_DIR) return p.resolve(project, env.PI_CODING_AGENT_DIR);
  return p.join(root, 'agent');
}

/**
 * Forge's base folder (`ConfigReader::resolve_base_path`, crates/forge_config/src/reader.rs): `$FORGE_CONFIG` as given (a
 * relative path from where Forge starts, here the project), else `~/forge` when that folder exists (Forge's legacy
 * location), else `~/.forge`. `.mcp.json` there is Forge's user-scope MCP file; `BATON_FORGE_DIR` (Baton's own, for
 * tests) replaces it.
 */
export function forgeConfigDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>, exists: (folder: string) => boolean = isDir): string {
  if (env.BATON_FORGE_DIR) return p.resolve(project, env.BATON_FORGE_DIR);
  if (env.FORGE_CONFIG && env.FORGE_CONFIG.trim() !== '') return p.resolve(project, env.FORGE_CONFIG);
  const legacy = p.join(home, 'forge');
  return exists(legacy) ? legacy : p.join(home, '.forge');
}

function isDir(folder: string): boolean {
  try {
    return fs.statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

/**
 * OpenHands's persistence folder (`locations.py` `get_persistence_dir`): `$OPENHANDS_PERSISTENCE_DIR` as given
 * (`os.environ.get`: no `~`; a relative path is from the folder OpenHands starts in, here the project), else `~/.openhands`.
 */
export function openhandsConfigDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  return env.OPENHANDS_PERSISTENCE_DIR ? p.resolve(project, env.OPENHANDS_PERSISTENCE_DIR) : p.join(home, '.openhands');
}

/**
 * Mistral Vibe's home folder (`get_vibe_home`, `vibe/utils/vibe_home.py`): `$BATON_VIBE_DIR` (Baton's own, for tests and
 * unusual installs), else `$VIBE_HOME` (a leading `~` is the home folder; a relative path is taken from the folder Vibe
 * starts in, here the project), else `~/.vibe`.
 */
export function vibeConfigDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  const value = env.BATON_VIBE_DIR || env.VIBE_HOME;
  if (!value) return p.join(home, '.vibe');
  let out = value;
  if (out === '~' || out.startsWith('~/') || out.startsWith('~\\')) out = p.join(home, ...out.slice(2).split(/[/\\]+/).filter(Boolean));
  return p.isAbsolute(out) ? out : p.resolve(project, out);
}

/**
 * Deep Code CLI's folder (`~/.deepcode`, where `settings.json` lives). Deep Code CLI has no override of its own;
 * `$BATON_DEEPCODE_DIR` (Baton's own, for tests and unusual installs) replaces it.
 */
export function deepCodeConfigDir(p: path.PlatformPath, home: string, env: Record<string, string | undefined>): string {
  return env.BATON_DEEPCODE_DIR ? env.BATON_DEEPCODE_DIR : p.join(home, '.deepcode');
}

/**
 * MiMo Code's global config folder (`packages/shared/src/global.ts` `resolveMimocodeHome`): `$MIMOCODE_HOME/config` when
 * `MIMOCODE_HOME` is an absolute path (MiMo Code refuses a relative one), else `$XDG_CONFIG_HOME/mimocode`, else
 * `~/.config/mimocode` on every platform (xdg-basedir's xdgConfig).
 */
export function mimocodeConfigDir(p: path.PlatformPath, home: string, env: Record<string, string | undefined>): string {
  const root = env.MIMOCODE_HOME;
  if (root && p.isAbsolute(root)) return p.join(root, 'config');
  return p.join(env.XDG_CONFIG_HOME || p.join(home, '.config'), 'mimocode');
}

/**
 * The file Baton edits for MiMo Code: in a project folder the first that exists of `mimocode.json`, `mimocode.jsonc`,
 * `.mimocode/mimocode.json` and `.mimocode/mimocode.jsonc`, else `mimocode.json`; the global folder's the first that
 * exists of `mimocode.jsonc` and `mimocode.json`, else `mimocode.jsonc` (MiMo Code reads and merges all of them;
 * `config/config.ts` `loadGlobal`, `config/paths.ts`).
 */
export function mimocodeFile(p: path.PlatformPath, folder: string, global: boolean, exists: (file: string) => boolean = isFile): string {
  const names = global ? ['mimocode.jsonc', 'mimocode.json'] : ['mimocode.json', 'mimocode.jsonc', '.mimocode/mimocode.json', '.mimocode/mimocode.jsonc'];
  return names.map((n) => p.join(folder, ...n.split('/'))).find((file) => exists(file)) ?? p.join(folder, names[0]!);
}

/**
 * pi's agent dir (`getAgentDir`): `$PI_CODING_AGENT_DIR` (a leading `~` is the home folder; a relative one is from the
 * folder pi starts in, here the project), else `~/.pi/agent`. Its `mcp.json` is the user-level file for every project.
 */
export function piConfigDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  const value = env.PI_CODING_AGENT_DIR;
  if (!value) return p.join(home, '.pi', 'agent');
  let out = value;
  if (out === '~' || out.startsWith('~/') || out.startsWith('~\\')) out = p.join(home, ...out.slice(2).split(/[/\\]+/).filter(Boolean));
  return p.isAbsolute(out) ? out : p.resolve(project, out);
}

/**
 * jcode's home (`storage::jcode_dir`): `$BATON_JCODE_DIR` (Baton's own, for tests and unusual installs), else `$JCODE_HOME`
 * as given (a relative path from where jcode runs, here the project), else `~/.jcode`. Its `mcp.json` is the global MCP
 * file for every project.
 */
export function jcodeConfigDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  if (env.BATON_JCODE_DIR) return p.resolve(project, env.BATON_JCODE_DIR);
  if (env.JCODE_HOME) return p.resolve(project, env.JCODE_HOME);
  return p.join(home, '.jcode');
}

/**
 * Janus's agent dir (`lib/main.mjs`, the pi engine's `getAgentDir` under `piConfig` name janus, config folder .janus):
 * `$BATON_JANUS_DIR` (Baton's own), else `$JANUS_CODING_AGENT_DIR` (`~` expanded; a relative one from where janus runs,
 * here the project), else `<JANUS_HOME>/agent` (`$JANUS_HOME`, or `$ANUS_HOME` when that is unset as `adoptOldEnv` takes
 * it; `~` expanded; a relative one from the project), else `~/.janus/agent`. Its `mcp.json` is the user-level file.
 */
export function janusConfigDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  const expand = (value: string): string => {
    let out = value;
    if (out === '~' || out.startsWith('~/') || out.startsWith('~\\')) out = p.join(home, ...out.slice(2).split(/[/\\]+/).filter(Boolean));
    return p.isAbsolute(out) ? out : p.resolve(project, out);
  };
  if (env.BATON_JANUS_DIR) return expand(env.BATON_JANUS_DIR);
  if (env.JANUS_CODING_AGENT_DIR) return expand(env.JANUS_CODING_AGENT_DIR);
  const janusHome = env.JANUS_HOME || env.ANUS_HOME;
  if (janusHome) return p.join(expand(janusHome), 'agent');
  return p.join(home, '.janus', 'agent');
}

/** Reasonix's `ExpandVars` (`internal/contract/config/expand.go`): `${VAR}` and `${VAR:-default}`; unset with no default is ''. */
function expandReasonixVars(value: string, env: Record<string, string | undefined>): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_all, name: string, def: string | undefined) => {
    const v = env[name];
    return v !== undefined && v !== '' ? v : (def ?? '');
  });
}

/**
 * Reasonix's home (`internal/contract/config/storage_roots.go` `defaultHomeDir`, `REASONIX_HOME`): `$BATON_REASONIX_DIR`
 * (Baton's own), else `$REASONIX_HOME` (`~` expanded; a relative one from the project; `${VAR}` expanded), else
 * `~/.reasonix` on macOS and Linux, `%APPDATA%\reasonix` on Windows (`%USERPROFILE%\AppData\Roaming\reasonix` without
 * APPDATA). Its `config.toml` is the user-level MCP file; `REASONIX_STATE_HOME` and `[storage] state` move sessions
 * only, never this file.
 */
export function reasonixHomeDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  const expand = (value: string): string => {
    let out = expandReasonixVars(value, env).trim();
    if (out === '~' || out.startsWith('~/') || out.startsWith('~\\')) out = p.join(home, ...out.slice(2).split(/[/\\]+/).filter(Boolean));
    return p.isAbsolute(out) ? out : p.resolve(project, out);
  };
  if (env.BATON_REASONIX_DIR) return expand(env.BATON_REASONIX_DIR);
  if (env.REASONIX_HOME) return expand(env.REASONIX_HOME);
  if (p.sep === '\\') {
    const appdata = env.APPDATA?.trim();
    if (appdata) return p.join(appdata, 'reasonix');
    return p.join(home, 'AppData', 'Roaming', 'reasonix');
  }
  return p.join(home, '.reasonix');
}

/**
 * Qoder CLI's user configuration folder (`si` in `@qoder-ai/qodercli` 1.2.3; docs.qoder.com/cli/sessions): `$BATON_QODER_DIR`
 * (Baton's own, for tests), else `$QODER_CONFIG_DIR` (resolved against the project), else `$QODER_CLI_HOME` (or the home
 * folder) joined with `$QODER_CONFIG_DIR_NAME` when set, else `.qoder`. The same on every platform (Windows too:
 * `~/.qoder`, not `%APPDATA%`).
 */
export function qoderHomeDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  const raw = env.BATON_QODER_DIR?.trim() || env.QODER_CONFIG_DIR?.trim();
  if (raw) return p.isAbsolute(raw) ? raw : p.resolve(project, raw);
  const base = env.QODER_CLI_HOME?.trim();
  return p.join(base || home, env.QODER_CONFIG_DIR_NAME?.trim() || '.qoder');
}

/**
 * Qoder CLI CN's user configuration folder (`si` in `@qodercn-ai/qoderclicn` 1.2.3): `$BATON_QODERCN_DIR` (Baton's own,
 * for tests), else `$QODERCN_CONFIG_DIR` (resolved against the project), else `$QODERCN_CLI_HOME` (or the home folder)
 * joined with `$QODERCN_CONFIG_DIR_NAME` when set, else `.qoder-cn`. The same on every platform (Windows too:
 * `~/.qoder-cn`, not `%APPDATA%`).
 */
export function qodercnHomeDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  const raw = env.BATON_QODERCN_DIR?.trim() || env.QODERCN_CONFIG_DIR?.trim();
  if (raw) return p.isAbsolute(raw) ? raw : p.resolve(project, raw);
  const base = env.QODERCN_CLI_HOME?.trim();
  return p.join(base || home, env.QODERCN_CONFIG_DIR_NAME?.trim() || '.qoder-cn');
}

/** A config file that does not parse, or holds the entry in a form this does not edit. */
/** DeepSeek Harness home: $DSH_HOME (blank is unset, ~ expanded, a relative one from the project), else ~/.dsh (resolveDshHome). */
export function dshHomeDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  const raw = env.DSH_HOME?.trim();
  if (!raw) return p.join(home, '.dsh');
  if (raw === '~') return home;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return p.join(home, raw.slice(2));
  return p.isAbsolute(raw) ? raw : p.resolve(project, raw);
}

/**
 * Factory Droid CLI's home folder: `$BATON_DROID_DIR` (Baton's own, for tests and unusual installs; relative from the
 * project), else `$FACTORY_HOME_OVERRIDE` when non-empty (the binary's override; resolved), else `<home>/.factory`
 * (`%USERPROFILE%\.factory` on Windows; docs, `droid-cli/settings`).
 */
export function droidHomeDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  const ours = env.BATON_DROID_DIR?.trim();
  if (ours) return p.isAbsolute(ours) ? ours : p.resolve(project, ours);
  const override = env.FACTORY_HOME_OVERRIDE?.trim();
  if (override) return p.isAbsolute(override) ? p.normalize(override) : p.resolve(project, override);
  return p.join(home, '.factory');
}

/**
 * Devin CLI's configuration folder: `$BATON_DEVIN_CONFIG_DIR` (Baton's own, for tests and unusual installs; relative from
 * the project), else `$XDG_CONFIG_HOME/devin` on macOS and Linux (`~/.config/devin`), and `%APPDATA%\devin` on Windows
 * (`~/AppData/Roaming/devin` when APPDATA is unset; docs.devin.ai/cli, Configuration).
 */
export function devinConfigDir(p: path.PlatformPath, home: string, project: string, env: Record<string, string | undefined>): string {
  const ours = env.BATON_DEVIN_CONFIG_DIR?.trim();
  if (ours) return p.isAbsolute(ours) ? ours : p.resolve(project, ours);
  if (p === path.win32) {
    const roaming = env.APPDATA?.trim();
    return p.join(roaming || p.join(home, 'AppData', 'Roaming'), 'devin');
  }
  const xdg = env.XDG_CONFIG_HOME?.trim();
  return p.join(xdg || p.join(home, '.config'), 'devin');
}

export class ConfigError extends Error {}

export interface Target {
  client: Client;
  file: string;
  /** `yaml` is Continue's block file (Baton's own, written whole), `goose-yaml` Goose's config.yaml (goose-yaml.ts), `vibe-toml` Mistral Vibe's config.toml (vibe-toml.ts). */
  format: 'json' | 'toml' | 'yaml' | 'goose-yaml' | 'vibe-toml' | 'dsh-yaml' | 'reasonix-toml';
  /** The object that holds the servers: `servers` for VS Code's own file, `mcp` for OpenCode, `extensions` for Goose, `mcp_servers` for Freehand and Mistral Vibe, `mcpServers` for the other files (the project's `.mcp.json` too). */
  key: string;
  /** JSON with `//` and `/* *\/` comments allowed (VS Code's own file, Cursor, Gemini CLI, Qwen Code, OpenCode, Copilot CLI, Kilo Code, Zed read them). */
  comments: boolean;
  /** Trailing commas allowed too (the JSONC of OpenCode, Kilo Code and Zed). */
  trailingCommas: boolean;
  entry: StdioEntry | OpenCodeEntry;
  /** Keys of an existing entry that belong to the user (Cline's `disabled`, `autoApprove`...): ignored when comparing, kept on update. */
  keep?: readonly string[];
}

export function target(client: Client, input: ConnectInput, options: TargetOptions): Target {
  const ownVscodeFile = client === 'vscode' && options.vscodeFile !== 'root';
  return {
    client,
    file: configFile(client, input, options),
    format: client === 'codex' || client === 'open-interpreter' ? 'toml' : client === 'vibe' ? 'vibe-toml' : client === 'continue' ? 'yaml' : client === 'goose' ? 'goose-yaml' : client === 'dsh' ? 'dsh-yaml' : client === 'reasonix' && options.global ? 'reasonix-toml' : 'json',
    key: ownVscodeFile || client === 'codewhale' ? 'servers' : client === 'opencode' || client === 'kilo' || client === 'crush' || client === 'mimocode' ? 'mcp' : client === 'zed' ? 'context_servers' : client === 'goose' ? 'extensions' : client === 'freehand' || client === 'vibe' ? 'mcp_servers' : 'mcpServers',
    // The project's .mcp.json is shared with Claude Code, which reads plain JSON: no comments there.
    comments: ownVscodeFile || client === 'cursor' || client === 'gemini' || client === 'qwen' || client === 'opencode' || client === 'kilo' || client === 'mimocode' || client === 'copilot' || client === 'zed' || client === 'droid' || client === 'devin',
    trailingCommas: client === 'opencode' || client === 'kilo' || client === 'zed' || client === 'mimocode' || client === 'droid' || client === 'devin',
    entry: entryFor(client, input),
    ...(client === 'cline' ? { keep: CLINE_KEEP } : client === 'roo' ? { keep: ROO_KEEP } : client === 'kilo' ? { keep: KILO_KEEP } : client === 'zed' ? { keep: ZED_KEEP } : client === 'goose' ? { keep: GOOSE_KEEP } : client === 'forge' ? { keep: FORGE_KEEP } : client === 'openhands' ? { keep: OPENHANDS_KEEP } : client === 'pi' ? { keep: PI_KEEP } : client === 'jcode' ? { keep: JCODE_KEEP } : client === 'reasonix' ? { keep: REASONIX_KEEP } : client === 'qoder' ? { keep: QODER_KEEP } : client === 'qodercn' ? { keep: QODERCN_KEEP } : client === 'droid' ? { keep: DROID_KEEP } : client === 'devin' ? { keep: DEVIN_KEEP } : {}),
  };
}

/**
 * The same server, written either way: `type: "stdio"` and an empty `env` say nothing new.
 * OpenCode: a missing `enabled` is `true`, an empty `environment` none.
 */
export function sameEntry(existing: unknown, wanted: StdioEntry | OpenCodeEntry, keep: readonly string[] = []): boolean {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return false;
  let record = existing as Record<string, unknown>;
  // Cline 4's CLI writes { transport: { type, command, args, env }, disabled, ... }: the same server as the flat form.
  if (keep.length > 0 && record.transport && typeof record.transport === 'object' && !Array.isArray(record.transport)) {
    const { transport, ...rest } = record;
    record = { ...rest, ...(transport as Record<string, unknown>) };
  }
  if (Array.isArray(wanted.command)) {
    const want = wanted as OpenCodeEntry;
    const env = record.environment;
    for (const key of Object.keys(record)) if (!['type', 'command', 'enabled', 'environment'].includes(key) && !keep.includes(key)) return false;
    if (record.type !== 'local' || (record.enabled !== undefined && record.enabled !== true)) return false;
    if (want.environment ? !deepEqual(env, want.environment) : env !== undefined && !(env && typeof env === 'object' && !Array.isArray(env) && Object.keys(env).length === 0)) return false;
    return Array.isArray(record.command) && deepEqual(record.command, want.command);
  }
  wanted = wanted as StdioEntry;
  for (const [key, value] of Object.entries(record)) {
    if (key === 'command' || key === 'args') continue;
    if (keep.includes(key)) continue;
    if (key === 'type' && value === 'stdio') continue;
    if (key === 'type' && value === 'local' && wanted.type === 'local') continue;
    // Copilot CLI: a missing `tools` is `["*"]`.
    if (key === 'tools' && wanted.tools && deepEqual(value, wanted.tools)) continue;
    if (key === 'env' && value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) continue;
    return false;
  }
  return (
    record.command === wanted.command &&
    Array.isArray(record.args) &&
    record.args.length === wanted.args.length &&
    record.args.every((arg, i) => arg === wanted.args[i])
  );
}

export type EditStatus = 'add' | 'update' | 'same' | 'remove' | 'absent';
export interface Edit {
  status: EditStatus;
  /** The whole new file (the old text when nothing changes). */
  text: string;
}
export interface JsonOptions {
  comments?: boolean;
  /** Trailing commas allowed, and kept (OpenCode). */
  trailingCommas?: boolean;
  /** The object that holds the servers (default `mcpServers`). */
  key?: string;
  name?: string;
  /** Keys of an existing entry that are the user's (Cline): not a difference, and carried into an updated entry. */
  keep?: readonly string[];
}

const newline = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n');

// ---------------------------------------------------------------------------------------------
// JSON (and JSON with comments): one splice of the original text.

/** Comments replaced by spaces (line breaks kept), so offsets still point into the original. */
export function blankJsonComments(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      let j = i;
      while (j < text.length && text[j] !== '\n' && text[j] !== '\r') j++;
      out += ' '.repeat(j - i);
      i = j;
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      const j = close === -1 ? text.length : close + 2;
      out += text.slice(i, j).replace(/[^\r\n]/g, ' ');
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Trailing commas (before `}` or `]`) replaced by a space, in text whose comments are already blanked. */
export function blankTrailingCommas(text: string): string {
  let out = '';
  let i = 0;
  // The last character that is not white space, to tell a trailing comma from `{,}` or `[1,,]`.
  let before = '';
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      before = '"';
      i = j + 1;
      continue;
    }
    if (c === ',') {
      const next = text[skipWs(text, i + 1)];
      const trailing = (next === '}' || next === ']') && before !== '' && !'{[,'.includes(before);
      out += trailing ? ' ' : c;
      if (!trailing) before = c;
    } else {
      out += c;
      if (!isWs(c)) before = c;
    }
    i++;
  }
  return out;
}

interface JsonMember {
  key: string;
  keyStart: number;
  valueStart: number;
  valueEnd: number;
}
interface JsonObject {
  start: number;
  /** Index of the closing `}`. */
  end: number;
  members: JsonMember[];
}

const isWs = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
function skipWs(s: string, i: number): number {
  while (isWs(s[i])) i++;
  return i;
}
function stringEnd(s: string, i: number): number {
  let j = i + 1;
  while (s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
  return j + 1;
}
/** End of the value at `i` in text already known to be valid JSON. */
function jsonValueEnd(s: string, i: number): number {
  const c = s[i];
  if (c === '"') return stringEnd(s, i);
  if (c === '{' || c === '[') {
    let depth = 0;
    let j = i;
    while (j < s.length) {
      const d = s[j]!;
      if (d === '"') {
        j = stringEnd(s, j);
        continue;
      }
      if (d === '{' || d === '[') depth++;
      else if (d === '}' || d === ']') {
        depth--;
        if (depth === 0) return j + 1;
      }
      j++;
    }
    return j;
  }
  let j = i;
  while (j < s.length && !isWs(s[j]) && s[j] !== ',' && s[j] !== '}' && s[j] !== ']') j++;
  return j;
}
function jsonObject(s: string, start: number): JsonObject {
  const members: JsonMember[] = [];
  let i = skipWs(s, start + 1);
  while (s[i] !== '}') {
    const keyEnd = stringEnd(s, i);
    const key = JSON.parse(s.slice(i, keyEnd)) as string;
    const valueStart = skipWs(s, skipWs(s, keyEnd) + 1);
    const valueEnd = jsonValueEnd(s, valueStart);
    members.push({ key, keyStart: i, valueStart, valueEnd });
    i = skipWs(s, valueEnd);
    if (s[i] === ',') i = skipWs(s, i + 1);
  }
  return { start, end: i, members };
}

function parseJson(text: string, comments: boolean, trailingCommas = false): { blanked: string; uncommented: string; value: unknown; offset: number } {
  // A byte order mark is kept as it is and skipped.
  const offset = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const body = text.slice(offset);
  const uncommented = comments ? blankJsonComments(body) : body;
  const blanked = trailingCommas ? blankTrailingCommas(uncommented) : uncommented;
  try {
    return { blanked, uncommented, value: JSON.parse(blanked), offset };
  } catch (error) {
    const allowed = trailingCommas ? ' (comments and trailing commas allowed)' : comments ? ' (comments allowed)' : '';
    throw new ConfigError(`not valid JSON${allowed}: ${(error as Error).message}`);
  }
}

/** The offset after a trailing comma that follows `at` (in text with its commas, `commas`), or -1. */
function trailingCommaEnd(commas: string, at: number): number {
  const i = skipWs(commas, at);
  if (commas[i] !== ',') return -1;
  const next = commas[skipWs(commas, i + 1)];
  return next === '}' || next === ']' ? i + 1 : -1;
}

/** The indent unit the file uses (its smallest indent), or two spaces. */
function indentUnit(text: string): string {
  let best: string | null = null;
  for (const match of text.matchAll(/^([ \t]+)\S/gm)) {
    const ws = match[1]!;
    if (ws.startsWith('\t')) return '\t';
    if (best === null || ws.length < best.length) best = ws;
  }
  return best && best.length <= 8 ? best : '  ';
}
/** The whitespace that starts the line `i` is on. */
function lineIndent(s: string, i: number): string {
  let start = i;
  while (start > 0 && s[start - 1] !== '\n' && s[start - 1] !== '\r') start--;
  return /^[ \t]*/.exec(s.slice(start))![0];
}
/** True when `i` is the first non-blank character on its line. */
function startsLine(s: string, i: number): boolean {
  return /^[ \t]*$/.test(s.slice(0, i).split(/\r?\n|\r/).pop()!);
}

function formatJson(value: unknown, unit: string, indent: string, nl: string): string {
  return JSON.stringify(value, null, unit).split('\n').join(nl + indent);
}

/** The end of the line `i` is on (the index of its line break, or the end of the text). */
function lineEndAt(s: string, i: number): number {
  while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++;
  return i;
}
/** The start of the line `i` is on. */
function lineStartAt(s: string, i: number): number {
  while (i > 0 && s[i - 1] !== '\n' && s[i - 1] !== '\r') i--;
  return i;
}
/** True when the original text holds a comment where the blanked one has only spaces. */
const hasComment = (orig: string, s: string, from: number, to: number) => orig.slice(from, to) !== s.slice(from, to);
/** `i` moved past spaces and tabs (not line breaks). */
function skipSpaces(s: string, i: number): number {
  while (s[i] === ' ' || s[i] === '\t') i++;
  return i;
}
/** One whole comment, alone after a value on its line: `// note` or `/* note *\/`. */
const LINE_COMMENT = /^[ \t]*(?:\/\/.*|\/\*(?:(?!\*\/).)*\*\/)[ \t]*$/;

/**
 * Inserts `"name": value` as the last member of `obj` (whose text is `s` with comments blanked;
 * `orig` is the same text with them, at the same offsets). Comments stay where they were: one
 * after the last member on its line stays on that line, and one in an empty object stays inside it.
 * When the last member ends with a trailing comma (`commas` is the text with comments blanked and
 * commas kept), the new member goes on its own line after that one, with a trailing comma too, so
 * the old line keeps its bytes.
 */
function insertMember(s: string, orig: string, obj: JsonObject, name: string, value: unknown, unit: string, nl: string, commas = s): { at: number; end: number; text: string } {
  const multiline = /[\r\n]/.test(s.slice(obj.start, obj.end));
  const objIndent = lineIndent(s, obj.start);
  if (obj.members.length === 0) {
    const inner = objIndent + unit;
    const member = `${JSON.stringify(name)}: ${formatJson(value, unit, inner, nl)}`;
    if (!hasComment(orig, s, obj.start, obj.end)) return { at: obj.start, end: obj.end + 1, text: `{${nl}${inner}${member}${nl}${objIndent}}` };
    // Keep the comment: the member goes after it, on its own line before the closing brace.
    const closing = lineStartAt(s, obj.end);
    if (closing > obj.start && s.slice(closing, obj.end).trim() === '') return { at: closing, end: obj.end, text: `${inner}${member}${nl}${objIndent}` };
    return { at: obj.end, end: obj.end, text: `${isWs(s[obj.end - 1]) ? '' : ' '}${JSON.stringify(name)}: ${JSON.stringify(value)} ` };
  }
  const last = obj.members.at(-1)!;
  if (!multiline) return { at: last.valueEnd, end: last.valueEnd, text: `, ${JSON.stringify(name)}: ${JSON.stringify(value)}` };
  const indent = startsLine(s, last.keyStart) ? lineIndent(s, last.keyStart) : objIndent + unit;
  const member = `${nl}${indent}${JSON.stringify(name)}: ${formatJson(value, unit, indent, nl)}`;
  const comma = trailingCommaEnd(commas, last.valueEnd);
  if (comma !== -1) {
    // After the comma, and after the rest of its line when that is blank (a comment is blanked).
    const at = /^[ \t]*$/.test(commas.slice(comma, lineEndAt(commas, comma))) && lineEndAt(commas, comma) < obj.end ? lineEndAt(commas, comma) : comma;
    return { at, end: at, text: `${member},` };
  }
  const eol = lineEndAt(s, last.valueEnd);
  const tail = orig.slice(last.valueEnd, eol);
  if (eol < obj.end && hasComment(orig, s, last.valueEnd, eol) && LINE_COMMENT.test(tail)) {
    // `"other": {...} // note` becomes `"other": {...}, // note` and the new member goes on the next line.
    return { at: last.valueEnd, end: eol, text: `,${tail}${member}` };
  }
  return { at: last.valueEnd, end: last.valueEnd, text: `,${member}` };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Everything in the parsed file except `<key>[name]`, to check an edit touched nothing else. */
function withoutEntry(value: unknown, key: string, name: string): unknown {
  const root = { ...(value as Record<string, unknown>) };
  const servers = root[key];
  if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
    const rest = { ...(servers as Record<string, unknown>) };
    delete rest[name];
    root[key] = rest;
    if (Object.keys(rest).length === 0) delete root[key];
  }
  return root;
}

interface JsonLocation {
  blanked: string;
  /** The text with comments blanked and trailing commas kept. */
  uncommented: string;
  offset: number;
  root: JsonObject;
  servers: JsonObject | null;
  member: JsonMember | null;
}
function locateJson(text: string, comments: boolean, key: string, name: string, trailingCommas = false): JsonLocation {
  const { blanked, uncommented, value, offset } = parseJson(text, comments, trailingCommas);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConfigError('the file is not a JSON object.');
  const root = jsonObject(blanked, skipWs(blanked, 0));
  // JSON.parse keeps the last of repeated keys: so does this.
  const serversMember = root.members.filter((m) => m.key === key).at(-1);
  let servers: JsonObject | null = null;
  if (serversMember) {
    if (blanked[serversMember.valueStart] !== '{') throw new ConfigError(`"${key}" is not an object.`);
    servers = jsonObject(blanked, serversMember.valueStart);
  }
  const copies = servers?.members.filter((m) => m.key === name) ?? [];
  if (copies.length > 1) throw new ConfigError(`"${key}" names "${name}" ${copies.length} times: keep one by hand.`);
  return { blanked, uncommented, offset, root, servers, member: copies[0] ?? null };
}

function spliceJson(text: string, loc: JsonLocation, at: number, end: number, insert: string): string {
  return text.slice(0, loc.offset + at) + insert + text.slice(loc.offset + end);
}

function checkJson(oldText: string | null, newText: string, comments: boolean, key: string, name: string, wanted: StdioEntry | OpenCodeEntry | null, trailingCommas = false, keep: readonly string[] = []): void {
  const before = oldText === null || oldText.trim() === '' ? {} : parseJson(oldText, comments, trailingCommas).value;
  const after = parseJson(newText, comments, trailingCommas).value as Record<string, unknown>;
  const entry = (after[key] as Record<string, unknown> | undefined)?.[name];
  const entryOk = wanted ? sameEntry(entry, wanted, keep) : entry === undefined;
  if (!entryOk || !deepEqual(withoutEntry(before, key, name), withoutEntry(after, key, name))) {
    throw new Error(`internal check failed: the edited file would differ in more than the ${name} entry. Nothing was written.`);
  }
}

/** Adds or updates `<key>[name]` (`mcpServers` unless said), changing nothing else. */
export function planJson(text: string | null, entry: StdioEntry | OpenCodeEntry, options: JsonOptions = {}): Edit {
  const name = options.name ?? SERVER_NAME;
  const key = options.key ?? 'mcpServers';
  const comments = options.comments ?? false;
  const trailing = options.trailingCommas ?? false;
  const keep = options.keep ?? [];
  if (text === null || text.trim() === '') return { status: 'add', text: `${JSON.stringify({ [key]: { [name]: entry } }, null, 2)}\n` };
  const loc = locateJson(text, comments, key, name, trailing);
  const nl = newline(text);
  const unit = indentUnit(loc.blanked);
  let next: string;
  let status: EditStatus;
  if (loc.member) {
    const old = JSON.parse(loc.blanked.slice(loc.member.valueStart, loc.member.valueEnd));
    if (sameEntry(old, entry, keep)) return { status: 'same', text };
    const multiline = /[\r\n]/.test(loc.blanked.slice(loc.servers!.start, loc.servers!.end));
    const indent = lineIndent(loc.blanked, loc.member.keyStart);
    // The user's own settings on the entry (Cline's disabled, autoApprove...) survive the update.
    const kept = keep.length > 0 && old && typeof old === 'object' && !Array.isArray(old) ? Object.fromEntries(Object.entries(old).filter(([k]) => keep.includes(k))) : {};
    const merged = { ...entry, ...kept };
    const value = multiline ? formatJson(merged, unit, indent, nl) : JSON.stringify(merged);
    next = spliceJson(text, loc, loc.member.valueStart, loc.member.valueEnd, value);
    status = 'update';
  } else if (loc.servers) {
    const ins = insertMember(loc.blanked, text.slice(loc.offset), loc.servers, name, entry, unit, nl, loc.uncommented);
    next = spliceJson(text, loc, ins.at, ins.end, ins.text);
    status = 'add';
  } else {
    const ins = insertMember(loc.blanked, text.slice(loc.offset), loc.root, key, { [name]: entry }, unit, nl, loc.uncommented);
    next = spliceJson(text, loc, ins.at, ins.end, ins.text);
    status = 'add';
  }
  checkJson(text, next, comments, key, name, entry, trailing, keep);
  return { status, text: next };
}

/** Takes `<key>[name]` out, changing nothing else (an emptied `<key>` stays, as `{}`). */
export function removeJson(text: string | null, options: JsonOptions = {}): Edit {
  const name = options.name ?? SERVER_NAME;
  const key = options.key ?? 'mcpServers';
  const comments = options.comments ?? false;
  const trailing = options.trailingCommas ?? false;
  if (text === null || text.trim() === '') return { status: 'absent', text: text ?? '' };
  const loc = locateJson(text, comments, key, name, trailing);
  if (!loc.member || !loc.servers) return { status: 'absent', text };
  const members = loc.servers.members;
  const i = members.indexOf(loc.member);
  const s = loc.blanked;
  const orig = text.slice(loc.offset);
  const member = loc.member;
  // From the line break before the member's line (when it starts the line), so its line goes whole.
  const memberLine = lineStartAt(s, member.keyStart);
  const lineFrom = startsLine(s, member.keyStart) && memberLine > 0 ? memberLine - (s[memberLine - 2] === '\r' ? 2 : 1) : member.keyStart;
  const comma = trailingCommaEnd(loc.uncommented, member.valueEnd);
  let next: string;
  if (i > 0 && i === members.length - 1 && comma !== -1 && lineFrom !== member.keyStart) {
    // The last member on its own line with a trailing comma (as insertMember writes it): that line goes, from the line break before it.
    next = spliceJson(text, loc, lineFrom, comma, '');
  } else if (members.length === 1) {
    // Alone in the object: empty it, unless it holds comments, which stay.
    next = hasComment(orig, s, loc.servers.start + 1, loc.servers.end)
      ? spliceJson(text, loc, Math.max(lineFrom, loc.servers.start + 1), lineFrom === member.keyStart ? skipSpaces(s, member.valueEnd) : member.valueEnd, '')
      : spliceJson(text, loc, loc.servers.start + 1, loc.servers.end, '');
  } else if (i > 0) {
    // With a member before it: from the end of that member to the end of this one (the comma
    // between them goes). A comment in between stays: then only the comma and this member's lines go.
    const prev = members[i - 1]!.valueEnd;
    if (!hasComment(orig, s, prev, member.keyStart)) next = spliceJson(text, loc, prev, member.valueEnd, '');
    else {
      const comma = s.indexOf(',', prev);
      const from = Math.max(lineFrom, comma + 1);
      next = text.slice(0, loc.offset + comma) + text.slice(loc.offset + comma + 1, loc.offset + from) + text.slice(loc.offset + member.valueEnd);
    }
  } else next = spliceJson(text, loc, member.keyStart, members[1]!.keyStart, '');
  checkJson(text, next, comments, key, name, null, trailing);
  return { status: 'remove', text: next };
}

// ---------------------------------------------------------------------------------------------
// TOML: a structural scan (enough to refuse a broken file and to find tables and keys), then one
// splice: the `[mcp_servers.baton]` table is replaced, appended or cut.

export interface TomlStatement {
  kind: 'table' | 'array' | 'kv';
  /** Full key path: the table's for a header, table + key for a key/value line. */
  path: string[];
  /** Offset of the statement's line start. */
  start: number;
  /** Offset after the statement's line break (or the end of the text). */
  end: number;
  /** Raw value text, for key/value lines. */
  value?: string;
}

const BARE_KEY = /[A-Za-z0-9_-]/;
const SCALAR =
  /^(?:true|false|[+-]?(?:inf|nan)|[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?|0x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*|\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

/** Scans a TOML file into its statements. Throws ConfigError with the line on anything malformed. */
export function scanToml(text: string): TomlStatement[] {
  const s = text.charCodeAt(0) === 0xfeff ? ` ${text.slice(1)}` : text;
  const statements: TomlStatement[] = [];
  let i = 0;
  const lineOf = (at: number) => s.slice(0, at).split('\n').length;
  const fail = (at: number, why: string): never => {
    throw new ConfigError(`not valid TOML (line ${lineOf(at)}: ${why}).`);
  };
  const spaces = () => {
    while (s[i] === ' ' || s[i] === '\t') i++;
  };
  /** Spaces, line breaks and comments (inside arrays). */
  const blank = () => {
    for (;;) {
      spaces();
      if (s[i] === '#') while (i < s.length && s[i] !== '\n') i++;
      else if (s[i] === '\n' || (s[i] === '\r' && s[i + 1] === '\n')) i += s[i] === '\r' ? 2 : 1;
      else return;
    }
  };
  const lineEnd = () => {
    spaces();
    if (s[i] === '#') while (i < s.length && s[i] !== '\n') i++;
    if (s[i] === '\r' && s[i + 1] === '\n') i += 2;
    else if (s[i] === '\n') i++;
    else if (i < s.length) fail(i, `unexpected ${JSON.stringify(s[i])}`);
  };
  const basicString = (): string => {
    const start = i++;
    while (s[i] !== '"') {
      if (i >= s.length || s[i] === '\n') fail(start, 'a string is not closed');
      i += s[i] === '\\' ? 2 : 1;
    }
    i++;
    return tomlString(s.slice(start, i)) ?? fail(start, 'a bad escape in a string');
  };
  const literalString = (): string => {
    const start = i++;
    while (s[i] !== "'") {
      if (i >= s.length || s[i] === '\n') fail(start, 'a string is not closed');
      i++;
    }
    i++;
    return s.slice(start + 1, i - 1);
  };
  const key = (): string[] => {
    const parts: string[] = [];
    for (;;) {
      spaces();
      if (s[i] === '"') parts.push(basicString());
      else if (s[i] === "'") parts.push(literalString());
      else {
        const start = i;
        while (i < s.length && BARE_KEY.test(s[i]!)) i++;
        if (i === start) fail(i, 'a key is missing');
        parts.push(s.slice(start, i));
      }
      spaces();
      if (s[i] !== '.') return parts;
      i++;
    }
  };
  const value = (): void => {
    spaces();
    const c = s[i];
    if (c === '"' || c === "'") {
      const triple = c.repeat(3);
      if (s.startsWith(triple, i)) {
        const start = i;
        i += 3;
        for (;;) {
          if (i >= s.length) fail(start, 'a multi-line string is not closed');
          if (c === '"' && s[i] === '\\') i += 2;
          else if (s.startsWith(triple, i)) {
            // Up to two quotes may end the content right before the closing three.
            for (let extra = 0; extra < 2 && s[i + 3] === c; extra++) i++;
            i += 3;
            return;
          } else i++;
        }
      }
      if (c === '"') basicString();
      else literalString();
      return;
    }
    if (c === '[') {
      i++;
      blank();
      while (s[i] !== ']') {
        value();
        blank();
        if (s[i] === ',') {
          i++;
          blank();
        } else if (s[i] !== ']') fail(i, 'an array is not closed');
      }
      i++;
      return;
    }
    if (c === '{') {
      i++;
      blank();
      while (s[i] !== '}') {
        key();
        if (s[i] !== '=') fail(i, 'expected = in an inline table');
        i++;
        value();
        blank();
        if (s[i] === ',') {
          i++;
          blank();
        } else if (s[i] !== '}') fail(i, 'an inline table is not closed');
      }
      i++;
      return;
    }
    const start = i;
    while (i < s.length && !/[\s,\]}#]/.test(s[i]!)) i++;
    // A date and a time may be separated by one space.
    if (/^\d{4}-\d{2}-\d{2}$/.test(s.slice(start, i)) && s[i] === ' ' && /^\d{2}:/.test(s.slice(i + 1, i + 4))) {
      i++;
      while (i < s.length && !/[\s,\]}#]/.test(s[i]!)) i++;
    }
    if (!SCALAR.test(s.slice(start, i))) fail(start, i === start ? 'a value is missing' : `${JSON.stringify(s.slice(start, i))} is not a TOML value`);
  };

  let table: string[] = [];
  const tables = new Set<string>();
  let keys = new Set<string>();
  const id = (parts: string[]) => JSON.stringify(parts);
  for (;;) {
    blank();
    if (i >= s.length) break;
    const lineStart = s.lastIndexOf('\n', i - 1) + 1;
    if (s[i] === '[') {
      const array = s[i + 1] === '[';
      i += array ? 2 : 1;
      const parts = key();
      if (s[i] !== ']' || (array && s[i + 1] !== ']')) fail(i, 'a table header is not closed');
      i += array ? 2 : 1;
      lineEnd();
      if (!array) {
        if (tables.has(id(parts))) fail(lineStart, `table [${parts.join('.')}] is defined twice`);
        tables.add(id(parts));
      }
      table = parts;
      keys = new Set();
      statements.push({ kind: array ? 'array' : 'table', path: parts, start: lineStart, end: i });
    } else {
      const parts = key();
      if (s[i] !== '=') fail(i, 'expected =');
      i++;
      spaces();
      const valueStart = i;
      value();
      const raw = s.slice(valueStart, i);
      lineEnd();
      const full = [...table, ...parts];
      if (keys.has(id(full))) fail(lineStart, `key ${parts.join('.')} is defined twice`);
      keys.add(id(full));
      statements.push({ kind: 'kv', path: full, start: lineStart, end: i, value: raw });
    }
  }
  return statements;
}

/** A TOML basic or literal string's value, or undefined. */
export function tomlString(raw: string): string | undefined {
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'") && !raw.startsWith("'''")) return raw.slice(1, -1);
  if (!(raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) || raw.startsWith('"""')) return undefined;
  let out = '';
  for (let i = 1; i < raw.length - 1; i++) {
    const c = raw[i]!;
    if (c !== '\\') {
      out += c;
      continue;
    }
    const e = raw[++i];
    const simple: Record<string, string> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
    if (e !== undefined && e in simple) out += simple[e];
    else if (e === 'u' || e === 'U') {
      const hex = raw.slice(i + 1, i + 1 + (e === 'u' ? 4 : 8));
      if (!/^[0-9A-Fa-f]+$/.test(hex) || hex.length !== (e === 'u' ? 4 : 8)) return undefined;
      const code = parseInt(hex, 16);
      if (code > 0x10ffff) return undefined;
      out += String.fromCodePoint(code);
      i += hex.length;
    } else return undefined;
  }
  return out;
}

/** A TOML array of strings (one line), or undefined. */
function tomlStringArray(raw: string): string[] | undefined {
  const body = raw.trim();
  if (!body.startsWith('[') || !body.endsWith(']')) return undefined;
  const out: string[] = [];
  const re = /\s*("(?:[^"\\\n]|\\.)*"|'[^'\n]*')\s*(,|$)/y;
  const inner = body.slice(1, -1).trim();
  if (inner === '') return out;
  re.lastIndex = 0;
  while (re.lastIndex < inner.length) {
    const match = re.exec(inner);
    if (!match) return undefined;
    const value = tomlString(match[1]!);
    if (value === undefined) return undefined;
    out.push(value);
    if (match[2] === '') break;
  }
  return out;
}

/** A TOML basic string: JSON's escaping is TOML's (`\\`, `\"`, `\n`, `\uXXXX`). */
const tomlQuote = (value: string): string => JSON.stringify(value);

const isOurs = (p: string[], name: string) => p.length >= 2 && p[0] === 'mcp_servers' && p[1] === name;

interface TomlBlock {
  start: number;
  end: number;
  statements: TomlStatement[];
}
function tomlBlock(text: string, name: string): TomlBlock | null {
  const statements = scanToml(text);
  const header = statements.findIndex((st) => st.kind === 'table' && st.path.length === 2 && isOurs(st.path, name));
  let block: TomlBlock | null = null;
  if (header !== -1) {
    let last = header;
    for (let j = header + 1; j < statements.length; j++) {
      const st = statements[j]!;
      if (st.kind !== 'kv' && !isOurs(st.path, name)) break;
      last = j;
    }
    block = { start: statements[header]!.start, end: statements[last]!.end, statements: statements.slice(header, last + 1) };
  }
  // The entry in a form a table splice cannot handle: dotted keys or an inline table, or an array of tables.
  for (const st of statements) {
    if (block?.statements.includes(st)) continue;
    const inline = st.kind === 'kv' && (isOurs(st.path, name) || (st.path.length === 1 && st.path[0] === 'mcp_servers'));
    const arrays = st.kind === 'array' && st.path[0] === 'mcp_servers';
    if (inline || arrays || (st.kind !== 'kv' && isOurs(st.path, name))) {
      throw new ConfigError(`mcp_servers is written in a form this does not edit (line ${text.slice(0, st.start).split('\n').length}): add or remove the [mcp_servers.${name}] entry by hand.`);
    }
  }
  return block;
}

function tomlTable(entry: StdioEntry, name: string, nl: string): string {
  return [`[mcp_servers.${name}]`, `command = ${tomlQuote(entry.command)}`, `args = [${entry.args.map(tomlQuote).join(', ')}]`, ''].join(nl);
}

function sameTomlEntry(block: TomlBlock, entry: StdioEntry): boolean {
  const kvs = block.statements.filter((st) => st.kind === 'kv');
  if (block.statements.length !== kvs.length + 1 || kvs.length !== 2) return false;
  const get = (k: string) => kvs.find((st) => st.path.length === 3 && st.path[2] === k)?.value;
  const command = get('command');
  const args = get('args');
  if (command === undefined || args === undefined) return false;
  const parsedArgs = tomlStringArray(args);
  return tomlString(command.trim()) === entry.command && parsedArgs !== undefined && parsedArgs.length === entry.args.length && parsedArgs.every((a, i) => a === entry.args[i]);
}

function checkToml(oldText: string, newText: string, name: string, wanted: StdioEntry | null): void {
  const outside = (text: string) =>
    scanToml(text)
      .filter((st) => !isOurs(st.path, name))
      .map((st) => `${st.kind} ${JSON.stringify(st.path)} ${text.slice(st.start, st.end).trimEnd()}`);
  const before = outside(oldText);
  const after = outside(newText);
  const block = tomlBlock(newText, name);
  const ok = wanted ? block !== null && sameTomlEntry(block, wanted) : block === null;
  if (!ok || before.length !== after.length || before.some((line, i) => line !== after[i])) {
    throw new Error(`internal check failed: the edited file would differ in more than the ${name} entry. Nothing was written.`);
  }
}

/** Adds or replaces the `[mcp_servers.<name>]` table, changing nothing else. */
export function planToml(text: string | null, entry: StdioEntry, name = SERVER_NAME): Edit {
  const old = text ?? '';
  const nl = newline(old);
  const block = tomlBlock(old, name);
  const table = tomlTable(entry, name, nl);
  let next: string;
  let status: EditStatus;
  if (block) {
    if (sameTomlEntry(block, entry)) return { status: 'same', text: old };
    next = old.slice(0, block.start) + table + old.slice(block.end);
    status = 'update';
  } else {
    let base = old;
    if (base.trim() !== '') {
      if (!base.endsWith('\n')) base += nl;
      if (!base.endsWith(nl + nl)) base += nl;
    } else base = '';
    next = base + table;
    status = 'add';
  }
  checkToml(old, next, name, entry);
  return { status, text: next };
}

/** Takes the `[mcp_servers.<name>]` table out (with its subtables), changing nothing else. */
export function removeToml(text: string | null, name = SERVER_NAME): Edit {
  if (text === null) return { status: 'absent', text: '' };
  const nl = newline(text);
  const block = tomlBlock(text, name);
  if (!block) return { status: 'absent', text };
  let before = text.slice(0, block.start);
  let after = text.slice(block.end);
  // One blank line between what was around the table, as an add leaves it.
  if ((before === '' || before.endsWith(nl + nl)) && after.startsWith(nl)) after = after.slice(nl.length);
  if (after.trim() === '' && before.endsWith(nl + nl)) before = before.replace(/(\r?\n)+$/, nl);
  const next = before + after;
  checkToml(text, next, name, null);
  return { status: 'remove', text: next };
}

// Reasonix's user config.toml: MCP servers are `[[plugins]]` array-of-tables entries with `name`, `command`, `args`
// (internal/contract/config/plugin_entry.go). One splice: the baton block is replaced, appended or cut.

interface ReasonixPluginBlock {
  start: number;
  end: number;
  from: number;
  to: number;
  statements: TomlStatement[];
  name: string;
}

/** The `[[plugins]]` blocks of a Reasonix config.toml, each with its `name`. Refuses inline `plugins = [...]` and a `[plugins]` table. */
function reasonixPluginBlocks(text: string): ReasonixPluginBlock[] {
  const statements = scanToml(text);
  const blocks: ReasonixPluginBlock[] = [];
  for (let i = 0; i < statements.length; i++) {
    const st = statements[i]!;
    const line = text.slice(0, st.start).split('\n').length;
    if (st.kind === 'kv' && st.path.length === 1 && st.path[0] === 'plugins') {
      throw new ConfigError(`plugins is written as an inline value (line ${line}): add or remove the baton [[plugins]] entry by hand.`);
    }
    if (st.kind === 'table' && st.path.length === 1 && st.path[0] === 'plugins') {
      throw new ConfigError(`plugins is a table (line ${line}), not the [[plugins]] list Reasonix reads: fix it by hand, then run this again.`);
    }
    if (st.kind !== 'array' || st.path.length !== 1 || st.path[0] !== 'plugins') continue;
    // The block runs to the next [[plugins]] or any other table: its own keys, then its sub-tables ([plugins.env], ...).
    let last = i;
    for (let j = i + 1; j < statements.length; j++) {
      const next = statements[j]!;
      if (next.path[0] !== 'plugins') break;
      if (next.kind !== 'kv' && next.path.length === 1) break;
      last = j;
    }
    const kvs = statements.slice(i + 1, last + 1);
    const nameKv = kvs.find((k) => k.kind === 'kv' && k.path.length === 2 && k.path[0] === 'plugins' && k.path[1] === 'name');
    const name = nameKv?.value !== undefined ? tomlString(nameKv.value.trim()) ?? '' : '';
    blocks.push({ start: st.start, end: statements[last]!.end, from: i, to: last, statements: statements.slice(i, last + 1), name });
    i = last;
  }
  return blocks;
}

function reasonixPluginBlock(text: string, name: string): ReasonixPluginBlock | null {
  return reasonixPluginBlocks(text).find((b) => b.name === name) ?? null;
}

function reasonixPluginTable(entry: StdioEntry, name: string, nl: string): string {
  return ['[[plugins]]', `name = ${tomlQuote(name)}`, `command = ${tomlQuote(entry.command)}`, `args = [${entry.args.map(tomlQuote).join(', ')}]`, ''].join(nl);
}

/** The block's lines other than name/command/args (env, auto_start, sub-tables...): the person's own, kept on update. */
function reasonixPluginExtras(text: string, block: ReasonixPluginBlock): string {
  return block.statements
    .filter((st, i) => i > 0 && !(st.kind === 'kv' && st.path.length === 2 && (st.path[1] === 'name' || st.path[1] === 'command' || st.path[1] === 'args')))
    .map((st) => text.slice(st.start, st.end))
    .join('');
}

function sameReasonixEntry(block: ReasonixPluginBlock, entry: StdioEntry): boolean {
  const kvs = block.statements.filter((st) => st.kind === 'kv' && st.path.length === 2 && st.path[0] === 'plugins');
  const get = (k: string) => kvs.find((st) => st.path[1] === k)?.value;
  const name = get('name');
  const command = get('command');
  const args = get('args');
  if (name === undefined || command === undefined || args === undefined) return false;
  const parsedArgs = tomlStringArray(args);
  return tomlString(command.trim()) === entry.command && parsedArgs !== undefined && parsedArgs.length === entry.args.length && parsedArgs.every((a, i) => a === entry.args[i]);
}

function checkReasonixToml(oldText: string, newText: string, name: string, wanted: StdioEntry | null): void {
  const outside = (text: string) => {
    const statements = scanToml(text);
    const block = reasonixPluginBlock(text, name);
    return statements
      .filter((_, i) => !block || i < block.from || i > block.to)
      .map((st) => `${st.kind} ${JSON.stringify(st.path)} ${text.slice(st.start, st.end).trimEnd()}`);
  };
  const before = outside(oldText);
  const after = outside(newText);
  const block = reasonixPluginBlock(newText, name);
  const ok = wanted ? block !== null && sameReasonixEntry(block, wanted) : block === null;
  if (!ok || before.length !== after.length || before.some((line, i) => line !== after[i])) {
    throw new Error(`internal check failed: the edited file would differ in more than the ${name} entry. Nothing was written.`);
  }
}

/** Adds or replaces the `[[plugins]]` entry named `name` in Reasonix's config.toml, changing nothing else. */
export function planReasonixConfig(text: string | null, entry: StdioEntry, name = SERVER_NAME): Edit {
  const old = text ?? '';
  const nl = newline(old);
  const block = reasonixPluginBlock(old, name);
  const table = reasonixPluginTable(entry, name, nl);
  let next: string;
  let status: EditStatus;
  if (block) {
    if (sameReasonixEntry(block, entry)) return { status: 'same', text: old };
    next = old.slice(0, block.start) + table + reasonixPluginExtras(old, block) + old.slice(block.end);
    status = 'update';
  } else {
    let base = old;
    if (base.trim() !== '') {
      if (!base.endsWith('\n')) base += nl;
      if (!base.endsWith(nl + nl)) base += nl;
    } else base = '';
    next = base + table;
    status = 'add';
  }
  checkReasonixToml(old, next, name, entry);
  return { status, text: next };
}

/** Takes the `[[plugins]]` entry named `name` out of Reasonix's config.toml, changing nothing else. */
export function removeReasonixConfig(text: string | null, name = SERVER_NAME): Edit {
  if (text === null) return { status: 'absent', text: '' };
  const nl = newline(text);
  const block = reasonixPluginBlock(text, name);
  if (!block) return { status: 'absent', text };
  let before = text.slice(0, block.start);
  let after = text.slice(block.end);
  if ((before === '' || before.endsWith(nl + nl)) && after.startsWith(nl)) after = after.slice(nl.length);
  if (after.trim() === '' && before.endsWith(nl + nl)) before = before.replace(/(\r?\n)+$/, nl);
  const next = before + after;
  checkReasonixToml(text, next, name, null);
  return { status: 'remove', text: next };
}

// ---------------------------------------------------------------------------------------------
// The diff shown before writing.

/**
 * A unified diff of one change. Every edit here is a single splice, so the changed lines are the
 * ones between the common first and last lines: no line matching needed, even for a large
 * `~/.claude.json`.
 */
// ---------------------------------------------------------------------------------------------
// Continue's block file (YAML): a file of Baton's own, written whole; no other file is edited.

const CONTINUE_OURS = new RegExp(`^name:[ \\t]*["']?${CONTINUE_BLOCK_NAME}["']?[ \\t]*\\r?$`, 'm');
const CONTINUE_SERVER = new RegExp(`^[ \\t]*-[ \\t]*name:[ \\t]*["']?${SERVER_NAME}["']?[ \\t]*\\r?$`, 'm');
const isContinueBlock = (text: string) => CONTINUE_OURS.test(text) && CONTINUE_SERVER.test(text);

/**
 * The block file `baton.yaml` (see {@link continueYaml}). A missing or blank file is made; Baton's own is rewritten when it
 * differs (the user's `connectionTimeout` stays; anything else added by hand is replaced, and the backup has it); a file of that
 * name that is not Baton's is refused, not overwritten.
 */
export function planContinueYaml(text: string | null, entry: StdioEntry): Edit {
  if (text === null || text.trim() === '') return { status: 'add', text: continueYaml(entry) };
  if (!isContinueBlock(text)) throw new ConfigError(`it is not the file Baton writes (no "name: ${CONTINUE_BLOCK_NAME}" block with a ${SERVER_NAME} server).`);
  const timeout = /^[ \t]+connectionTimeout:[ \t]*([0-9.]+)[ \t]*\r?$/m.exec(text)?.[1];
  const next = continueYaml(entry, newline(text), timeout);
  return { status: next === text ? 'same' : 'update', text: next };
}

/** Removes Baton's block file when it is Baton's: the new text is empty, and the file is deleted. */
export function removeContinueYaml(text: string | null): Edit {
  if (text === null || !isContinueBlock(text)) return { status: 'absent', text: text ?? '' };
  return { status: 'remove', text: '' };
}

export function unifiedDiff(oldText: string | null, newText: string, file: string, context = 3): string {
  const split = (text: string) => (text === '' ? [] : text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'));
  const a = split(oldText ?? '');
  const b = split(newText);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const from = Math.max(0, head - context);
  const aEnd = a.length - tail;
  const bEnd = b.length - tail;
  const aTo = Math.min(a.length, aEnd + context);
  const bTo = Math.min(b.length, bEnd + context);
  const range = (start: number, count: number) => `${count === 0 ? start : start + 1},${count}`;
  const lines = [
    `--- ${oldText === null ? '/dev/null' : file}`,
    `+++ ${file}`,
    `@@ -${range(from, aTo - from)} +${range(from, bTo - from)} @@`,
    ...a.slice(from, head).map((l) => ` ${l}`),
    ...a.slice(head, aEnd).map((l) => `-${l}`),
    ...b.slice(head, bEnd).map((l) => `+${l}`),
    ...a.slice(aEnd, aTo).map((l) => ` ${l}`),
  ];
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------
// Running it.

export interface ClaudeCli {
  /** The `claude` executable on PATH that can be started without a shell, or null. */
  find(env: Record<string, string | undefined>, platform: NodeJS.Platform): string | null;
  run(exe: string, args: string[], env: Record<string, string | undefined>): { status: number | null; stdout: string; stderr: string };
}

export interface ConnectRun {
  action: 'write' | 'remove';
  client: Client;
  /** Write without asking. */
  yes: boolean;
  /** Claude Code's user scope, Cursor's, OpenCode's, Roo Code's, Kilo Code's, Zed's and Continue's global file. */
  global: boolean;
  /** VS Code: `root` writes the project's `.mcp.json` instead of `.vscode/mcp.json` (default `vscode`). */
  vscodeFile?: VscodeFile;
  /** Cline: which settings file (`--editor code`); default: found by looking. Roo Code with --global: which editor's storage (`shared` is refused). */
  editor?: ClineEditor;
  input: ConnectInput;
  home: string;
  env: Record<string, string | undefined>;
  /** Asks a yes/no question in the terminal; null when there is no terminal to ask in. */
  confirm: ((question: string) => Promise<boolean>) | null;
  out: (text: string) => void;
  claude: ClaudeCli;
  /** How to run the CLI again, for the messages (`baton` or `node .../cli.js`). */
  self?: string;
  /** Where the server reads the space and token from, for the closing line. */
  configFile?: string;
  now?: () => Date;
}

/** Finds `name` on PATH. On Windows only `<name>.exe`: a `.cmd` shim needs cmd.exe, which mangles a JSON argument. */
export function findOnPath(name: string, env: Record<string, string | undefined>, platform: NodeJS.Platform): string | null {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const names = platform === 'win32' ? [`${name}.exe`] : [name];
  for (const dir of (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':')) {
    if (!dir) continue;
    for (const n of names) {
      const candidate = p.join(dir, n);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/**
 * How a terminal agent should start this Node: `node` when the first `node` on PATH is this very
 * executable (so the snippet reads as the printed one does), else its absolute path.
 */
export function nodeCommand(execPath: string, env: Record<string, string | undefined>, platform: NodeJS.Platform): string {
  const found = findOnPath('node', env, platform);
  if (!found) return execPath;
  try {
    return fs.realpathSync(found) === fs.realpathSync(execPath) ? 'node' : execPath;
  } catch {
    return execPath;
  }
}

function readConfig(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new ConfigError(`cannot read it (${(error as Error).message}).`);
  }
}

function stamp(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

/** Copies the file beside itself, with the same permissions (`~/.claude.json` is private). */
export function backup(file: string, date: Date): string {
  let copy = `${file}.baton-${stamp(date)}.bak`;
  for (let n = 2; fs.existsSync(copy); n++) copy = `${file}.baton-${stamp(date)}-${n}.bak`;
  const mode = fs.statSync(file).mode & 0o777;
  fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(copy, mode);
  return copy;
}

/** Writes through a temporary file in the same folder and a rename, keeping the file's permissions. */
function writeAtomic(file: string, text: string, newMode?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let mode: number | undefined;
  try {
    mode = fs.statSync(file).mode & 0o777;
  } catch {
    mode = newMode;
  }
  const temp = `${file}.baton-${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, text, mode === undefined ? undefined : { mode });
    if (mode !== undefined) fs.chmodSync(temp, mode);
    // A Windows editor or antivirus can hold the target for a moment: retry as the hub and the
    // config writer do, and leave no temporary behind when the rename still fails.
    replaceFileSync(temp, file);
  } catch (err) {
    try {
      fs.unlinkSync(temp);
    } catch {
      // already moved, or never written
    }
    throw err;
  }
}

/** Claude Code entries for one project (local scope), which win over the user entry there. */
function localClaudeEntries(text: string | null, name: string): string[] {
  if (!text) return [];
  try {
    const projects = (JSON.parse(text) as { projects?: Record<string, { mcpServers?: Record<string, unknown> }> }).projects ?? {};
    return Object.entries(projects)
      .filter(([, project]) => project?.mcpServers && Object.prototype.hasOwnProperty.call(project.mcpServers, name))
      .map(([folder]) => folder);
  } catch {
    return [];
  }
}

const ROO_EDITOR_NAMES: Record<RooEditor, string> = { code: 'VS Code', insiders: 'VS Code Insiders', vscodium: 'VSCodium', cursor: 'Cursor', windsurf: 'Windsurf' };
const CLINE_EDITOR_NAMES: Record<Exclude<ClineEditor, 'shared'>, string> = { code: 'VS Code', insiders: 'VS Code Insiders', vscodium: 'VSCodium', cursor: 'Cursor', windsurf: 'Windsurf' };

/** True when an OpenCode file (JSONC) has `mcp.servers.baton`, OpenCode 2's own form. */
export function openCodeServersEntry(text: string, name = SERVER_NAME): boolean {
  try {
    const mcp = (parseJson(text, true, true).value as { mcp?: { servers?: unknown } }).mcp;
    const servers = mcp?.servers;
    return !!servers && typeof servers === 'object' && !Array.isArray(servers) && Object.prototype.hasOwnProperty.call(servers, name);
  } catch {
    return false;
  }
}

/** What to do after a write, per client. */
function nextStep(client: Client, input: ConnectInput, global: boolean, rootFile = false): string {
  switch (client) {
    case 'claude-desktop':
      return 'Quit Claude Desktop fully and reopen it; the Baton tools are then in its tool list. Whether the gallery renders inside Claude Desktop has not been checked yet.';
    case 'vscode':
      if (rootFile) {
        return [
          `Open ${input.project} in VS Code (a trusted workspace). VS Code reads an existing workspace-root .mcp.json; its guided setup for the file is behind the experimental setting chat.mcp.workspaceRootConfig.enabled.`,
          'Claude Code and GitHub Copilot CLI read this .mcp.json too, so they start Baton for this project as well (Claude Code asks once before it uses a project server).',
        ].join('\n');
      }
      return `Open ${input.project} in VS Code, press Start above the baton entry in .vscode/mcp.json, then use the Chat view in Agent mode.`;
    case 'cursor':
      return global ? 'Restart Cursor; the Baton tools are then available in every project.' : `Open ${input.project} in Cursor; the Baton tools are then available there.`;
    case 'claude-code':
      return global ? 'Start Claude Code (restart it if it is running); `/mcp` lists baton.' : `Start Claude Code in ${input.project}; it asks once before it uses the servers in .mcp.json.`;
    case 'opencode':
      return [
        `${global ? 'Start opencode (restart it if it is running)' : `Start opencode in ${input.project}`}; \`opencode mcp list\` lists baton.`,
        "OpenCode's terminal does not draw MCP Apps views, so Baton's gallery does not draw there: the tools still answer in text.",
        "(OpenCode 2's desktop app draws MCP Apps behind its experimental mcp_apps flag; not tried with Baton.)",
      ].join('\n');
    case 'cline':
      return [
        "Cline watches the file and picks the change up: open Cline's MCP Servers panel (the server icon at the top of its chat) to see baton. Baton is not tied to a project, so it works in any folder.",
        'Cline asks before it runs an MCP tool unless you turned auto-approve on for it.',
        "Cline's chat does not draw MCP Apps views (its VS Code extension never reads ui:// resources, in 3.88.1 and 4.1.30), so Baton's gallery does not draw there: the tools still answer in text.",
      ].join('\n');
    case 'roo':
      return [
        ...(global ? [] : [`That is the project file Roo Code reads when ${input.project} is the folder it has open (its "Edit Project MCP" button opens it); it wins over the global file for a server of the same name.`]),
        "Roo Code watches the file and picks the change up: open its MCP view (the server icon at the top of its pane) to see baton. Baton is not tied to a project, so it works in any folder.",
        'Roo asks before it runs an MCP tool unless you list the tool under alwaysAllow.',
        "Roo Code's chat does not draw MCP Apps views (v3.54.0 never reads ui:// resources), so Baton's gallery does not draw there: the tools still answer in text.",
      ].join('\n');
    case 'kilo':
      return [
        `${global ? 'Start Kilo Code in any folder' : `Start Kilo Code (the extension or kilo) in ${input.project}`}; \`kilo mcp list\` lists baton.`,
        "Kilo Code does not draw MCP Apps views (v7.10.0 never reads ui:// resources into its chat), so Baton's gallery does not draw there: the tools still answer in text.",
      ].join('\n');
    case 'zed':
      return [
        ...(global
          ? ["That is Zed's user settings file: it applies to every project (Baton is not tied to one)."]
          : [`That is the project's .zed/settings.json. Zed starts no server from it until the worktree is trusted: open ${input.project} in Zed and trust it`, '(the shield icon in the title bar, or the workspace::ToggleWorktreeSecurity action).']),
        `Zed watches its settings and picks the change up: open the Agent panel's settings (agent: open settings, "MCP Servers") to see baton, then ask the agent to list the Baton tools.`,
        'If you use a custom agent profile, turn its tools on there (docs: a profile lists the tools of each MCP server).',
        "Zed does not draw MCP Apps views (its MCP client, v1.33.0, never reads ui:// resources), so Baton's gallery does not draw there:",
        'the tools still answer in text.',
      ].join('\n');
    case 'continue':
      return [
        global
          ? "That is the block file in Continue's global folder: it applies to every project (Baton is not tied to one)."
          : `That is the project's .continue/mcpServers/${SERVER_NAME}.yaml, read when ${input.project} is the workspace folder open in the window.`,
        'Continue should pick the file up by itself (its config watcher covers .yaml files under .continue); if it does not, reload the window.',
        'Switch the chat to Agent mode (MCP tools work only there) and ask it to list the Baton tools; Continue asks before it runs a tool unless you allow it.',
        "Continue's chat view renders MCP Apps views in a sandboxed frame (read in its source, v1.5.45 and v2.1.0; not run with Baton), so Baton's gallery should draw there.",
        `The cn command line reads ~/.continue/config.yaml and not these folders: add the same entry under mcpServers there to use Baton from cn (\`baton mcp-config --client continue\` prints it).`,
      ].join('\n');
    case 'goose':
      return [
        "That is Goose's user config: it applies to every project (Baton is not tied to one).",
        `Goose reads config.yaml when a session starts: start a new session (goose session, or a new chat in Goose Desktop); Goose Desktop's Extensions screen and goose info -v list ${SERVER_NAME}.`,
        "Then ask it to list the Baton tools. Goose Desktop renders MCP Apps views (since 1.19, read in its source; not run with Baton), so Baton's gallery should draw there;",
        'the Goose CLI is a terminal and does not: its tools answer in text.',
        'Goose rewrites config.yaml (without comments) whenever you change an extension in its own screens; the entry survives that.',
      ].join('\n');
    case 'qwen':
      return [
        "That is Qwen Code's user settings file: it applies to every project (Baton is not tied to one).",
        `Start qwen in a folder you trust (in an untrusted folder Qwen Code connects no MCP server, this one included); \`/mcp\` or \`qwen mcp list\` lists ${SERVER_NAME}. A Qwen Code already running reads the file again when it starts.`,
        "Qwen Code's terminal does not draw MCP Apps views, so Baton's gallery does not draw there: the tools still answer in text.",
        "(Its Web Shell, `qwen serve`, renders MCP Apps views, read in its source, v0.30.9; not tried with Baton.)",
      ].join('\n');
    case 'crush':
      return [
        "That is Crush's global JSON config: it applies to every project (Baton is not tied to one). A crushrc of yours beside it still wins on any key it sets.",
        `Crush reads it when it starts: start crush again (any folder: the server starts in the folder Crush runs in); its sidebar lists ${SERVER_NAME} under MCPs, and Toggle MCPs in its command palette turns it off and on.`,
        "Crush is a terminal and draws no MCP Apps views, so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'freehand':
      return [
        "That is Freehand's config file: it applies to every project (Baton is not tied to one); your other settings there are kept.",
        `Freehand reads it when it starts: start a new Freehand session (freehand, or its desktop app: a session already running keeps its tools); \`freehand mcp\` lists ${SERVER_NAME}. Its bash tool reaches an MCP server through \`freehand mcp tools ${SERVER_NAME}\` and \`freehand mcp call ${SERVER_NAME} <tool> '<json>'\`.`,
        "Freehand draws no MCP Apps views (its terminal, web and desktop interfaces, ACP), so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'forge':
      return [
        "That is Forge's user MCP file: it applies to every project (Baton is not tied to one). A project's own .mcp.json, if it names baton, wins over it there.",
        `Forge reads it when it starts: start forge again (any folder: the server starts in the folder Forge runs in); \`forge mcp list\` lists ${SERVER_NAME}, /mcp shows it in a session.`,
        "Forge draws no MCP Apps views, so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'open-interpreter':
      return [
        "That is Open Interpreter's user config (~/.openinterpreter/config.toml, $INTERPRETER_HOME/config.toml when set): it applies to every project (Baton is not tied to one). Open Interpreter ignores CODEX_HOME.",
        `Open Interpreter reads it when a session starts: start interpreter (any folder: the server starts in the folder it runs in); /mcp lists ${SERVER_NAME}.`,
        "Open Interpreter is a fork of Codex and keeps its app-server, which handles MCP Apps (ui://) resources: Baton's gallery may draw there as it should in Codex (not tried with Baton).",
      ].join('\n');
    case 'jcode':
      return [
        global
          ? "That is jcode's global mcp.json in its home folder ($JCODE_HOME/mcp.json when set, else ~/.jcode/mcp.json): it applies to every project (Baton is not tied to one). A project's .jcode/mcp.json with a baton entry replaces it there."
          : `That is the project's .jcode/mcp.json, read when jcode runs in ${input.project} (jcode also reads .mcp.json and .claude/mcp.json of the folder, after its own file).`,
        `jcode reads mcp.json when it starts: start jcode in ${global ? 'any folder' : 'this folder'}; jcode's mcp tool with action "reload" (or a new session) picks up a change, and \`jcode mcp list\` lists ${SERVER_NAME}.`,
        "jcode draws no MCP Apps views, so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'pi':
      return [
        global
          ? "That is pi's user-level mcp.json in its agent dir: it applies to every project (Baton is not tied to one). A .pi/mcp.json of a project with a baton entry replaces it there."
          : `That is the project's .pi/mcp.json: pi reads it only after you trust the project (start pi in ${input.project} and trust it when pi asks).`,
        `pi reads mcp.json when it starts: start pi in ${global ? 'any folder' : 'this folder'} and trust the project; \`pi mcp list\` lists ${SERVER_NAME}, /mcp shows it in a session, and /reload after an outside change.`,
        "pi does not render MCP Apps views (it omits ui:// resources), so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'janus':
      return [
        global
          ? "That is Janus's user-level mcp.json in its agent dir: it applies to every project (Baton is not tied to one). A .janus/mcp.json of a project with a baton entry replaces it there."
          : `That is the project's .janus/mcp.json: Janus reads it only after you trust the project (start janus in ${input.project} and trust it when Janus asks).`,
        `Janus reads mcp.json when it starts: start janus in ${global ? 'any folder' : 'this folder'} and trust the project; /mcp shows the servers, and /reload after an outside change.`,
        "Janus does not render MCP Apps views (the pi engine omits ui:// resources), so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'reasonix':
      return [
        global
          ? "That is Reasonix's user config.toml in its home ($REASONIX_HOME/config.toml, else ~/.reasonix/config.toml): the baton [[plugins]] entry applies to every project (Baton is not tied to one), and a server declared there starts by default."
          : `That is the project's .mcp.json at the repository root: Reasonix reads it (Claude Code does too), and a server a repository declares does not start until you approve it: run \`reasonix mcp enable ${SERVER_NAME}\` in ${input.project}.`,
        `Reasonix reads its MCP servers when a session starts: start reasonix in ${global ? 'any folder' : 'this folder'}; \`reasonix mcp list\` lists them and /mcp in a session shows or reconnects them.`,
        "Reasonix does not render MCP Apps views (its terminal and desktop answer in text), so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'qoder':
      return [
        global
          ? "That is Qoder CLI's user settings.json under its home folder ($QODER_CONFIG_DIR, else $QODER_CLI_HOME or ~/.qoder; ~/.qoder by default): its mcpServers apply to every project (Baton is not tied to one)."
          : `That is the project's .qoder/settings.local.json, the default scope of \`qoder mcp add\`: Qoder CLI loads it only in a folder you trust (start qoder in ${input.project} and trust it when it asks).`,
        `Qoder CLI reads its MCP servers when a session starts: start qoder in ${global ? 'any folder' : 'this folder'}; \`qoder mcp list\` lists them and /mcp in a session shows or reconnects them.`,
        "Qoder CLI does not draw MCP Apps views (its terminal answers in text), so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'qodercn':
      return [
        global
          ? "That is Qoder CLI CN's user settings.json under its home folder ($QODERCN_CONFIG_DIR, else $QODERCN_CLI_HOME or ~/.qoder-cn; ~/.qoder-cn by default): its mcpServers apply to every project (Baton is not tied to one)."
          : `That is the project's .qoder/settings.local.json, the default scope of \`qoderclicn mcp add\` (Qoder CLI CN keeps its project configuration in .qoder, as Qoder CLI does): Qoder CLI CN loads it only in a folder you trust (start qoderclicn in ${input.project} and trust it when it asks).`,
        `Qoder CLI CN reads its MCP servers when a session starts: start qoderclicn in ${global ? 'any folder' : 'this folder'}; \`qoderclicn mcp list\` lists them and /mcp in a session shows or reconnects them.`,
        "Qoder CLI CN does not draw MCP Apps views (its terminal answers in text), so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'droid':
      return [
        global
          ? "That is Factory Droid CLI's user mcp.json under its home folder ($FACTORY_HOME_OVERRIDE when set, else ~/.factory): its mcpServers apply to every project (Baton is not tied to one). A project's .factory/mcp.json of the same name is loaded instead there."
          : `That is the project's .factory/mcp.json, read when Factory Droid CLI runs in ${input.project} (a .factory/mcp.json in a folder above it is read too); a project server of the same name is loaded instead of the user's.`,
        "Factory Droid CLI reloads when an mcp.json changes: `droid mcp list` lists the servers, and /mcp in a session shows them.",
        "Factory Droid CLI does not draw MCP Apps views (its terminal answers in text), so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'devin':
      return [
        global
          ? "That is Devin CLI's user mcp_config.json under its config folder ($XDG_CONFIG_HOME/devin or ~/.config/devin; %APPDATA%\\devin on Windows): its mcpServers apply to every project (Baton is not tied to one). A project's .devin/mcp_config.local.json or .devin/mcp_config.json of the same name is loaded instead there."
          : `That is the project's .devin/mcp_config.local.json (gitignored; the default scope of \`devin mcp add\`), read when Devin CLI runs in ${input.project}; a shared .devin/mcp_config.json of the same name is loaded instead of it.`,
        "Devin CLI reads its MCP servers when a session starts: start devin in " + (global ? 'any folder' : 'this folder') + '; `devin mcp list` lists the servers and /mcp in a session shows them.',
        "Devin CLI does not draw MCP Apps views (its terminal answers in text), so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'kimi':
      return [
        "That is Kimi CLI's MCP file: it applies to every project (Baton is not tied to one).",
        `Kimi CLI reads it when a session starts: start kimi (any folder: the server starts in Kimi CLI's work folder); \`kimi mcp list\` lists ${SERVER_NAME}, \`kimi mcp test ${SERVER_NAME}\` tries it, /mcp shows it in a session.`,
        "Kimi CLI draws no MCP Apps views (its terminal, kimi web, editors over ACP), so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'codebuff':
      return [
        "That is Codebuff's user MCP file (~/.agents/mcp.json): it applies to every project (Baton is not tied to one).",
        `Codebuff reads it when it starts (a project's .agents/mcp.json is read too once that folder is trusted): start a new Codebuff chat (freebuff) in any folder; ask it to list the Baton tools, or /mcp if it lists them.`,
        "Codebuff draws no MCP Apps views, so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'codewhale':
      return [
        "That is Codewhale's MCP file: it applies to every project (Baton is not tied to one). A project .codewhale/mcp.json loads only after workspace trust and /mcp approve <digest>, so Baton writes the user file.",
        `Codewhale reads it when it starts: start codewhale (any folder: the server starts in the folder Codewhale runs in); /mcp lists the servers, /mcp reload picks up a change in a running session.`,
        "Codewhale Desktop and codewhale web draw MCP Apps views (ui://), so Baton's gallery should draw there; the terminal answers in text, with the gallery's link.",
      ].join('\n');
    case 'openhands':
      return [
        "That is the OpenHands CLI's MCP file: it applies to every project (Baton is not tied to one).",
        `OpenHands reads it when a session starts: start openhands (any folder: the server starts in OpenHands's work folder); \`openhands mcp list\` lists ${SERVER_NAME}, /mcp shows it in a session. Agent Canvas (the GUI) keeps its MCP servers in ~/.openhands/settings.json instead: add the same entry there.`,
        "OpenHands draws no MCP Apps views, so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'vibe':
      return [
        "That is Mistral Vibe's user config: it applies to every project (Baton is not tied to one).",
        `Vibe reads its \`[[mcp_servers]]\` entries when a session starts: start vibe (or /mcp in a running session) in any folder; \`vibe mcp list\` lists the servers.`,
        "Vibe's CLI draws no MCP Apps views (only its app server serves them), so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'amazon-q':
      return [
        "That is Amazon Q Developer CLI's global MCP file: it applies to every project (Baton is not tied to one). A .amazonq/mcp.json in a project is read too and wins on the same server name.",
        `Amazon Q reads it when a session starts: start q chat at the top of the folder you work in (the server starts in that folder); \`q mcp list\` lists configured servers, and /mcp shows them in a session.`,
        "Amazon Q draws no MCP Apps views (it is a terminal), so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'deepcode':
      return [
        "That is Deep Code CLI's user settings file: it applies to every project (Baton is not tied to one).",
        `Deep Code CLI reads it when it starts: start deepcode in any folder (the server starts in the folder deepcode runs in); /mcp lists ${SERVER_NAME} and its tools.`,
        "Deep Code CLI draws no MCP Apps views, so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'mimocode':
      return [
        global
          ? "That is MiMo Code's global config file (MIMOCODE_HOME/config when MIMOCODE_HOME is set, else ~/.config/mimocode): it applies to every project (Baton is not tied to one)."
          : `That is MiMo Code's project config file, read when ${input.project} is the folder MiMo Code starts in (and merged with any mimocode.jsonc / mimocode.json up the tree and in .mimocode/).`,
        `MiMo Code reads it when it starts: start mimo (or restart it) in this folder; \`mimo mcp\` checks that ${SERVER_NAME} connects, and /mcp shows it in a session.`,
        "MiMo Code's terminal draws no MCP Apps views, so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'omp':
      return [
        "That is oh-my-pi's user MCP file (its active agent folder): it applies to every project (Baton is not tied to one).",
        `oh-my-pi reads it when a session starts: start omp (any folder: the server starts in oh-my-pi's working folder); /mcp lists ${SERVER_NAME}.`,
        "oh-my-pi draws no MCP Apps views, so Baton's gallery does not draw there: the tools answer in text, with the gallery's link.",
      ].join('\n');
    case 'copilot':
      return [
        'Start copilot (any folder: the server starts in the folder you run it in); `/mcp` lists the servers, `/mcp reload` picks up a change in a running session.',
        "Copilot CLI is a terminal, so Baton's gallery does not draw there: the tools still answer in text.",
      ].join('\n');
    case 'dsh':
      return [
        "That is DeepSeek Harness's home patch layer ($DSH_HOME/cordis.patch.yml): it is applied over every dsh profile on this machine (web, desktop, headless, acp, sdk), so Baton is there in each.",
        "Restart dsh (or reload its configuration where the profile watches the patch file: dsh-hmr); the tools are then mcp__baton__baton_publish, mcp__baton__baton_fetch and the rest.",
        "Core dsh draws no MCP Apps views, so Baton's gallery does not draw there: the tools answer in text, with the gallery's link. The community dsh-mcp-apps plugin renders MCP Apps views (allowAppToolCalls 'allow' or 'approve' lets the gallery call back).",
      ].join('\n');
    default:
      return `Start ${CLIENT_NAMES[client]} (restart it if it is running); the Baton tools are then available.`;
  }
}

/** `mcp-config --write` / `--remove`. Returns the exit code. */
export async function runConnect(run: ConnectRun): Promise<number> {
  const { client, action, out } = run;
  const label = CLIENT_NAMES[client];
  const say = (line = '') => out(`${line}\n`);
  const self = run.self ?? 'baton';
  const print = `\`${self} mcp-config --client ${client}\` prints the entry`;

  if (run.global && !GLOBAL_CLIENTS.includes(client)) {
    say(`--global is for claude-code (the user scope, ~/.claude.json), cursor (~/.cursor/mcp.json), opencode (~/.config/opencode/opencode.json), roo (mcp_settings.json in the editor's Roo storage), kilo (~/.config/kilo/kilo.json), zed (Zed's own settings.json), continue (~/.continue/mcpServers/), pi (~/.pi/agent/mcp.json), jcode (~/.jcode/mcp.json, $JCODE_HOME/mcp.json), janus (~/.janus/agent/mcp.json, $JANUS_HOME/agent/mcp.json), reasonix (~/.reasonix/config.toml, $REASONIX_HOME/config.toml), qoder (~/.qoder/settings.json, $QODER_CONFIG_DIR/settings.json), qodercn (~/.qoder-cn/settings.json, $QODERCN_CONFIG_DIR/settings.json), droid (~/.factory/mcp.json, $FACTORY_HOME_OVERRIDE/mcp.json), devin (~/.config/devin/mcp_config.json, %APPDATA%\\devin\\mcp_config.json on Windows) and mimocode (~/.config/mimocode/mimocode.jsonc); ${label} has one config file${client === 'goose' || client === 'qwen' || client === 'crush' || client === 'kimi' || client === 'codebuff' || client === 'codewhale' || client === 'freehand' || client === 'forge' || client === 'openhands' || client === 'vibe' || client === 'open-interpreter' || client === 'amazon-q'  || client === 'deepcode' || client === 'omp' || client === 'janus' || client === 'dsh' ? ' for every project' : ''}. Nothing changed.`);
    return 1;
  }
  if (client === 'roo' && run.editor === 'shared') {
    say("--editor shared is Cline's own file. Roo Code keeps its settings in the editor's storage: use --editor code, insiders, vscodium, cursor or windsurf. Nothing changed.");
    return 1;
  }
  if (client === 'claude-desktop' && !CLAUDE_DESKTOP_PLATFORMS.includes(run.input.platform)) {
    say(`Claude Desktop runs on macOS, Windows and Linux (beta), not on ${run.input.platform}. Nothing changed.`);
    return 1;
  }
  if (client === 'codex' && run.env.CODEX_HOME && !fs.existsSync(run.env.CODEX_HOME)) {
    say(`CODEX_HOME is ${run.env.CODEX_HOME}, which does not exist (Codex refuses it too). Nothing changed.`);
    return 1;
  }
  if (client === 'open-interpreter' && run.env.INTERPRETER_HOME && !fs.existsSync(run.env.INTERPRETER_HOME)) {
    say(`INTERPRETER_HOME is ${run.env.INTERPRETER_HOME}, which does not exist (Open Interpreter refuses it too). Nothing changed.`);
    return 1;
  }
  if (client === 'dsh') {
    const dshHome = dshHomeDir(run.input.platform === 'win32' ? path.win32 : path.posix, run.home, run.input.project, run.env);
    if (!fs.existsSync(dshHome) || !fs.statSync(dshHome).isDirectory()) {
      say(`DeepSeek Harness home (${dshHome}${run.env.DSH_HOME?.trim() ? ' (DSH_HOME)' : ''}) does not exist. Run dsh once (dsh web, or dsh headless) so it creates its home, then run this again. Nothing changed.`);
      return 1;
    }
  }
  const platformPath = run.input.platform === 'win32' ? path.win32 : path.posix;
  if (client === 'continue' && run.global) {
    const problem = continueEnvProblem(platformPath, run.env);
    if (problem) {
      say(`${problem} Nothing changed.`);
      return 1;
    }
  }
  if (client === 'cline') {
    const problem = clineEnvProblem(platformPath, run.env);
    if (problem) {
      say(`${problem} Nothing changed.`);
      return 1;
    }
  }
  // --remove looks for the file that has the entry; --write for the one Cline (or Roo Code's user file, or Kilo's project or user file) is read from.
  const hasEntry = (file: string) => {
    try {
      return fs.statSync(file).isFile() && fs.readFileSync(file, 'utf8').includes(`"${SERVER_NAME}"`);
    } catch {
      return false;
    }
  };
  const t = target(client, run.input, {
    home: run.home,
    env: run.env,
    global: run.global,
    ...(run.vscodeFile ? { vscodeFile: run.vscodeFile } : {}),
    ...(run.editor ? { editor: run.editor } : {}),
    ...((client === 'cline' || client === 'roo' || client === 'kilo') && action === 'remove' ? { exists: hasEntry } : client === 'codewhale' ? { exists: (file: string) => fs.existsSync(file) } : {}),
  });
  const rootFile = client === 'vscode' && run.vscodeFile === 'root';
  // Cline expands ${env:NAME} in a server's command and arguments.
  if (action === 'write' && client === 'cline' && [(t.entry as StdioEntry).command, ...(t.entry as StdioEntry).args].some((word) => word.includes('${env:'))) {
    say("Cline reads ${env:NAME} in a server's command and arguments as an environment variable, and a path here has one, so the entry would start the wrong thing. Nothing changed.");
    say(`Move or copy Baton to a folder without that in its path, or add the entry by hand (${print}).`);
    return 1;
  }
  // Roo Code expands ${env:NAME} and ${workspaceFolder} over the whole entry; Kilo substitutes {env:NAME} and {file:path} in the config text;
  // Continue reads ${{ ... }} in a block file as a template.
  const expands = client === 'roo' ? ['${env:', '${workspaceFolder}'] : client === 'kilo' ? ['{env:', '{file:'] : client === 'continue' ? ['${{'] : [];
  if (action === 'write' && expands.some((pattern) => JSON.stringify(t.entry).includes(pattern))) {
    const reads =
      client === 'roo'
        ? 'Roo Code reads ${env:NAME} and ${workspaceFolder} in a server\'s entry'
        : client === 'continue'
          ? 'Continue reads ${{ ... }} in a block file as a template (a secret or an input)'
          : 'Kilo Code reads {env:NAME} and {file:path} in its config';
    say(`${reads} as a variable, and a path here has one, so the entry would start the wrong thing. Nothing changed.`);
    say(`Move or copy Baton to a folder without that in its path, or add the entry by hand (${print}).`);
    return 1;
  }
  // Copilot CLI and VS Code read $NAME / ${NAME} in a server's command and arguments as a variable.
  if (action === 'write' && (client === 'copilot' || rootFile)) {
    const entry = t.entry as StdioEntry;
    if ([entry.command, ...entry.args].some((word) => word.includes('$'))) {
      say(`${rootFile ? "The project's .mcp.json" : label} reads $ in a server's command and arguments as an environment variable, and a path here has one, so the entry would start the wrong thing. Nothing changed.`);
      say(`Move or copy Baton to a folder without a $ in its path, or add the entry by hand (${print}).`);
      return 1;
    }
  }
  let edit: Edit;
  let original: string | null;
  try {
    if (fs.existsSync(t.file) && !fs.statSync(t.file).isFile()) throw new ConfigError('not a file.');
    original = readConfig(t.file);
    // Codewhale reads one map key: `servers` (its own spelling) or the legacy `mcpServers`; a file holding both fails to parse.
    if (client === 'codewhale' && original !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(original);
      } catch {
        throw new ConfigError('is not valid JSON.');
      }
      const record = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
      if (!record) throw new ConfigError('must hold a JSON object.');
      if ('servers' in record && 'mcpServers' in record) {
        throw new ConfigError('has both "servers" and "mcpServers"; Codewhale reads a file with exactly one of them. Remove one by hand and run this again.');
      }
      if ('mcpServers' in record) t.key = 'mcpServers';
    }
    // jcode reads one map key: `mcpServers` (the Claude Code spelling it accepts) or its own `servers` (what jcode's
    // own save_to_file writes); serde reads both into the same field, so a file holding both fails to parse and jcode
    // would ignore the whole file. Edit under whichever key the file has.
    if (client === 'jcode' && original !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(original);
      } catch {
        throw new ConfigError('is not valid JSON.');
      }
      const record = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
      if (!record) throw new ConfigError('must hold a JSON object.');
      if ('servers' in record && 'mcpServers' in record) {
        throw new ConfigError('has both "servers" and "mcpServers"; jcode reads a file with exactly one of them. Remove one by hand and run this again.');
      }
      if ('servers' in record) t.key = 'servers';
    }
    if (t.format === 'toml') edit = action === 'write' ? planToml(original, t.entry as StdioEntry) : removeToml(original);
    else if (t.format === 'reasonix-toml') {
      try {
        edit = action === 'write' ? planReasonixConfig(original, t.entry as StdioEntry, SERVER_NAME) : removeReasonixConfig(original, SERVER_NAME);
      } catch (error) {
        if (error instanceof ConfigError) throw error;
        throw error;
      }
    } else if (t.format === 'vibe-toml') {
      try {
        edit = action === 'write' ? planVibeConfig(original, t.entry as StdioEntry, SERVER_NAME) : removeVibeConfig(original, SERVER_NAME);
      } catch (error) {
        if (error instanceof VibeTomlError) throw new ConfigError(error.message);
        throw error;
      }
    } else if (t.format === 'goose-yaml') {
      // Goose's first run (provider, default extensions) looks for config.yaml: a file made here with only this entry could stand in for it.
      if (action === 'write' && original === null) throw new ConfigError('does not exist. Goose has not been set up on this machine: run goose configure (or start Goose Desktop) once, then run this again. This does not create the file.');
      try {
        edit = action === 'write' ? planGooseConfig(original, t.entry as StdioEntry, SERVER_NAME) : removeGooseConfig(original, SERVER_NAME);
      } catch (error) {
        if (error instanceof YamlError) throw new ConfigError(error.message);
        throw error;
      }
    } else if (t.format === 'dsh-yaml') {
      try {
        edit = action === 'write' ? planDshPatch(original, t.entry as StdioEntry, SERVER_NAME) : removeDshPatch(original, SERVER_NAME);
      } catch (error) {
        if (error instanceof DshYamlError) throw new ConfigError(error.message);
        throw error;
      }
    } else if (t.format === 'yaml') edit = action === 'write' ? planContinueYaml(original, t.entry as StdioEntry) : removeContinueYaml(original);
    else {
      const options = { comments: t.comments, key: t.key, trailingCommas: t.trailingCommas, ...(t.keep ? { keep: t.keep } : {}) };
      edit = action === 'write' ? planJson(original, t.entry, options) : removeJson(original, options);
    }
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    say(`${label}'s config ${t.file}: ${error.message}`);
    say(`Nothing changed. Fix the file (or move it aside) and run this again, or add the entry by hand (${print}).`);
    return 1;
  }

  // OpenCode 2 keeps its own form, mcp.servers.baton, over this one: not ours to edit, but said.
  const shadow = client === 'opencode' && original !== null && openCodeServersEntry(original);
  const shadowNote = () => {
    if (shadow) say(`${t.file} also has "mcp" > "servers" > "baton" (OpenCode 2's own form), which OpenCode 2 uses instead of this entry: delete that one by hand if it is old.`);
  };
  if (edit.status === 'same') {
    say(`${label} already has this baton entry in ${t.file}: nothing to change.`);
    shadowNote();
    return 0;
  }
  if (edit.status === 'absent') {
    say(`${label}'s config ${original === null ? `(${t.file}) does not exist` : client === 'continue' ? `${t.file} is not the file Baton writes` : `${t.file} has no baton entry`}: nothing to remove.`);
    return 0;
  }

  // Claude Code's own command for its user scope (~/.claude.json, which it rewrites while it runs).
  const cli = client === 'claude-code' && run.global ? run.claude.find(run.env, run.input.platform) : null;
  const commands: string[][] = [];
  if (cli) {
    if (edit.status === 'update' || edit.status === 'remove') commands.push(['mcp', 'remove', '--scope', 'user', SERVER_NAME]);
    if (action === 'write') commands.push(['mcp', 'add-json', '--scope', 'user', SERVER_NAME, JSON.stringify(t.entry)]);
  }

  const verb = { add: 'Add', update: 'Update', remove: 'Remove' }[edit.status as 'add' | 'update' | 'remove'];
  const rooAuto = client === 'roo' && run.global && !run.editor;
  say(`${verb} the baton entry, ${label}'s config: ${t.file}`);
  if (action === 'write' && rooAuto && original === null) say("No Roo Code settings file was found in the storage of VS Code, VS Code Insiders, VSCodium, Cursor or Windsurf, so this is VS Code's (--editor says which editor).");
  if (cli) say(`Claude Code's own command makes the change (${commands.map((c) => `claude ${c.slice(0, 5).join(' ')}`).join(', then ')}); it may also add its own bookkeeping to the file.`);
  say();
  out(unifiedDiff(original, edit.text, t.file));
  say();

  if (!run.yes) {
    if (!run.confirm) {
      say('Nothing written: this is not a terminal, so there is no one to ask. Run it again with --yes to write the change above.');
      return 1;
    }
    if (!(await run.confirm(`Write this change to ${t.file}? [y/N] `))) {
      say('Nothing changed.');
      return 0;
    }
  }

  const copy = original === null ? null : backup(t.file, (run.now ?? (() => new Date()))());
  if (copy) say(`Backed up the original to ${copy}`);

  if (cli) {
    for (const args of commands) {
      const result = run.claude.run(cli, args, run.env);
      if (result.status !== 0) {
        say(`claude ${args.slice(0, 5).join(' ')} failed (exit ${result.status ?? 'signal'}): ${(result.stderr || result.stdout).trim()}`);
        if (copy) say(`The original is in ${copy}.`);
        return 1;
      }
    }
    // Claude Code wrote the file: check it holds what was shown.
    try {
      const now = readConfig(t.file);
      const after = action === 'write' ? planJson(now, t.entry) : removeJson(now);
      if (after.status !== (action === 'write' ? 'same' : 'absent')) throw new ConfigError('the entry is not as expected');
    } catch {
      say(`Claude Code's command finished, but ${t.file} does not hold the change shown above.${copy ? ` The original is in ${copy}.` : ''}`);
      return 1;
    }
  } else if (action === 'remove' && (client === 'continue' || (client === 'dsh' && edit.text === ''))) {
    // Continue's block file is Baton's own, and a dsh patch file Baton made is too: removing the entry removes the file (the backup has it).
    fs.rmSync(t.file);
  } else {
    // Copilot CLI keeps its file private (mode 0600); a file made here is too.
    writeAtomic(t.file, edit.text, client === 'copilot' ? 0o600 : undefined);
  }

  if (action === 'remove') {
    say(`Removed Baton from ${label} (${t.file}${client === 'continue' ? ', Baton\'s own block file: deleted' : client === 'dsh' && original !== null && edit.text === '' ? ', the patch file Baton made: deleted' : ''}).`);
    if (client === 'roo' && run.global) {
      const files = rooFiles(platformPath, run.input.platform, run.home, run.env);
      for (const [editor, file] of Object.entries(files).filter(([, file]) => file !== t.file && hasEntry(file))) say(`${file} has a baton entry too: run this again with --editor ${editor} to take it out.`);
    }
    if (client === 'cline') {
      const files = clineFiles(platformPath, run.input.platform, run.home, run.env);
      const others = [['shared', files.shared] as const, ...Object.entries(files.editors)].filter(([, file]) => file !== t.file && hasEntry(file));
      for (const [editor, file] of others) say(`${file} has a baton entry too: run this again with --editor ${editor} to take it out.`);
    }
    return 0;
  }
  say(`Done: ${label} starts Baton's MCP server from ${t.file}, as agent "${run.input.agent}".`);
  say(`The entry holds no token: the server reads the space from ${run.configFile ?? '~/.baton/config.json'}.`);
  shadowNote();
  if (client === 'claude-code' && run.global) {
    const local = localClaudeEntries(cli ? readConfig(t.file) : edit.text, SERVER_NAME);
    if (local.length > 0) {
      say(`Claude Code also has a baton entry for ${local.length === 1 ? 'this folder' : 'these folders'} (local scope), which wins there:`);
      for (const folder of local) say(`  ${folder}  (remove it there with: claude mcp remove --scope local baton)`);
    }
    if (!cli) say('The claude command was not found, so the file was edited directly.');
  }
  // npx's install cache: npm may clean it, and then the entry points at nothing.
  if (run.input.mcp.split(/[\\/]+/).some((segment) => segment.toLowerCase() === '_npx')) {
    say(`Note: the server path is in npx's install cache, which npm may clean; from a clone or an installed package the path stays. Run this again if ${label} cannot start Baton.`);
  }
  say(nextStep(client, run.input, run.global, rootFile));
  if (client === 'roo' && run.global) {
    const files = rooFiles(platformPath, run.input.platform, run.home, run.env);
    const editor = (Object.entries(files).find(([, file]) => file === t.file)?.[0] ?? 'code') as RooEditor;
    say(`That is Roo Code's global settings file in ${ROO_EDITOR_NAMES[editor]}'s storage (Roo's "Edit Global MCP" button opens it); it applies to every project. A .roo/mcp.json with a baton entry in a project wins there.`);
    for (const [other, file] of Object.entries(files).filter(([, file]) => file !== t.file && isFile(file))) say(`${file} exists too: run this again with --editor ${other} to write it as well.`);
    say("If you set roo-cline.customStoragePath in VS Code, Roo keeps this file under that folder's settings/ instead: this did not read that setting.");
  }
  if (client === 'cline') {
    const files = clineFiles(platformPath, run.input.platform, run.home, run.env);
    const editor = Object.entries(files.editors).find(([, file]) => file === t.file)?.[0] as Exclude<ClineEditor, 'shared'> | undefined;
    if (!editor) {
      say("That is the settings file Cline 4.x reads (the VS Code extension, its CLI and JetBrains share it). Cline 3.x reads the extension's own file instead:");
      say(`run this again with --editor code (or insiders, vscodium, cursor, windsurf) to write ${files.editors.code}.`);
    } else {
      say(`That is Cline 3.x's file in ${CLINE_EDITOR_NAMES[editor]}'s storage. Cline 4.x reads ${files.shared} instead (it copies the 3.x file's servers once, at the upgrade, and never again):`);
      say('if you are on 4.x, run this again with --editor shared.');
    }
  }
  return 0;
}
