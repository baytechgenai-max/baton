# 2026-12-20 round 8c: Baton without a clone (`npx -y github:...#main`)

Branch `r8c/baton`. Goal: someone with only Node 20+ and git runs the handoff, the resume and the
MCP server straight from the public repository, nothing on npm, as Vibe Atlas and mcp-app-check do.

## What the root package exposes

- `bin`: `baton` -> `code/dist/cli.js`, `baton-mcp` -> `code/dist/mcp.js`. npx runs `baton` for
  `npx -y github:baytechgenai-max/baton#main <command>` (the bin named like the package);
  `npx -y -p github:baytechgenai-max/baton#main baton-mcp` runs the other.
- `files`: the built `.js` of `code/dist` and `backend/dist`, the two single-file UIs
  (`code/dist/ui/mcp-app.html`, `backend/dist/ui/index.html`) and `code/skills`. No sources, tests,
  maps or declarations.
- `dependencies`: the five third-party packages those builds import (`@hono/node-server`,
  `@modelcontextprotocol/ext-apps`, `@modelcontextprotocol/server`, `hono`, `zod`); npm adds the
  required peers of ext-apps. Same ranges as the workspaces; the lockfile only gains the root entry.
- `prepare`: `infra/git-install-prepare.mjs`. Only when npm prepares a git dependency
  (`_PACOTE_NO_PREPARE_`) or `BATON_PREPARE=1`: tsc for backend and code, the two vite builds
  (no frontend type check), `infra/bundle-ui.mjs`. A clone's `npm ci` does nothing more than
  before (0.04 s). The build's output goes to the install's log, not npx's stdout, so an agent's
  first `baton-mcp` start sees only JSON-RPC (checked).
- `baton up` imports `baton-hub`; installed from git there is one package, so `code/src/up.ts`
  falls back to `../../backend/dist/index.js` beside the CLI when (and only when) `baton-hub`
  itself is the missing module.

## Measured (macOS laptop, load average 31 to 37 from other agents, `nice -n 10`, empty npm cache, `git+file` URL of the commit)

| | Node 20.19.4, npm 10.8.2 | Node 24.22.0, npm 11.19.1 |
| --- | --- | --- |
| First `handoff --from-session` (clone, install, build, pack, install, run) | 13.4 s, 11.4 s | 9.9 s, 10.2 s |
| `resume` after it (cached) | 2.5 s | 2.4 s |
| `baton-mcp` first start by short hash, separate empty cache, to `tools/list` | 10.6 s | 13.5 s |
| Installed (`_npx/<hash>/node_modules`) | 28.2 MB, 20 packages | 28.2 MB, 20 packages |
| of which Baton itself | 31 files, 0.7 MB | 31 files, 0.7 MB |
| npm cache after the first install | 97.8 MB | 97.8 MB |

The largest dependencies: `@modelcontextprotocol/server` 8.7 MB, `@modelcontextprotocol/client`
8.3 MB (a required peer of ext-apps), `zod` 8.3 MB, `hono` 2.9 MB, `@opentelemetry/api` 2.6 MB.
The npm cache also holds what the clone's build needs (TypeScript, vite, playwright-core's JS).

## Checks

- `npm run check:git-install` (`infra/git-install-check.mjs`, POSIX): from an empty npm cache and
  sandboxed config folders (synthetic Claude Code session, no real agent), the first
  `npx -y <commit> handoff --from-session --yes` hands off with no hub, `npx ... resume` picks it
  up in place byte for byte with the AGENTS.md brief, the install holds the builds only,
  `npx -y -p <short hash> baton-mcp` from another empty cache answers over stdio with nothing else
  on stdout, serves the built gallery (276 KB) and `baton_list` lists the handoff with no hub, and
  `node infra/try-handoff.mjs --cli <installed cli.js>` (the whole `npm run try`, hub steps
  included) passes. 7 of 7 on Node 20 and 24.
- CI: a `git-install` job (ubuntu Node 20 and 24, macOS Node 24), with no `npm ci` before it.
- The short hash `#<7 hex>` installs on npm 10 (the full 40-character hash does not, from GitHub).
- Gates on Node 24 from a copy under `~/.cache`: `npm run verify` (9 checks, 14.9 s), `npm run try`,
  `npm run demo:static` + `node infra/check-demo.mjs frontend/dist-demo/site` + `npm run test:demo -w frontend`.

## Not checked here

`github:` itself (GitHub serves a tarball, not a clone) waits for the push; Vibe Atlas uses the same
mechanism from GitHub. Windows is not in the `git-install` job (the check stops npx by its process
group).
