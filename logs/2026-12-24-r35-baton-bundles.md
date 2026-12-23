# 2026-12-24 round 35: the handoff bundles in this folder, with their verify state — `baton bundles` (branch `r35/baton-bundles`)

Baton can write a handoff bundle (`baton export`), check one (`baton verify`, round 33), import one
(`baton import`) and count the exported ones in a folder (`baton status`, round 34). This round
adds the listing that shows every bundle sitting in the folder and whether each still verifies:
`baton bundles [--repo DIR] [--json]`, read-only.

## What landed

- `code/src/bundles.ts` (new):
  - `BUNDLE_SUFFIX = '.baton.json'`, `BUNDLE_SKIP_DIRS = ['node_modules', '.git']`.
  - `findBundleFiles(repoDir)`: the regular `*.baton.json` files at the top of the folder and one
    level down (case-insensitive suffix, as `countExportedBundles` in `status.ts` matches). One
    level down means each direct subdirectory except `node_modules` and `.git`; deeper folders
    (two or more levels down) are not searched. Returns paths relative to the folder with `/`
    separators (`nested/codex.baton.json`). A folder that does not exist or cannot be read gives
    no files.
  - `inspectBundles(repoDir)`: verifies each found file with `verifyBundleFile` from `verify.ts`
    (so the same checksum logic as `baton verify`: size, JSON shape, `format`, `version`, the
    sha256 checksum recomputed by `bundleChecksum`, every field, enum and cap through
    `parseBundle`), then sorts newest export first by `exported_at` (`created_at`) and by file
    name for a tie; an entry with no usable export time (a `*.baton.json` that is not a bundle)
    sorts last. Each entry is `{ file, ok, error?, session, agent, exportedAt, title }`:
    - `file`: the relative path; `ok`: whether `baton verify` passes; `error`: the first error
      message (the checksum mismatch, or bad JSON / wrong format / version / field error), absent
      when ok;
    - `session`, `agent`, `exportedAt`, `title`: from `verify`'s masked, capped summary
      (`session`, `agent_label`, `exported_at`, `title`); a file that is not a bundle of this
      format and version has `session: 'unknown'`, `agent: 'unknown'`, `exportedAt: ''`,
      `title: ''`.
    Returns `{ bundles, total, ok, broken }`.
  - `renderBundles(report)`: an aligned table (`File`, `Session`, `Agent`, `Exported`, `Title`,
    `State`) with the short session id (first 8 characters, as `baton timeline` prints it), the
    export time as `YYYY-MM-DD HH:MM UTC`, `ok` or `broken`, and the error on an indented line
    under any broken row; then a blank line and `Summary: N bundles, M ok, K broken.` (singular
    `bundle` for one). A folder with no bundles prints
    `No handoff bundles (*.baton.json) found here.` (text only; `--json` prints `[]`).
- `code/src/cli.ts`:
  - `baton bundles [--repo DIR] [--json]` beside `verify`. `--repo` defaults to the current
    folder; `show` prints the array for `--json` and `renderBundles` otherwise. Help block added
    under `verify`.
  - Nothing is written, imported, published or acknowledged; the command exits 0 even when a
    bundle is broken (the summary and `--json` say which).
- `code/src/index.ts`: exports `BUNDLE_SKIP_DIRS`, `BUNDLE_SUFFIX`, `findBundleFiles`,
  `inspectBundles`, `renderBundles` and the `BundleEntry` / `BundlesReport` types.
- Docs: README intro sentence, the bundle paragraph and a `## Bundles in this folder` section
  (example table, the checks and columns, the `--json` shape, the empty-folder message,
  read-only), a `baton bundles` block in the CLI list; `code/README.md` CLI line; CHANGELOG's
  `baton-agent` list; STATUS.md's round-35 row.
