# 2026-12-24 round 34: is my Baton setup healthy? — `baton doctor` (branch `r34/baton-doctor`)

Baton has many pieces that can be misconfigured on one machine: the saved config file, the hub
address and its token, a pinned certificate for `baton up --tls`, and the handoffs kept in the
repository's `.git/baton/handoffs`. This round adds the read-only check: `baton doctor [--repo DIR]
[--json]` runs five checks, prints a small table with a fix hint under each row that needs one and
a summary line, and exits 1 when a check fails. It never writes, imports or changes anything.

## What landed

- `code/src/doctor.ts` (new):
  - `DoctorState = 'ok' | 'warn' | 'fail'`, `DoctorCheck { name, state, detail, fix? }`,
    `DoctorReport { ok, checks }` — the `--json` shape; `ok` is true when no check failed
    (warnings do not make the setup unhealthy). `DoctorOptions`: `repo`, `configFile`, the global
    overrides (`hub`, `token`, `pin`, `user`, `agent`, `machine`), `env`, `timeoutMs` (default
    2000) and `fetchImpl` (for tests; the default is the client's own `hubFetch`).
  - `runDoctor(opts)`: resolves the config file (`configFile`, else `BATON_CONFIG` from the given
    environment, else `configPath()`), the effective settings with the same precedence as
    `loadConfig` (flags, `BATON_*`, config file, OS defaults; agent `unknown` shown as `cli`), and
    runs the five checks in order:
    - `config`: the file exists and parses as a JSON object whose known fields (`hub`, `token`,
      `user`, `agent`, `machine`, `pin`) are strings. Missing → `warn` (local handoffs work
      without one); unreadable, bad JSON, not an object or a wrong field type → `fail` with a fix.
    - `hub`: no hub configured (no saved hub or token, no `BATON_HUB` / `BATON_TOKEN`, no `--hub` /
      `--token`) → `warn`, handoffs stay in `.git/baton`. Otherwise validates the address
      (`http://` or `https://`; credentials in it are refused, and never shown), then asks
      `GET /v1/hub` with `AbortSignal.timeout(timeoutMs)` over plain HTTP or the pinned TLS fetch
      (`hubFetch`), sending no token. A Baton hub answering (`name: "baton-hub"`) → `ok` with its
      version; connection refused, timeout or another network failure → `warn` (quick: refused
      returns at once, a silent server at the timeout) with a fix (`baton up --local` for a
      loopback hub); an HTTP error, non-JSON or non-Baton answer, untrusted certificate, or pin
      mismatch → `fail` with the fix (a mismatch names both fingerprints; nothing is sent).
    - `pin`: the effective pin (flag, `BATON_PIN`, or the saved pin when the saved hub is the one in
      use) must be a SHA-256 fingerprint (`parsePin`) and go with an `https://` hub (a pinned config
      refuses plain HTTP); a saved pin for another hub, or with no hub saved beside it, is a `warn`
      that it does not apply (unless it is malformed, which is a `fail`). No pin → `ok` (noting
      whether an `https://` hub uses the system trust store).
    - `handoffs`: reads the repository's `.git/baton/handoffs` (the git common dir, shared by all
      worktrees; `--repo DIR`, default the current folder). Counts handoffs and their states
      (waiting, picked up, sent, as `baton timeline` marks them) and checks each `<id>.json` record
      (`v: 1`, matching id, name, version, `from`, `created_at`, `tree`, `branch`, optional `to`,
      `message`, `picked_up`, `sent`) and its `<id>.md` content (`parseHandoff` finds the code
      state). Any unreadable file — invalid JSON, wrong shape, missing content, no code state, an
      orphan `.md`, a leftover `.json.<8 hex>.tmp` or an unexpected `.json` / `.md` name — is a
      `fail` naming up to three files and a fix; other files (such as `.DS_Store`) are ignored. A
      missing folder, a missing or non-folder `--repo`, or a folder outside a git repository is a
      `warn`; a directory that cannot be read is a `fail`.
    - `identity`: the local `user/agent@machine` from the same precedence as `loadConfig`. With no
      hub, or an unreachable one, that local identity is `ok` (noting it was not confirmed); with a
      reachable hub and a saved token it asks `GET /v1/space` (the same question as `baton whoami`,
      with the identity headers) and reports `user/agent@machine in space "<name>" on <hub>
      (<role> access)`; a reachable hub without a token is a `warn`, a token the hub rejects
      (401/403) is a `fail` with a fix, and another error or an unexpected answer is a `warn`.
  - Every detail and fix is one line: URL credentials are redacted and control characters
    collapsed (`oneLine`), hub addresses are shown without userinfo, and the token is never
    printed (it is only sent to `/v1/space` when the hub is reachable).
  - `renderDoctor(report)`: an aligned `Check  State  Detail` table, each `fix:` under its row in
    the Detail column, a blank line, and `Summary: N ok, N warn, N fail — healthy` (or `needs
    attention` when a check failed).
- `code/src/cli.ts`: `doctor` case before `whoami`, passing the global flags and `--repo`;
  `--json` prints the report; exit code 1 when `ok` is false. Help lists `doctor` under Setup.
- `code/src/index.ts`: exports `runDoctor`, `renderDoctor` and `DoctorCheck`, `DoctorOptions`,
  `DoctorReport`, `DoctorState`.
