# 2026-12-26 round 38: what changed between two exported bundles — `baton compare-bundles` (branch `r38/baton-compare-bundles`)

A bundle written by `baton export` (`*.baton.json`) carries one session record. `baton verify`
checks one bundle's format and checksum; `baton bundles` lists the bundles in a folder. This round
adds the comparison: `baton compare-bundles <a.baton.json> <b.baton.json> [--json]` reads and
validates both files the way `verify` does, then reports what differs between their session
records. Read-only, no new storage.

## What landed

- `code/src/compare-bundles.ts` (new):
  - `COMPARE_BUNDLES_LIMITS` (`file` 240, `id` 200, `cwd` 1024, `plan_tool` 200, `prompt` 2000,
    `step` 300, `path` 500, `command` 400, `question` 400, `commit` 200).
  - `BundleDifference = { field, a, b }`; `BundleComparison = { a, b, same, differences }` — the
    `--json` shape, in that key order.
  - `readCompareFile(file)`: reads and validates a bundle file with `parseBundle` (the same check
    `import`, `verify`, `brief --from-bundle` and `report` make: size, JSON, format, version,
    sha256 checksum, field types, enums and caps). Every error names the file:
    `Handoff bundle not found: <file>`; `The handoff bundle is too large (...): <file>`;
    `Could not read handoff bundle <file>: ...`; `<file>: <parseBundle message>` (not JSON,
    wrong format, unsupported version, checksum mismatch, bad field).
  - `compareBundles(a, b, { a?, b? })` (pure): masks and caps every string first (as `baton diff`
    does), then compares the session records in this order:
    1. session meta — `id`, `agent`, `cwd`, `start`, `end` (ISO strings or null), `tool_calls`,
       `plan_tool`;
    2. prompts — `prompts.count` when the counts differ, `prompts.only_a` / `prompts.only_b` for
       each prompt only one side has (removed / added), `prompts.order` (both arrays) when the same
       prompts are in a different order;
    3. files touched — `files.only_a` / `files.only_b` and `files.changed`, each value
       `{ path, change }` (`created`, `edited`, `deleted`, `command`);
    4. plan steps — `plan.only_a` / `plan.only_b` / `plan.changed` with `{ step, status }`
       (`pending`, `in_progress`, `completed`), and `plan.order` for the same steps in another order;
    5. commands — `commands.only_a` / `commands.only_b` / `commands.changed` with
       `{ command, failed, exit?, unrecorded? }`; a leftover with the same command line and another
       outcome is `commands.changed`, the rest are only in one side;
    6. open questions (the bundle's notes) and commits — `questions.only_a` / `questions.only_b`
       and `commits.only_a` / `commits.only_b`.
    Differences are `{ field, a, b }` with `a` null when the value is only in B and `b` null when
    only in A. Export metadata (`created_at`, `masked`, `truncated`, `checksum`) is not compared:
    `same` is `differences.length === 0`, so two exports of the same record at different times are
    identical content. Files, questions and commits are compared as sets; prompts and plan steps
    note an order change.
  - `renderCompareBundles(cmp)`: text output — `baton compare-bundles: <a> vs <b>`, then for a
    match `No differences: identical content in the session record (export metadata such as
    exported at, masked count, truncated and checksum is not compared).`; otherwise
    `Differences in the session record (N; - only in A, + only in B, ~ changed):` with one aligned
    line per difference (`field  - ` / `+ ` / `~ `, or `A: …  B: …` for scalars; agent shown as
    `Claude Code (claude-code)`; plan steps as `[x]` / `[~]` / `[ ]`; commands with their outcome
    `ok`, `failed`, `exit N`, `outcome not recorded`), then `Summary: N difference(s).`.
  - `a` and `b` in the result are the file names as given, masked and capped (`~/secret-a.baton.json`).
- `code/src/cli.ts`: `compare-bundles` command and help block (under "Portable session bundles",
  after `verify` and before `bundles`); missing argument throws
  `Compare two bundles: baton compare-bundles <a.baton.json> <b.baton.json> [--json]`; a broken
  bundle exits 1 with `baton: <message>` on stderr and nothing on stdout (text and `--json` alike).
- `code/src/index.ts`: exports `compareBundles`, `renderCompareBundles`, `readCompareFile`,
  `COMPARE_BUNDLES_LIMITS` and the `BundleComparison` / `BundleDifference` / `CompareBundlesOptions`
  types.
- Docs: README intro sentence, a `## Compare two bundles` section (usage, example text output,
  identical content, the fields in order, validation errors, `--json`, masking, read-only), the
  CLI block; `code/README.md` CLI line; CHANGELOG's `baton-agent` list; STATUS.md's round-38 row.
- `code/test/compare-bundles.test.ts`: 11 tests (8 unit + 3 real CLI, scratch HOME and git repo):
  - unit: two exports of the same record (different `created_at`, checksum and metadata counts) are
    identical content; names masked and capped; the same bundle twice;
  - unit: one prompt and one file changed -> `prompts.only_a`, `prompts.only_b`, `files.changed`
    (exact differences, text lines and summary);
  - unit: every kind of difference in fixed order with its A/B values and text lines (meta, files
    added/removed/changed, plan added/removed/changed, commands changed/only_b, questions and
    commits);
  - unit: prompts added / removed report `prompts.count` and only_b / only_a; the same prompts
    reordered -> `prompts.order`;
  - unit: plan order, duplicate questions/commits, and command outcomes (`unrecorded` ->
    `ok, exit 0` is `commands.changed`);
  - unit: missing optional fields (`cwd`, `start`, `plan_tool`, commands, commits) show `(none)`
    and only-in-B commands/commits;
  - unit: masking — secret ids, keys, URL passwords, `Authorization:` headers, `--token`, home
    folders in cwd, file paths, prompts, plan, questions and commits never reach the text or JSON;
  - unit: `readCompareFile` — valid file, missing file, folder, bad JSON, tampered checksum, wrong
    format, newer version, oversized; every message names the file;
  - CLI: text and `--json` for identical and changed bundles (exact keys, values and lines),
    relative paths, read-only (no `.git/baton`, clean `git status`, bytes unchanged), `--help`
    listing;
  - CLI: bad JSON (text and `--json`), tampered bundle, missing file, no argument and one argument
    exit 1 with the file named and nothing on stdout;
  - CLI: masking — a bundle carrying raw secrets prints only masked values in text and JSON.

## Design notes

- **Session record, not handoff record.** Bundle format v1 carries a session record (`id`, `agent`,
  `cwd`, `start`, `end`, prompts, plan, plan_tool, files, commands, questions, tool_calls, commits)
  and export metadata; it has no handoff name, state or note fields. The comparison covers every
  record field; open questions stand in for the notes. A `baton compare-bundles` of two local
  handoffs is not part of this round (`baton lint` reads handoffs).
- **Export metadata is not content.** `created_at`, `masked`, `truncated` and `checksum` change
  between two exports of the same session, so they are ignored and the record alone decides `same`
  (the same rule `baton verify` uses to summarize, without comparing them).
- **Masked and capped before comparing.** As in `baton diff` and `baton search`, every string goes
  through `capForMasking` + `maskSecrets` + the cap before it is compared or printed, so secrets
  and home folders (`~`) cannot be read out through differences and long prompts/commands stay
  bounded. Two raw strings that differ only in a masked secret compare equal, as search cannot find
  them.
- **Order matters for prompts and plan steps.** Prompts are a conversation and plan steps an
  ordered list; a reorder is reported (`prompts.order`, `plan.order`). Files, open questions and
  commits are compared as sets, as `baton diff` compares them.
- **Errors name the file.** `parseBundle` messages do not include the file name; `readCompareFile`
  prefixes the path (missing / oversized / unreadable messages already carry it), matching the
  spec's "clear error naming the file and what is wrong".

## Gates (cache copy `~/.cache/vibe-r13/r38-baton-compare-bundles`, Node 24.22.0)

- `npm run build`: pass (exit 0; backend, frontend, code, bundle-ui).
- `npm run typecheck`: pass (exit 0; import boundaries ok, design tokens ok, `check-scripts: 42
  scripts parse`).
- `node --import tsx --test test/compare-bundles.test.ts`: 11 pass, 0 fail.
- `test/verify.test.ts test/bundles.test.ts test/bundle.test.ts`: 18 pass, 0 fail.
- `npm test -w code` (run directly at nice 19 while the 1-minute load was 50–145, other projects'
  jobs): 721 pass, 9 fail, 2 cancelled — every fail was a timeout under load (120 s test timeouts,
  the 2 s hub cutoff measured at 20 s, the digest/doctor/connect CLI children, and 4 test files cut
  off mid-run); all 11 compare-bundles tests passed. The 10 files with a timeout or cutoff
  (`connect`, `digest`, `doctor`, `local-handoff`, `local-mcp`, `robustness`, `session-handoff`,
  `stats`, `status`, `timeline`) rerun alone: 342 pass, 0 fail.
- `npm test -w backend`: 109 pass, 1 fail (`connections.test.ts` slow-loris: `Unexpected end of
  JSON input` under load); `test/connections.test.ts` rerun alone: 8 pass, 0 fail.
- `npm test -w frontend`: 83 pass, 0 fail.
- `npm run check:pack`: pass (`baton-agent` 137 files, 642.0 KB packed; `check-version: ok
  (0.1.0)`).

## Not done / notes

- Local and CLI-only: no MCP tool, no web view; not published.
- Bundles only: hub artifacts, local handoffs (`baton lint` covers their content) and session
  transcripts are not compared.
- No `--repo`: both arguments are bundle files (relative to the current folder), as `verify`.
