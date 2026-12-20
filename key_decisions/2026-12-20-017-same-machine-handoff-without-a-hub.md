# 017: A same-machine handoff needs no hub

- **Date:** 2026-12-20 (round 7c)
- **Status:** Accepted on branch `r7c/baton` (2026-12-20, Claude; pending owner review)

## Context

An independent audit (2026-12-20) scored Baton's product-market fit 3 and real problem 5. Its point: on one machine a handoff still needed `baton up --local` running in a second terminal, and for that case a plain markdown note covers most of the value. The common case (Claude Code ran out of quota, Codex continues in the same folder) paid for a daemon it did not use: nothing crossed a machine or a person.

## Decision

`baton handoff` keeps the handoff in the repository itself when **no hub is set up**: no `--hub` or `--token`, no `BATON_HUB` or `BATON_TOKEN`, and no hub or token in the config file (`baton up`, `init` and `join` save both). `--local` does the same with a hub set up, for one handoff that should not go to the space.

- Where: `<git common dir>/baton/handoffs/` (`git rev-parse --git-common-dir`): inside `.git`, so git never commits or pushes it, and shared by every worktree of the repository.
- What: `<id>.md` is exactly the markdown a hub would get (note, session brief, code state header with base, head and tree id, the commit and work patches); `<id>.json` records name, version, sender (`user/agent@machine`), addressee, tree, branch and the pickup.
- `baton resume` with no name takes the newest handoff nobody has picked up; `baton resume <name>` (newest version), `<name>@N` or `<id>` take one; `--list` lists them with their pickups. Resume runs the same `resumeHandoff` as the hub path (in place in the same folder, rebuilt on a branch in a worktree, tree hash compared), writes the AGENTS.md or CLAUDE.md block, and records the pickup in the JSON.
- History: the newest 10 picked-up handoffs are kept; older picked-up ones are deleted; waiting ones are never deleted.
- The hub path is unchanged: with a hub set up, `baton handoff` publishes and `baton resume <name>` fetches and acknowledges, as before.

**Why automatic and not only `--local`.** The person this is for has no hub: requiring a flag would make the first command fail or need explaining, and "no hub configured" is an unambiguous, offline-checkable state (a file and two variables; no network probe, so the behaviour never depends on whether something happens to be listening). The flag exists for the opposite case, a person with a team hub who wants one handoff to stay private. A probe of `127.0.0.1:8787` was rejected: the same command would go to different places depending on a background process.

## Consequences

- Easier: two commands, zero daemons, zero setup on one machine; the README and `npm run try` lead with that, and `npm run try` still covers the hub path (a teammate's clone) after it.
- Harder: a local handoff is invisible to the gallery and the inbox; to send one to a teammate, set up a hub and hand off again. `baton_resume` (MCP) still reads the hub only; without a hub the receiving agent runs `baton resume` in its shell.
- Risk: a handoff in `.git/baton` holds the same patches and brief a hub would hold, on the same disk as the repository; it is removed with the repository, never pushed. Secret-looking files are left out exactly as before.

## Open questions

- Should `baton_resume` read local handoffs too (an MCP server started in the repository could)?
- Should `baton handoff --local` later be promotable to a hub (`baton push` of a local handoff)?

## Links

- Tests: `code/test/local-handoff.test.ts`; `infra/try-handoff.mjs`.
- Log: `logs/2026-12-20-r7c-local-handoff.md`.
