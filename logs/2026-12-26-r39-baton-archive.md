# 2026-12-26 round 39: back up a hub space to one archive file — `baton archive export` / `baton archive import` (branch `r39/baton-archive`)

A hub space's artifacts could move to another space or hub only by republishing them one by one
(`baton pull` then `baton push`), losing versions, tags, messages, addressees and parent links.
This round adds one archive file for the whole space, and an import that restores it into another
space.

## What landed

- `protocol/index.d.ts`, `backend/src/store.ts`, `backend/src/app.ts`, `docs/api.md`: optional
  `before_seq` on `GET /v1/artifacts` (`ListQuery.before_seq`): only artifacts with `seq` smaller
  than the value, the pair of `since_seq`, so a client can page backwards past the 500-entry list
  cap. A malformed value is ignored like `since_seq`. Test in `backend/test/hub.test.ts` (pages of
  2 over 5 artifacts, then one; malformed value ignored).
- `code/src/archive.ts` (new):
  - `SPACE_ARCHIVE_FORMAT = 'baton-space-archive'`, `SPACE_ARCHIVE_VERSION = 1`,
    `SPACE_ARCHIVE_LIMITS` (`bytes` 128 MB, `blob_bytes` 64 MB, `artifacts` 5000; name 200, mime 200,
    message 2000, to 200, parent 40, who 200, note 1000, hub 1000, space 200, tags 20, tag 40,
    acks 50), `ARCHIVE_PAGE = 500`.
  - `SpaceArchive`: `{ format, version, created_at, space: { name, created_at? }, source_hub?,
    counts: { names, versions, blobs, bytes }, artifacts: SpaceArchiveArtifact[], blobs: Record<sha256,
    SpaceArchiveBlob>, checksum }`. `artifacts` are every live version in ascending `seq` with the
    hub's metadata (id, seq, name, version, kind, mime, text, size, sha256, tags, message?, to?,
    parent?, author, created_at, acks); `blobs` hold each distinct content sha256 once
    (`{ encoding: 'utf8' | 'base64', bytes, data }`); `checksum` is sha256 hex of `canonicalJson`
    (from `bundle.ts`) over every other field (`spaceArchiveChecksum`).
  - `makeSpaceArchive(input)`: pure. Sorts by `seq`, checks each entry's bytes against its `size`
    and `sha256`, stores each sha256 once (UTF-8 when the artifact is text and the bytes are valid
    UTF-8 without NUL, else base64), computes `counts` and the checksum. Content is not masked: an
    archive is a backup of the space, unlike `baton export` / `baton export-handoff`.
  - `serializeSpaceArchive` (pretty JSON + trailing newline), `parseSpaceArchive` and
    `readSpaceArchiveFile`: strict validation of file size (without reading an oversized file),
    JSON object, format, version (newer and older refused), checksum (before detailed checks),
    `space`, `source_hub?`, `counts`, artifacts (ids `art_<12>`, ascending `seq`, unique ids and
    name@version, name/tag/kind/mime/who/ISO/ack caps, parent not self and not later), blobs
    (sha256 keys, encoding, canonical base64/UTF-8, `bytes`, data hashes to its key), artifact↔blob
    existence and size, and counts matching the contents. A dangling parent is allowed (its parent
    was deleted on the source hub), and `importSpaceArchive` leaves it out.
  - `listAllVersions(hub)`: pages the listing newest first with `before_seq` (500 per page) into
    ascending `seq`; a hub that ignores `before_seq` (same newest page again) is an error.
  - `runSpaceArchive(hub, { now? })`: reads `hub.space()`, lists all versions, fetches `acks` (only
    when `ack_count > 0`, via `hub.get`) and `raw` bytes (4 at a time), then `makeSpaceArchive`.
    Read-only.
  - `importSpaceArchive(hub, archive)`: preflight refuses a read-only role, an artifact over
    `max_artifact_bytes`, or the archive over `max_space_bytes` before anything is written. For each
    version in order: skips when the target already has a live version of that name with the same
    sha256, mime, tags, message and addressee (whatever its version number); else publishes with
    `name`, `content` or `content_base64`, `mime`, `tags`, `message`, `to: a.to ?? ''` (so an absent
    addressee is not inherited from an earlier version) and `parent` remapped to the restored
    parent's new id. Returns `{ space, hub, by, artifacts, totals }`; a publish failure is wrapped
    with the version and how many were already restored.
  - `renderArchiveExport` / `renderArchiveImport`: the text summaries (what was written, counts,
    the not-masked note, how to import; `+` published, `=` already there, renumbered and dropped
    parent notes, a summary line).
- `code/src/cli.ts`: help block "Space archive" (archive export / archive import with flags and
  `--json` shapes), `case 'archive'`: `export` (stdout JSON without `--out`; `--out FILE` writes
  and prints the summary; `--json` prints the archive JSON) and `import FILE` (validates, imports,
  `show`) plus a usage error.