- `code/test/bundles.test.ts`: 6 tests (3 unit + 3 real CLI, scratch `HOME` and git identity so no
  real config or agent store is read):
  - unit: a temp folder with a valid bundle, a newer valid bundle, a nested valid bundle, a
    tampered bundle, an unrelated `notes.json`, non-bundle `.txt` files, a bundle two levels down,
    and bundles under `node_modules/` and `.git/`: `findBundleFiles` finds only the top-level and
    one-level-down `*.baton.json` files; `inspectBundles` lists them newest first, ok vs broken,
    the checksum error and the masked summary fields, key order with and without `error`, and
    `renderBundles` exact rows, error line and summary `Summary: 4 bundles, 3 ok, 1 broken.`;
    nothing leaks (no secrets, no `/Users/me`);
  - unit: same export time sorts by file name; a `*.baton.json` that is bad JSON or the wrong
    format is listed broken, last, with `unknown` / empty fields and its error;
  - unit: an empty folder, a folder with only other JSON, and a folder that does not exist have
    no bundles and print the clean message;
  - CLI: `baton bundles` in a temp repo: exact table (newest first: nested codex, tampered,
    claude), the checksum error under the broken row, `Summary: 3 bundles, 2 ok, 1 broken.`,
    unrelated JSON / `node_modules` / `.git` / deeper bundles not listed;
  - CLI: `--json` exact array and key order (`file, ok, error?, session, agent, exportedAt,
    title`), `--repo` from another folder (relative paths, one-bundle summary), and an empty
    folder (`No handoff bundles (*.baton.json) found here.` and `[]`);
  - CLI: read-only (no `.git/baton` created, `git status` and every bundle file unchanged), and
    `--help` lists `bundles [--repo DIR] [--json]`.

## Design notes

- **Same verify logic.** Each file goes through `verifyBundleFile`, the function `baton verify`
  uses, so a bundle is ok or broken for exactly the same reasons in both commands; the error
  shown is that command's message (the checksum mismatch for a tampered file). A file named
  `*.baton.json` that is not a bundle is still a candidate (by name) and is reported broken with
  the error `baton verify` gives; unrelated JSON files are not listed.
- **Where it looks.** The top of the folder and one level down, skipping `node_modules` and
  `.git` (so imported bundles in `.git/baton/sessions` are not listed, and dependency or git
  internals are not walked). Deeper folders are not searched.
- **Ordering.** Newest `exported_at` first; equal times by file name. A bundle that cannot be
  read as a bundle has no export time and sorts after the readable ones.
- **JSON.** `agent` is the agent as people read it (`Claude Code`), matching the table and
  `baton verify`'s `agent_label`; `session` is the full (capped) session id from the verify
  summary, while the table shows its first 8 characters. All strings come from `verify`'s summary
  and are already masked and capped.

## Gates (cache copy `~/.cache/vibe-r13/r35-baton-bundles`, Node 24.22.0, `nice -n 19`)

- `npm run typecheck`: pass (exit 0; `check-scripts: 42 scripts parse`).
- `npm run build`: pass (exit 0; backend, frontend, code, bundle-ui).
- `node --import tsx --test test/bundles.test.ts`: 6 pass, 0 fail.
- `npm test -w code` (through `heavy.sh baton`): **729 pass, 0 fail, 0 cancelled, 0 skipped**
  (723 before this round + the 6 bundles tests).
- `npm test -w backend`: 110 pass, 0 fail.
- `npm test -w frontend`: 83 pass, 0 fail.
- `npm run check:pack`: pass (packaging checks passed; `baton-agent` 129 files, 620.5 KB packed;
  `check-version: ok (0.1.0)`).

## Not done / notes

- Local and CLI-only: no MCP tool, no web view; not published.
- Only the top level and one level down are searched; a bundle deeper in a tree is not found
  (pass its folder to `--repo`).
- A broken `*.baton.json` does not make `baton bundles` exit 1: it is a listing, and the summary
  line and `--json` carry the state.
