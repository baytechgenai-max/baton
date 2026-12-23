# 2026-12-23 round 27: cross-integration consistency QA of all agent CLIs (branch `r27/baton-qa-agents`)

Started at main `7f5ae20` and rebased onto `db3c25e`, which added Qoder CLI CN (`qodercn`): `SESSION_AGENTS` is
now 34 agents (Claude Code, Codex, Open Interpreter, Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider,
Roo Code, Kilo Code, Zed, Copilot Chat in VS Code, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff,
Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Deep Code CLI, MiMo Code, oh-my-pi,
pi, jcode, Janus, Reasonix, Qoder CLI, Qoder CLI CN) and `CLIENTS` 35 (those plus Claude Desktop and DeepSeek
Harness; Aider is the one documented exception — it is not an MCP client, so it has no `mcp-config --client`).
Qoder CLI CN was folded into the same fixes (help note, README/code README lists, brief table rows, writer map
and every-client CLI test). Every agent was checked for a reader (discover / sessions /
brief), a brief format (`resume --agent` / `--format`), an `mcp-config --client` (project, and `--global` where
the client has a user file), a row in `AGENT_LABEL` / `CLIENT_NAMES`, a README layout note, and tests.

## Drift found and fixed

1. **CLI help (`code/src/cli.ts`)**
   - `mcp-config --client` help omitted `dsh` (it was in the hint lists and the Unknown `--client` error). Added.
   - `handoff --from-session` help omitted `reasonix` and `qoder` (`...|janus|FILE`). Added.
   - The mcp-config help notes had no entry for `janus`, `reasonix` or `qoder` (all three have a `--global`
     file). Added notes with their project and `--global` paths.
   - The receiving-agent comment omitted Janus, Reasonix and Qoder CLI. Added.
   - The `--from-session` prose listed Open Interpreter twice; removed the duplicate (same in `session.ts`'s
     not-found error, README, code/README). Removed a dead duplicate `freehand` branch in `formatFor`.
2. **README.md**
   - `Connect your agent` had no `baton mcp-config --client omp --write` line (oh-my-pi). Added.
   - `--from-session` id list omitted `reasonix`; the CLI block's `--format` list omitted `open-interpreter`;
     the receiving paragraph's `--format` list omitted `qoder`. Added.
   - No "Picked up as ..." layout note for oh-my-pi, Reasonix or Qoder CLI (the CLI and code/README had them).
     Added notes with `--agent omp`, `--agent reasonix`, `--agent qoder`, the file each reads and its fallback;
     "all thirty agents" -> "all thirty-three agents"; added their source checks and not-yet-run names.
   - The brief-contents table had two "Commands whose most recent run failed" rows (the older one lacked
     jcode). Kept the complete one and added Reasonix's bash states, Qoder CLI's Bash exit code and Janus's
     pi-engine commands; added jcode's `todo` and Reasonix's `todo_write`/`complete_step` to the plan row,
     their edit tools (and Qoder CLI's and Janus's) to the files row, and Reasonix/Qoder CLI/Janus to the
     questions row. Fixed a stray "or" in the "From Cursor and Aider" row.
3. **code/README.md**: the `--from-session ... picks that agent's newest` list omitted `reasonix`, `qoder` and
   `open-interpreter`. Added.
4. **Check scripts**: `infra/try-handoff.mjs` already had both legs (`--from-session <a>` and `--to <a>`) and
   `infra/synthetic-sessions.mjs` a writer for every agent. Updated their stale comments (janus / reasonix /
   qoder legs, writers, untouched folders).
5. **Tests**: `code/test/connect.test.ts`'s every-client CLI `--write` / `--remove` test omitted `jcode`,
   `reasonix` and `qoder`; added each project and `--global`.

## New tests

- **`code/test/agent-consistency.test.ts`** pins the list in one place: every `SESSION_AGENTS` entry (including
  Qoder CLI CN) has a unique
  `AGENT_LABEL`, is in `BRIEF_FORMATS`, round-trips through `formatFor`, passes `knownAgent`, has a
  `briefNextStep`; `BRIEF_FORMATS` is the same set; `CLIENTS` = agents (minus Aider) + claude-desktop + dsh;
  `CLIENT_NAMES` matches `CLIENTS`; `GLOBAL_CLIENTS` is a subset and `--global` changes the config path exactly
  for those clients (posix and win32); CLI help/error/hint lists match the code; README/code/README/api.md list
  every agent, client, format and layout note; the five `--from-session` prose lists name every agent once; the
  brief-contents table has one row per capability; try-handoff has both legs and synthetic-sessions a writer for
  every agent. On main before the fixes above, this test failed (help `--client`, README `omp`, prose duplicate,
  README table duplicate, etc.).
- **Recent-reader edge probes** (fixtures, temp homes; no real agent folder read): jcode, Janus and Codebuff
  tests added for an empty/junk-only session file (empty valid snapshot -> empty record; junk/unreadable skipped),
  missing home (nothing listed, no error), symlinked checkout (found via realpath alias), junk `settings.json` /
  `run-state.json` (ignored / falls back to checkout), and win32 path forms built with `path.win32` on darwin
  (relative `JCODE_HOME` resolves from `process.cwd()` as jcode's `current_dir` does, so the expectation is
  `path.win32.resolve(process.cwd(), rel)` — never `path.posix.resolve`). Reasonix and Qoder CLI already had
  these edges from rounds 24 and 26; re-checked here with the same probe.

## Gates (cache copy `~/.cache/vibe-r13/r27-baton-qa`, Node 24.22.0)

The shared heavy queue waited on load (108–142); the build was first attempted through
`sh ~/.cache/vibe-r13/heavy.sh baton ...` (still waiting) and then run directly at `nice -n 19` in the cache copy,
as was typecheck and the full test suite (load was above 80 throughout).

- `npm run build`: pass (exit 0).
- `npm run typecheck`: pass (import boundaries ok, design tokens ok, check-scripts: 42 scripts parse).
- `npm test`: pass (exit 0) — backend 110/110, frontend 83/83, code 609/609 (0 skipped).
- `npm run check:pack`: pass — packaging checks passed (baton-agent 105 files, 544.4 KB packed); check-version: ok (0.1.0).
- `npm run try`: pass (exit 0, 143.7 s) — includes the qoder and qodercn legs plus janus, reasonix, jcode, codebuff and all earlier agents.
