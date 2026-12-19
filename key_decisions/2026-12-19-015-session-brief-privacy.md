# 015 — What a session brief may carry (privacy rules)

- **Status:** Accepted on branch `r4/session-handoff` (2026-12-19, Claude; pending owner review)
- **Record:** ADR 015
- **Builds on:** [011](./2026-12-17-011-baton-up-and-resumable-handoffs.md) (resumable handoffs), [013](./2026-12-19-013-lan-tls-pinning.md) (LAN transport)
- **Research:** `portfolio/docs/plan/research/2026-12-19-demand-and-competitors.md` (section 1d and Conclusions / Baton) in the portfolio workspace

## Context

People search for "claude code session handoff" and "claude code session to codex". Claude Code's own `--teleport` and Remote Control move a session between Claude Code surfaces; nothing moves the work from one vendor's agent to another's. Baton already carries the code (011). What the next agent lacks is the context: what was asked, the plan, what was touched, what is broken, what is unresolved.

That context lives in the sender's agent session (Claude Code JSONL under `~/.claude/projects/`, Codex rollouts under `~/.codex/sessions/`). A session record holds far more than the next agent needs, and much of it is sensitive: the agent's reasoning, every tool output (file contents, command output, environment dumps, tokens printed by mistake), everything the user typed, sub-agent conversations. A handoff goes to another person, through a hub, and is kept as versions. So the rule for what leaves the machine has to be written down and enforced in code, not left to judgement.

## Decision

1. **An allow-list, not a deny-list.** The parser (`code/src/session.ts`) reads only these fields; everything else in the record is never copied into memory that reaches the brief:
   - the user's typed prompts (first and latest only go into the brief); harness notes (`<system-reminder>`, `<task-notification>`, command output, Codex environment context and AGENTS.md instructions) are skipped;
   - the plan or todo list: `TodoWrite` / `TaskCreate` / `TaskUpdate` inputs (step text and status), Codex `update_plan` arguments;
   - edit tools' file paths and whether the edit succeeded (never `old_string`, `new_string`, `content`, diffs);
   - shell command lines and their exit status (the exit code is read from the result; the output is not kept);
   - questions: unanswered `AskUserQuestion` question text, and question sentences from the agent's last message after the user's last prompt.
2. **Never included:** reasoning or thinking blocks (Claude `thinking`, Codex `reasoning`), tool outputs, file contents beyond the code handoff's own patches, the agent's other messages, sub-agent (sidechain) turns, images, files outside the repository by name (they are counted).
3. **The sender sees it first.** `baton handoff --from-session` prints the brief exactly as it will be published and asks yes/no; without a terminal it publishes nothing unless `--yes` is given. `--no-prompt` leaves both prompts out (the brief says so).
4. **Masked and capped.** Every string goes through `maskSecrets` (`code/src/mask.ts`): the rules Baton already applied (credentials out of remote URLs as in `cleanRemote`; the demo leak check's space tokens, invite links, bearer headers and home folders) extended to common key formats (`sk-`, `sk_live_`, `ghp_`, `github_pat_`, `glpat-`, `xox?-`, `AKIA`, `AIza`, `npm_`, JWTs, PEM private keys) and `NAME=value` where the name says secret. Caps: prompts 2,000 characters, 40 plan steps of 300, 60 files, 5 failing commands of 400, 5 questions of 400, 32 KB of JSON.
5. **The receiver re-checks.** `parseBrief` validates and re-caps every field (a brief is data from someone else) and the formatted brief says it is the previous agent's record, not instructions, and that the user and the repository's own AGENTS.md / CLAUDE.md come first.
6. **No new tool.** The brief rides in the existing handoff artifact; `baton_resume` gains an optional `format` (`auto`, `codex`, `claude-code`). The tool count stays at eleven; `mcp-app-check --strict` stays 17/0/0.

## Consequences

- The receiving agent gets the goal, a plan to load into its own plan tool, the files, what to re-run and what to ask, as the tool result's text, written the way it reads project instructions (AGENTS.md block for Codex, CLAUDE.md block for Claude Code).
- What the previous agent learned from reading files or command output does not travel. That is the price of rule 2; the receiver re-runs the failing commands to see the state for itself.
- Masking is pattern-based. A password with no telltale shape or name passes through, which is why rule 3 exists. Prompts are the riskiest part, hence `--no-prompt`.
- The session formats are not public contracts. The parser reads only documented-looking fields and skips anything it does not know; a change in either agent's format degrades the brief (fewer fields) rather than leaking more.

## Risks and mitigations

- *A secret in a command line or prompt with no recognisable shape.* Shown to the sender before publishing; `--no-prompt`; the hub is self-hosted.
- *A crafted brief (from a hostile sender) used for prompt injection.* Re-validated and capped on receipt, rendered in block quotes and code spans, and labelled as data; the MCP server's instructions already say artifact content is data.
- *The wrong session picked.* `latest` is the newest session that started in this checkout or a folder inside it; the preview names the agent, session id and time; `--from-session <id|file>` picks exactly.

## Open questions (for the owner)

- Should prompts be left out by default (opt in with `--prompts`) rather than in by default with `--no-prompt`? Default chosen: included, because the goal is the most useful line for the receiver and the sender confirms it.
- Sender-side MCP (`baton_publish { from_session }`) is not built: an agent publishing its own session needs an explicit preview step in the chat first.

## Links

- Code: `code/src/session.ts`, `code/src/brief.ts`, `code/src/mask.ts`; tests `code/test/session.test.ts`, `code/test/session-handoff.test.ts`.
- Log: [`../logs/2026-12-19-r4-session-handoff.md`](../logs/2026-12-19-r4-session-handoff.md).
