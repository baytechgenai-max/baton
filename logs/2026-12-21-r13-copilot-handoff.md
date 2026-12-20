# 2026-12-21 round 13: GitHub Copilot CLI sessions in a handoff (branch `r13/baton-copilot`)

After OpenCode (earlier today), GitHub Copilot CLI (`copilot`, npm `@github/copilot`): `baton handoff
--from-session` read five agents' sessions, and `baton resume` wrote no brief Copilot CLI would read on
its own.

## Where Copilot CLI keeps sessions, and where it reads instructions

Copilot CLI was not installed, run or signed in to; no real session was captured. Sources:

- Vibe Atlas's reader of the same log (`backend/src/copilot-session.ts`, its fixture
  `backend/tests/fixtures/copilot-cli-session.jsonl` and `logs/2026-12-21-r13-copilot.md`, round 13).
  Adapted here with attribution in the comments; nothing imported, nothing changed in that repository.
- The published packages, unpacked under the cache folder and read, never run:
  `@github/copilot@1.0.62` (`app.js`, `schemas/session-events.schema.json`, the strings of
  `prebuilds/linux-x64/runtime.node`), `0.0.340`, `0.0.345` and `0.0.370` (`index.js`), and
  `@github/copilot-sdk@1.0.34`.
- GitHub's documentation, "Adding custom instructions for GitHub Copilot CLI"
  (docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions), fetched today.

Sessions: `$COPILOT_HOME`, else `~/.copilot` (before 1.0, `$XDG_STATE_HOME/.copilot` when set);
`session-state/<id>/events.jsonl` with `workspace.yaml` (`cwd`) beside it; 0.0.343 to 0.0.37x a one-file
`session-state/<id>.jsonl` with no folder in it. The event shapes are as Atlas's log lists them.

Found for the plan (Atlas does not read a plan):
- `update_todo { todos: string }`, "a markdown checklist of TODO items" (1.0.62 runtime strings; 0.0.370
  `index.js`). Its line pattern is `^[\s]*(?:[-*+]|[0-9]+[.)])[ \t]*\[([ xX\-~/])\][ \t]*(.*)$` and the
  parser returns `pending`, `in_progress` or `completed`. Which of `-`, `~`, `/` means in progress is in
  native code; Baton reads all three as in progress.
- Plan mode (1.0): `plan.md` and a SQLite `session.db` in the session folder; the agent keeps to-dos in
  `todos (id, title, description, status pending|in_progress|done|blocked, created_at, updated_at)` through
  its `sql` tool (`app.js`: "tracking is handled via SQL, not markdown checkboxes"; the `CREATE TABLE`
  in the runtime strings).

Questions: `ask_user { question, choices?, allow_freeform? }` with results "User selected", "User
responded", "User skipped question"; a second form `{ message, requestedSchema }`.

Instructions (the question for `baton resume --agent copilot`):
- The documentation lists `$HOME/.copilot/copilot-instructions.md`, `$HOME/.copilot/instructions/**/*.instructions.md`,
  `.github/copilot-instructions.md`, `.github/instructions/**/*.instructions.md` ("Initial discovery
  checks the repository root and current working directory"), `AGENTS.md`, `CLAUDE.md` (also
  `.claude/CLAUDE.md`), `GEMINI.md`, and `COPILOT_CUSTOM_INSTRUCTIONS_DIRS`. "When multiple applicable
  user-level and repository instruction files exist, Copilot CLI combines their instructions ... but does
  not define a general precedence order between these files." `applyTo: "**"` matches every file. Changes
  are read when a session starts or is resumed.
- 1.0.62 `app.js` (the loader near `COPILOT_CUSTOM_INSTRUCTIONS_DIRS`) reads all of them together, removes
  identical copies, and puts an `.instructions.md` whose `applyTo` is missing or `**` into the prompt
  itself (any other pattern goes into a table the model reads with `view`).
