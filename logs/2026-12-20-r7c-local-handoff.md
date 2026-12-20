# 2026-12-20 round 7c: a same-machine handoff with no hub

Why: the independent audit (product-market fit 3, real problem 5) said that on one machine a handoff still needed `baton up --local` running in a second terminal, while a markdown note covers most of that case.

What changed (branch `r7c/baton`, decision [017](../key_decisions/2026-12-20-017-same-machine-handoff-without-a-hub.md)):

- `code/src/local.ts`: handoffs kept in `<git common dir>/baton/handoffs/` as `<id>.md` (the same markdown a hub gets: note, brief, code-state header with tree id, patches) and `<id>.json` (name, version, from, to, tree, branch, pickup). Newest-first listing, lookup by id, name, `name@N`, or the newest waiting one; pickup record; history trimmed to the newest 10 picked-up handoffs (waiting ones never removed).
- `code/src/config.ts`: `hubConfigured()` (flag, `BATON_HUB` / `BATON_TOKEN`, or the config file's hub or token).
- `code/src/cli.ts`: `baton handoff` uses the repository when no hub is set up or with `--local` (refuses `--local --hub`); `baton resume` with no name, with no hub set up, or with `--local` reads the repository, runs the same `resumeHandoff` (in place / rebuilt + tree hash), writes the brief for the receiving agent and records the pickup; `baton resume --list`. Hub path unchanged.
- `infra/try-handoff.mjs`: steps 1–5 now run with no hub (handoff, resume in place, resume in a worktree, Codex back to Claude Code, `--list`), then 6–7 start `baton up --local` as a stand-in hub and resume in a separate clone.
- README first screen: the two commands, no daemon; `baton up` only for a teammate or another machine. The demo intro sentence is unchanged (the demo e2e compares it with the README).

Tests: `code/test/local-handoff.test.ts` (7, no hub process anywhere): .git/baton contents and no git status change, no secrets or LEAK strings in the stored file; same-folder pickup as codex with AGENTS.md; worktree rebuild byte for byte; Codex back to Claude Code with CLAUDE.md; several handoffs (newest by default, by name, `name@1` in a fresh worktree, unknown name); a hub set up still takes the hub path, `--local` overrides; history trimming. On `1093f82`'s `cli.ts` and `config.ts` 6 of 7 fail (the history test only exercises the new module, which does not exist on main).

Gates (copy under the cache folder, load ~130–170): `npm run verify` exit 0 in 24.4 s (backend 110, frontend 72, code 101, DOM 7, UI e2e, App e2e, check:pack, typecheck, try); `npm run demo:static`, `node infra/check-demo.mjs frontend/dist-demo/site`, `npm run test:demo -w frontend` ok.

Not done: `baton_resume` (MCP) still reads the hub only; a local handoff cannot yet be promoted to a hub.
