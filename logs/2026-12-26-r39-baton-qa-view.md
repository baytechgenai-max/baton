# 2026-12-26 round 39: QA hardening of the frontend view, with tests (branch `r39/baton-qa-view`)

Audited the gallery and detail view for real defects — focus and keyboard, live updates, long text, themes
and the renderer's bounds — fixed the issues below, and added five browser DOM tests (each confirmed to
fail on the pre-fix build) and nine unit tests for the renderer.

## What was wrong and what changed

- **Focus dropped to `<body>` when picking a version.** Choosing a version rebuilds the pane; the version
  strip is refilled asynchronously after the history arrives, so the old `data-role="version"` restore query
  found nothing. `Gallery.#renderDetail` now notes that focus was on a version button and `detailPane`'s
  `setVersions` callback refocuses the open version button once the strip is filled (`gallery.ts`,
  `ui/detail-pane.ts`).
- **Focus dropped to `<body>` when leaving a compare or a preview.** The `← vN alone` and `← View source`
  buttons are removed with the view they belong to. `detailPane` now returns focus to the `Compare` /
  `Preview` action button in the action bar (`detail-pane.ts`).
- **Tab out of the Display menu dropped focus.** `ViewMenu` closed on Tab with `focusButton = false`,
  leaving focus on a now-hidden option. Tab now closes and returns focus to the Display button, so Tab
  carries on to the next control and Shift+Tab to the previous one (`ui/view-menu.ts`).
- **Escape / Cancel on the rename form dropped focus.** `identityForm` now focuses the edit button after
  swapping the form back (`ui/space-stats.ts`).
- **A live refresh wiped the rename form and its typing.** Every refresh rebuilt the stats line
  (`replaceChildren`), destroying the open `.who-form`. The stats line now rebuilds only when what it says
  changes (counts, identity, cap note); an open form is carried over to the new line, and focus (with the
  caret position) is restored when the stats line does rebuild (including the new edit button after a
  rename) (`gallery.ts`).
- **An in-place pickup scrolled the reader back to the top.** `#renderDetail` always set `scrollTop = 0`.
  It now resets only when a different artifact is opened (or the viewer picks one), and keeps the reading
  position for a re-read or an `acked`/`shared` patch of the same artifact (`gallery.ts`).
- **Long text widened the page, list and detail pane.** Verified in Chromium: a 12-recipient addressee made
  the list 4339 px wide in a 379 px pane; long markdown tokens scrolled the detail pane sideways. Fixed in
  `styles.css`: prose, links, list items, quotes, inline code and headings wrap with `overflow-wrap: anywhere`;
  fenced code and `.scroll` tables keep their own scroll; address badges are cut with an ellipsis (raw value
  stays in `title`); user/agent/machine chips and tags wrap; row meta, ack notes and the space name wrap; the
  brand row can shrink.
- **Huge diffs were unbounded.** `renderMarkdown` was capped at 200,000 characters but `renderDiff` and
  `renderLineDiff` were not. `renderDiff` now clips at 200,000 characters / 20,000 lines and
  `renderLineDiff` draws at most 20,000 lines, each with a note saying what was cut (`render.ts`).
- **Token check for accent-as-text.** `check-tokens.mjs` now also checks `--baton-color-accent` on the page
  and surface backgrounds (markdown links, the view-menu check, diff hunks): 20 text pairs at 4.5:1 and the
  focus ring at 3:1 in 3 themes.

## Tests

- `frontend/test/render.test.ts` (new, 9 tests): `humanSize`/`timeAgo` boundaries; markdown structure by
  heading depth (h6 ceiling, seven hashes plain), link allowlist (`javascript:`, `data:`, `//` stay text;
  label > 400 and target > 2000 characters unlinked), the 200,000-character clip, diff line classes and
  char/line caps and the 501×501 DP fallback, line diff output and "No textual changes.", CSV quoting/newlines/
  TSV/300-row cap, `renderBody` by kind (invalid JSON as written, text never parsed as HTML), and
  `renderPreview`'s empty sandbox and encoded SVG data URL.
- `frontend/e2e/gallery.dom.mjs` (+5 browser tests, 13 in all): keyboard focus retention (version, compare,
  preview, View menu Tab/Shift+Tab, rename form Escape/Cancel); refresh keeps the rename form with text,
  focus and caret and Save returns focus to the new edit button; long text fits desktop and phone (page,
  list, markdown, handoff; table scrolls in its own box; ellipsis confirmed); in-place pickup keeps scroll
  position and another artifact opens at the top; list keys (Ctrl+Arrow ignored, End/Home clamp, roving tab
  stop, Enter opens).
- `frontend/e2e/gallery-dom.ts`: the fake `renameUser` port now updates `space.you.user`, as the hub does,
  so the stats rebuild and refocus after Save are exercised.
- Pre-fix check: built the new tests against `HEAD`'s `frontend/src` in a separate cache copy — 4 of the 5
  DOM tests fail there for the expected reasons (focus lost on version switch; form wiped by refresh; list
  4339 > 379 px; scroll reset to 0 on ack). The list-keys test is a regression guard and passes on both.

## Gates (cache copy `~/.cache/vibe-r13/r39-baton-qa-view`, Node 24.22.0)

The shared heavy queue was blocked for over 55 minutes (load 130–180, one slot held by a long verify job),
so the light checks and the small builds were run directly, and the headless browser checks under
`lockf /tmp/headless-browser.lock` with the Playwright Chromium 1259 binary (no Google Chrome is installed;
the e2e scripts were copied to `*.local.mjs` in the cache copy with `channel: 'chrome'` replaced by the
Playwright launch).

| Check | Result |
| --- | --- |
| Root `npm run typecheck` | exit 0: protocol, backend, frontend, code; import boundaries ok; design tokens ok (18 colour tokens, 52 `--baton-*` names, **20** text pairs at 4.5:1 and the focus ring at 3:1 in 3 themes); check-scripts 43 scripts |
| `npm run build -w backend` / `-w code` / `-w frontend` | exit 0; `index.html` 61.97 kB (gzip 20.46 kB), `mcp-app.html` 287.59 kB (gzip 78.07 kB) |
| `npm test -w frontend` | **92/92 pass** (83 before; +9 `render.test.ts`) |
| `test:dom -w frontend` (gallery DOM, Chromium) | **13/13 pass** (8 before; +5); pre-fix build: 9 pass, 4 fail |
| `test:ui -w frontend` (web UI e2e, real hub, Chromium) | ok (screenshots in `data/tmp/`) |
| `test:app -w frontend` (MCP App e2e, Chromium) | ok (12 tool calls through the host) |
| Backend / code suites, `npm run verify` | not re-run: the queue was blocked and no backend/code file changed; root typecheck covered their types |

## Files

`frontend/src/gallery.ts`, `frontend/src/ui/detail-pane.ts`, `frontend/src/ui/space-stats.ts`,
`frontend/src/ui/view-menu.ts`, `frontend/src/render.ts`, `frontend/src/styles.css`,
`frontend/scripts/check-tokens.mjs`, `frontend/e2e/gallery-dom.ts`, `frontend/e2e/gallery.dom.mjs`,
`frontend/test/render.test.ts` (new), `CHANGELOG.md`, `STATUS.md`, this log.
