# 2026-12-28 round 49: resilience and UX E2E slice — damaged files, atomic writes, quick-filter and readable-document browser checks (branch `r49/baton-resilience-e2e`)

## Why this slice

Round 48 added two user-visible surfaces: readable handoff documents (`baton export-handoff --md`
/ `--html`, read back by `baton import`, `code/src/export-handoff.ts` + `export-readable.ts`) and the
gallery quick filters (`frontend/src/filter.ts`, `ui/quick-filters.ts`, `gallery.ts`,
`ui/route.ts`). The hub store already had rounds of corruption/crash tests (torn `log.jsonl` lines,
`log.cut.json`, corrupt `space.json`, mismatched blobs, full-disk). This round probed the
remaining read/write paths for the same failures — local store (`.git/baton/handoffs/`), hub store
(re-checked), archive import, `baton import` of JSON / Markdown / HTML exports, and the write paths
of import/export — and extended the browser checks for the round-48 workflows.

## What was wrong and what changed

All product fixes have a failing-first test in `code/test/resilience-round49.test.ts` (9 tests,
written before the fixes; 9 failed on `3a24ee7`, 9 pass after).

1. **A failed import left an orphan content file**: `importHandoffExport` wrote `<id>.md` atomically
   and then `<id>.json` atomically; when the second write failed (for example a folder in the way or
   a refusing disk), the new `<id>.md` stayed in the store next to the old state (confirmed with a
   folder placed at the record path: `after failed import, dir: ['lh_test_abcdef.json',
   'lh_test_abcdef.md']`). It now writes both temporaries completely before renaming either into
   place, and if the record cannot be renamed it removes a new content file or restores the old
   bytes of an existing one (`code/src/export-handoff.ts`); a failed import now leaves the store
   byte for byte as it was with no orphan `.md` and no `.tmp`.
2. **A local handoff whose content file vanished gave a raw `ENOENT`**: `baton pull handoff/solo`
   and `baton resume handoff/solo` printed `baton: ENOENT: no such file or directory, open
   '.../<id>.md'`, while `baton export-handoff` already named it. `findLocal` (`code/src/local.ts`)
   now raises `Handoff <name> v<N> (<id>) has no content file in this repository's store: <file>`
   for all three commands.
3. **`baton import <folder>` threw raw `EISDIR` on POSIX**: `looksLikeHandoffExport` /
   `looksLikeBundle` opened the folder successfully and the read failed with an uncaught `EISDIR`
   (Windows answered `Handoff bundle not found`, so the message differed by platform). Both now
   read only regular files and treat a read failure as "not this kind", so the reader names the
   path in plain words: `Handoff bundle not found: <folder>` or, for a `.md` folder, `Handoff export
   not found: <folder>`. A dangling symlink (a file that vanished by the time it is read) gets the
   same plain message instead of `ENOENT`.
4. **A truncated readable document was reported as a malformed bundle**: a `.md` / `.html` export
   cut off before its kind marker (the first 62 bytes of a Markdown document) fell through to the
   bundle reader: `Not a handoff bundle: the file is not valid JSON.` `baton import` now routes a
   `.md` / `.html` (`.htm`) path to the handoff-export reader even when the marker did not survive,
   so every truncation of a readable document answers `Not a handoff export: ...` (missing embedded
   block or incomplete block), and the bundle reader stays for bundles. JSON keeps its current
   behaviour (a JSON file cut before its `"format"` line is indistinguishable from a damaged
   bundle).
