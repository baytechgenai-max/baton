# 2026-12-26 round 38: send one local handoff over chat — `baton export-handoff` (branch `r38/baton-handoff-export`)

A handoff kept in the repository (`.git/baton/handoffs/`: a record `<id>.json` and its markdown
`<id>.md`) could be moved to a teammate only through a hub or a clone. This round adds one portable
file you can send over chat: `baton export-handoff [name] [--out FILE] [--version N] [--repo DIR]
[--json]`, and `baton import` reads it back on the other machine.

## What landed

- `code/src/export-handoff.ts` (new):
  - `HANDOFF_EXPORT_FORMAT = 'baton-handoff-export'`, `HANDOFF_EXPORT_VERSION = 1`,
    `HANDOFF_EXPORT_LIMITS` (`bytes` 2 MB, `content` 1,000,000 characters; `id` 200, `name` 200,
    `who` 200, `message` 2000, `branch` 1000, `note` 2000, `hub` 1000, `tree` 200).
  - `HandoffExport`: `{ format, version, created_at, masked, truncated, record, content, checksum }`.
    `record` is the handoff's record from the store (`LocalHandoff`: `v`, `id`, `name`, `version`,
    `from`, `to?`, `message?`, `created_at`, `tree`, `branch`, `picked_up?`, `sent?`); `content` is
    its markdown; `checksum` is the sha256 hex of `canonicalJson` (from `bundle.ts`) over every
    other field (`handoffExportChecksum`).
  - `makeHandoffExport(handoff, content, { now? })`: pure. Masks every string with `maskSecrets`
    and caps it as the brief and the bundle do — the record's fields (name, from, to, message,
    branch, pickup and sent notes) and the markdown content alike: secrets become `***`, home
    folders `~`, and the replacement count is `masked`. The content is masked in place (no
    trimming), so a clean handoff travels byte for byte. Content over the cap is cut with `…`
    (`truncated: true`); a file still over 2 MB has its content trimmed until it fits.
  - `serializeHandoffExport` (pretty JSON + trailing newline), `parseHandoffExport` and
    `readHandoffExportFile`: strict validation of size, JSON object, `format`, `version` (newer and
    older versions refused), 64-hex checksum, ISO dates, every record field (id must match
    `LOCAL_HANDOFF_ID`, version ≥ 1, who objects, `picked_up` / `sent` shapes), content type and
    cap, then the checksum recomputed and compared (`Handoff export checksum does not match…`).
  - `pickExportHandoff(handoffs, ref?, version?)`: pure. No name: the newest handoff in the store
    (waiting or not). A name: its newest version; `name@N` or `version` picks another; an id picks
    exactly that handoff. A miss is a clear error that lists what exists (the newest version of
    each name with its id, masked and capped); an empty store has its own sentence.
  - `runExportHandoff(repoDir, { ref?, version?, now? })`: reads `listLocal` and the handoff's
    `.md`, then `makeHandoffExport`. Read-only.
  - `renderExportHandoff(exp, { file, bytes })`: the summary `--out` prints — what was written,
    state / sender / addressee / time, masked count, and how to import it (`baton import FILE`,
    then `baton resume <name>`).
  - `importHandoffExport(repoDir, exp)`: writes the record and content atomically into
    `.git/baton/handoffs/` (`<id>.json`, `<id>.md`), so the handoff is indistinguishable from one
    made here; returns `already: true` when both files already hold exactly this export.
- `code/src/cli.ts`:
  - `export-handoff [name] [--out FILE] [--version N] [--repo DIR] [--json]`: with no `--out` the
    file JSON prints to stdout (so `baton export-handoff > file.json` writes the same file); with
    `--out FILE` the file is written and a summary printed; `--json` prints the file JSON to stdout
    either way. `name@N` is accepted like `baton resume`.
  - `import`: a file whose first bytes say `"format": "baton-handoff-export"` (`looksLikeHandoffExport`)
    is parsed by `parseHandoffExport` and added with `importHandoffExport`; the output names the
    handoff, where it was kept (inside `.git: never committed`) and `baton resume <name>`. Session
    bundles go through the existing bundle path unchanged, and a missing file keeps
    `Handoff bundle not found`.
  - Help block: `export-handoff` and its flags; `import` now says it also takes a handoff export.
- `code/src/index.ts`: exports the module's functions, constants and types.
- Docs: README intro sentence, a `## Export one handoff as a file` section (examples, format,
  masking, import round trip, why not `.baton.json`), the CLI list block; `code/README.md` CLI
  lines; CHANGELOG's `baton-agent` list; STATUS.md's round-38 row.