- `code/src/local.ts`: the handoff id pattern is exported as `LOCAL_HANDOFF_ID` (the same regex,
  now shared with the doctor's scanner).
- `code/src/config.ts`: `defaultUser` and `defaultMachine` are exported so the doctor resolves the
  same OS defaults as `loadConfig`.
- Docs: README intro sentence, a `## Check your setup` section (commands, sample table, each
  check's states and fixes, read-only, `--json` shape, exit code) and the CLI table; `code/README.md`
  CLI block; `docs/api.md` (the doctor contract); CHANGELOG's `baton-agent` list; STATUS.md top
  paragraph.
- `code/test/doctor.test.ts`: 14 tests (12 unit + 2 real CLI, with a fake HTTP hub, a real
  self-signed HTTPS hub and a closed localhost port):
  - a temp repo with a valid handoff (made with `baton handoff --local`): handoffs `ok` with the
    count and states, no hub configured is `warn` (no fetch is made), missing config is `warn`,
    identity is the local `alice/cli@a1`, report `ok: true`;
  - `renderDoctor`: exact table, fix alignment, summary line for healthy and failing reports;
  - a healthy setup with a reachable hub: all five `ok`, the hub detail and space/role detail, and
    the token only sent to `/v1/space` (never `/v1/hub`);
  - a corrupt `.git/baton` file: `fail`, the file and reason in the detail, the fix naming the
    path, summary `needs attention`;
  - handoff record and content problems: non-object, wrong version, id mismatch, missing/invalid
    `name`, `from`, `created_at`, `picked_up`, `sent`; missing content, content without code
    state, orphan `.md`, leftover temp file, unexpected `.json`, `.DS_Store` ignored, one good
    beside one bad;
  - handoff state counts, an empty repository and a folder outside git, a missing `--repo` folder
    and a `--repo` that is a file;
  - config: missing, unparsable, non-object, wrong field type, unreadable (a directory), valid,
    and resolution from `BATON_CONFIG` / `HOME` in the given environment;
  - pin: valid pin with https (closed port warns, no failure), bad format, pin with plain http,
    saved pin for another hub or without a hub, malformed saved pin;
  - pinned TLS: the pinned certificate is accepted (and the token is only sent to `/v1/space`); a
    wrong pin fails naming both fingerprints and no request reaches the server; a self-signed hub
    without a pin fails saying how to pin it;
  - unreachable hub: closed port warns quickly and `ok` stays true; a server that never answers
    ends at the short timeout; `BATON_HUB` / `BATON_TOKEN` count as configured;
  - hub and identity edge cases: non-Baton JSON, HTTP 404, bad URL, credentials in the URL
    (refused, never printed), reachable hub without a token (`warn`), a rejected token (`fail`),
    a 500 from `/v1/space` (`warn`), config identity overrides;
  - CLI: text table and summary, `--json` exact shape `{ ok, checks }` with `name/state/detail`
    (and `fix` only when present), exit 0 / 1, corrupt handoff text and JSON, not a git repo,
    `--help` lists `doctor`;
  - CLI: unreachable hub is a quick warning in JSON and text, exit 0;
  - read-only: before/after config contents, `.git/baton/handoffs` files, `git status`, repository
    listing and `.git/baton` entries are unchanged; the fake hub only sees GETs.
  The CLI cases run the real binary through `programArgs` with a scratch `HOME` and git identity;
  unit cases pass a scratch `configFile` and environment, so no real config or agent store is read.

## Not done / notes

- Local and CLI-only: not published, no MCP tool, no hub endpoint and no web view.
- A hub that is not running is a warning, not a failure: local handoffs still work. A config file
  that is missing is also a warning; the setup is healthy when no check failed.
- The hub check never sends the token; only the identity check calls `/v1/space`, and only when the
  hub answered `/v1/hub`. A pinned hub is checked with the client's own `hubFetch` (the pin is
  compared before any request is written).
- `handoffs` checks `.git/baton/handoffs` only; imported bundles in `.git/baton/sessions` are not
  checked. Files in the handoffs folder that are not `.json` / `.md` / Baton temp files (for
  example `.DS_Store`) are ignored.
- A `--pin` flag that is not a fingerprint is reported as a failed `pin` check (and the hub check
  says it was not checked) rather than a usage error, since the command is a diagnosis.
- The doctor reads `user` / `machine` defaults from the OS the same way `loadConfig` does; in
  tests `BATON_USER` and `BATON_MACHINE` are set so no real name appears in assertions.

## Gates (cache copy `~/.cache/vibe-r13/r34-baton-doctor`, Node 24.22.0, `nice -n 19`)

- `npm run build`: pass (exit 0; backend, frontend, code, bundle-ui).
- `npm run typecheck`: pass (exit 0; `check-scripts: 42 scripts parse`).
- `npm run check:pack`: pass (packaging checks passed; `baton-agent` 125 files, 611.5 KB packed;
  `check-version: ok (0.1.0)`).
- `node --import tsx --test test/doctor.test.ts`: 14 pass, 0 fail.
- `npm test -w backend`: 110 pass, 0 fail.
- `npm test -w frontend`: 83 pass, 0 fail.
- `npm test -w code`: **709 pass, 0 fail, 0 cancelled, 0 skipped** (695 before this round + the 14
  doctor tests).
