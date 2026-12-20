# 2026-12-20 round 7d: `baton_resume` with no hub

Why: round 7c left one gap. With no hub, `baton handoff --from-session` keeps the handoff in `.git/baton/handoffs/` and `baton resume` picks it up, but a receiving agent (Codex, Claude Code) told to "resume the handoff" that calls the `baton_resume` MCP tool instead of the shell got "No space token configured".

What changed (branch `r7d/baton`, decision [017](../key_decisions/2026-12-20-017-same-machine-handoff-without-a-hub.md) updated):

- `code/src/local.ts`: `resumeLocal()`, the one local resume: find (newest waiting, name, `name@N`, id), check or rebuild byte for byte, record the pickup, write the brief. `baton resume` and `baton_resume` both call it, so result, brief and pickup record are the same code.
- `code/src/mcp.ts`: the stdio server checks `hubConfigured()` (the CLI's offline rule: flag, `BATON_HUB` / `BATON_TOKEN`, or the config file) at start and passes `local` to `buildServer`. The HTTP gateway is never local.
- `code/src/server.ts`: `baton_resume` takes the repository's handoff when no hub is set up or no `ref` is given (the CLI's rule; `ref` is now optional), from its `repo` argument. `baton_inbox` with no hub lists the handoffs waiting in `repo` (new, optional; default the server's folder). Tool descriptions and server instructions say so.
- `code/src/cli.ts`: uses `resumeLocal`; the local handoff output names `baton_resume` too.
- README, SKILL.md, CHANGELOG, STATUS.

Tests: `code/test/local-mcp.test.ts` (3, synthetic Claude Code session, no hub process): Codex over stdio (`--agent codex`, as `baton mcp-config` writes it) lists with `baton_inbox`, resumes in place with `baton_resume` and no `ref`, pickup recorded as alice/codex in `.git/baton`, nothing waiting afterwards, and the AGENTS.md brief is identical to `baton resume`'s; a worktree rebuild by `name@1`; with a hub set up, a named resume and the inbox still go to the hub. On `71b8793`'s sources the first two fail ("No space token configured"); the third is a guard and passes on both.

Gates (copy under the cache folder, load ~100): `npm run verify` exit 0 in 25.5 s (backend 110, frontend 72, code 104, DOM 7, UI e2e, App e2e, check:pack, typecheck, try); `npm run try` exit 0, 2.2 s.

Not done: a local handoff still cannot be promoted to a hub; `baton_fetch` / `baton_list` stay hub-only.