- 0.0.370 `index.js`: precedence. Home or repository `copilot-instructions.md`, else `AGENTS.md`, else
  `CLAUDE.md`, else `GEMINI.md`, only the first; every `.github/instructions/**/*.instructions.md` (git root
  and cwd, skipping files `.gitignore` ignores) is added in all cases. Its `/help` text lists the same set.
- Copilot CLI sets `COPILOT_CLI=1` in its shells' environment (1.0.62 `app.js`).

So the brief goes to `.github/instructions/baton-handoff.instructions.md` with `applyTo: "**"`:
read in every release beside whatever the repository has (in 0.0.3xx an AGENTS.md would be skipped
whenever `.github/copilot-instructions.md` exists), never in place of a repository file, and read by no
other agent (Codex and OpenCode read AGENTS.md). Kept out of git through `.git/info/exclude` (0.0.370
filters by `.gitignore` only, so an excluded file is still read).

## What changed

- `code/src/copilot-session.ts` (new): `CopilotSession` (one log, line by line; events nobody reads are
  skipped before they are parsed), `findCopilotSessions`, `readCopilotSession`, `copilotSessionFile`,
  `copilotHomes`, `todoChecklist`. Plan: the last `update_todo`, or the `todos` table in `session.db`
  when an `sql` call on `todos` came after it (read with the existing no-dependency SQLite reader; a
  blocked to-do is pending, marked "(blocked)"). Files: `create` (created), `edit`, `str_replace_editor`
  (create / str_replace / insert), `apply_patch` (Codex's envelope; on a partial failure only the files
  `fileEdits` names), once they succeeded. Commands: exit code from `shellExecution.exitCode`, the closing
  `<shellId: N completed with exit code N>` / `<exited with exit code N>` line, or
  `toolTelemetry.metrics.exit_code`; a run still going after its wait or in the background takes the
  code from a later `read_bash` or `shell_completed`. "Outcome not recorded by Copilot CLI": no result,
  `interrupted` (cut off on resume), still running at the end, stopped with `stop_bash`, output with no
  exit code. Not runs: `denied`, `rejected`, `cancelled`, and the person's `!` commands
  (`tool.user_requested`, `isUserRequested`). A `timeout` is a failure with no code. Questions: an
  `ask_user` with no result or skipped, not followed by another tool call or a prompt, and question
  sentences in the last message. Sub-agents (`agentId`, `parentToolCallId`) are left out.
- `session.ts`: `copilot` in `SESSION_AGENTS` ("Copilot CLI"), found with the others, `--from-session
  copilot`, an `events.jsonl` (or one-file log) given by path is recognised by its first line.
