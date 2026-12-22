# 2026-12-23 round 26: independent QA of the Qoder CLI support (branch `r26/baton-qa-qoder`)

Checked the Qoder CLI work on main `42350b8` (commits `8fc8dee..e75fdee` plus `42350b8`) against the published
`@qoder-ai/qodercli` 1.2.3 bundle (`~/.cache/vibe-r13/qoder-src-baton/package/bundle/qodercli.js`, read-only) and its
`package.json` (bins `qodercli` and `qoder`). Source read, Qoder CLI not installed or run; no real `~/.qoder` read.

## What matched the bundle

- **Home** (`si()`, `Sl()`, `Hbr = Sle({rawValue: QODER_CONFIG_DIR_NAME, ...})`, `Fo("CONFIG_DIR")`, `Fo("CLI_HOME")`):
  `$QODER_CONFIG_DIR` wins and is `resolve()`d against the working folder; else `($QODER_CLI_HOME || os.homedir())`
  joined with `$QODER_CONFIG_DIR_NAME` (default `.qoder`). `BATON_QODER_DIR` is Baton's own and wins. `qoderHome` and
  `qoderHomeDir` agree, including a relative `QODER_CONFIG_DIR` (resolved against the project / cwd).
- **Slug** (`Dg`): every character outside `A-Za-z0-9` as `-`; over 200 characters the first 200, `-`, base-36 of
  `Math.abs(djb2)` (`h = 33*h ^ charCode`); case kept. Identical code in `qoderFolderName`.
- **Session files** (`ZPe`, `lI`, `BE`, `OEn`, `s7A`): `<home>/projects/<Dg(projectRoot)>/<id>.jsonl`, state at
  `<id>/state.json`, sub-agents at `<id>/subagents/agent-<n>.jsonl` (never listed). `qoderSessionAt` accepts only files
  directly under `<home>/projects/<folder>/`; `findQoderSessions` lists `*.jsonl` files only, newest first, with the
  realpath and `/private` aliases and the case-insensitive folder fallback (Qoder CLI's `xAo`/`iEe` read `lI(cwd)` the
  same way). `targetDir` is `path.resolve()`d in the bundle (`ST.resolve(A.targetDir)`), so the slug is on the resolved
  path, as Baton's `folderAliases` covers.
- **Transcript**: the writer (`Fvi`/`NIl`, `HO`, `xJc`) stamps `cwd`, `sessionId`, `isSidechain`, `parentUuid` on
  `user`/`assistant`/`system` entries; user tool results carry `is_error` on the `tool_result` block and the tool's own
  object in `toolUseResult` (`HO`). Write returns `{ type: "create" | "update", filePath, ... }`; Edit returns
  `{ filePath, oldString, newString, structuredPatch, ... }`; Bash (`ShellTool`, `b_A`) returns
  `{ kind: "completed", stdout, stderr, exitCode, interrupted, isImage, noOutputExpected, isError? }` and the framework
  copies `isError` to the block's `is_error`; TodoWrite (`rd="TodoWrite"`, `todos[].content/activeForm/status`),
  AskUserQuestion (`questions[].question`), TaskCreate (`toolUseResult.task.id`) match `ClaudeSession`. System reminders
  use `<system-reminder>` and `[Request interrupted by user...]`, both filtered by `promptText`. `toolUseResult.exitCode`
  for a failed Bash call is read by `ClaudeSession`.
- **Memory / brief**: `RuleHandler` loads `<user>/rules/**/*.md`, `<workDir>/<fn>/rules/**/*.md` (recursive, `.md`) and
  walk-up `<dir>/<fn>/rules/**/*.md` up to the folder holding `.git`; `lNn` loads `AGENTS.override.md`, `AGENTS.md`
  (and `AGENTS.local.md` via `StaticInfraHandler`) upward to the project root; `isTrustedFolder()` gates the project
  memory and the project/local MCP servers. `.qoder/rules/baton-handoff.md` is read at the top of the repository in a
  trusted workspace; the fallback `.baton/handoff.md` and the `briefNextStep('qoder')` text (start `qoder`, trust the
  folder) fit. `QODER_CLI=1` is set by `C4t().beforeSanitization` (`BRAND_CLI_IDENTIFICATION_ENV_VAR` for the global
  build), and `qoder mcp list` / `/mcp` exist.