- `code/test/export-handoff.test.ts`: 13 tests (7 unit + 6 real CLI with scratch HOME and git
  repositories):
  - unit: make/parse round trip, checksum independent of key order, pickup and sent records,
    field order;
  - unit: masking of secrets and home folders in record and content (same as `maskSecrets`), clean
    content byte for byte, `masked` count, no leaks;
  - unit: over-long content is capped and shortened (`truncated: true`) and still parses;
  - unit: tampered content and record caught by the checksum; malformed JSON, wrong format, newer
    and older versions, bad checksum, bad fields, oversized file;
  - unit: `pickExportHandoff` newest / name / newest version / `name@N` / `--version` / id / picked
    up; unknown name lists each name's newest version, masked; empty store;
  - unit: `renderExportHandoff` summary lines and import instructions;
  - unit: `importHandoffExport` into another repository, idempotent, re-export gives the same
    record and content; missing content file; not a git repository;
  - CLI: newest handoff exported on stdout (shape, record, content, checksum, read-only);
  - CLI: named, `name@N`, `--version`, id, `--repo`; unknown name error listing what exists; bad
    `--version`; empty store;
  - CLI: `--out` writes the same handoff as stdout (`--json --out` byte for byte) and prints the
    import summary; `--json` prints the file JSON with or without `--out`;
  - CLI: a handoff with a secret is exported masked like the brief and the report, in the record
    and the content, in the file and the summary;
  - CLI: export, then `baton import` on another repository: imported into `.git/baton/handoffs`
    (working tree clean), listed by `baton resume --list`, `Already imported` on a second import,
    re-export matches; tampered file, newer version and bad field refused with nothing imported;
    missing file and missing argument errors;
  - CLI: `--help` lists `export-handoff` and its flags, and `import` mentions handoff exports.

## Design notes

- **Own format, not a bundle.** The bundle format (`bundle.ts`) carries a `BundleRecord` built for
  a session brief (`id`, `agent`, `prompts`, `plan`, `files`, `commands`, `questions`, `tool_calls`)
  and has no field for the handoff's markdown, patches or record (name, version, sender, tree,
  branch). A handoff export is therefore a small versioned JSON of its own, sharing the bundle's
  checksum scheme (`canonicalJson` over every other field) and masking helpers; `baton import`
  tells the two apart by `format`.
- **Masking follows `baton brief` and `baton report`.** Both mask with `maskSecrets` (secrets as
  `***`, home folders as `~`); the handoff's stored markdown is not re-generated here, it is that
  same text masked again before it leaves the machine (masking is idempotent for its own output).
  The record's fields are masked the same way. Nothing else is read or added.
- **Import writes into the local store.** A handoff export becomes `.git/baton/handoffs/<id>.json`
  and `<id>.md`, so `baton resume --list`, `baton resume <name>`, `baton lint`, `baton digest`,
  `baton gc` and `baton export-handoff` treat it like any handoff. It carries the sender's code
  state, so resuming needs a clone of that repository with the commits it starts from (as with a
  hub handoff). Writing inside `.git` keeps the working tree clean and nothing can be committed.
- **Names.** An exported file is plain `.json`: `baton bundles` lists every `*.baton.json` as a
  session bundle, so that suffix is avoided (and documented in README).
- **Read-only export.** `export-handoff` only reads `listLocal` and the `.md`; `--out` creates the
  parent folders and writes the file, never the store.

## Gates (cache copy `~/.cache/vibe-r13/r38-baton-handoff-export`, Node 24.22.0, `nice -n 19`)

- `tsc -p code/tsconfig.json --noEmit` and `tsc -p code/tsconfig.test.json`: pass (exit 0);
  `tsc -p code/tsconfig.json` (the build), `tsc -p backend/tsconfig.json` and
  `node infra/check-scripts.mjs` (`42 scripts parse`): pass.
- `node --import tsx --test test/export-handoff.test.ts`: **13 pass, 0 fail** in source mode, and
  **13 pass, 0 fail** again against the built `dist` (CLI children through `dist/cli.js`).
- All 67 `code/test/*.test.ts` files, run in batches directly with `nice -n 19` because the shared
  heavy queue was blocked by machine load (load average 130-230 from other work): **775 tests, 774
  pass, 0 fail, 1 cancelled** — the cancelled one is `connect.test.ts`'s
  `--write for every client` test, killed at its 120 s timeout under that load (as previous rounds
  note, it passes alone; the machine load, not this change). The batches:
  - `bundle`, `cli`, `agent-consistency`: 20 pass.
  - `local-handoff`, `session-handoff`, `digest`, `lint`, `gc`: 76 pass.
  - `report`, `verify`, `bundles`, `doctor`, `status`, `timeline`, `stats`, `search`: 83 pass.
  - `diff`, `engine`, `entry`, `errors`, `handoff`, `mask`, `rename`, `robustness`, `local-send`,
    `tls`, `http`, `lan`, `goose-yaml`: 70 pass (after building `backend/dist` in the cache copy,
    as `entry.test.ts` asks).
  - the other 37 files (per-agent session readers, `connect`, `mcp`, `local-mcp`, `app-check`, ...):
    513 tests, 512 pass, 1 cancelled (above).
  - `export-handoff`: 13 pass.

## Not done / notes

- Local and CLI-only: no MCP tool, no web view; not published.
- `baton verify` and `baton bundles` stay bundle-only (`*.baton.json`); a handoff export is checked
  by `baton import` (and by `baton export-handoff` when writing it).
- No `--prompts`-style option: the handoff content is the stored markdown, masked as is.
