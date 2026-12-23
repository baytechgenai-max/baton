# 2026-12-24 round 33: check a handoff bundle before trusting it — `baton verify` (branch `r33/baton-verify`)

`baton export` writes a versioned, checksummed JSON file (`baton-handoff-bundle`, version 1, a
sha256 `checksum` over the canonical JSON of its metadata and record). `baton import`, `baton
brief --from-bundle` and `baton report` all check it before use, but only by importing or
building something from it. This round adds the read-only check: `baton verify <FILE.baton.json>
[--json]` reads the file, checks the format, version, checksum (recomputed the same way
`bundle.ts` does) and every field and cap, reports OK or the mismatch, and prints a masked
summary of what the bundle holds. It imports nothing and writes nothing.

## What landed

- `code/src/verify.ts` (new):
  - `VerifyResult`: `{ ok, errors: string[], summary: VerifySummary | null }` — the `--json`
    shape.
  - `VerifySummary`: `format`, `version`, `checksum` (what the file carries),
    `computed_checksum` (recomputed from the file), `checksum_ok`, `session`, `agent`,
    `agent_label`, `title`, `time` (`2026-12-19 09:00 to 09:02 UTC`, or `not recorded`),
    `started?`, `ended?`, `files_changed`, `commands`, `next_steps` (plan steps not completed,
    as the report's next steps), `questions`, `prompts`, `exported_at` (`created_at`),
    `masked`, `truncated`, `cwd?`.
  - `verifyBundleText(text)`: size cap (2 MB), JSON parse, object check; then `parseBundle` —
    the same check `import`, `brief --from-bundle` and `report` make (format, version, checksum
    via `bundleChecksum` over `canonicalJson`, field types, enums and caps). Errors are
    `parseBundle`'s exact messages, collected in `errors`. `summary` is `null` when the file is
    not a bundle of this format and version at all (wrong format, wrong version, not an object,
    no record); on a checksum mismatch or a field error it still describes what the file claims
    to hold, masked, with `checksum_ok: false` / `true` and the recomputed
    `computed_checksum`.
  - `verifyBundleFile(file)`: missing/not a file → `Handoff bundle not found: <file>`; oversize
    → the size message; unreadable → a clear read error; else `verifyBundleText`. Read-only.
  - `buildSummary` is defensive: every field may be missing or the wrong type in a damaged
    file; counts come from arrays, times from finite epoch ms, and every string from the file
    goes through `capForMasking` + `maskSecrets` and a cap (`VERIFY_LIMITS`). The title is made
    from the files changed with the timeline's `filesTitle` fallback (never a prompt, command or
    file path text). The agent label is `AGENT_LABEL` for a known agent, else the masked string.
  - `renderVerify(summary, { file })`: `OK: valid Baton handoff bundle: <file> (format
    "baton-handoff-bundle" v1, checksum <hex>).` then `session id`, `agent`, `title`, `time`,
    `files changed`, `commands`, `next steps`, `exported at` (and `N secret(s) masked` /
    `shortened to fit` when they apply).
- `code/src/timeline.ts`: `filesTitle` is exported and treats paths outside the folder
  (`../...`, absolute) as counting towards the file count without naming an area; a session
  whose files are all outside reads `N files changed outside the folder`. No change for
  inside-repository paths (the existing timeline tests are unchanged and pass).
- `code/src/cli.ts`: `verify <FILE.baton.json>` case next to `import`/`brief`; text mode prints
  the OK summary (exit 0) or each error as `baton: <error>` on stderr (exit 1, stdout empty);
  `--json` always prints `{ ok, errors, summary }` on stdout and exits 1 when `ok` is false
  (stderr empty). Help (`HELP`) lists `verify` under the portable bundles block.
- `code/src/index.ts`: exports `verifyBundleFile`, `verifyBundleText`, `renderVerify`,
  `VERIFY_LIMITS`, `VerifyResult`, `VerifySummary`.
- Docs: README (intro sentence, bundle paragraph, CLI table), `code/README.md` CLI block,
  `docs/api.md` (the verify contract and summary fields), CHANGELOG's `baton-agent` list,
  STATUS.md top row.