5. **Unreadable files gave raw `EACCES`**: `readHandoffExportFile` and `readBundleFile` now catch a
   failed read and say `Could not read handoff export <file>: ...` / `Could not read handoff bundle
   <file>: ...` (matching `verifyBundleFile`'s existing wording and `readSpaceArchiveFile`).
6. **Output files were not written atomically**: `writeOutFile` (`baton export-handoff --out|--md|
   --html`, `baton template --out`, `baton archive export --out`) used `writeFile` in place, which
   truncates an existing file first and can leave a half-written file on a failed write, and succeeds
   over a file inside a read-only folder where a rename-based replace would be refused. It now
   checks the target is not a folder (and its nearest existing parent is a folder), writes a
   temporary beside the target and renames it over the target with `replaceFile` (same retry on
   Windows), cleaning the temporary on failure. A successful export replaces the file by rename (a
   new inode), a refused target still says `it is a folder` / `one of its folders is a file`, and a
   write refused by the file system (`permission denied`, `the disk is full`, ...) leaves the old
   file untouched.
7. **Hub store re-checked, no change needed**: `backend/test` already covers torn and partial
   `log.jsonl` lines (a short write without its newline; torn tail followed by new writes),
   `log.cut.json` corrupt/garbage sidecars, corrupt or mismatched `space.json`, malformed log
   records of the right JSON shape, blobs whose bytes no longer match their hash, full-disk
   publish/delete/version-prune, crash temporaries swept at startup, and fsync durability (133
   tests, unchanged). Archive import refuses a tampered/truncated/missing archive before writing
   (`code/test/archive.test.ts`), and bundle import replaces a damaged session file atomically.

## Browser and UX checks (round-48 workflows)

- **New `npm run test:doc -w frontend`** (`frontend/e2e/handoff-doc.e2e.mjs`, added to
  `infra/verify.mjs`, ten checks): a handoff whose name, message and content carry `<script>`,
  `<img onerror>`, a `javascript:` link, marker-quoting text and a fenced `<script>` is imported
  from its JSON export, exported to Markdown and HTML by the real CLI, imported back from both
  documents into fresh repositories (same record and content), and the HTML is opened in Chrome. It
  asserts: 0 scripts, 0 images, 0 embeds / stylesheets / svg / media / forms, 0 inline handler
  attributes, `window.__pwned` undefined, 0 dialogs, 0 console/page errors, only the file itself
  requested (no network), the embedded export hidden (`div.export` hidden, no client rects, no
  `baton-handoff-export:begin` / `"checksum"` / `"record"` in the page's text), the handoff content
  rendered (headings, table, code block, the literal `<script>` shown as text, the safe link as the
  only anchor), no sideways scroll at 390 / 405 / 420 / 768 / 1200 px, and the print media hidden
  block still hidden with no scripts.
- **Gallery DOM suite** (`frontend/e2e/gallery.dom.mjs`, 16 → 17 tests): a new test toggles a chip
  with Space on and off with focus kept on it, walks every chip by Tab in visual order (status,
  kind, tag), and checks 390 / 405 / 420 px in light and dark: no sideways scroll of the page or
  the bar and the live count + Clear filters inside the viewport. The existing 16 tests already
  cover click and Enter toggles, focus kept/restored, `role="status"` live count, Clear filters,
  empty-state text naming the filters, linked `state`/`kind`/`tag`, count-0 linked chips, capped
  lists, 390 px fit and WCAG contrast (4.83:1 light / 6.71:1 dark).
- **Web UI e2e** (`frontend/e2e/web.e2e.mjs`): adds a `?state=waiting&kind=diff` link (both chips
  pressed, live count), `?tag=PLAN&tag=review` (lower-cased, first wins), hostile `state` / `kind` /
  `tag` values in the address bar (no script runs, no chip pressed, no injected element, list
  whole again, bar still usable), and a 390–420 px pass over an active filter: no sideways scroll,
  Space / Enter toggles with focus kept, Clear filters clears the URL.
- **MCP App e2e** (`frontend/e2e/mcp-app.e2e.mjs`): its existing quick-filter coverage (counts,
  kind/tag/status, clear, facet update after pickup) is unchanged; now launches Chrome with
  `--use-mock-keychain --password-store=basic` like the other suites (also added to `web.e2e.mjs`
  and `handoff-doc.e2e.mjs`).
- **Docs claims**: checked against the tree: 12 MCP tools (`baton_publish` … `baton_gallery`,
  `baton_template`; `grep -o "'baton_[a-z]*'" code/src/server.ts | sort -u | wc -l` = 12),
  `code/README.md` "twelve tools", STATUS round-48 numbers matched the `3a24ee7` baseline (code
  947 / 944 pass / 3 skipped on Node 20, backend 133, frontend 101, DOM 16, 12 tool calls), and
  CONTRIBUTING's "nine checks" became "ten checks" for the new `test:doc`; README's browser list
  and CONTRIBUTING's browser-suite mentions include `test:doc`. (`docs/launch-post.md`, an
  owner-facing draft last refreshed in an earlier round, still says "13 gallery DOM tests" and
  older totals; left as the owner's draft.)

## Gates (this worktree, Node 20.19.4, via heavy.sh)

All via `sh ~/.cache/vibe-r13/heavy.sh baton …` (Node 20.19.4):

- `npm run build`: ok (backend, frontend, code, UI bundle).
- `npm run typecheck`: ok — `check-scripts: 42 scripts parse`, `import boundaries: ok`, `design tokens: ok`.
- `npm test -w code`: **956 tests / 953 pass / 0 fail / 3 skipped** (947 + 9 new in
  `code/test/resilience-round49.test.ts`; Node 20 skips 3 platform-specific tests).
- `npm test -w backend`: **133/133** (unchanged).
- `npm test -w frontend`: **101/101** (unchanged).
- `npm run check:pack`: ok — `baton-protocol` 4 files 4.7 KB, `baton-hub` 20 files 69.2 KB,
  `baton-agent` 163 files 740.1 KB; `check-version: ok (0.1.0)`.
- `npm run release:rehearse`: ok — offline install of the three tarballs, `baton --help`,
  `baton-hub --help`, web UI served (67.7 KB), `init` / `push` / `pull` round trip, `baton-mcp`
  `tools/list` (12 tools) + `baton_fetch`, `baton up`, consumer typecheck.
- Browser suites under `lockf` with Playwright Chromium 1255 (Chrome.app empty on this Mac): gallery
  DOM **17/17**, web UI e2e **ok**, MCP App e2e **ok (12 tool calls through the host)**, handoff
  document e2e **ok (0 scripts, 0 images, 0 dialogs, 0 extra requests; 390–1200 px fit)**.
- `npm run try` (part of `verify`, not run separately this round): unchanged code path; `verify`
  now lists ten checks (`test:doc` added).

## Limits

- The hub store is unchanged: its corruption and crash recovery was already covered by
  `backend/test` (rounds 3, 40, 41) and passed again.
- The browser suites were run with this worktree's Playwright Chromium (1255) under `lockf`
  because this machine's `/Applications/Google Chrome.app` is empty: the launch lines were
  temporarily switched from `channel: 'chrome'` to Playwright Chromium, with
  `PLAYWRIGHT_BROWSERS_PATH` at the existing ms-playwright cache, and restored to
  `channel: 'chrome'` before the commit. Nothing of the switch is committed. The machine was
  shared with other rounds (load 15–120), so wall times below are inflated by contention.
- A `.json` handoff export cut off before its `"format"` line is still reported as a bundle problem
  (there is no extension / content evidence it was an export); valid JSON that is not a handoff
  export and wrong-format JSON keep their existing bundle/export errors.
- A readable document cut after its end marker but inside the page's closing tags (HTML) still
  imports: the embedded export is complete and its checksum verified.
- `writeOutFile`'s temp + rename replaces a target symlink with a regular file rather than writing
  through the link (the same as other atomic writers here).
- `docs/launch-post.md` test totals (older draft) were not refreshed; README/STATUS/CHANGELOG and
  the round logs carry the current numbers.
- No interaction with the hub was changed; `importSpaceArchive` still stops part-way on a hub
  publish failure with its existing `Import stopped at ... (i of N versions done)` message (not
  rolled back across versions, as before).
