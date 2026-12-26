# 2026-12-26 round 39: the space's stored event log as a timeline — `baton activity` and `GET /v1/activity` (branch `r39/baton-timeline`)

The task asked for a chronological view of a space's activity (who published, acked, joined, and
when) from the stored event log. `baton timeline` already exists (round 32): it lists this
folder's agent sessions. `baton history` lists one artifact's versions; `baton digest` and
`baton board` read the repository's local store. None of them reads the hub's space-wide event
log, so the new command is `baton activity`, backed by a new read-only hub route
`GET /v1/activity`.

## What landed

- `protocol/index.d.ts`: `ActivityAction` (`joined` | `published` | `acked` | `deleted`),
  `ActivityEvent` (`action`, `at`, `actor`, `name?`, `version?`, `to?`, `note?`) and
  `ActivityResponse` (`space`, `events`, `total`).
- `backend/src/store.ts`:
  - `activityFromLog(raw)`: pure reader of a space's stored log text (`log.jsonl`), oldest
    first. One `published` per `put` record (at its `created_at`, by its author, with `to`
    when the publish named an addressee); one `acked` per `ack` record plus acknowledgements a
    compacted `put` record carries inside it (deduplicated by artifact, identity and time); one
    `deleted` per `del` record (name and version from the put when the log has it); one
    `joined` per identity at the earliest moment it appears in the log — the log keeps no join
    record, so joining is derived from first activity (publish, ack or delete). Sorted by time;
    at the same moment a join comes before the action that first showed the identity, then log
    order. `share`, `unshare`, `seq` and `names` records carry no actor or time and are skipped,
    as are lines that are not whole records (a torn tail, a `#` break, junk, malformed records).
  - `Store.activity(spaceId)`: waits out pending durable flushes (`view`), reads
    `spaces/<id>/log.jsonl` (applying the `log.cut.json` sidecar when present), and returns
    `{ space, events, total }`. An ENOENT log is an empty activity.
- `backend/src/app.ts`: `GET /v1/activity` with `auth('read')` — the write or read-only token of
  the caller's space; never another space. Read-only, no rate limit.
- `backend/src/index.ts`: exports `activityFromLog`.
- `code/src/client.ts`: `HubClient.activity(): Promise<ActivityResponse>`.
- `code/src/activity.ts` (new):
  - `buildActivity(res, { limit? })`: masks and caps every string (`maskSecrets`, home folders
    as `~`, `ACTIVITY_LIMITS`: id 80, space 100, name 100, who 100, to 100, note 200, at 40),
    leaves out fields an action does not carry (`joined` has only `action`, `at`, `actor`;
    `to` only on a publish; `note` only on an ack; `version` only with a name). `--limit N`
    validates a positive whole number and keeps the newest N (still oldest first); `total` is
    always the whole log's count.
  - `renderActivity(report)`: `Activity in "NAME" (N events):` (or `last N of M events` with a
    limit; `1 event` singular), then one line per event: time, aligned actor, aligned action
    (padded to the longest action name, `published`, so the column is the same with or without
    `--limit`), then the detail (`name vN`, `-> to`, the note in quotes). No trailing spaces.
    Empty log: `No activity in "NAME" yet.`
  - `runActivity(client, { limit? })`, `activityWho(who)`, `ACTIVITY_ACTIONS`,
    `ACTIVITY_LIMITS` and their types.
- `code/src/cli.ts`: `activity [--limit N] [--json]` (hub command through `client()`, read-only;
  `--limit` positive whole number) and the help block.
- `code/src/index.ts`: exports `buildActivity`, `renderActivity`, `runActivity`, `activityWho`,
  `ACTIVITY_ACTIONS`, `ACTIVITY_LIMITS` and the activity types.
- Docs: README `## Activity in your space` section, intro sentence and CLI list; `code/README.md`
  CLI line; `docs/api.md` `### Activity`; CHANGELOG entries for `baton-hub` and `baton-agent`.

## Tests

- `backend/test/activity.test.ts` (4 tests):
  - unit: `activityFromLog` over put / share / ack / unshare / del — exact events, joined derived
    at first appearance, share and unshare skipped, empty log empty;
  - unit: compacted put with acknowledgements inside it, the same ack as a record (listed once),
    a second ack without a note (no `note` key), a delete of an artifact the log no longer names
    (no name), `seq` and `names` ignored;
  - unit: torn lines, junk and malformed records skipped; join taken from the earliest moment
    even when log lines are out of time order; the same user on two agents is two members;
  - HTTP: 401 without a token; a new space is empty (`{ space, events: [], total: 0 }`); publish
    (alice, to bob/codex) -> ack (bob, with note) -> delete (alice) gives 5 events oldest first
    with the exact keys and values, no message or content; the read-only token reads the same;
    a hub restarted on the same data directory returns the same activity (it comes from the
    stored log).
