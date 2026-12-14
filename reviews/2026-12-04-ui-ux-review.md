# UI/UX review — Baton gallery (2026-12-04)

Scope: `frontend/src/{gallery,web,mcp-app,render,styles,types}`, both e2e suites, `docs/web-ui-{light,dark}.png`, `docs/mcp-app.png`. Read-only; input to the UI-layer decision.

## 1. What works and should not be lost

- **Identity chips.** `who()` renders user/agent/machine as three color-coded chips (`gallery.ts:19-27`, `styles.css:163-182`) — the differentiator, and the right atom for dense rows too.
- **Safety as an invariant.** Text-only DOM, restricted links, sandboxed HTML/SVG preview (`render.ts:40-47,396-408`) let layout experiments proceed without new security review. Keep the hostile-markdown and preview assertions (`web.e2e.mjs:84-114`).
- **The `Source` seam.** Surface differences are optional methods (`types.ts:68-80`), not branches. Build the UI layer on this plus an equivalent `UiConfig`.
- **Detail handoff banner** (`gallery.ts:314-322`), **mobile one-pane + Back** (`styles.css:635-661`), and specific empty states (`gallery.ts:179-182`).

## 2. Problems

**H1 — Selecting an artifact rebuilds the list and destroys focus.** `select()` calls `this.render()` (`gallery.ts:207-213`), which `replaceChildren`s every row (`gallery.ts:176`). Pressing Enter on a focused row sends focus to `<body>`; SSE refreshes do the same (`web.ts:195`). Fix: toggle `.sel`/`aria-selected` in place; reconcile rows by `data-id` and preserve focus during refresh.

**H2 — Live updates are invisible and the detail goes stale.** New artifacts just appear; the API returns top-level `seq` (`backend/src/app.ts:347`) but `Snapshot` drops it (`types.ts:52-56`, `web.ts:67-73`), so "3 new" is impossible. `setData` only calls `render()`, never `renderDetail` (`gallery.ts:91-94`), so an ack made elsewhere never appears in an open pane. Fix: keep `seq`, add a "N new" pill and 4s arrival highlight; patch the open detail; coalesce event bursts to one refresh per ~300ms (`web.ts:103-130`).

**H3 — Handoff state is illegible from the list; broadcast renders as `→ *`.** Rows print the raw address (`gallery.ts:200`); the screenshot's bench.csv row shows a literal `→ *` (`docs/web-ui-light.png`), and `*`/`all`/`everyone`/`anyone` are broadcasts (`backend/src/store.ts:320`). Rows never say who picked up; the Ack `note` is supported (`types.ts:7-11`) but never sent (`web.ts:81-83`). "For me" is really *open* handoffs (`backend/src/store.ts:697-708`), so pickups vanish — and search silently does nothing there because `/v1/inbox` gets no `q` (`web.ts:71`, `gallery.ts:174`). Fix: humanize ("→ everyone", "→ bob", "→ alice/claude-code@alice-mbp"); three row states — *mine, unpicked* (accent), *picked up by X · 2m* (ok), *elsewhere* (muted); rename to "My handoffs"; add "Awaiting pickup" over your own publications; accept a pickup note.

**H4 — The view switcher conflates navigation and filters, and cannot grow.** `View = 'all' | 'inbox'` (`gallery.ts:29`) sits as tabs beside search and refresh (`gallery.ts:78`), reading as two of an expected many. Switching strips `.viewing` (`gallery.ts:150`) — a mobile hack run on desktop — and leaves a selection absent from the list. The backend supports `kind`, `tag`, `author`, `to`, `prefix` (`backend/src/app.ts:334-347`); the UI sends only `q` (`web.ts:70`). Fix: one **Views** menu (Recent, My handoffs, Awaiting pickup, By kind, By author) plus removable filter chips, one query param each; one active view, filters compose; re-scope selection when it leaves the result.

**M1 — Version compare is newest-only and unmappable.** Only "Compare with v${newest}" exists (`gallery.ts:356-378`); v2 vs v4 is impossible, and each version button is a full `select()` that pushes a model-context update in chat (`mcp-app.ts:58-70`). Fix: two-slot base/target version picker; suppress `onSelect` for same-name version changes; URL-address versions.

**M2 — Diffs are unfolded.** `renderLineDiff` emits every unchanged line (`render.ts:346-357`); a 600-line plan with a 5-line change is unscannable. Fix: fold unchanged runs beyond 3 context lines; word-level highlight in changed pairs.

**M3 — Copy and errors are not truthful.** `Copy` is enabled before the body loads (`gallery.ts:282-287`) and copies `''` with "Copied to clipboard" while `read()` is pending (`gallery.ts:333-342`); it copies silently past the 400 KB truncation (`web.ts:76`; only hinted at `gallery.ts:340`). Errors land in a 12px bottom bar (`gallery.ts:96-99`, `styles.css:580-591`) with no retry. Fix: gate actions on `read`; say "Copied the first 400 KB"; inline error + Retry.

