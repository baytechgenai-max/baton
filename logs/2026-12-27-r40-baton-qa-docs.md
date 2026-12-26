# 2026-12-27 round 40: docs QA — README, docs, CHANGELOG and STATUS checked against the code after round 39 (branch `r40/baton-qa-docs`)

Base: main `34827e8` (round 39). Task: compare README.md, code/README.md, docs/api.md, CONTRIBUTING.md, CHANGELOG.md
and STATUS.md against the code for the round-39 features (`space-stats`, `tag`/`untag`/`tags`, `bundles --tag`,
`activity`, `archive export`/`import`, `pin`/`unpin` + `gc`), the HTTP endpoints, counts, config/MCP snippets and
the examples; fix stale or wrong statements. Docs and STATUS/log only; no code changed.

## What was stale, and what the code says

1. **STATUS.md had three duplicated round-39 rows.** `r39/baton-pin`, `r39/baton-stats` and `r39/baton-tag` each
   appeared twice: the row added with the feature (with its docs commit) and a second row added by the later
   "gate numbers" commit (`c7692dc`, `d8da4eb`, `a76d8c4`) instead of editing the first. Removed the three draft
   rows and kept the fuller ones with the gate numbers. Also the "Last updated: 2026-12-21 (round 13 …)" line was
   stale by 26 rounds; now 2026-12-27 (round 40).
2. **CHANGELOG `baton digest` entry named commands that do not exist / read another place**: "the same records
   `baton list`, `baton history`, `baton timeline` and `baton stats` read". `baton list` is not a command and
   `baton history` reads a hub artifact's versions. Now `baton resume --list`, `baton ls`, `baton timeline` and
   `baton stats`, as README says (round 39 fixed the README wording but missed the CHANGELOG entry).
3. **CHANGELOG CLI-hardening entry said `baton --version` and `baton -V` "(both are in `--help`)"**. `baton --help`
   prints `--version` (in `version` and Global options) but not `-V`; `-V` works (`code/src/cli.ts`). Reworded:
   "`baton --version` (listed in `--help`) and `baton -V` print the version".