- `code/test/activity.test.ts` (8 tests):
  - unit: `buildActivity` exact JSON shape and keys; joined has only action/at/actor;
  - unit: `--limit` keeps the newest N oldest first with `total` over the whole log; N at or
    above the count shows all; invalid limits (0, -1, 1.5, NaN, Infinity) throw; empty response;
  - unit: `renderActivity` exact aligned text, limited header, singular `1 event`, delete with no
    name, empty message, no trailing spaces;
  - unit: masking of secrets and home folders in space name, actor, name, addressee and note;
    long text capped with `…`;
  - CLI: an empty space prints `No activity in "team space" yet.` and JSON `{ space, events: [],
    total: 0 }`;
  - CLI: publish -> ack -> delete through the real CLI against a real hub; exact text and JSON
    (5 events, joined first, published with `-> bob/codex`, acked with the note, deleted last,
    no message or content), `--limit 2` text and JSON, `--limit 50` equals all, bad limits
    refused, read-only (a second read is identical);
  - CLI: secrets and `/Users/me` masked in text and JSON (`gh_***`, `~/app`);
  - CLI: no space token says how to set one up; `--help` lists `activity`, its flags and the
    JSON shape, and `timeline` is still the folder's sessions.

## Design notes

- **Why `activity` and not `timeline`.** `baton timeline` already lists this folder's agent
  sessions (round 32). The new command covers the shared space's stored log; the two are
  documented as distinct in README, code/README and `--help`.
- **Why a hub route.** The log lives on the hub (`spaces/<id>/log.jsonl`); a route lets any
  client (local or remote, write or read token) read it without filesystem access to the hub
  host, and keeps the token's space as the only space it can see.
- **Joined is derived.** The log has no join record. An identity joins at its first appearance
  in the log (first publish, acknowledgement or deletion), placed before the action at the same
  moment; documented in the README, API docs and help.
- **Instants, not content.** Message bodies and artifact content never appear; only who, what
  (name, version, addressee, note) and when.
- **Compaction.** A compacted log keeps live versions only (with their acks folded into the put
  record), so deleted artifacts' older events are gone after a hub restart; the reader handles
  both shapes and never lists an ack twice.
- **Alignment.** The action column is padded to the longest action name (`published`) so lines
  line up the same with or without `--limit`; the actor column pads to the widest actor shown.

## Gates (cache copy `~/.cache/vibe-r13/r39-baton-timeline`, Node 24.22.0)

- `npm run build`: exit 0 (backend, frontend, code, bundle-ui: `frontend/dist/index.html` -> `backend/dist/ui/index.html` 60,204 bytes, `mcp-app.html` 285,812 bytes).
- `npm run typecheck`: exit 0 — `baton-protocol`, `baton-hub`, `baton-frontend` (import boundaries ok, design tokens ok), `baton-agent`; `check-scripts: 42 scripts parse`.
- `npm test -w backend`: **114 pass, 0 fail, 0 skipped, 0 cancelled** (110 before + the 4 `backend/test/activity.test.ts` tests).
- `npm test -w frontend`: **83 pass, 0 fail**.
- `npm test -w code`: **821 pass, 0 fail, 0 skipped, 0 cancelled** (includes the 8 `code/test/activity.test.ts` tests; the CLI tests ran `dist`).
- `npm run check:pack`: pass (`baton-protocol` 4 files 4.7 KB, `baton-hub` 20 files 63.4 KB, `baton-agent` 145 files 665.7 KB); `check-version: ok (0.1.0)`.
- The shared heavy queue (`heavy.sh baton`) never started a job: 1-minute load stayed 89–178 for the whole round (queued at 23:21, still waiting at 23:57). The suites above were therefore run directly from the cache copy at `nice -n 19`; browser suites (`test:dom`, `test:ui`, `test:app`) and `npm run verify` as a whole were not run (this change touches no browser surface).

## Not done / notes

- No MCP tool and no web UI view for activity; the route and CLI only.
- Local hub route reads `log.jsonl` per request; compaction at hub start keeps live versions only, so deleted artifacts' older events are gone after a restart that compacts (the reader handles both the plain and the compacted log shape).
- `baton activity` needs a hub and a space token (`baton up` or `baton join`); there is no local-store variant.

