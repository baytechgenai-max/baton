# 2026-12-24 round 34: one screen — where am I? — `baton status` (branch `r34/baton-status`)

Baton already knows who you are (`baton whoami`), what is waiting (`baton inbox`), what this
repository keeps (`.git/baton/handoffs`), what bundles were exported (`baton export`) and what
sessions ran here (`baton timeline`, `baton stats`). This round puts those on one screen:
`baton status [--repo DIR] [--json]`, read-only and quick.

## What landed

- `code/src/status.ts` (new):
  - `STATUS_LIMITS`: `hubTimeoutMs: 2000`, `inboxItems: 3`, `sessionsRead: 5`, `name: 100`.
  - `hubStatus(c, timeoutMs = 2000)`: asks the hub in one round — `/v1/space` (as `baton whoami`
    reads it), `/v1/inbox` and `/v1/artifacts?limit=500` (the open-handoff listing `baton inbox`
    and `baton join` also read) — sent together with `Promise.allSettled`, each request with
    `timeoutMs` (2 s by default). Never throws: an HTTP answer (even 401/403) counts as
    `reachable: true` with no space/inbox; a refused connection, a timeout or a pinned-certificate
    failure is `reachable: false`. Without a token there is nothing to read, so one unauthenticated
    `/v1/hub` probe says whether the hub answers. Returns `{ reachable, space, inbox }`.
  - The inbox merges the hub's inbox with open handoffs (`ack_count === 0`, not by you) addressed
    to one of your other agents or machines (`<user>/...`, `<user>@...`), exactly as
    `waitingFor` in `code/src/cli.ts` does for `baton inbox` and `baton join`; `count` is
    `max(merged.length, inbox.total)` and `items` are the newest three `{ name, version, from,
    created_at }` by `created_at`, newest first.
  - `localStatus(repoDir)`: reads the repository handoffs (`listLocal`; outside a git checkout 0),
    the waiting ones (`waiting(h)`: not picked up, not sent) for the repository inbox, the
    exported bundles (`countExportedBundles`: regular `*.baton.json` files at the top of the
    folder; imported bundles in `.git/baton/sessions` are not counted) and the newest session.
  - `newestSession(repoDir)`: the folder's sessions found as `baton timeline` finds them
    (`findSessions`); the first `sessionsRead` newest-written transcripts are read for their own
    start/end (falling back to the file's last write), plus sessions kept as bundles in the
    repository (`listBundles`, start/end, falling back to the bundle's `created_at`). The newest
    by that time wins; returns `{ agent, label, time }` (ISO) or `null`.
  - `hasBatonConfig(flags, env)`: true when a flag, a `BATON_*` variable or the config file names a
    hub or an identity. False → the text output starts with
    `No Baton config yet: run \`baton up --local\` for this machine, or \`baton join <invite-url>\` for a shared space.`
    (text only; `--json` keeps its shape).
  - `buildStatus(parts)`: the report in JSON key order — `whoami` `{ user, agent, machine, space }`,
    `hub` `{ address, reachable }`, `inbox` `{ count, items }`, `repoHandoffs`, `bundles`,
    `latestSession` (`{ agent, label, time } | null`). Names, identities, the space name and the
    hub address are masked and capped as in the brief and the timeline (`maskSecrets`,
    `capForMasking`).
  - `renderStatus(report, { inboxFrom, noConfig })`: one short labelled line per fact:
    ```
    You: alice/claude-code@a1
    Space: team space
    Hub: http://192.168.1.20:8787 (reachable)
    Waiting for you: 2 handoffs (handoff/for-alice, handoff/second)
    Repository handoffs: 1 (in .git/baton)
    Bundles: 1 exported in this folder
    Latest session: Claude Code, 2026-12-19 09:00 UTC
    ```
    `Space` is the name, `none` (no hub) or `unknown` (hub set up but no answer); `Hub` is the
    address with `reachable` / `unreachable`, or `no hub`; `Waiting for you` says `in this
    repository` when the inbox came from the repository, lists the newest three names and `+N more`
    past them; `Latest session` is `none` with no sessions and `time unknown` without a time.
- `code/src/cli.ts`:
  - `baton status [--repo DIR] [--json]` beside `whoami`. Uses `client()` for the config (so
    `--user`, `--agent`, `--machine`, `--hub`, `--token`, `--pin` and the `BATON_*` variables work
    as everywhere), `hubConfigured` to tell "no hub" from "hub set up", `hubStatus` for the hub
    round, `localStatus` for the folder and `buildStatus` / `renderStatus` for the output. When the
    hub is not reachable (or answered with no inbox) the inbox falls back to the repository's
    waiting handoffs. Help block added under `whoami`.
  - Nothing is written, imported, published or acknowledged.
- `code/src/index.ts`: exports `STATUS_LIMITS`, `hubStatus`, `localStatus`, `newestSession`,
  `countExportedBundles`, `buildStatus`, `renderStatus`, `hasBatonConfig` and the status types.
- Docs: README intro sentence, a `## Where am I?` section (example, lines, the hub round and its
  2 s cutoff, where the inbox / repo count / bundles / latest session come from, read-only, the
  JSON shape, the no-config hint) and a `baton status` block in the CLI list; `code/README.md` CLI
  line; CHANGELOG's `baton-agent` list; STATUS.md's round-34 row.
- `code/test/status.test.ts`: 14 tests (4 unit + 10 real CLI):
  - `hubStatus` against a fake hub fetch: one round of three requests (space, inbox, listing), each
    with a timeout signal; open handoffs for `alice/codex` / `alice@a1` counted, acked / other
    people's / one's own not; count and newest three; 401/403 → reachable with no space or inbox;
    refused connection → unreachable; a hub that never answers cut off at the timeout (50 ms in
    the unit test, all three requests aborted, returns fast); no token → one `/v1/hub` probe.
  - `renderStatus` exact lines for a reachable hub, a repository inbox with `+N more`, an
    unreachable hub, `time unknown`, `none`, and the no-config hint first; `buildStatus` key order
    and sub-shapes, inbox capped at three, a secret in a handoff name masked; `hasBatonConfig` with
    flags, `BATON_*`, the config file and none.
  - CLI, scratch `HOME` and git identity so no real config or agent store is read:
    - a temp repository with a repository handoff (`baton handoff --from-session --yes`), an
      exported bundle (`baton export`) and a Claude Code session, config `{ user, agent, machine }`
      and no hub: exact text lines, whoami from config, repo handoff count, inbox from repo,
      bundle count (files that only look like bundles not counted), newest session, `--repo` from
      another folder; read-only (work tree unchanged, handoff still waiting);
    - `--json` exact top-level and nested keys and values;
    - a real hub (`startHub`): space name, `reachable`, inbox count 3 (two to carol's identity, one
      to `carol/codex`, plus an acked one, one for someone else and one carol sent herself, all
      excluded), newest three names, read-only on the hub;
    - a closed port: still prints, `unreachable`, `Space: unknown`, inbox from the repository, in
      text and `--json`;
    - a hub that accepts the connection and never answers: cut off after 2 s (1.5 s ≤ ms < 8 s) and
      still prints;
    - no config at all: the hint line first, the rest of the screen, `--json` unchanged; a folder
      that is not a repository with no sessions: zeros and `Latest session: none`;
    - the newest session across agents (Codex at 10:00 over Claude Code at 09:00), a session kept
      only as an imported bundle (not counted as an exported bundle), `--user`/`--agent`/
      `--machine` flags, `--hub` with no token, and `--help`.

## Design notes

- **One round, 2 s.** `baton status` sends its hub requests together (`Promise.allSettled`) and
  each one is capped at 2 s, so the whole command waits at most 2 s on the hub, whether it answers,
  refuses the token, is closed or accepts the connection and stays silent. There is no long-poll
  and no retry. The folder (repository handoffs, exported bundles, newest session) is read while
  the hub is asked, so a slow hub does not add to the local work. The space call is the same one
  `baton whoami` makes; the inbox call is the one `baton inbox` makes; the listing is the one
  `baton inbox` / `baton join` read so handoffs for your other agents count as yours.
- **Where the inbox comes from.** The hub when it is reachable and answered the inbox; otherwise
  the repository's waiting handoffs (`waiting(h)`). `Waiting for you` says `in this repository`
  when it came from the repository.
- **Bundles.** Exported bundles are `*.baton.json` regular files at the top of `--repo DIR` (the
  name `baton export --out FILE.baton.json` documents); imported bundles live in
  `.git/baton/sessions` and are not counted. A bundle imported into the repository still counts as
  a session for `Latest session`.
- **Latest session.** Same sessions as `baton timeline` / `baton stats` (every agent Baton reads,
  plus bundle-only sessions), so the screen agrees with them; only the newest-written few
  transcripts are read, so it stays quick.
- **Privacy.** Names, identities, the space name and the hub address are masked (`maskSecrets`)
  and capped before printing, as in the brief and the timeline; no prompt, command line, title,
  session id, handoff note or bundle content is shown.

## Gates (cache copy `~/.cache/vibe-r13/r34-baton-status`, Node 24.22.0, `nice -n 19`)

- `npm run typecheck`: pass (exit 0; `check-scripts: 42 scripts parse`).
- `npm run build`: pass (exit 0; backend, frontend, code, bundle-ui).
- `node --import tsx --test test/status.test.ts`: 14 pass, 0 fail (7.8 s).
- `npm test -w code` (through `heavy.sh baton`): **709 pass, 0 fail, 0 cancelled, 0 skipped**
  (60.1–111.6 s across runs, depending on machine load; 695 before this round + the 14 status
  tests).
- `npm test -w backend`: 110 pass, 0 fail (6.6 s).
- `npm test -w frontend`: 83 pass, 0 fail (0.4 s).
- `npm run check:pack`: pass (packaging checks passed; `baton-agent` 125 files, 608.8 KB packed;
  `check-version: ok (0.1.0)`).

## Not done / notes

- Local and CLI-only: not published, not in an artifact, and the MCP server has no status tool; no
  web view.
- `Bundles` counts exported `*.baton.json` files at the top of the folder by name; it does not
  parse them (a damaged or renamed bundle with that extension is still counted).
- The newest session is chosen among the first `sessionsRead` (5) sessions by last write plus
  every bundle kept in the repository; an older-written session that started later than all of
  those would not be picked.
