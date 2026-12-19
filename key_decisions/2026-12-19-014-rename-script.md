# 014 — The product can be renamed in one command (`scripts/rename.mjs`)

- **Status:** Accepted on branch `r4/baton` (2026-12-19, Claude, builder T4; pending owner review). Nothing is renamed: the owner picks the name ([010](./2026-12-15-010-npm-name-clash.md) stays open).
- **Record:** ADR 014
- **Builds on:** [010](./2026-12-15-010-npm-name-clash.md) (the npm name clash), [008](./2026-12-11-008-npm-packaging.md) (packaging)
- **Log:** [`../logs/2026-12-19-r4-rename-tls.md`](../logs/2026-12-19-r4-rename-tls.md)

## Context

Decision 010 left the name to the owner: four same-space projects are called Baton on npm and three install a `baton` command. Renaming by hand touches about 130 files and 1,450 lines (packages, commands, 11 MCP tool names, headers, 30-odd environment variables, the config directory, 300 CSS token uses, docs), and a missed spot shows up as a broken import or a test that still says "Baton". The rename should be a decision the owner can make in a minute, not a project.

## Decision

1. `node scripts/rename.mjs <name> [--display Name] [--npm-scope @scope] [--keep-env]` maps `Baton` / `baton` / `BATON` to the new name in every text file outside the dated records, moves `code/skills/baton/`, and with `--write` re-points the workspace links in `node_modules` so the checkout builds and tests without a network install. Without `--write` it is a dry run that prints every changed line (file, line number, before, after) and a summary by kind; `--summary` prints counts only.
2. **The old name is read from the root `package.json`**, so the script also renames a second time.
3. **The new name** is 2–31 lowercase letters or digits (it becomes part of identifiers, `NAME_` variables and `name_*` tool names, where a hyphen would break them). The script refuses a name that already appears in the files (it could not be told apart afterwards) or that contains the old one.
4. **Not renamed:** `logs/`, `reviews/`, `key_decisions/` and `STATUS.md` (dated records of what happened under the old name; links into them keep their file names); other projects' names that contain ours (`baton-cli`, `baton-ai`, `batonhq`); the deployed demo URL `baton-hub-demo.pages.dev`; binary files (screenshots, the demo video), which are listed as follow-ups. Text between `<!-- name-clash -->` and `<!-- /name-clash -->` (the four sentences that explain the clash) is removed, since the clash ends with the rename.
5. **`--npm-scope @x`** also scopes the three published packages (`@x/<name>-protocol`, `-hub`, `-agent`) in the manifests, `package-lock.json` (dependency keys, `node_modules/` paths, names; bin names stay), import specifiers, and `npm install` / `npx` commands; the private frontend workspace stays unscoped. Bare mentions of `<name>-hub` stay unscoped because that is also the hub's command; the script counts them so they get one read. `infra/check-pack.mjs` and `infra/check-version.mjs` now read package names from the manifests instead of hard-coding them, so they keep checking after a scope change.
6. **The environment prefix is renamed** (`BATON_` → `<NAME>_`) by default. That is safe today because nothing is published or deployed with it: every place that sets one (Dockerfile, compose files, `fly.toml`, `render.yaml`, CI, tests) is in the repository and is renamed in the same pass. Once hubs run outside the repository with `BATON_` settings, a rename would silently drop them; then use `--keep-env` (or teach the code to read both prefixes). The same goes for `~/.baton/`: existing local configs are not moved; the script says to copy the directory.

## Proof (2026-12-19)

On `/tmp` copies of this branch (never the repository): `rename.mjs relayx --write` changed 132 files and 1,460 lines and moved one path; `npm run verify` then passed (backend 109, frontend 70, code 61, gallery DOM 7, web UI e2e, MCP App e2e, `check:pack`, typecheck with 32 scripts). The only `baton` left outside the records is the live demo URL. `rename.mjs relayx --display RelayX --npm-scope @acme --write` also passed `npm run verify` (see the log for the numbers).

## Consequences

- Easier: the owner chooses a name; one command, `npm run verify`, review the diff, commit.
- Harder: a new file that mentions an external project whose name contains ours has to add it to the protected list in the script (or wrap the sentence in `name-clash` markers).

## Not done

The npm names, GitHub org and a web search for the chosen name must be checked by hand (no network here). The screenshots, demo GIF/MP4 and the deployed static demo show the old name and have to be re-recorded and redeployed.
