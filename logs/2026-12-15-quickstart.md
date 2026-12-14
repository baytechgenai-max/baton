# 2026-12-15 — README quick start followed on a clean machine (D4 launch gate)

Agent `quickstart`, branch `ci/quickstart`, draft PR https://github.com/baytechgenai-max/baton/pull/1.
Closes the D4 item "README quick start followed from a clean machine" of
`vibe_mcp_apps/decision_logs/2026-12-12-portfolio-launch-strategy.md`.

## What was added

- `infra/quickstart-check.mjs` (how it works below). `infra/check-scripts.mjs` parses it (29 scripts).
- A `quickstart` job in `.github/workflows/ci.yml`: Node 20, `node infra/quickstart-check.mjs`.
- README: `<!-- quickstart -->` markers; the inline "`npm run demo` starts a throwaway hub" became
  a one-line code block; `baton join` now says how to run it from a checkout.

What the job runs, from the README, in order: `npm install`, `npm run build` (the placeholder
`git clone` line is skipped), `npm run hub` (left running, as "another terminal"),
`node code/dist/cli.js init 'my team'`, `node code/dist/cli.js mcp-config --client claude-code`,
`npm run demo` (left running). Checks:

1. The invite link `init` printed answers 200 with title "Baton".
2. Another user joins with that link: `node code/dist/cli.js join <invite>` with its own home
   directory (so its own `~/.baton`) prints `Joined space "my team"`.
3. The JSON `mcp-config` printed is started as an MCP client would start it: initialize, the ten
   tools, `baton_space` names "my team", and `baton_publish` then `baton_fetch` round-trip through
   the hub.
4. The demo link answers 200 with title "Baton".

## Results

First CI run on the PR (run 49369139982): `quickstart` passed in 19 s (6 README commands, 3 checks;
the join check was added after it); `docker` passed. Locally (install and build skipped, built
artifacts from main, `HOME` in a temp folder) all 4 checks passed.

Second run, after the runner update and this log: all jobs green again (quickstart 20 s with all 4 checks including the join, test 20 and 22, browser, docker).

## README bugs found

- "On another machine ... run `baton join <invite-url>`": `baton` is not on the PATH from a
  checkout, and the README only says `baton` is `node code/dist/cli.js` four sections later.
  Fixed in place: "(from a checkout: `node code/dist/cli.js join <invite-url>`)".

No command failed when followed literally on the fresh runner.

## How the check works

The commands come from the README, so the docs and CI cannot drift. The check script runs every
fenced code block that follows a `<!-- quickstart -->` line, line by line, in order, from the
repository root of a fresh checkout on a fresh `ubuntu-latest` runner, with the oldest supported
Node (20) and nothing cached:

- blank and `#` lines are skipped, and so is a `git clone` line (the checkout is the clone);
- commands the script lists as long-running (servers) start in the background, as in their own
  terminal; the script waits for the line that says each is ready (120 s at most) and stops the
  whole process group at the end (SIGTERM, SIGKILL after 5 s);
- every other command must exit 0 within 10 minutes; a missing marker, a server that exits early or
  a missing ready line fails the job.

Then it checks the result the way the README describes it, using the repository's own MCP SDK
(`@modelcontextprotocol/client`, resolved from the workspace that depends on it).
`--list` prints the commands it would run. `QUICKSTART_SKIP=<regex>` skips matching commands for a
local run on a machine that is already set up (used for the local runs below, never in CI).

The runner part of the script is identical in all four products (Vibe Atlas, TripCanvas,
FounderKit, Baton); only the README-specific part at the top differs.

## Limits

- The `npx <package>` lines cannot run until the packages are on npm; the job runs the documented
  from-checkout path instead. When the package is published, move the marker to the npx block.
- Ubuntu only. macOS and Windows runners are not used while the repositories are private.
- The job installs from the network, as a new user would, so a registry outage fails it.
