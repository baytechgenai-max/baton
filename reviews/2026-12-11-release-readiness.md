# Release readiness — 0.1.0 npm packages (rehearsal, local only)

- **Date:** 2026-12-11 (loop 5)
- **Scope:** `baton-protocol`, `baton-hub` and `baton-agent` at 0.1.0, as `npm pack` builds them from this checkout. Nothing was published and nothing went over the network. No Docker command was run.
- **Method:**
  - `npm run check:pack` checks the contents and dependency declarations (`infra/check-pack.mjs`, now in `verify` and CI).
  - `npm run release:rehearse` installs the three tarballs into an empty temporary directory with `npm install --offline` and runs the installed binaries.
  - Every README command that runs locally was run against fresh data (section 4).
- **Status:** Open. The packages are ready as artifacts. The owner decided the section 3 items on 2026-12-11; publishing waits on the GitHub organization name and the pre-publish steps below. **Updated 2026-12-15 (section 5):** every item that needs neither the network nor an npm login is done.
- **Decision record:** [008](../key_decisions/2026-12-11-008-npm-packaging.md).

## 1. Ready

| Check | Evidence |
| --- | --- |
| Tarball contents | `baton-protocol` 4 files (4.2 KB packed); `baton-hub` 20 files (56.9 KB packed, 186.6 KB unpacked); `baton-agent` 25 files (100.5 KB packed, 362.2 KB unpacked). Only `dist/`, `skills/`, README, LICENSE and package.json; no tests, fixtures, sources, tsconfig or maps (`check:pack`). |
| LICENSE in every tarball | Added `protocol/`, `backend/` and `code/LICENSE`, byte copies of the root MIT license. The check compares bytes. **Was missing from all three.** |
| README for the npm page | New `backend/README.md` and `code/README.md`. In `protocol/README.md`, the stale line that said the frontend did not use the package yet was corrected. **Hub and agent had none.** |
| Runtime dependencies | Every import in the shipped `.js`/`.d.ts` files is declared, and every declared dependency is imported. **`baton-agent` declared `baton-hub` and `@modelcontextprotocol/client`, which only its tests use**; both are now devDependencies (package.json and the lockfile's `code` entry; `npm ls --all` clean). |
| `baton-protocol` dependency | `baton-hub` and `baton-agent` both declare `"baton-protocol": "0.1.0"` as a runtime dependency (their `.d.ts` files import it), pinned to the workspace version. `baton-protocol` has no dependencies. |
| `types` resolve | A consumer project (`module: nodenext`, `strict`) imports types from all three installed packages and typechecks (`release:rehearse`). |
| Bins | `baton`, `baton-mcp` and `baton-hub` are in the tarballs, start with `#!/usr/bin/env node`, and run after install. |
| Offline install | The three tarballs, plus the third-party runtime closure tarred from this repository's `node_modules` (18 packages), install with `--offline` in 1.4–1.5 s: 21 packages. |
| Installed smoke | `baton --help` and `baton-hub --help` print their usage. `baton-hub --port 0` serves the bundled web UI at `/` (59 KB page). `baton init`, `push` and `pull` round-trip the bytes. `baton-mcp` over stdio answers initialize (`baton 0.1.0`) and tools/list (10 tools), and a `baton_fetch` returns the published note. |
| Bundled UIs present | The check requires `dist/ui/index.html` in `baton-hub` and `dist/ui/mcp-app.html` and `skills/baton/SKILL.md` in `baton-agent`. Removing the hub's UI fails it. The UIs are copied in by the root build only, so a package built alone would otherwise pack without them. |
| npm warnings | `npm pack --dry-run` prints none for any of the three. |
| `engines` | `node >=20` on the hub and the agent. The protocol package is types only and declares none. |
| Gate and CI | `verify` runs `check:pack` after the build, and `typecheck` parses every hand-run script (`check-scripts.mjs`). CI runs `check:pack` and now `test:browser`; before, CI skipped the gallery DOM suite. |

## 2. Blocked here (environment, not the packages)

| Item | Why blocked | What to run when unblocked |
| --- | --- | --- |
| Install from the registry | No network (owner: skip verification needing web access); the packages are not published. The local npm cache does not hold most of the third-party tarballs (`ENOTCACHED` for `cross-spawn`, then `@modelcontextprotocol/server`), so the rehearsal vendors them from `node_modules`. It therefore installs the lockfile's versions, not the newest the `^` ranges allow. | In an empty directory with network: `npm install <the three .tgz>`, then `node infra/check-pack.mjs --install` without `--vendor`. |
| Docker image | No Docker commands (the Colima VM's disk is 99% full). The image has not been rebuilt since the `protocol/` copy lines were added. | `docker build -f infra/Dockerfile .`, then `node infra/smoke.mjs <hub> <mcp>` against it. |
| Windows | No Windows machine. `check-pack.mjs` uses `npm.cmd` there; the vendored tarring uses `tar -s`, which bsdtar on Windows 10+ supports, but it has not run. | `npm run release:rehearse` on Windows. |
| Name availability | `baton-hub`, `baton-agent` and `baton-protocol` were not checked on the registry (network). | `npm view <name>` for each. |
| Real chat hosts | The in-chat gallery is verified through the official App Bridge, not inside each host. | Out of scope for packaging. |

## 3. Owner decisions (2026-12-11)

The owner answered every question in this section on 2026-12-11, except the GitHub organization name.

| Question | Decision |
| --- | --- |
| **Repository metadata** (`repository`, `homepage`, `bugs`, `author`; the README's `git clone`) | Each product gets its own repository under a GitHub organization. `author` is "Baton contributors". **Pending: the organization name.** Until then the three package.json files and the README use the placeholder `ORG-NAME-TBD`; `check:pack` warns, and `node infra/check-pack.mjs --release` fails. This is the only remaining metadata blocker. |
| **Publish `baton-protocol` at 0.1** ([004](../key_decisions/2026-12-11-004-protocol-package.md)) | Yes: all three together, protocol first. |
| **Package names** (unscoped `baton-*` vs a scope) | Follows from the organization name; check availability with `npm view` at that point. |
| **`@modelcontextprotocol/ext-apps` requires `@modelcontextprotocol/client` as a peer** | Live with it for 0.1. |
| **Copyright holder** | "Baton contributors" in every LICENSE (root and the three package copies, byte-identical, checked by `check:pack`) and in `author`. |
| **CHANGELOG and a release tag** | Not an owner decision: write `CHANGELOG.md` with the 0.1.0 entry at publish time. |
| **Gateway body cap** | Keep the MCP SDK's 4 MB for remote clients, documented next to the hub's 25 MB in `README.md`, `docs/hosting.md` and `docs/api.md`; local agents publish files directly. |
| **The publish step** | From CI with `--provenance` after a green `verify` and `check-pack.mjs --release`, with 2FA on the npm account; never from a workspace alone (the UIs are bundled by the root build, and `check:pack` fails without them). The CI publish job is not written yet. |

## 4. README commands run locally (loop 5)

The commands ran from this checkout with a temporary `BATON_CONFIG` (the owner's `~/.baton/config.json` was not touched) and ports 18787/18788:

- `npm run build`
- `npm run hub` with `PORT=18787`
- `node code/dist/cli.js init 'my team'`
- `mcp-config --client` for `claude-code`, `codex`, `cursor` and `vscode`
- `node data/seed.mjs <hub>`
- `push`, `pull`, `ls`, `whoami`, `history`, `inbox`, `ack`, `share` and `share --revoke`, `watch` (a live publish shown) and `rm`
- `node code/dist/mcp.js --http --port 18788`, `mcp-config --remote`, and an HTTP `tools/list` (10 tools)
- `node infra/smoke.mjs <hub> <mcp>`
- `npm run demo`
- `node infra/bench.mjs 10000`, `node infra/bench-mcp.mjs 200`, `node infra/soak.mjs 60`

All passed, except `infra/smoke.mjs`: **it did not parse** (`Identifier 'tools' has already been declared`) since a loop-2 edit, and nothing ran it. It is fixed, it passes against the local hub and gateway, and `check-scripts.mjs` now parses every such script in the gate.

Not run: `npm install` (network), `npm run demo:video` (ffmpeg recording, not needed for this review), and the Docker, Fly and Render recipes.

`npm run hub` left `data/hub/` with the README-run spaces. It is the documented, git-ignored default storage. Removing it was blocked by the permission system, so it remains.

## 5. Update 2026-12-15 (overnight launch run)

Done here, without the network or an npm login:

| Item | Result |
| --- | --- |
| `CHANGELOG.md` with the 0.1.0 entry | Written, marked "unreleased" (section 3 said to write it at publish time; writing it now lets the publish job check it). |
| The CI publish job | `.github/workflows/release.yml`: on a `v*` tag (or by hand, `dry_run` by default), in the `npm` environment, Node 22: `npm ci`, `npm run verify`, `check-pack.mjs --release`, `check-version.mjs <tag>`, `npm run release:rehearse`, then `npm publish --provenance --access public` for `protocol`, `backend`, `code` in that order, with `NODE_AUTH_TOKEN` from the `NPM_TOKEN` secret. Parsed as YAML; not run (no GitHub Actions run from here). |
| Version guard | `infra/check-version.mjs [tag]`: one version in the root and the four workspaces, `baton-protocol` pinned at it, a CHANGELOG section for it, and the tag naming it. In `check:pack`, so in `verify` and CI. Three planted faults (a tag, a missing CHANGELOG, a pin) each failed it. |
| Replacing `ORG-NAME-TBD` | `infra/set-org.mjs <org> [--write]` replaces the placeholder in the three package.json files and the README's clone line (10 places), dry run by default. Tried with `example-org`: before, `check-pack.mjs --release` exited 1; after, 0; the files were restored. The org name itself is still the owner's. |
| `npm run release:rehearse` | Pass (2026-12-15): 21 packages offline in 8.1 s; `baton --help`, `baton-hub` serving the UI (56.4 KB), `init`/`push`/`pull`, `baton-mcp` (10 tools, a fetch), consumer typecheck. |
| A demo anyone can open | https://baton-hub-demo.pages.dev/ (decision [009](../key_decisions/2026-12-15-009-static-web-demo.md)); linked from the README. |

Still blocked, and why:

- **Organization name** (owner). The private repository now sits at `baytechgenai-max/baton` for the launch run; whether that account is the final home is not decided here. When it is: `node infra/set-org.mjs <org> --write`, commit, and `check-pack.mjs --release` passes.
- **Provenance needs a public repository.** npm only accepts `--provenance` from a public source repository, so the first publish waits until the repository is public (owner), or drops `--provenance` (an owner decision against 008).
- **npm account and token** (owner): 2FA on, an automation or granular token as `NPM_TOKEN` in the `npm` environment, reviewers on that environment.
- **Network:** a registry install of the tarballs and `npm view` for the three names (section 2).
- **Docker and Windows:** unchanged (section 2).

## Recommendation

The three packages are ready to publish as artifacts. Before `npm publish`: replace `ORG-NAME-TBD` once the GitHub organization is named (`node infra/set-org.mjs <org> --write`), make the repository public, check the names, run the registry install (section 2, first row) on a clean machine, and rebuild the Docker image. Then push a `v0.1.0` tag: `.github/workflows/release.yml` publishes all three together, protocol first (run it once by hand with `dry_run` before).
