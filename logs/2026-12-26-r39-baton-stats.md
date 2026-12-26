# 2026-12-26 round 39: the space at a glance — `baton space-stats` (branch `r39/baton-stats`)

A Baton space (a hub's space, or this repository's local handoffs) already reports its own counts
in `baton whoami` (users, agents, machines, bytes) and lists its artifacts in `baton ls`, and
`baton stats` (round 33) totals this folder's agent sessions per agent. There was no one place
for what a space holds: how many bundles (artifacts), how many bytes, who published them, when
the first and last publishes happened and what file types are in there. `baton space-stats` is
that command; `baton stats` is left as it is (the two are named apart in README and CHANGELOG).

## What landed

- `code/src/space-stats.ts` (new):
  - `SpaceStatsSource = 'hub' | 'local'`; `SpaceStatsArtifact` (the listed-version fields:
    `name`, `version`, `size`, `mime`, `author`, `created_at`); `SpaceStatsTotals = { artifacts,
    versions, bytes }`; `SpaceStatsInput = { source, space, hub?, artifacts, totals?, truncated? }`;
    `SpacePublisherStats = { who, bundles, versions, bytes, first, last }`; `SpaceAgentStats =
    { agent, label, bundles, versions, bytes }`; `SpaceFileTypeStats = { type, bundles, versions,
    bytes }`; `SpaceStatsReport` (the `--json` shape, in key order: `source`, `space`, `hub`,
    `artifacts`, `versions`, `bytes`, `publishers`, `users`, `agents`, `machines`, `first_activity`,
    `last_activity`, `top_publishers`, `top_agents`, `top_file_types`, `truncated`, `listed`);
    `SpaceStatsOptions = { space? }`; `SPACE_STATS_LIMITS = { listed: 500, top: 10, space: 100,
    who: 100, type: 60 }`.
  - `spaceFileType(name, mime)` (exported, pure): the extension of the name's last path segment
    (lowercased, 1–12 letters/digits, after a dot that is not a leading dot; e.g. `md`, `png`,
    `json`), else the MIME type without parameters (`text/plain` for a handoff name like
    `handoff/for-carol`), else `unknown`; the MIME type is masked and capped like other text.
  - `buildSpaceStats(input)` (exported, pure): `artifacts`/`versions`/`bytes` from `input.totals`
    when given (the hub's own `SpaceStats`), else from the listing. Everything else is the
    listing: publishers by the raw `user/agent@machine` (masked only for display), users / agents
    / machines as distinct parts of those identities, first/last activity as the oldest/newest
    publish (a record with no readable time is skipped; none at all is `null`), and the top
    publishers, top agents (label from `AGENT_LABEL`, else the id itself) and top file types,
    each sorted by versions, then bundles, then bytes, ties by name, capped at 10. Bundles are
    distinct artifact names; a publisher's or agent's `first`/`last` is its own activity window.
  - `runLocalSpaceStats(repoDir, { space? })`: reads this repository's handoffs with
    `listLocalArtifacts(repo, { all_versions: true, limit: 500 })` — exactly the shape `baton
    ls` / `baton pull` read with no hub — so each handoff is an artifact (content bytes = the
    `.md`, author = the sender, type = the name's extension or `text/plain`). `truncated` when
    `seq` (all handoffs with content) exceeds the listed ones. `--space` may be omitted or
    `local`; anything else is refused with the local-store message.
  - `runHubSpaceStats(client, { space? })`: `client.space()` (`GET /v1/space`) and
    `client.list({ all_versions: true, limit: 500 })` (`GET /v1/artifacts?limit=500&all_versions=1`)
    sent together (`Promise.all`). Headline `artifacts`, `versions`, `bytes` come from the hub's
    own `stats`; `truncated` when `stats.versions > listed.length`. `--space` may be omitted or
    name the token's space (name or id); `local` is refused before any request with a hint to
    pass `--local`; any other name is an error naming the token's space.
  - `renderSpaceStats(report)`: hub `Space "name" on URL (hub)` or local `Local space (this
    repository's handoffs, .git/baton/handoffs)`; `Bundles N (V versions, S)`, `Publishers P (U
    users, A agents, M machines)`, `Activity <first> → <last>` (`unknown` when none), a `Note`
    line when truncated (`breakdowns cover the newest 500 of N versions`), then aligned `Top file
    types`, `Top publishers` and `Top agents` sections. Empty space: `No artifacts yet.` (hub) /
    `No handoffs yet.` (local), exit 0.
  - Masking as in the brief: `capForMasking` + `maskSecrets` (secrets as `***`, home folders as
    `~`) on the space name, hub address, publisher identities, agent ids and MIME types; URL
    credentials are stripped from the hub address (`scheme://***@host`).
- `code/src/cli.ts`: `space-stats` command (`case 'space-stats'`): `localMode()` (no hub
  configured, or `--local`) → `localRepo()` + `runLocalSpaceStats`, else `client()` +
  `runHubSpaceStats`; `show(report, renderSpaceStats(report))`. Reuses the existing `--space`,
  `--local`, `--repo` and `--json` options (no new flag). HELP: a `space-stats` block under
  Artifacts (the section header now reads "ls, space-stats and pull read the handoffs kept in
  this repository"), with the text and `--json` shapes.
- `code/src/index.ts`: exports `SPACE_STATS_LIMITS`, `buildSpaceStats`, `renderSpaceStats`,
  `runHubSpaceStats`, `runLocalSpaceStats`, `spaceFileType` and the `Space*` types.
- Docs: README intro sentence (line 14), a `## Stats for your space` section (examples, text and
  `--json` shapes, hub and local, file-type rule, caps and truncation, `--space` / `--local`,
  masking, how it differs from `baton stats`), the CLI reference block; `code/README.md` command
  list; CHANGELOG `baton-agent` entry; STATUS.md round-39 line.
- `code/test/space-stats.test.ts`: 10 tests (8 unit/runner + 2 real CLI):
  - `spaceFileType`: extensions (lowercased, nested, multi-dot), MIME fallback and parameter
    stripping, leading/trailing dot, too-long/non-alphanumeric extension, bad/missing MIME →
    `unknown`, long MIME capped at 60;
  - `buildSpaceStats`: the full report from an unsorted five-version listing (all key orders,
    4 bundles / 5 versions / 10000 bytes, 3 publishers / 2 users / 2 agents / 2 machines,
    activity, top publishers with first/last, top agents with labels, top file types by
    versions then bytes, per-type bytes sum to the total);
  - `buildSpaceStats`: hub totals override the headline counts, `truncated`/`listed`, listing
    breakdowns unchanged;
  - `buildSpaceStats`: 12 publishers/agents/types capped at 10 biggest first; ties by name
    independent of input order; masking of space name, hub credentials, publisher, agent; an
    unreadable time left out of activity; long text capped with `…`;
  - `buildSpaceStats`: no artifacts → zeros, `null` activity, empty lists; all times unreadable
    → `null` activity while the rest still counts;
  - `renderSpaceStats`: exact hub text, local first line, truncated note, `unknown` activity,
    empty hub and empty local text;
  - `runLocalSpaceStats` (real git repository): two versions of one name plus `handoff/notes.md`,
    all versions listed, `.md` content bytes, types `text/plain` and `md`, publishers/agents;
    missing content file and unrelated files ignored; `--space local` (trimmed) accepted, `team`
    refused; empty git repo zero; folder outside git throws as `localDir` does;
  - `runHubSpaceStats` (fake hub fetch): exactly the two requests in one round (`/v1/space` and
    `/v1/artifacts?limit=500&all_versions=1`), roster `users/agents/machines` not the
    publishers' counts, `--space` by name or id, wrong name error, `local` refused before any
    request, capped listing → `truncated: true` with the hub's counts;
  - CLI local (no hub, scratch `HOME`): exact text and `--json`; `--repo`, `--space local`,
    `--space team` exit 1; empty repo text and zeros; non-git `--repo` error naming `baton
    space-stats`; masking of secrets and home folders in text and JSON; store files and `git
    status` unchanged;
  - CLI hub (real `startHub`, write token, read-only token): exact `--json` (first/last checked
    against the publishers' windows), read-only token reads the same, exact text lines,
    `--space` name/id, wrong space exit 1, `--space local` hint, `--local --repo` reads the
    local handoffs while a hub is set up, `--help` lists the command and its section.

## Design notes

- **Named `space-stats`.** `baton stats` already exists (round 33: per-agent totals for this
  folder's sessions). The new command is the space's stats, so it gets its own name, as
  `compare-bundles` / `export-handoff` do; the README section says how the two differ.
- **Same shape local and hub.** With no hub (or `--local`) the local handoffs are read through
  `listLocalArtifacts`, the hub-artifact shape `baton ls` and `baton pull` use, so one pure
  builder (`buildSpaceStats`) serves both. `--space local` / `--local` follow `ls`/`pull`.
- **Bundles = artifacts.** A bundle is one artifact in the space (one live name; a handoff or a
  file); `artifacts` is the bundle count and `versions` all live versions. `bytes` is content
  bytes (`space.stats.bytes` on a hub; the handoff `.md` bytes locally).
- **What the listing can tell.** A hub's listing is capped at the newest 500 versions and there
  is no offset paging, so the headline counts stay exact (from `/v1/space`) and the breakdowns
  cover the listed versions: `truncated` + `listed` in JSON and a `Note` line in text.
- **Publishers, not members.** `publishers`, `users`, `agents`, `machines` and the activity come
  from the listed versions' authors in both modes; the hub's roster (`whoami`'s counts) can also
  include members who only read or picked up a handoff.
- **Read-only.** No writes, imports, publishes, acks or MCP/web changes.

## Gates (cache copy `~/.cache/vibe-r13/r39-baton-stats`, Node 24.22.0)

- `code` build: `npm run build -w code` (`tsc -p tsconfig.json`) exit 0, 1.2 s; `code/dist/space-stats.js`
  emitted and `node code/dist/cli.js --help` lists `space-stats`.
- `code` typecheck: `npx tsc -p tsconfig.json --noEmit` exit 0 (1.7 s); `npx tsc -p
  tsconfig.test.json` (noEmit, src + test) exit 0 (1.1 s).
- `node infra/check-scripts.mjs`: `check-scripts: 42 scripts parse` (exit 0).
- `node infra/check-pack.mjs`: `packaging checks passed` (`baton-agent@0.1.0`: 145 files,
  668.1 KB packed; `baton-hub` 20 files; `baton-protocol` 4 files).
- `test/space-stats.test.ts`, source mode (tsx): **10 pass, 0 fail, 0 skipped** (31.9 s).
- `test/space-stats.test.ts`, built `dist` mode (the build above): **10 pass, 0 fail, 0
  skipped** (7.5 s).
- `test/agent-consistency.test.ts`: pass (exit 0, 1.6 s; README, code/README, docs and HELP lists
  agree).
- `test/cli.test.ts` (CLI end-to-end, real hub): **10 pass, 0 fail** (41.5 s).
- Full `npm test -w code`, `npm run typecheck` (all workspaces) and `npm run verify` were queued
  through `heavy.sh baton` in the background, but the shared queue never started them: 1-minute
  load stayed 98–183 the whole round (`heavy.sh` starts a slot only below 80 and pauses above
  120), and the queue job was stopped before reporting rather than run over the load limit. Only
  `code/` and docs changed; backend, frontend and protocol are untouched. Re-run `npm run verify`
  after the merge on a quieter machine (or in CI).

## Not done / notes

- No MCP tool or web view for the stats; not published.
- Breakdowns cover at most the newest 500 versions on a hub (the listing's cap, no paging
  endpoint); a space with more says so.
- Masking is best effort, as in the brief: well-known key shapes, URL credentials and home
  folders are masked.
- The local space is the repository's handoffs (`.git/baton/handoffs/`), as `baton ls` reads it;
  imported session bundles (`.git/baton/sessions/`) and exported `*.baton.json` files are not
  counted.