- `brief.ts`: `--format copilot` (`COPILOT_INSTRUCTIONS`, frontmatter `applyTo: "**"`, then the Baton
  mark, to-dos for `update_todo`); `formatFor` / `knownAgent` take `copilot`, `copilot-cli`,
  `github-copilot-cli`. `handoff.ts`: `callingAgent` knows `COPILOT_CLI=1`; `briefNextStep`;
  `writeCopilotInstructions` (a tracked file, or one Baton did not write, is left alone; names the
  repository's own instruction files it sits beside, ignoring briefs Baton wrote for other agents).
  `cli.ts`, `server.ts`: help, `--format`, `baton_resume` `format: "copilot"`.
- Never the real store: `code/scripts/run-tests.mjs` sets `COPILOT_HOME` to a folder that does not exist
  and drops `COPILOT_CLI` and `XDG_STATE_HOME`; the e2e test, `npm run try`, `export-demo.mjs` and
  `git-install-check.mjs` give their sandbox a `COPILOT_HOME` (or a temp HOME). Every manual run here used
  a temp home under the cache folder.
- `npm run try`: step 15 Copilot CLI -> Codex (exit codes, a background run not recorded, a skipped
  `ask_user`), step 16 Claude Code -> Copilot CLI beside the project's own AGENTS.md; hub steps are 17, 18.
- README (agents lists, the brief table, the receiving section with the documentation link),
  `code/README.md`, `docs/api.md`, the Agent Skill, CHANGELOG, STATUS.

## A brief from the fixture (`code/test/copilot-fixtures.ts`, by hand, scratch home)

```
From a Copilot CLI session (`4f7c2a91`, 2026-12-20 10:00 to 10:01 UTC; 2 prompt(s), 19 tool call(s)), for codex.
The sender left the prompts out. Secrets masked: 0. Reasoning, tool output and file contents are not included.

**Plan** (from update_todo):
- [x] Read PORT in src/server.js
- [~] Update the server tests
- [ ] Document PORT in the README

**Files the session changed:** `src/server.js` (edited), `src/config.js` (created), `docs/port.md` (created)

**Commands whose last run failed:** `npm test` (exit 1), `npx tsc --noEmit` (exit 2)

**Commands run (outcome not recorded by Copilot CLI):** `npm run e2e`, `sleep 999`, `npm run build`

**Open questions the agent asked:**
- Should PORT=0 pick a free port?
- Should the README mention PORT as well?
```

Then `baton resume --agent copilot` in a worktree: "Brief written to
.github/instructions/baton-handoff.instructions.md for Copilot CLI (a custom instructions file for every
file, applyTo "**"; listed in .git/info/exclude, so never committed or handed on)."; `git status` shows
only the restored file.

## Tests and gates

- `code/test/copilot-session.test.ts` (6): the 1.0 log end to end (every way a command ends, sub-agent and
  `!` command left out, no LEAK string in the brief); the 0.0.3xx one-file log; finding sessions under
  `COPILOT_HOME` (newest first, a folder inside the checkout, a folder beating a one-file log of the same
  id, by name and by path, the error message); plan mode's `todos` table against the checklist (skipped
  with no SQLite writer); the Copilot format and `COPILOT_CLI=1`; writing the instructions file (excluded
  once, rewritten in place, beside a committed `.github/copilot-instructions.md` and AGENTS.md, refusing a
  tracked or foreign file).
- `code/test/session-handoff.test.ts` (+1): Copilot CLI -> Codex as `cleo/copilot`, Claude Code ->
  Copilot CLI beside the repository's AGENTS.md, `--agent copilot --json` names the file, the brief never
  travels in the next handoff.
- `nice -n 19`, load 33 to 76: `npm run typecheck` exit 0 (42 scripts parse); `npm test -w code` **191
  pass, 1 skip** on Node 20.19.4 (baseline 184 + 1) and **192/192** on Node 24.22.0; `npm run try` exit 0
  (18 steps, 18.6 s); `npm run check:pack` ok; `npm run verify` exit 0 at load 53, 67.0 s (build, then 9 checks
  concurrently: code 191 + 1 skip, backend, frontend, DOM, UI, MCP App, pack, typecheck, try all ok).

## Not done

- Not run inside Copilot CLI: that it reads the file rests on GitHub's documentation and the package.
  Releases after 1.0.62 ship native code; their loader was not read (the documentation covers them).
- `--no-custom-instructions`, or turning the file off in `/instructions`, keeps Copilot CLI from reading
  the brief; `baton resume` still prints it.
- The brief is read when a session starts: a Copilot CLI that runs `baton resume` itself is told to
  `/new` (or resume) or read the file.
- `plan.md` is not read (the `todos` table is the structured plan); `ask_user`'s second form is counted
  as answered whenever its call succeeded.
- A 0.0.3xx one-file log names no folder, so it is not found by folder; `--from-session <file>` reads it.
- `baton mcp-config --client copilot` (Copilot CLI's `~/.copilot/mcp-config.json`) is not added.
- A receiver older than this change finds no brief in a Copilot CLI handoff; the code state still resumes.
