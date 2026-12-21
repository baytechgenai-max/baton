# 2026-12-21 round 15: Cline tasks in a handoff (branch `r15/baton-cline`)

After Copilot CLI (round 13), Cline (the VS Code extension `saoudrizwan.claude-dev`, and its standalone
build): `baton handoff --from-session` read six agents' sessions, and `baton resume` wrote no brief Cline
would read on its own.

## Sources

Cline, VS Code and every other agent were not installed, run or signed in to; no real task was captured.

- Vibe Atlas's reader of the same files (`backend/src/cline-session.ts`, its fixture
  `backend/tests/fixtures/cline-task/` and `logs/2026-12-21-r14-cline.md`, round 14). Adapted here with
  attribution in the comments; nothing imported, nothing changed in that repository.
- Cline's public source, github.com/cline/cline, tag `v3.88.1` (the last release before the 4.x SDK rewrite),
  fetched as raw files into a scratch folder and read, never run. Read here beyond what Atlas cites:
  `core/task/focus-chain/{index,file-utils,utils}.ts`, `shared/focus-chain-utils.ts` (the plan),
  `core/task/tools/handlers/{AskFollowupQuestion,PlanModeRespond,AttemptCompletion}*Handler.ts` (questions),
  `core/prompts/responses.ts` (interrupted / resumption texts), and for the rules:
  `core/context/instructions/user-instructions/{cline-rules,external-rules,rule-helpers}.ts`,
  `core/prompts/system-prompt/components/user_instructions.ts`, `core/task/index.ts` (`attemptApiRequest`),
  `utils/fs.ts` (`readDirectory`), `integrations/terminal/*` (no environment variable marks Cline's
  terminals), `services/mcp/McpHub.ts` (its MCP client name is `Cline`).

## Reading (what the brief carries)

- Plan: Cline's own to-do list, the focus chain. The model passes it as the `task_progress` parameter of
  any tool call (a markdown checklist, `- [ ]` / `- [x]`); the UI shows it as a `say: "task_progress"`
  message, and keeps the person's edits to it. The UI message wins; with no UI file, the last
  `task_progress` of a call that ran. Cline has no "in progress" mark, so none is guessed (all unchecked
  items are pending). Plan mode answers in prose (`plan_mode_respond { response }`): not a list of steps,
  so it is not turned into a plan; its trailing questions are read, see below.
- Files: `write_to_file`, `replace_in_file`, `apply_patch`, `new_rule`, once the result shows they were
  saved; `newFileCreated` in the UI message marks a new file (without the UI file a written file is
  "edited"). A denied, failed, skipped or result-less edit changed nothing.
- Commands: `execute_command`; the exit code is at the head of the result (`Command executed successfully
  (exit code 0).`, `Command failed with exit code N.`). Not recorded, shown as "outcome not recorded by
  Cline": `Command executed.` (its terminal reported no code), still running, cancelled, no result at all
  (the task stopped while it ran). A refused command never ran and is left out; a signal kill is a failure
  with no code.
- Questions: `ask_followup_question` calls with no answer (the answer is `<answer>...</answer>`; none,
  "Tool was interrupted", or YOLO mode's auto-reply means unanswered), cleared when the agent went on with
  another tool; and question sentences in a last `plan_mode_respond` / `attempt_completion` that got no
  reply.
- Prompts: the task and the person's later messages (UI `task` / `user_feedback`; else the API file's
  `<task>` and `<feedback>` blocks). Outputs, file bodies and reasoning are never kept (checked by leak
  markers in the fixtures).
- Where: VS Code's `User/globalStorage/saoudrizwan.claude-dev` (Code, Code - Insiders, VSCodium, Cursor,
  Windsurf) and `~/.cline/data` (`$CLINE_DIR/data`). `BATON_CLINE_DIR` (ours) replaces all of them, and is
  what every test, `npm run try`, the demo export and the git-install check point at scratch. A task's
  folder comes from `state/taskHistory.json` (`cwdOnTaskInitialization`), else the first message's
  `# Current Working Directory (...)`. Published as `<user>/cline`.

Differences from Atlas's reader: no recap, review or time-by-turn machinery (Baton needs only the record);
the XML call reader also takes `task_progress`, `question`, `response` and `result`; the task history is
tried before opening each task's file (cheaper with many tasks); a task counts when its folder is the
repository or inside it.

## Writing: where Cline reads rules (`baton resume --agent cline`)

From the source above: every model request rebuilds "USER'S CUSTOM INSTRUCTIONS" from all of the global
rules folder (`~/Documents/Cline/Rules`), the workspace's `.clinerules`, `.cursorrules`,
`.cursor/rules/**/*.mdc`, `.windsurfrules` and AGENTS.md (only when the top folder has one). They are
combined, not chosen between. `.clinerules` is one file, or a folder whose every file (any extension,
except under `workflows/`, `hooks/`, `skills/`) is a rule; a new file in a rules folder is toggled on by
default, and the toggles are refreshed per request, so a brief written during a task applies from its
next message. A rule file's YAML frontmatter only adds `paths:` conditions; ours has none.

So: `.clinerules/baton-handoff.md` when the repository has no `.clinerules` or has it as a folder (made
when missing); listed in `.git/info/exclude`; the repository's own rule files are never touched and the
output names the ones it found. A file or folder cannot be both: when `.clinerules` is a **file** the
repository owns, nothing can be put inside it, so the brief goes to `.cursor/rules/baton-handoff-cline.mdc`
(Cline reads Cursor's rules folder), with no frontmatter so a Cursor chat does not apply it on its own;
the output says why. A tracked file of the chosen name, or one Baton did not write, is left alone (the
brief is printed). AGENTS.md was not used: it is the repository's more often than not, and Cline reads it
only when a top-level one exists. Cline sets no environment variable in its terminals, so `baton resume`
run by Cline itself is `baton resume --agent cline` (the MCP client name `Cline` is recognised for
`baton_resume`, which returns the brief as text and writes no file).

## Tests and checks

- `npm test -w code` on Node 20: 208 pass, 0 fail, 1 skip (baseline 202 + 1 skip; 6 new: five in
  `code/test/cline-session.test.ts`, one end-to-end in `session-handoff.test.ts`). Fixtures
  `code/test/cline-fixtures.ts`, written by hand from the source's types.
- `npm run typecheck -w code` and `node infra/check-scripts.mjs` clean.
- `npm run try`: new steps 17 (Cline -> Codex, exit codes, "not recorded", the open question) and 18
  (Claude Code -> Cline, brief at `.clinerules/baton-handoff.md` beside the project's AGENTS.md, git sees
  nothing); the hub steps are now 19 and 20.
- Every Cline path is scratch: `run-tests.mjs` sets `BATON_CLINE_DIR` to a folder that does not exist and
  unsets `CLINE_DIR`; the e2e test uses a temp HOME (`~/.cline/data` under it); the infra scripts set it.
  Expected paths are built with `path`, no CRLF assumptions.
- `npm run verify` not run (machine load stayed above 50).

## Not covered

- Cline 4.x's own sessions (`~/.cline/data/sessions`, `db/sessions.db`: SQLite plus SDK message files);
  a person on 4.x sees only tasks from before the upgrade. The rules locations were read at 3.88.1 only,
  not re-checked against 4.x.
- Sub-agents (`use_subagents`), MCP and browser calls, checkpoints; plan mode's prose.
- Not run inside a real Cline; the exact shape of a real `ui_messages.json` is as the source types say.
