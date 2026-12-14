# 008 — npm packaging contract for `baton-protocol`, `baton-hub` and `baton-agent`

- **Status:** Accepted (2026-12-11, owner; implemented and in the gate).
- **Decision:** Accepted, with the release answers from the [release-readiness review](../reviews/2026-12-11-release-readiness.md): live with `@modelcontextprotocol/ext-apps` pulling in the MCP client; publish from CI with provenance after a green `verify`, with 2FA; the copyright holder is "Baton contributors"; each product gets its own repository under a GitHub organization. The organization name is not chosen yet, so `repository`, `homepage` and `bugs` hold the placeholder `ORG-NAME-TBD`; `check:pack` warns about it, and `check-pack.mjs --release` (for the publish job) fails on it.
- **Record:** ADR 008
- **Stream:** engine, loop 5 (log: [`../logs/2026-12-11-loop5.md`](../logs/2026-12-11-loop5.md))
- **Builds on:** [004](./2026-12-11-004-protocol-package.md) (the protocol package; publishing it at 0.1 was accepted on 2026-12-11)

## Context

Nothing had ever been packed. The loop-5 release rehearsal (`npm pack` each workspace, install the tarballs offline into an empty directory, run the binaries) found three bugs that the gate could not see, because the gate only ran code from the checkout:

1. **No LICENSE in any tarball.** npm adds `LICENSE` only from the package's own directory, and the only copy was at the repository root.
2. **No README in `baton-hub` or `baton-agent`**, so the npm page would be empty.
3. **`baton-agent` declared `baton-hub` and `@modelcontextprotocol/client` as runtime dependencies.** Only its tests import them. Installing the agent would have pulled in the whole hub, and the dependency would have had to be published first.

Separately, `infra/smoke.mjs`, the deployment check the README recommends, had not parsed since a loop-2 edit, because nothing ever runs it.

## Decision

1. **Each publishable workspace carries its own `LICENSE`** (a byte copy of the root one) **and a `README.md`** written for the npm page.
2. **A runtime dependency is something the shipped files import.** That includes `.d.ts` files, because consumers' type checks need them. Everything else is a devDependency. A dependency on a sibling workspace pins its exact version.
3. **`infra/check-pack.mjs` (`npm run check:pack`) enforces this, in `npm run verify` and in CI.** For each package it reads `npm pack --dry-run --json` and checks:
   - the required files are present: README, LICENSE, the bundled UI for `baton-hub` and `baton-agent`, and the Agent Skill;
   - no tests, fixtures, sources, tsconfig or source maps are shipped;
   - every entry point and `bin` target is in the tarball, and each bin has a shebang;
   - every import is declared, and every declared dependency is imported.
4. **`npm run release:rehearse` (`check-pack.mjs --install --vendor`) is the pre-publish rehearsal.** It packs, installs the three tarballs with `npm install --offline` into a temporary directory, and runs the installed packages:
   - `baton --help` and `baton-hub --help`;
   - a hub that serves the bundled UI;
   - `baton init`, `push` and `pull`;
   - `baton-mcp` over stdio: initialize, tools/list and a `baton_fetch`;
   - a consumer project's type check against all three packages' declarations.

   `--vendor` tars the third-party runtime closure from the repository's `node_modules`, so the rehearsal needs neither the network nor a warm npm cache. It is not in the gate, because it takes about 10 s and spawns servers.
5. **`infra/check-scripts.mjs` parses every hand-run script** (`infra/`, `data/`, `frontend/e2e/`, workspace `scripts/`) with `node --check`, as part of `npm run typecheck`.
6. **Package metadata (added 2026-12-11, owner decisions).** Each publishable `package.json` declares `author` ("Baton contributors"), `repository` (with its `directory`), `homepage` and `bugs`, and `check:pack` fails if one is missing. Until the GitHub organization is named, the URLs use the placeholder `ORG-NAME-TBD`: `check:pack` prints a warning, and `node infra/check-pack.mjs --release` fails, so the CI publish job must run that before `npm publish`.

## Consequences

- Easier: a packaging regression fails `verify`, with the file or dependency named. Every rule was mutation-checked: restoring the old `code/package.json` and removing `code/LICENSE` gave three named failures, and removing the hub's bundled UI gave one.
- Easier: `baton-agent` no longer brings the hub with it, and can be published without the hub being on npm first. The three packages installed together come to 21 packages. The hub's own dependencies (`hono`, `@hono/node-server`) are needed by the agent's gateway anyway, so the saving is the hub package and its publishing order.
- Harder: three LICENSE copies must stay identical to the root one. The check compares bytes, so drift fails the gate.
- Unchanged: the workspaces, the build and the runtime behaviour.

## Risks and mitigations

- **The vendored rehearsal installs the versions in this repository's lockfile, not the newest versions the `^` ranges allow.** A registry install could resolve newer versions. Mitigation: run `npm install` from the registry in a clean directory once, right before publishing (the review lists it as blocked here).
- **The import scan is a regular expression over compiled output.** A dynamic `import(variable)` or a `require` would be missed. Neither exists in the shipped code, and the `--install` rehearsal would catch a missing package at runtime.
- **`@modelcontextprotocol/ext-apps` declares `@modelcontextprotocol/client` as a required peer.** npm therefore installs the client, with `cross-spawn`, `jose`, `eventsource`, `eventsource-parser`, `pkce-challenge` and their dependencies, even though `baton-agent` never loads it at runtime. That is upstream's declaration. The options are recorded in the review.

## Open questions

None for this record. Publishing questions were answered on 2026-12-11 (see the Decision line above) except the GitHub organization name, which the [release-readiness review](../reviews/2026-12-11-release-readiness.md) tracks.

## Links

- Code: `infra/check-pack.mjs`, `infra/check-scripts.mjs`, the root `package.json` scripts `check:pack`, `release:rehearse` and `verify`, `.github/workflows/ci.yml`, `protocol/LICENSE`, `backend/LICENSE`, `backend/README.md`, `code/LICENSE`, `code/README.md`, `code/package.json`, `package-lock.json` (the `code` entry).
- Review: [`../reviews/2026-12-11-release-readiness.md`](../reviews/2026-12-11-release-readiness.md).