4. **README `baton bundles --json` described `tags` as a comma-joined string** ("as stored, without spaces:
   `plan,wip`"). In `--json`, `tags` is an array of strings (`["plan", "wip"]`, `code/src/bundles.ts`); only the
   text table joins them with commas. Now: "an array of the bundle's tags, e.g. `[\"plan\", \"wip\"]`; the table
   joins them with commas: `plan,wip`".
5. **README `baton archive import` example did not add up**: summary "6 versions of 4 artifacts … 3 published, 1
   unchanged, 2 renumbered …, 1 parent reference dropped" above 4 lines (`+` ×3, `=` ×1). Published + unchanged
   = versions, and the two renumbered lines print `(archive vN)` (`renderArchiveImport`). Now: 4 versions of 3
   artifacts (2.5 KB): 3 published, 1 unchanged, and lines `+ plan.md v2 (archive v1)` / `+ plan.md v3 (archive v2)`.
6. **docs/api.md**:
   - `commits` row typo "`/undo`ne ones are dropped" → "`/undo` ones are dropped".
   - `baton_resume`'s structured content listed `{ artifact, resume, brief? }` with `resume` as `{ branch, commits,
     files, matches, tree, warnings, committer? }`. `code/src/server.ts` returns `{ handoff, resume, brief? }` when it
     takes the repository's own handoff (no hub set up, or no `ref`), and `ResumeResult` also has `in_place?`
     (`code/src/handoff.ts`) when the checkout already had the sender's files. Both added.
   - `VerifySummary` list gained `tags?` (`code/src/verify.ts`, valid bundle tags only).
   - The `GET /v1/artifacts` query row omitted `name=`, which `backend/src/app.ts` reads and `store.list` filters on.
7. **STATUS.md**: added the round-40 docs QA row at the top and this log.

## Checked against the built CLI (scratch hub on 127.0.0.1 and scratch git repository)

- `baton activity`: text header and aligned lines (`joined`, `published` `-> bob/codex`, `acked` note, `deleted`),
  `--limit 2` header `last 2 of 3 events`, `--json` `{ space: { id, name }, events, total }` with `total` the whole
  log; `--limit 0` and `--limit abc` exit 1 with `baton: --limit must be a positive whole number.` Matches README.
- `baton space-stats`: hub text and `--json` (key order, counts, `top_publishers` with `first`/`last`), empty space
  `No artifacts yet.`, `--local` in a git repo (empty `No handoffs yet.`, and with a local handoff), `--space local`
  on a hub refused with the hint to pass `--local`, unknown space refused; hub `--space` must be the token's space.
  Local file-type/extension rules match `spaceFileType` (extension of the name, else MIME, `unknown`).
- `baton archive export` / `import`: export summary lines and `(baton-space-archive v1, checksum …)`; import summary,
  `+` / `=` lines, `already there, unchanged`, re-import publishes nothing (`0 published, N unchanged`); the
  addressee travelled with the restored version (`to bob/codex`); text and `--json` shapes match the README.
- `baton tag` / `untag` / `tags` / `bundles --tag`: README examples reproduced exactly (`Tagged …`, `plan (2): …`,
  `Summary: 2 tags across 2 of 3 bundles.`, `Untagged …: plan`); Tags column only when a listed bundle has tags;
  `Summary: 2 bundles, 2 ok, 0 broken (tagged plan).`; no-match line; `--json` entry shape.
- `baton pin` / `unpin` / `gc`: `Pinned handoff handoff/for-bob (lh_…). baton gc will keep it.`, `--json`
  `{ action, items: [{ kind, id, name?, changed }], total }`; unknown ref error names the store; `gc --days 0` lists
  the pinned record apart (`Nothing to remove: 1 pinned item older than 0 days is kept …`, `pinned` in `--json`),
  unpinned `gc --days 0 --apply` removes it (`Would remove` / `Removed`), pins file untouched by `--apply`.
- `baton mcp-config --client claude-code|codex`: JSON snippet with the absolute `mcp.js` path and `--agent`, no token.
- `docs/api.md` routes against `backend/src/app.ts`: `/healthz`, `/v1/hub`, `/v1/spaces`, `/v1/space`, `/v1/artifacts`
  (GET/POST), `/v1/inbox`, `/v1/resolve`, `/v1/history`, `/v1/activity`, `/v1/artifacts/:id` (+`/raw`, `/ack`,
  `/share`, DELETE), `/v1/shared/:share` (+`/raw`), `/v1/events` — all documented; the error-code table matches the
  codes in `app.ts` / `store.ts`; `before_seq` filters `seq` smaller than it; `GET /v1/space` slices 100 members.
- Counts: 11 MCP tools (`code/src/server.ts`), 36 session agents, 37 `--client` clients (`CLIENTS`; 36 less Aider,
  plus `claude-desktop` and `dsh`), 9 checks in `infra/verify.mjs`, 42 scripts parsed by `check-scripts`, limits in
  `docs/api.md` (25 MB, 1 GB, 100 versions, 50 acks, 300 writes/min, 10,000 spaces, 100 streams, 200 waiters, 25 s
  ping) against `backend/src`. `agent-consistency.test.ts` 5/5 on the edited docs.
- Round-39 feature docs re-read against their code: `gc.ts`, `pins.ts`, `bundle-tags.ts`, `bundles.ts`,
  `activity.ts`, `space-stats.ts`, `archive.ts`; the documented flags of the new commands all exist
  (`space-stats --space/--local/--repo/--json`, `activity --limit/--json`, `archive export --out/--json`,
  `pin`/`unpin --space/--repo/--json`, `tag`/`untag`/`tags --repo/--json`, `bundles --tag`, `gc --days/--space/--apply`).

## Gates (cache copy `~/.cache/vibe-r13/r40/baton-qa-docs`, Node 24.22.0, `nice -n 19`)

- Builds (`npm run build -w backend`, `npm run build -w code`; the full build had passed before the edits): exit 0.
- `npm run typecheck`: exit 0 (import boundaries ok; `check-scripts: 42 scripts parse`).
- `npm run check:pack`: exit 0 (`packaging checks passed`; `baton-agent` 155 files, 704.6 KB packed; `check-version:
  ok (0.1.0)`).
- `code/test/agent-consistency.test.ts` + `entry.test.ts`: 8/8 pass on the edited docs.
- `npm test -w code` (`node scripts/run-tests.mjs`): 887 tests, 887 pass, 0 fail. (A first run after rsyncing the
  copy reported 6 `connect.test.ts` CLI failures because the copied `code/src` ctimes were newer than `code/dist`,
  so the tests took the tsx path with an empty test PATH; after `npm run build -w code`, `connect.test.ts` 229/229
  and the full suite 887/887.)
- `npm test -w backend`: 128/128. `npm test -w frontend`: 92/92.
- Not run: `npm run verify` (browser suites, `npm run try`, release rehearsal) — no browser or code change.

## Not done / notes

- No code files changed: README.md, docs/api.md, CHANGELOG.md, STATUS.md and this log only.
- `code/README.md` and `CONTRIBUTING.md` needed no further edits: their CLI synopses, client list, `--help` note and
  test/gate description matched after round 39's fixes.
