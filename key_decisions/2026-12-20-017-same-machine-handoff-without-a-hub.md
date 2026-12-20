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
- Harder: a local handoff is invisible to the gallery and the hub's inbox; to send one to a teammate, set up a hub and `baton send` it (round 8b). `baton_resume` (MCP) read the hub only at first; since round 7d, with no hub set up (the same rule, checked when `baton-mcp` starts) or no `ref`, it resumes the handoff kept in its `repo` through the same code as `baton resume`, and `baton_inbox` lists the waiting ones. Since round 8b, `baton_list` / `baton_fetch` (and `baton ls` / `baton pull`) read them too, in the hub's artifact shape, so an agent's prompts do not depend on whether a hub is set up.
- Risk: a handoff in `.git/baton` holds the same patches and brief a hub would hold, on the same disk as the repository; it is removed with the repository, never pushed. Secret-looking files are left out exactly as before.

## Open questions

- Should `baton_resume` read local handoffs too? Answered in round 7d: yes (`code/test/local-mcp.test.ts`, `logs/2026-12-20-r7d-mcp-local-resume.md`).
- Should `baton handoff --local` later be promotable to a hub (`baton push` of a local handoff)? Answered in round 8b: yes, as `baton send [name|id]`, not `baton push --to-hub`. `push` already publishes a file and takes a path, so one verb would take either a file or a handoff name (and `handoff/main` can be both); `send` pairs with `handoff` and `resume`, and with no name takes the newest waiting handoff as `resume` does. It needs a hub set up (the same offline rule) and publishes the stored markdown unchanged (same sha256) as the original sender, to the same addressee unless `--to` readdresses it, tagged `from-repo`; the repository records hub, artifact id and version under `sent`, and the handoff is no longer waiting there (`baton resume` with no name skips it; by name it still works). Sending twice is refused.

## Links

- Tests: `code/test/local-handoff.test.ts`; `infra/try-handoff.mjs`.
- Log: `logs/2026-12-20-r7c-local-handoff.md`.
