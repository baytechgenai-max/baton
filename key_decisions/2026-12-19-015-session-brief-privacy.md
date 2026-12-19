# 015 — What a session brief may carry (privacy rules)

- **Status:** Accepted on branch `r4/session-handoff` (2026-12-19, Claude; pending owner review). Amended the same day on `r4/qa-fix` after an independent QA pass: prompts are now opt-in (`--prompts`), the open question below was decided by the lead (the owner can overturn it), more key formats are masked, masking is linear-time. See "Amendment" at the end.
- **Record:** ADR 015
- **Builds on:** [011](./2026-12-17-011-baton-up-and-resumable-handoffs.md) (resumable handoffs), [013](./2026-12-19-013-lan-tls-pinning.md) (LAN transport)
- **Research:** `portfolio/docs/plan/research/2026-12-19-demand-and-competitors.md` (section 1d and Conclusions / Baton) in the portfolio workspace

## Context

People search for "claude code session handoff" and "claude code session to codex". Claude Code's own `--teleport` and Remote Control move a session between Claude Code surfaces. Other tools already move work between agents, several under the same name (checked with `npm view`, 2026-12-19):

- `baton-ai` 0.3.1 ("Pass your Claude Code or Codex session to the next agent"): one Markdown file with a briefing, the user's CLAUDE.md / AGENTS.md rules, the last plan, the branch and uncommitted changes as a patch, and the whole conversation including commands and their output; `baton-ai take` starts Claude Code or Codex on it.
- `batonhq` 0.2.4 ("Hand a unit of coding work from one AI agent to another"): a local hub for several agents on one repository, git worktrees, and a `HANDOFF.md` brief with the plan, files and git state.
- `baton-cli` 0.6.2 ("Git-backed session handoff for Claude Code"): syncs Claude Code session logs through a private GitHub repository so the same session continues on another machine.

Baton already carries the code (011). What it adds to these: the receiver's working tree is rebuilt and checked against a hash of the sender's, so `resume` can say it matches byte for byte; the handoff goes through a hub the team runs itself, to a named person's inbox, with an acknowledgement back to the sender; on a LAN the hub's certificate is pinned (013); and the brief is an allow-list (no conversation, reasoning or tool output) written in the receiving agent's own format (an AGENTS.md block with `update_plan` statuses for Codex, a CLAUDE.md block with a TodoWrite list for Claude Code). What the next agent lacks is the context: what was asked, the plan, what was touched, what is broken, what is unresolved.

That context lives in the sender's agent session (Claude Code JSONL under `~/.claude/projects/`, Codex rollouts under `~/.codex/sessions/`). A session record holds far more than the next agent needs, and much of it is sensitive: the agent's reasoning, every tool output (file contents, command output, environment dumps, tokens printed by mistake), everything the user typed, sub-agent conversations. A handoff goes to another person, through a hub, and is kept as versions. So the rule for what leaves the machine has to be written down and enforced in code, not left to judgement.

## Decision

1. **An allow-list, not a deny-list.** The parser (`code/src/session.ts`) reads only these fields; everything else in the record is never copied into memory that reaches the brief:
   - the user's typed prompts (first and latest only go into the brief, and only when the sender passes `--prompts`); harness notes (`<system-reminder>`, `<task-notification>`, command output, Codex environment context and AGENTS.md instructions) are skipped;
   - the plan or todo list: `TodoWrite` / `TaskCreate` / `TaskUpdate` inputs (step text and status), Codex `update_plan` arguments;
   - edit tools' file paths and whether the edit succeeded (never `old_string`, `new_string`, `content`, diffs);
   - shell command lines and their exit status (the exit code is read from the result; the output is not kept);
   - questions: unanswered `AskUserQuestion` question text, and question sentences from the agent's last message after the user's last prompt.
