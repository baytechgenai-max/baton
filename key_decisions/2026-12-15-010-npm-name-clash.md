# 010 — The "baton" name is taken on npm (for the owner to decide)

- **Status:** Proposed (2026-12-15, written by Claude for the owner; nothing renamed). The owner decides.
- **Record:** ADR 010
- **Log:** [`../logs/2026-12-15-claims-fix.md`](../logs/2026-12-15-claims-fix.md)
- **Source:** the claims audit of 2026-12-15 (section 0 #4 and section 4), rechecked against the npm registry on 2026-12-15 at about 04:15 HKT.
- **Builds on:** [008](./2026-12-11-008-npm-packaging.md) (npm packaging; the package scope follows from the GitHub org name)

## Context

Baton plans to publish three packages: `baton-protocol`, `baton-hub` and `baton-agent`. `baton-agent` installs two commands, `baton` (the CLI) and `baton-mcp` (the MCP server). None of the three package names is registered (the registry returns 404 for each).

These related names already exist on npm, owned by other people:

| npm package | Latest | Published | Description (from the registry) | Installs a command | Downloads, last month |
| --- | --- | --- | --- | --- | --- |
| `baton` | 0.0.0 | 2013-04-25 | "An orchestration tool powered by conservatory". Unrelated, inactive. | none | 75 |
| `baton-mcp` | 0.2.0 | 2026-07-07 | "BATON — hand off AI work with a signed verification receipt …, over MCP". **The same problem space as ours.** | `baton-watch` | 208 |
| `baton-cli` | 0.6.2 | 2026-03-15 | "Git-backed session handoff for Claude Code". **Same space.** | `baton` | 175 |
| `baton-ai` | 0.3.1 | 2026-09-28 | "Pass your Claude Code or Codex session to the next agent …". **Same space.** | `baton` | 45 |
| `batonhq` | 0.2.4 | 2026-08-27 | "Hand a unit of coding work from one AI agent to another — plan on your expensive agent, pass the baton to your cheap one." **Same space.** | `baton` | 85 |

Their repositories (from the package metadata) are also named `baton` on GitHub, under other accounts.

## Why it matters

1. **The `baton` command collides.** `baton-cli`, `baton-ai` and `batonhq` all install a `baton` command. A user who has any of them installed gets a clash with `baton-agent`'s `baton`. Whichever was installed last wins.
2. **`baton-mcp` is the name of our MCP server command and of a competing package.** A user who reads "run `baton-mcp`" and types `npx baton-mcp` runs the other project's code.
3. **Search and word of mouth.** Four active projects describe themselves as agent handoff tools called Baton. A launch post titled "Baton" will be confused with them, and they had the name first.
4. **The bare `baton` package** is unrelated and inactive. It only matters for people who type `npm install baton` by habit.

## What was done now (no rename)

- The README says that `baton` is the command `baton-agent` installs after the npm release, and that it is not the `baton` package on npm. From a checkout it is `node code/dist/cli.js`.
- The package READMEs say the packages are not on npm yet, mark the install commands "after the npm release", and say the packages named `baton`, `baton-mcp`, `baton-cli` and `baton-ai` are other projects.
- The launch drafts use `node code/dist/cli.js` and carry an owner note to decide the name before posting.
- Audit and checks before this record named only `baton`, `baton-mcp` and `baton-cli`; `baton-ai` was found while writing it, and `batonhq` in the second claims check (registry lookup 2026-12-15 about 05:00 HKT; downloads are for 2026-11-14 to 2026-12-13).

## Options

| Option | What changes | Cost | Risk left |
| --- | --- | --- | --- |
| **A. Keep "Baton", publish under a scope** (for example `@<org>/baton-hub`, `@<org>/baton-agent`, `@<org>/baton-protocol`) | Package names only; the org name is still open (decision log N4). Commands stay `baton` and `baton-mcp` | Small: `set-org.mjs` style rename of three `name` fields plus docs | The `baton` command still collides with `baton-cli`, `baton-ai` and `batonhq`; `baton-mcp` as a command name still invites `npx baton-mcp` |
| **B. Keep "Baton", rename the commands** (for example `batonhub` / `baton-hub-mcp`, or a short distinct CLI name) together with A | Commands, docs, tests that spawn them, `mcp-config` output | Medium: the CLI and MCP tests, the quick start check, every doc | Brand confusion with four same-space projects remains |
| **C. Rename the product** before launch | Everything: name, packages, commands, demo site, docs | Largest, but cheapest now (private repo, nothing published, no users) | Lowest; needs a name checked on npm, GitHub and search first |
| **D. Ship as is** (unscoped `baton-hub`, `baton-agent`, `baton-protocol`) | Nothing | None now | All four points above; also the three names are unregistered today, so someone could take them first |

Whatever is chosen: reserve the final package names (or the scope) on npm before the repository goes public, so nobody can register them in between (claims audit section 0 #2).

## Open question for the owner

Which option? If A or B: which npm scope (it follows from the GitHub org name)? If C: the new name.