- **mcp-config**: settings key `mcpServers` (plain JSON; the only `jsonc` in the bundle is a highlighter). Local scope
  `<project>/.qoder/settings.local.json`, user scope `~/.qoder/settings.json` (`getWorkspaceLocalSettingsPath`,
  `getGlobalSettingsPath`); the project/local files are skipped in an untrusted folder, which the `--write` output says.
  Transport is `config.command ? "stdio" : ...`, so extra keys do not change how the entry runs.

## Fixed

- **`QODER_KEEP` dropped documented entry keys on update** (`code/src/connect.ts`). The 1.2.3 `MCPServerConfig` schema
  (`command, args, env, cwd, url, headers, tcp, type, timeout, trust, description, includeTools, excludeTools,
  toolOverrides, extension, oauth, disabled, headersHelper, alwaysAllow, deferred`, plus `qoder_url` / `protocolVersion`)
  has seven keys the keep list lacked: `url`, `headers`, `tcp`, `toolOverrides`, `extension`, `headersHelper`,
  `deferred`. An existing `baton` entry with any of them looked "different" on
  every `--write`, so Baton rewrote it and silently dropped them. The list now holds every schema field besides
  `command` and `args`; a no-op write is a no-op again and an update keeps them. Test: "an existing baton entry keeps
  every user key of the 1.2.3 MCPServerConfig schema (no-op write, update, remove)".

## Regression tests added (riskiest edges; all passed on main, kept as guards)

- Existing entry with every schema key: no-op write leaves the bytes identical; a changed server path updates
  `command`/`args` and keeps all user keys, other top-level settings (`theme`, `mcp`) and other servers; `--remove`
  leaves the rest.
- Malformed settings (`{"mcpServers": {`, a JSON array, `mcpServers` as array/string/null, `baton` named twice):
  `--write` and `--remove` exit 1, name the problem, write nothing, make no backup, leave the file byte-identical; an
  empty or whitespace-only file is an empty settings file and gets the entry.
- Empty and junk-only session files (`''`, `not json` + a summary + a bare `system` line): listed, read as an empty
  `qoder` record with the id from the file name and `cwd` from the folder, and a brief is built.
- Missing home / missing projects folder: no Qoder sessions, no error, other readers unaffected; the `--global` path
  is still `~/.qoder/settings.json`.
- Relative `QODER_CONFIG_DIR`: resolved against the working folder (`qoderHome`, `findQoderSessions`, `qoderSessionAt`,
  `--global` settings path) as `si()` resolves it.
- Worktree: a session in a worktree's own folder is found when Baton runs in the worktree; a session Qoder filed under
  the main folder (its own worktree: `getSessionArtifactProjectRoot() = worktreeSettings.originalCwd ?? targetDir`) is
  found from the main repo and read with the transcript's own `cwd`; either is reachable by its path from the other
  folder.

## Not changed (known limits, matching Baton's policy for Claude Code)

- Baton looks only under the folder it runs in (plus realpath aliases). Qoder CLI's own session picker also lists
  sessions filed under same-repo worktree folders (`b0A`/`pml` prefix match on `projects/<slug>-*`). Baton does not
  scan across worktrees or sub-folder slugs for any agent; pass the file path (`--from-session <path>`) instead.
- `$QODER_CONFIG_DIR_NAME` also renames Qoder CLI's *project* folder (`<project>/<name>/rules`, `<name>/settings.local.json`:
  `projectConfigDirName`, `H1()`, `getConfigDir()`). Baton's brief and project `mcp-config` keep `.qoder/` as specified;
  only the user home honours the variable.
- `Sle()` rejects an invalid `QODER_CONFIG_DIR_NAME` (throws at startup); Baton uses it as given. The CN build
  (`@qodercn-ai/qoderclicn`: `QODERCN_` env prefix, `QODERCN_CLI`, `~/.qoder-cn`) is a separate package and not read.

## Gates (cache copy `~/.cache/vibe-r13/r26-baton-qa-qoder`, Node 24.22.0)

The first build and test ran directly at nice -n 19 (load 102, the heavy queue blocked); the final gate run went
through `sh ~/.cache/vibe-r13/heavy.sh baton ...`.

- `npm run build`: pass (exit 0).
- `npm run typecheck`: pass (check-scripts: 42 scripts parse).
- `npm test`: pass (exit 0) — backend 110, frontend 83, code 586 (was 582 on main `42350b8`; +4 Qoder tests).
- `npm run check:pack`: pass (packaging checks passed; check-version: ok 0.1.0).
- `npm run try`: pass (exit 0, 46.8 s) — includes the qoder legs (a) and (b).
