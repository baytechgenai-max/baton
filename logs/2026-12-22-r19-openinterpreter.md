# 2026-12-22 round 19: Open Interpreter, both ways (branch `r19/baton-oi`)

After the Kimi CLI and Codewhale rounds (rebased onto main `37563d7`; Codewhale's entries stay beside Open Interpreter's):
`baton handoff --from-session` read the agents' sessions before this round; it now reads Open Interpreter's too
(openinterpreter/openinterpreter, a distribution fork of Codex), `baton resume --agent open-interpreter` prints the brief
for it, and `baton mcp-config --client open-interpreter --write` adds Baton to Open Interpreter's MCP config. Open
Interpreter and every other agent were not installed, run or signed in to; no real `~/.openinterpreter` was read (every
test and manual run set HOME, `INTERPRETER_HOME` or `BATON_OI_DIR` to scratch folders). Source: a clone of
openinterpreter/openinterpreter at tag `rust-v0.0.71` (commit `cc09c2e`, 2026-12-07) under `~/.cache`. The session facts
follow Vibe Atlas's in-progress Open Interpreter reader (worktree `r19-atlas-oi`, uncommitted at the time; its
`codex-session.ts` diff) and were checked again here in the source.

## Reading and writing (`code/src/session.ts`)

- Open Interpreter is a distribution fork of OpenAI Codex (`codex-rs` in-tree) and keeps Codex's rollout format:
  `sessions/YYYY/MM/DD/rollout-*.jsonl` (`codex-rs/rollout/src/recorder.rs`, `rollout_file_name.rs`), the first line
  `session_meta` with `cwd`, `id` and `parent_thread_id`; the same tools (`update_plan`, `exec_command` / `shell`,
  `apply_patch`, `write_stdin`; `codex-rs/core/src/tools/handlers/`) and the same events. So `CodexSession` reads it with
  no new parser, told the agent's name (`new CodexSession('open-interpreter')`), and `parseSession` / `readSession` /
  `findSessions` / `pickSession` dispatch on the agent label.
- Where (`codex-rs/utils/home-dir/src/lib.rs`): `$INTERPRETER_HOME` as given (canonicalized, must exist and be a
  directory), else `~/.openinterpreter`; `CODEX_HOME` is deliberately ignored so the two products stay isolated.
  `BATON_OI_DIR` (Baton's own setting, for tests and unusual installs) replaces both.
- A rollout path given to `--from-session` is labelled by the home it sits in (`~/.openinterpreter/sessions` or
  `$INTERPRETER_HOME/sessions` / `BATON_OI_DIR/sessions`): Open Interpreter; otherwise Codex, as before.
- No separate reader module: the Codex reader's tests and the hand-off story cover it.

## Brief, resume, mcp-config

- `BriefFormat` and `BRIEF_FORMATS` gain `open-interpreter`; `formatFor` reads `open-interpreter`, `openinterpreter`,
  `open_interpreter`, `open interpreter` and `interpreter` (and `knownAgent` accepts them). The brief is the Codex one: an
  AGENTS.md block whose plan is for `update_plan`, headed `# Handoff from ..., for Open Interpreter`. Open Interpreter
  reads `AGENTS.md` (and `AGENTS.override.md` before it) from the repository root down to the working folder, and
  `~/.openinterpreter/AGENTS.md` globally (`docs/agents_md.md`, `codex-rs/core/src/agents_md.rs`), so nothing is written
  to a file: like Codex the block is printed, and `briefNextStep` says to start Open Interpreter (`interpreter`) with it.
- Default receiver from an Open Interpreter session: Claude Code (the other of Claude Code and Codex, as from Codex).
  Open Interpreter sets `CODEX_THREAD_ID` in its shells as Codex does (`codex-rs/protocol/src/shell_environment.rs`), so
  `callingAgent` reads it as codex; `baton resume --agent open-interpreter` names it.
- `baton mcp-config --client open-interpreter [--write|--remove]`: `~/.openinterpreter/config.toml`
  (`$INTERPRETER_HOME/config.toml` when set; CODEX_HOME ignored), the same `[mcp_servers.baton]` table (TOML) as Codex
  (`docs/config.md`; project config is `.openinterpreter/config.toml`): `command = "node"`, `args = [...]`. One file for
  every project (`--global` refused). A `$INTERPRETER_HOME` that does not exist is refused before writing, as Open
  Interpreter refuses it. The agent label is `open-interpreter` (the name a handoff `--to open-interpreter` and
  `<user>/open-interpreter` in the roster use).
- Wired everywhere Kimi CLI and Qwen Code were: help, errors, lists, the `baton_resume` `format` enum and description,
  README (sessions, table, receiving side, `mcp-config`, CLI block), `code/README.md`, `docs/api.md`,
  `code/skills/baton/SKILL.md`, CHANGELOG, STATUS; `infra/synthetic-sessions.mjs` (`writeOpenInterpreterRollout`, an id of
  its own), `infra/try-handoff.mjs` (legs a and b under `INTERPRETER_HOME`), `infra/export-demo.mjs`,
  `infra/git-install-check.mjs`, `code/scripts/run-tests.mjs` (`BATON_OI_DIR` scratch; `INTERPRETER_HOME`, `BATON_OI_DIR`
  cleared).

## Tests

- `code/test/session.test.ts`: Open Interpreter's rollout (Codex's shapes) read as `open-interpreter` when found under
  `~/.openinterpreter`, `$INTERPRETER_HOME` or `BATON_OI_DIR` (the three homes, `CODEX_HOME` ignored), by file path and
  by agent name, `readSession` and `parseSession`; `formatBrief` header, `update_plan` plan, exit codes, no leaks;
  `briefNextStep`; `formatFor` / `knownAgent` labels.