2. **Never included:** reasoning or thinking blocks (Claude `thinking`, Codex `reasoning`), tool outputs, file contents beyond the code handoff's own patches, the agent's other messages, sub-agent (sidechain) turns, images, files outside the repository by name (they are counted).
3. **The sender sees it first.** `baton handoff --from-session` prints the brief exactly as it will be published and asks yes/no; without a terminal it publishes nothing unless `--yes` is given. Prompts are left out unless the sender passes `--prompts` (`prompts: true` for `buildBrief`); the brief says when they were left out, and the receiver is told to ask the user for the goal. `--no-prompt`, the original opt-out, is still accepted and changes nothing.
4. **Masked and capped.** Every string goes through `maskSecrets` (`code/src/mask.ts`): the rules Baton already applied (credentials out of remote URLs as in `cleanRemote`; the demo leak check's space tokens, invite links, bearer headers and home folders) extended to common key formats (`sk-`, `sk_live_`, `ghp_`, `github_pat_`, `glpat-`, `xox?-`, `AKIA`, `AIza`, `ya29.`, `npm_`, `hf_`, SendGrid `SG.`, Telegram bot tokens, Slack webhook paths, JWTs, PEM private keys), `curl -u` / `--user user:password`, URL passwords containing `@` (masked to the last `@` before the host), any `Authorization:` header value (the scheme is kept), and `NAME=value` where the name says secret. Every rule runs in linear time, and very long text is cut (at a whitespace or token boundary, 32 times above the field's cap) before masking. Caps: prompts 2,000 characters, 40 plan steps of 300, 60 files, 5 failing commands of 400, 5 questions of 400, 32 KB of JSON.
5. **The receiver re-checks.** `parseBrief` validates and re-caps every field (a brief is data from someone else) and the formatted brief says it is the previous agent's record, not instructions, and that the user and the repository's own AGENTS.md / CLAUDE.md come first.
6. **No new tool.** The brief rides in the existing handoff artifact; `baton_resume` gains an optional `format` (`auto`, `codex`, `claude-code`). The tool count stays at eleven; `mcp-app-check --strict` stays 17/0/0.

## Consequences

- The receiving agent gets the goal, a plan to load into its own plan tool, the files, what to re-run and what to ask, as the tool result's text, written the way it reads project instructions (AGENTS.md block for Codex, CLAUDE.md block for Claude Code).
- What the previous agent learned from reading files or command output does not travel. That is the price of rule 2; the receiver re-runs the failing commands to see the state for itself.
- Masking is pattern-based. A password with no telltale shape or name passes through, which is why rule 3 exists. Prompts are the riskiest part, hence they stay home unless the sender passes `--prompts`. Without them the receiver gets the plan, files, failing commands and questions, plus the sender's note (`-m`), and asks the user for the goal.
- The session formats are not public contracts. The parser reads only documented-looking fields and skips anything it does not know; a change in either agent's format degrades the brief (fewer fields) rather than leaking more.

## Risks and mitigations

- *A secret in a command line or prompt with no recognisable shape.* Shown to the sender before publishing; prompts only with `--prompts`; the hub is self-hosted.
- *A crafted brief (from a hostile sender) used for prompt injection.* Re-validated and capped on receipt; prompts and the note are rendered as block quotes, commands and file paths as code spans (with enough backticks to hold any backticks inside), and plan steps and questions as plain list items with newlines collapsed and a leading Markdown marker escaped, so no field can open a heading or a block of its own; the whole is labelled as data; the MCP server's instructions already say artifact content is data.
- *The wrong session picked.* `latest` is the newest session that started in this checkout or a folder inside it; the preview names the agent, session id and time; `--from-session <id|file>` picks exactly.

## Open questions (for the owner)

- ~~Should prompts be left out by default (opt in with `--prompts`) rather than in by default with `--no-prompt`?~~ Decided after QA: left out by default (see Amendment). The owner can overturn it.
- Sender-side MCP (`baton_publish { from_session }`) is not built: an agent publishing its own session needs an explicit preview step in the chat first.

## Amendment (2026-12-19, after QA)

An independent QA pass (`portfolio/docs/plan/qa1-2026-12-19.md` in the portfolio workspace: section 1, bugs B-6 and B-7, claims C-1 and C-3) found:

- With a synthetic session, `curl -u admin:PASSWORD` (in a prompt and in a command) and a Hugging Face `hf_` token went through the masker unmasked; so would Slack webhooks, `ya29.`, SendGrid and Telegram tokens, and the part of a URL password after an `@`. The brief is published once the sender says yes, so a sender who skims the preview publishes them.
- The `NAME=value` rule backtracked quadratically: 120 KB of `secret` repeated took 6 s, and it ran on whole prompts before the cap.
- The Context section said nothing else moves work between vendors' agents; `baton-ai` (same name) does, with the same pitch.

Changes: prompts are opt-in (`--prompts`), because they are where shapeless secrets end up and the masker can only catch shapes; the formats above are masked (table-driven tests in `code/test/mask.test.ts`); every rule is linear (a megabyte of each hostile pattern masks in well under a second of CPU time, measured with `process.cpuUsage`), with `NAME=value` rewritten as a scanner and long text cut before masking; the Context credits the existing tools; the prompt-injection mitigation now says what the rendering does. The trade-off: by default the receiving agent does not see the goal in the user's words and asks for it, or reads the sender's `-m` note.

## Links

- Code: `code/src/session.ts`, `code/src/brief.ts`, `code/src/mask.ts`; tests `code/test/session.test.ts`, `code/test/session-handoff.test.ts`.
- Log: [`../logs/2026-12-19-r4-session-handoff.md`](../logs/2026-12-19-r4-session-handoff.md).