- `code/src/index.ts`: exports the module's functions, constants and types.
- Docs: README intro sentence, a `## Archive a space` section (examples, format, non-masking import
  rules, renumber/parent handling, limits and paging), the CLI block; `code/README.md` CLI lines;
  `docs/api.md` `before_seq`; CHANGELOG (baton-protocol, baton-hub, baton-agent); STATUS row.
- `code/test/archive.test.ts`: 16 tests (7 unit + 9 real CLI against two spaces on a real hub):
  - unit: make/parse round trip, dedup blobs, counts, checksum and key order, UTF-8 vs base64 (NUL
    bytes), metadata mismatch and duplicate id refused;
  - unit: tampered checksum/content/tag, not JSON, wrong format, newer/older version, bad checksum,
    blob hash mismatch (resealed), missing blob, size mismatch, bad counts, bad name/tag/base64,
    descending seq, repeated name@version, self/later parent; dangling parent allowed;
  - unit: `readSpaceArchiveFile` valid, missing, oversized sparse file; render export lines;
  - unit: `listAllVersions` paging (501 versions, two calls, `before_seq` = 2) and stubborn hub error;
  - CLI: help lists archive export/import; export stdout read-only, unmasked (secret and home path
    present), acks, deleted artifacts absent, dangling parent; `--out` summary and `--json`; second
    export same counts/artifacts/blobs;
  - CLI: import into another space restores bytes, versions, tags, message, addressee (cleared on
    v2), mime/kind/text, remapped parent, dropped dangling parent, no acks, importer as author; text
    summary on re-import (`=`, unchanged, summary); repeat import publishes nothing even after ack
    in the target; re-export from target matches artifacts, blobs and counts;
  - CLI: tampered, wrong-format, missing and argument-less imports refused with nothing published;
    usage error;
  - CLI: read-only token refused; no token refused; archive over a tiny hub's 8-byte artifact limit
    refused before writing; empty space exports/imports (nothing to restore);
  - CLI: import into a space that already has the name renumbers (`version_drift` 2, `+ plan.md v2
    (archive v1)`), parent remaps to restored v2 (target v3), repeat import unchanged.

## Design notes

- **JSON container, not tar.** The repo has no archive dependency and its export formats (bundle,
  handoff export) are versioned JSON with `canonicalJson` + sha256 `checksum` and strict
  `parse*` validation. Blobs are content-addressed as keyed entries, so duplicate content travels
  once. A 128 MB file cap covers the common space (25 MB artifact limit becomes ~33 MB base64).
- **Not masked.** Bundle and handoff exports mask secrets/home folders because they go over chat;
  a space archive must restore the exact bytes, so it is treated like the hub's data directory.
- **Publish semantics, not a new hub endpoint.** Restoring uses the existing write API, so the hub
  keeps its author/time/ack ownership model; the archive keeps source provenance as metadata. A
  repeat import matches existing content+metadata by name (independent of version number), which
  also avoids re-delivering an acknowledged handoff.
- **Backwards paging.** `before_seq` is the minimal optional query addition to make export complete
  past the 500-listing cap; existing clients and hubs are unaffected, and export detects a hub that
  ignores it instead of looping or truncating.

## Gates (cache copy `~/.cache/vibe-r13/r39-baton-archive`, Node 24.22.0, `nice -n 19`)

The shared heavy queue was blocked by machine load (~100-130 from other agents), so builds and
suites ran directly at nice 19 in the cache copy, as round 38 did; the queued duplicate job was
stopped once the direct runs finished.

- Builds: `tsc -p backend/tsconfig.json`, `tsc -p code/tsconfig.json`, `npm run build -w frontend`
  (vite) and `node infra/bundle-ui.mjs`: all exit 0.
- `npm run typecheck` (protocol, hub, frontend headers/boundaries/tokens, agent; `check-scripts: 42
  scripts parse`): exit 0.
- Backend (`node scripts/run-tests.mjs`): **111 tests, 111 pass, 0 fail**; `hub.test.ts` 15/15.
- Frontend unit (`npm test -w frontend`): **83 tests, 83 pass, 0 fail**.
- Code (`node scripts/run-tests.mjs`, CLI children through the built `dist`): **829 tests, 829
  pass, 0 fail**; `archive.test.ts` 16/16; `cli.test.ts` 10/10; `agent-consistency.test.ts` 5/5.
- `npm run check:pack`: packaging checks passed; `check-version: ok (0.1.0)`.
- `npm run verify` as a whole was not run (its build and browser suites need the shared queue,
  which was waiting on load); browser suites are unaffected by this change (no frontend code
  changed; only an optional `ListQuery` field).

## Not done / notes

- No MCP tool: archiving and restoring are CLI-only (`baton archive export|import`).
- Acknowledgements, authors, timestamps, ids and public share links are not recreated in the target
  space; original metadata (except share links) travels in the archive.
- A space over 5,000 versions or 64 MB of distinct content needs a larger cap (the error says so).