- `code/test/connect.test.ts`: `open-interpreter` in the every-client loops (TOML fixture), `configFile` posix / darwin /
  win32 (default, `INTERPRETER_HOME` as given, relative from the project, `CODEX_HOME` ignored, `--global` the same
  file), the entry, the `--write` CLI loop, the printed snippet and its note.
- `code/test/session-handoff.test.ts`: Open Interpreter to Claude Code as `ana/open-interpreter`, and a Claude Code
  session to Open Interpreter (`--to open-interpreter`, `resume --agent open-interpreter`: the printed block, no file
  written). Unique temp homes; no test reads a real `~/.openinterpreter`.

## Gates

Worktree copied to `~/.cache/vibe-r19/baton-oi`, logs in `~/.cache/vibe-r19/baton-oi-gates`, scratch HOME / XDG /
APPDATA (Node 20.19.4). Run through the shared heavy queue while other agents' baton jobs held both slots and the
machine load stayed near or over the queue's thresholds (jobs pause above 120).

First full run (on the commit before the Codewhale rebase): `npm run build` exit 0; `npm run typecheck` exit 0;
`npm test -w code` 380 tests, 374 pass, 3 skip, 3 fail — the three failures were request/CLI timeouts under the load
(`connect.test.ts` the `--write for every client` loop, 108 s; `local-mcp.test.ts` `baton_resume with a name still asks
the hub`, 92 s; `mcp.test.ts` the no-git-identity resume, 95 s). Rerun alone on the rebased tree: `local-mcp.test.ts`
3/3 pass; `mcp.test.ts` 10/10 pass; `connect.test.ts` 135/136 (the one failure is the fake-`claude`-on-PATH test, which
cannot run from a temporary folder under `code/` because `code/package.json` makes it an ES module — when the build is
current the suite runs `dist/cli.js` from `/tmp` and it passes); `session.test.ts` 22/22; the Open Interpreter hand-off
test passes. `npm run try` in the first run reached step 24 (Kilo Code, not an Open Interpreter leg) and the child
exited 1 with no stderr after a load pause, so it was queued again (build, typecheck, test, try on the
rebased tree); that second job was still waiting for a heavy-queue slot (load above the queue's threshold, both
baton slots held by other agents) when this branch was handed off, so its result is not recorded here.

Limits: Open Interpreter was not run, so no real rollout or `config.toml` was seen; the fixtures follow its source. The
Codex parser reads Open Interpreter's rollouts as Codex's; if Open Interpreter writes an event Codex's reader skips, it is
skipped here too. Like Codex, the brief is printed rather than written into the repository; `baton resume` inside an Open
Interpreter shell records the pickup as codex (`CODEX_THREAD_ID` is set there too) unless `--agent open-interpreter` is passed.
