# 012 — `baton resume` on a machine with no git identity

- **Status:** Accepted on branch `hexagon3/resume-identity` (2026-12-17, Claude, agent r3-fixes; pending owner review). The lead merges.
- **Record:** ADR 012
- **Builds on:** [011](./2026-12-17-011-baton-up-and-resumable-handoffs.md) (resumable handoffs)

## Context

An audit on 2026-12-17 ran `baton resume` on a receiver with no git identity (no `user.name` / `user.email`, and none git can guess: a fresh container, a CI runner, a new cloud sandbox). `git am` stopped half-way with "Committer identity unknown"; resume rolled the checkout back cleanly, but the receiver got an error after the work had started and no clear next step. Only replaying the sender's unpushed commits needs a committer: the uncommitted changes go in with `git apply`, which commits nothing. The same code path serves the CLI and the `baton_resume` MCP tool, which an agent may call in exactly such a sandbox.

Two options: refuse up front with the exact command to fix it, or commit the rebuilt commits under a clear fallback identity.

## Decision

1. **Check before touching the checkout.** When the handoff carries commits, `resumeHandoff` asks `git var GIT_COMMITTER_IDENT` (strict, the same rule `git am` applies) before it creates the branch.
2. **The CLI and the MCP tool use a fallback committer**, derived from the Baton identity that resumes: `bob/codex@b1 via Baton <bob@baton.invalid>` (`fallbackCommitter` in `code/src/handoff.ts`). It is passed to `git am` only, as `GIT_COMMITTER_NAME` / `GIT_COMMITTER_EMAIL` in that one command's environment, so no git config is written. Authors stay the sender's (they come from the patches). The `.invalid` domain is reserved (RFC 2606) and can never receive mail, so the address cannot be mistaken for a real one.
3. **It is never silent.** The result carries `committer`, and a warning names the identity used and prints `git config --global user.name "Your Name" && git config --global user.email "you@example.com"`; the CLI prints it as `warning:`, the MCP tool as `Warning:` in its text.
4. **Without a fallback, the library refuses up front** (`resumeHandoff` called with no `fallbackCommitter`): "This machine has no git identity, so git cannot commit the N rebuilt commit(s). Set one, then run resume again: git config ...", before any branch is made.
5. A machine that has an identity is unchanged: its own identity commits, no warning.

## Why the fallback over refusing

The point of resume is that the receiver (often an agent in a sandbox it did not set up) picks the work up without a round trip to a human. Refusing would block exactly that case on a config step whose only effect is the committer line of commits that are a replay of someone else's work. The commit hashes differ from the sender's either way (the committer and its date differ), and the working tree is still checked byte for byte against the sender's. The cost is that these commits name a Baton label as committer; the warning says so, and `git commit --amend --reset-author` or a rebase can change it before pushing.

## Tests (each fails on the code before this record)

- `code/test/handoff.test.ts` "resume on a machine with no git identity": refused up front without a fallback (checkout, branch list and status untouched); with one, `%an` stays the sender's and `%cn <%ce>` is the fallback; a machine with an identity ignores the fallback.
- `code/test/cli.test.ts` "resume on a machine with no git identity commits as the Baton identity and says so": the real CLI with `user.useConfigOnly` and no identity variables (before: exit 1, "The commits did not apply: Committer identity unknown").
- `code/test/mcp.test.ts` "baton_resume on a machine with no git identity ...": a third MCP server process with no identity (before: an error result with the same message).