- `code/test/verify.test.ts`: 7 tests (5 unit + 2 real CLI):
  - a Claude Code bundle from `makeBundle`/`serializeBundle` verifies ok: format, version,
    checksum and recomputed checksum, session, agent/label, title (`3 files changed in src`),
    time, 3 files changed, 4 commands, 2 next steps, 2 questions, 2 prompts, exported at,
    masked count, cwd `~/app`, started/ended; `renderVerify` lines; a Codex bundle too; a
    shortened bundle verifies with `truncated: true` and `shortened to fit`;
  - tampering with a prompt, a metadata field, the created time, a file path, a plan status or
    the command list gives `Handoff bundle checksum does not match ... (expected …, got …)`,
    `ok: false`, the recomputed checksum differs, and the summary still describes the file;
  - bad JSON (truncated), non-objects, wrong format, wrong version (newer and older),
    non-integer version, bad/missing checksum, valid checksum over invalid fields (agent,
    prompts, file change, empty id, bad created_at) and oversize each give one clear error,
    with `summary: null` only when there is no v1 bundle to describe;
  - masking: secrets and `/Users/me` in id, cwd, file paths and prompts never reach the
    summary, the JSON or the OK text, including on a damaged (checksum-mismatched) file;
  - title fallbacks: files outside the folder, commands only, nothing, root file, `+N` areas,
    capped at 80 characters with `…`;
  - CLI: `verify` prints OK and the summary; `--json` is exactly `{ ok, errors, summary }` in
    that order; works from another folder with no git repository; `.git/baton` is not created,
    `git status` stays clean and the bundle file is unchanged;
  - CLI: tampered bundle (text and `--json`), wrong format, truncated JSON, missing file (text
    and `--json` with `summary: null`), newer version, oversize file, no argument; help lists
    `verify`.
  The CLI cases run the real binary through `programArgs` with a scratch `HOME`,
  `CLAUDE_CONFIG_DIR`, `XDG_DATA_HOME` and a scratch git repository.

## Not done / notes

- Local and CLI-only: not published, no hub or MCP tool, no web view (nothing to show there).
- `verify` does not need `--repo` and does not touch `.git/baton/sessions`; importing is still
  `baton import`, which makes the same checks.
- A bundle carries no agent-written title (bundles do not store `SessionRecord.title`), so the
  summary's title is the same fallback `baton timeline` uses: made from the files changed.
- `next_steps` counts plan steps not marked completed (in progress or pending), as the report's
  next steps; open questions are counted apart (`questions`).
- Bundles are already masked at export; `verify` masks the summary again, so a hand-edited or
  damaged file cannot leak a secret or home folder through it.

## Gates (cache copy `~/.cache/vibe-r13/r33-baton-verify`, Node 24.22.0, `nice -n 19`)

- `npm run build -w code`: pass (exit 0).
- `npm run typecheck`: pass (exit 0; `check-scripts: 42 scripts parse`).
- `npm run check:pack`: pass (packaging checks passed; `baton-agent` 121 files, 599.7 KB packed;
  `check-version: ok (0.1.0)`).
- `node --import tsx --test test/verify.test.ts`: 7 pass, 0 fail.
- `node --import tsx --test test/timeline.test.ts test/bundle.test.ts test/report.test.ts`:
  25 pass, 0 fail.
- `npm test -w code` (through `heavy.sh baton`): **685 pass, 0 fail, 0 cancelled, 0 skipped**
  (678 before this round + the 7 verify tests).
- `npm test -w backend`: 110 pass, 0 fail.
- `npm test -w frontend`: 83 pass, 0 fail.
- Note: the cache copy was synced with `rsync` after a build, which refreshed source ctimes and
  made the first full run fail `connect.test.ts` (the child ran source mode where `tsx` does not
  resolve from a scratch project) and `entry.test.ts` (backend/dist older than backend/src). A
  fresh `npm run build -w code` and `npm run build -w backend` (and the frontend build plus
  `infra/bundle-ui.mjs` for `check:pack`) fixed both; the full suites above were run after the
  last edit.