**M4 — No keyboard model.** Rows are buttons but lack arrow keys, Home/End, `/`-to-search and Escape-to-list (Back is click-only, `gallery.ts:305-306`); `.list` and `.detail` are not focusable, so they cannot be keyboard-scrolled (`styles.css:275-281,384-387`). Fix: roving tabindex (↑↓/jk, Home/End), Enter opens, Esc returns focus, `/` focuses search, `tabindex="0"` panes.

**M5 — No URL state.** A selection can only be shared by minting a public link, a mutation (`gallery.ts:292-299`); reload loses the view. Fix: `#/a/<id>` + `?q=`/`?view=` via `replaceState`, restored on load.

**M6 — Theme is OS-only, density is hardcoded, chat height is fixed.** `data-theme` is supported (`styles.css:39-55`) but `web.ts` never sets it; the MCP app correctly follows the host (`mcp-app.ts:75-80`). Every row is 3–4 lines with literal padding (`styles.css:292-306`); there is no compact mode. The chat frame is pinned to 560px (`styles.css:88-90`) and breaks on *viewport* width (`styles.css:635`), the wrong signal inside a chat. Fix: config-driven theme/density/layout; tokenized row metrics; `ResizeObserver` for the breakpoint.

**L1** Rename is hover-dashed only (`styles.css:184-197`) yet decides pickup attribution — show a persistent "You're acting as guest — set your name" pill.
**L2** Header stats are static noise (`gallery.ts:159-165`) while `members[].last_seen` (`types.ts:36-40`) is unused; show presence instead.
**L3** Inbox count uses `--err` (`styles.css:255-266`), framing a handoff as an error.
**L4** `Loading…` is a list item (`gallery.ts:83`), not a skeleton.

## 3. Interaction proposals

- **Keyboard:** ↑↓/jk/Home/End move selection; Enter open, Esc back; `/` search; `c` copy, `d` download, `p` pick up, `[`/`]` version; `?` sheet.
- **Focus/selection:** never rebuild focused nodes (H1); keep a scrolled-out selection visible; one polite `aria-live` announcement, not per refresh.
- **Pickup:** one click, optional note, optimistic with 5s undo; after pickup offer a copyable `baton_fetch` line so the handoff becomes work.
- **Search/filter:** scoped and labeled ("name, message, tag, author — not content"); chips for kind/tag/author/addressee; result count; filtering must work in My handoffs (H3).
- **Loading/empty/error:** skeletons; inline retry; empty states naming the exact command (`baton push --to bob plan.md`).
- **Live:** coalesced refresh, "N new" divider, detail patched in place, toast only for handoffs addressed to you.
- **Mobile:** history-backed Back (Android back currently leaves the page); sticky detail header; no hover-only affordances.

## 4. Layout / theme / density options

One resolved `UiConfig { layout, density, theme }` per surface. Layouts: `list-detail` (default), `table` (sortable: kind, name, version, author, addressee, pickup, age — for CI/benchmark spaces), `board` (columns by handoff state or author), `single`. Density: comfortable / compact (one-line rows, message on hover). Themes: `auto|light|dark` on the web, host-forced in chat.

Choosing without clutter: one **Display** popover (theme, density, layout), separate from **Views**; defaults from width and role; only two new toolbar controls. Persist via the existing safe `store()` (`web.ts:12-21`); ignore stored theme in the MCP app.

## 5. Acceptance criteria for a first release

1. `UiConfig` resolved per surface (defaults → storage → host), invalid values falling back, unit-tested.
2. Web theme and density persist across reload with no theme flash; MCP App follows the host only.
3. ≥5 views; every filter a removable chip; URL state restored on load and Back.
4. Selecting a row preserves the DOM node; Playwright asserts `document.activeElement` is that row after click and refresh.
5. Arrow/Home/End/Esc/`/` work; both panes keyboard-scrollable; no new axe violations.
6. ≤1 refresh per 300 ms burst; arrivals marked; an ack from another client appears in the open detail.
7. Broadcast renders "everyone"; list shows picked-up-by and time; notes accepted; "My handoffs" and "Awaiting pickup" filter correctly.
8. Any two versions comparable and version URL-addressable.
9. Compact and table layouts render 200 artifacts without layout shift or console errors.
10. Existing e2e suites pass unchanged or with documented selector migrations.

**Recommendation:** ship H1–H4 first — they are failures of communication, not polish — then the `UiConfig` skeleton with theme and density only. Defer table/board until the Views menu and keyboard model land, so new layouts inherit interaction rules instead of duplicating them.
