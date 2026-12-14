# C-INTERACTION proposal

**Status:** Proposal for owner review, 2026-12-04.
Designer C of five. Scope: the interaction model and UX flows across every surface. Written against the code as it stands today, including the in-progress v1 of `frontend/src/ui/` (`config.ts`, `registry.ts`, `view-menu.ts`). Per the brief, the sibling proposals were not read.

## TL;DR

- **Make interaction a configuration, not a branch.** One `SurfaceProfile` per surface (web, chat, share) supplies capabilities, copy, action visibility, defaults and history. One serializable `Route` drives browse / detail / compare / inbox / publish / shared. The layout–density–theme config that already exists (`frontend/src/ui/config.ts`) is the first slice of this; extend it, don't replace it.
- **Fix three trust bugs before adding features.** The open detail pane goes stale after refreshes and mutations (`frontend/src/gallery.ts:118-121, 181-210`); every list refresh destroys keyboard focus (`gallery.ts:203`); and some controls do the wrong thing or nothing (Copy before content loads copies an empty string; Share in chat relies on a clipboard the frame may not have; the share page offers no actions at all).
- **Add navigation you can go back from.** Hash routes (`#/a/:id`, `#/inbox`, `#/compare/...`) buy deep links, browser/mobile Back, and testable screens in one change.
- **Browsing needs filters and honest limits, not a new layout.** The API already supports tag/kind/author/to filters (`backend/src/app.ts:333-338`) and the UI ignores them; the list silently caps at 200 (`frontend/src/web.ts:80`); search matches hidden content previews with no explanation (`backend/src/store.ts:374-383`).
- **Publish/upload is the one genuinely new screen.** Recommend P1 unless "contribute from the browser" is a launch requirement. Until it ships, empty states should hand off to the agent instead of printing a CLI command.

## Problem

Today the gallery is one class (`frontend/src/gallery.ts`, 425 lines) that composes the header, toolbar, list, detail, versions, compare and action bar for two different hosts: the hub web UI and the in-chat MCP App. The public share page forks a small detail renderer of its own (`frontend/src/web.ts:217-240`), and the landing page hand-assembles its card. Calls to action, empty states, error reporting and navigation are decided inline. The only things that are currently configurable are layout (two CSS variants), density and theme (`frontend/src/ui/config.ts:16-26`; `registry.ts:24-41`).

The result is a UI that is pleasant for the demo path and confusing at the edges. Concrete interaction failures, all grounded in the current code:

| # | Observed failure | Evidence | Consequence |
|---|---|---|---|
| 1 | Selection, tab, compare mode, version and search have no URL or history state. | Boot-only dispatch at `frontend/src/web.ts:232-251`; selection is `selectedId` + a `viewing` class (`gallery.ts:234-240`). | No deep links. Back button leaves the space. Android back skips list→detail. Refreshing loses where you were. |
| 2 | The detail pane is never refreshed after data changes. | `setData()` renders only the list (`gallery.ts:118-121`); `render()` rebuilds rows only (`181-210`). | After pickup or a live ack, the open detail still shows "Mark picked up" and stale ack lines. Switching to "For me" leaves an unrelated detail open. |
| 3 | Every refresh replaces all rows. | `this.listEl.replaceChildren(...)` at `gallery.ts:203`. | Keyboard focus falls to `document.body` on any SSE event; a keyboard or screen-reader user loses their place. |
| 4 | Actions can do the wrong thing or no-op. | `Copy` reads a `text` closure that is still `''` until `read()` resolves, so it "copies" empty text and reports success (`gallery.ts:309-313`); Share copies with `.catch(() => {})` (`319-325`), and in the chat sandbox the URL only lands in a status line. | The user believes content/link was copied when it was not. |
| 5 | Search is a black box. | Placeholder says "name, message, tag, author" (`gallery.ts:65`), but the server also matches the content preview (`backend/src/store.ts:374-383`); listings strip `preview` (`backend/src/app.ts:156-160`), so the row gives no reason. | "Why did this match?" Rows look random. |
| 6 | Filters and sort are absent although the API has them. | `/v1/artifacts` accepts `q, prefix, tag, author, to, kind, all_versions, since_seq, limit` (`app.ts:333-338`); UI sends only `q` (`web.ts:77-83`). | Finding a plan by tag or author means scrolling. Members are fetched (`types.ts:48`) and never shown. |
| 7 | Silent 200/100 caps and truncated inbox count. | Web list `limit=200` (`web.ts:80`); inbox default 100, `total` returned by the API (`app.ts:352-378`) but dropped by the adapter (`web.ts:81`); chat gallery uses `limit: 100` (`code/src/server.ts:359-361`). | The count can lie, and older artifacts are invisible with no "more" affordance. |
| 8 | Versions and compare are one-shot. | Version strip has only a `title` tooltip (`gallery.ts:406-421`); compare is always against the newest (`383-405`); no author/time/message, no "viewing an old version" warning. | Users cannot tell what they are looking at or compare the two versions they care about. |
| 9 | Publish/upload does not exist on the web. | Publish only via CLI/MCP (`README.md` tool table); create-space leaves the invite link as transient status text (`web.ts:174`, shown via `notify` at `web.ts:212`). | A browser-only user cannot contribute, and can lose the invite link before copying it. |
| 10 | Pickup is a bare irreversible button. | `Mark picked up` at `gallery.ts:295-302`; API supports a note (`app.ts:404-409`) and the CLI exposes it; no post-state, no distinction direct vs broadcast, own address never shown. | Users do not know who "you" are to receive handoffs, cannot leave a note for the author, and see no confirmation. |
| 11 | The share page is a generic read-only render. | Forked composer at `web.ts:217-240`; no copy/download/preview actions, no version note, errors reuse the landing card. | A recipient does not learn what Baton is, that the link is one version, or what to do next. |
| 12 | The chat card has no first-run, refresh or retry model. | "Loading…" is a list item (`gallery.ts:98`); connect failure replaces the whole app with a hint and no action (`frontend/src/mcp-app.ts:115-117`); fixed 560 px (`frontend/src/styles.css:88-90`). | Host quirks surface as a dead frame. There is no honest "live" story without SSE. |
| 13 | Chat capabilities are unused. | `app.openLink`, `app.downloadFile`, `requestDisplayMode` never called (`mcp-app.ts`); Download absent (`mcp-app.e2e.mjs:133`); links rely on `allow-popups`, which the test host does not grant (`frontend/e2e/host.ts:37`); host `--color-*` variables never map to `--bg/--fg/...` (`styles.css:1-15`). | Links and download are dead ends in chat, and host theming is only half applied. |
| 14 | Accessibility is class-only. | Selected row is `.sel` (`gallery.ts:231`); tabs are buttons with `.on`, no `role`/`aria-selected` (`74-78`); chips convey user/agent/machine by hue plus a `title` (`21-29`). | AT users cannot tell what is selected, which tab is active, or what a chip means. |

The owner brief ("better UI and interaction; UI layer switchable/pluggable/configurable; everything else isolated as components") reads to this proposal as: **make the interaction decisions explicit data, then make each screen a small state machine on top of shared components.** Visual restyling is out of scope here except where it changes comprehension (selection contrast, type ladder, touch targets).

## Design

### 0. Principles

1. **State is data.** Anything a user can point at (open artifact, tab, filter, compare pair) is a serializable value, not a closure. That makes it deep-linkable, restorable, testable and portable between web and chat.
2. **One action, one feedback channel.** A button owns its pending / success / error state. The status line is for ambient information (live status, last sync), not for the result of a click.
3. **After a write, re-read the entity.** List refetch alone is not enough; ack/pickup/share must refresh the open detail from the server.
4. **The server owns semantics.** Do not re-derive inbox membership, broadcast closing rules, addressee matching or share redaction in the UI. Consume `inbox`, `ack_count`, `role`, `share` and route additions through the API.
5. **Capabilities gate actions.** A missing `Source` method, a read-only role, a host without clipboard: the control changes shape (hidden, disabled with reason, or replaced by a copyable fallback), never fails after the click.
6. **Focus is a feature.** Selecting, going back and live refresh must land focus somewhere sensible and keep it there.

### 1. Global interaction model

#### 1.1 Surface profiles

A `SurfaceProfile` is the only place where surfaces differ. It is static per bundle (constant-folded), so the single-file build stays single-file.

```text
SurfaceProfile
├─ id: 'web' | 'chat' | 'share'
├─ capabilities
│   live:      'sse' | 'none'
│   write:     boolean                 // publish, ack, share
│   publish:   boolean                 // the publish dialog exists
│   clipboard: 'native' | 'host' | 'select-text'
│   links:     'native' | 'host'       // host = app.openLink
│   download:  'browser' | 'host' | 'none'
│   history:   'hash' | 'memory' | 'none'
│   fullscreen:'host' | 'none'
├─ chrome
│   height: 'fill' | 'fixed:560' | 'host'
│   defaultLayout: 'classic' | 'focus' | 'split'
├─ defaults: { density, theme }        // already exists in ui/config.ts
├─ copy: { emptySpace, emptySearch, emptyInbox, firstRun, error }
└─ actions: ActionPolicy               // see below
```

Action policy is a pure function, not `if` soup in the renderer:

```ts
type ActionId = 'pickup' | 'copy' | 'download' | 'preview' | 'share' | 'compare' | 'askAgent' | 'useInChat';

function actionsFor(a: Artifact, snap: Snapshot, p: SurfaceProfile): ActionId[] {
  const canWrite = snap.space.role === 'write' && p.capabilities.write;
  const mine = snap.inbox.some((x) => x.id === a.id);
  const out: ActionId[] = [];
  if (mine && canWrite) out.push('pickup');
  if (a.text) out.push('copy');
  if (a.text && canPreview(a.kind)) out.push('preview');
  if (p.capabilities.download !== 'none') out.push('download');
  if (canWrite && p.capabilities.write) out.push('share');
  if (a.text) out.push('compare');
  if (p.capabilities.links === 'host') out.push('useInChat');
  return out;
}
```

This is the concrete answer to "switchable/pluggable": a new surface (e.g. a VS Code webview) registers a profile and a source adapter; it does not fork `gallery.ts`. A layout skin registers in `ui/registry.ts` and adds CSS keyed off `data-layout`; it never touches data flow.

#### 1.2 Route + router

```ts
type Route =
  | { name: 'browse'; view: 'all' | 'inbox'; q: string; filters: Filters }
  | { name: 'detail'; id: string }
  | { name: 'compare'; base: string; target: string }
  | { name: 'publish'; draftId?: string }
  | { name: 'shared'; share: string };

interface Router {
  current(): Route;
  push(r: Route): void;      // user navigation: back closes detail
  replace(r: Route): void;   // typing, filters, live reconciliation
  back(): void;              // Esc / Back button; no-op in chat root
  onchange(cb: () => void): () => void;
}
```

- Web: `HistoryRouter` over `location.hash` (`#/a/<id>`, `#/inbox`, `#/compare/<base>/<target>`), `popstate` listener. UI prefs stay in the query string as they already do (`web.ts:204-209`). The invite fragment is consumed and stripped before routing starts (`web.ts:244-248`) — keep that ordering.
- Chat: `MemoryRouter` with a stack; Back is the existing `.back` control; Android/web history is irrelevant inside the iframe.
- Share: `NullRouter`; the route is fixed by `/s/:share`.

Selection semantics: on desktop split, choosing a row pushes `detail`; Back/ Esc pops to `browse` and restores focus to the originating row. On narrow screens this is the same stack, so hardware Back works for free.

#### 1.3 Feedback grammar

| State | Where it lives | Rule |
|---|---|---|
| Pending | On the button | Disable + progress label (`Picking up…`); `aria-busy="true"`; keep size to avoid layout jump. |
| Success | On the control / entity | Replace the button with the outcome (`✓ Picked up just now`); also announce via `role="status"`. Successful clipboard writes show "Copied" on the button for 2 s, not a global line. |
| Failure | Next to the control | `.form-error` under the action row with the server message and a Retry; no global status-only errors. |
| Ambient | Status bar | Live/offline state, last sync time, "N new since you looked". |
| Empty | Screen body | One sentence, one primary action, one copyable command where relevant. |

Errors are classified by `error.code` where available (the API exposes ~14 stable codes, `docs/api.md:22-34`), never by parsing messages. `401` sends the web user to the landing page; `403 read_only` hides write actions (policy recalculation); `409 too_many_acks` explains "publish a new version to hand off again"; `413/429` stay inline in the publish dialog.

#### 1.4 Truth, live and partial states

- **After every mutation**, call a new optional `Source.get(id)` and update the open detail, then refresh the list. Web: `GET /v1/artifacts/:id` (`app.ts:396-398`); the ack route also returns the full artifact, acks included (`app.ts:404-409`). Chat: `baton_fetch {ref: id, max_bytes: 1}` is enough metadata; note it re-reads content (see Trade-offs).
- **On data updates**, reconcile instead of rebuilding: if `selectedId` still exists, update header/actions/acks in place; if it was pruned or deleted, show "This version is no longer available" with "Jump to latest".
- **Live status**: web shows `Live · updated 3 s ago` when SSE is connected, `Reconnecting…` while retrying (the loop currently retries silently every 3 s, `web.ts:114-140`), and a Retry when the loop gave up on 401/403. Chat shows `Updated 2 m ago · Refresh`, because there is no stream; `seq` (already returned by `baton_gallery`, `code/src/server.ts:368-372`) becomes `Snapshot.seq` (`types.ts:52-56` currently drops it) to say "2 new since you looked".
- **Partial data**: listings lack `preview` and `acks` by design (`app.ts:156-160`); the UI must render those as absent, not empty. The detail must never be built from list data.

### 2. Surface designs

Each screen below uses the same template: goal, flow, wireframe, states, keyboard/a11y, mobile.

---

#### 2.1 Gallery browsing and filtering

**Goal.** Find the artifact you need in seconds and understand why each row is here.

**Flow.**
1. Toolbar: search (server-side, debounced) + All / Inbox tabs + View menu + Refresh. Filters live on a second row once used.
2. `+ Filter` opens a popover with the filters the API already supports: tag, kind, author, addressed-to, "open handoffs only". Active filters render as removable chips.
3. Results grouped by recency (Today / Yesterday / This week / Earlier) client-side; rows keep `data-id`.
4. Tags in rows and in the detail are clickable → set the tag filter. Author chips are clickable on web → author filter.
5. Footer states the cap honestly when `artifacts.length === limit`.
6. Search copy becomes "Search name, message, tags, author, content" (content really is searched) and rows get a "matches content" marker once listings include a preview or a `match` field; until then, the search empty state explains it.

```text
┌ ⇄ Baton · team-space ────────────── pat/web@browser ▾ View  ↻  [Publish] ┐
│ [/  Search name, message, tags, author, content      ] [All] [Inbox ●3] │
│ [#plan ×] [kind: markdown ×] [author: bob ×]                   + Filter  │
├──────────────────────────────┬───────────────────────────────────────────┤
│ TODAY                        │ ← Back                                    │
│ ┌──────────────────────────┐ │ plans/auth.md  v2  [Latest v3 →]          │
│ │ MD  plans/auth.md    v3  │ │ alice · claude-code · alice-mbp · 2h ago │
│ │ bob · codex · bob-linux  │ │ → bob  "Can you take step 1?"             │
│ │ "please review"     → bob│ │ [Pick up] [Copy] [Preview] [History ▾] [⋯]│
│ └──────────────────────────┘ │                                           │
│ YESTERDAY                    │ # Auth plan                               │
│ …                            │ Move sessions to `redis`.                 │
├──────────────────────────────┴───────────────────────────────────────────┤
│ Live · updated 3s ago                   Showing the 200 newest matches   │
└──────────────────────────────────────────────────────────────────────────┘
```

**States.**

| State | Rendering | Action |
|---|---|---|
| Loading | 3 skeleton rows sized like real rows (no "Loading…" text flash); toolbar enabled | — |
| Empty space | "This space is empty." + `baton push <file>` with Copy + "Publish a file" (write) or "Ask the agent to publish" (chat) | primary action |
| Empty search | “No matches for ‘plan’.” + Clear search + suggestion ("Search also covers content; try a tag or author filter.") | clear |
| Empty inbox | see 2.6 | — |
| Capped | Footer "Showing the 200 newest matches — narrow with search or filters." | filters |
| Stale/offline | Status bar "Reconnecting…"/"Live updates paused", data stays | retry |
| Error | Inline error card above the list with Retry; last good list stays | retry |

**Keyboard & a11y.**
- `/` focuses search; `j`/`↓`, `k`/`↑` move row focus (roving tabindex; Tab exits the list); `Enter` opens; `Esc` clears search first, then closes detail.
- Rows keep `aria-current="true"` when open. Announce "Opened plans/auth.md v2" in a polite live region.
- Tabs become a real segmented control: `role="tablist"` with `aria-selected`, or `aria-pressed` on the two buttons; the count gets `aria-label="Inbox, 3 open handoffs"` and a neutral accent (the current red `--err` count reads as an error, `styles.css:256-267`).
- Kind badges get an accessible name (`aria-label="Markdown"`), not just the 10 px "MD".
- Focus is preserved across live refresh by reusing row nodes by `data-id` (or refocusing the focused id after render).

**Mobile.**
- Filters collapse into one horizontally scrollable chip row; the search field keeps full width; group headers stick below the toolbar.
- Rows ≥ 44 px tall (`@media (pointer: coarse)`), no hover-only affordances. The list is the default pane; see 2.2 for detail.

---

#### 2.2 Artifact detail and version history

**Goal.** Know what this is, who sent it, whether it is current, and act with confidence.

**Flow.**
1. Open by route (`#/a/<id>`), never by mutating the list in place.
2. Header: name, version, a "Latest" badge or an old-version banner with "Jump to latest"; labeled provenance (user / agent / machine), time, size, kind.
3. Handoff block: addressee + message + ack lines. Tags are chips.
4. Action row is generated by the action policy, primary first: in inbox → **Pick up**; otherwise **Copy** for text, **Download** for binary; then Preview, History, overflow (Share, Copy raw link, Use in chat).
5. Actions act on the entity and re-read it (1.4). Pickup opens the note popover (2.5).
6. `History ▾` replaces the flat version strip: newest first, each row shows `v · author · time · first message line`, current marked, plus "Compare two versions…". Keeps working when a name has 100 versions; today the strip grows into a wall of buttons.
7. Selecting a version pushes a new `detail` route; Back returns to the previous version and then to the list.

```text
← Back   plans/auth.md   v2
Viewing v2 of 5 · latest is v5                        [Jump to latest]

alice  claude-code  alice-mbp · 2h ago · 4.2 KB · markdown
→ bob   "Can you take step 1?"
✓ picked up by bob/codex@bob-linux "on it" · 2m ago
#plan  #auth

[Pick up]  [Copy]  [Preview]  [History ▾]  [⋯]

# Auth plan
Move **sessions** to `redis`.
```

```text
[History ▾]
┌────────────────────────────────────┐
│ ● v5  latest  alice  2h ago        │
│   "final plan"                     │
│ ○ v4  bob    1d ago                │
│   "address comments"               │
│ ────────────────────────────────── │
│ ⇄ Compare two versions…            │
└────────────────────────────────────┘
```

**States.**

| State | Rendering |
|---|---|
| Loading body | Header and actions render immediately; body is a skeleton. Content-dependent actions (Copy/Preview/Compare) are disabled until `read()` resolves — fixes the empty-copy race. |
| Read error | Body-level error with Retry; header stays. |
| Truncated | Inline note + Copy (copies what is shown) + Download full. |
| Binary | Size/mime + Download (web) or "Ask the agent to save it" (chat); image versions render with an explicit width/height placeholder to avoid jumping. |
| Pruned/deleted | "This version is no longer available" + Jump to latest. |
| Old version | Banner as above; no silent confusion. |
| Ack limit / read-only | Pickup hidden by policy; if it fails 409/403, inline explanation. |

**Keyboard & a11y.**
- `Esc` = back; `[` / `]` = previous/next version; `c` = copy when focus is not in an input; `v` = history menu.
- On open, focus moves to the detail `<h1 tabindex="-1">` only on narrow screens; on desktop focus stays in the list. On back, focus returns to the originating row.
- Version items use `aria-current="true"` and labels with author/time; action row is `role="group" aria-label="Actions for plans/auth.md"`; pending buttons `aria-busy`.
- The title should outrank content: current 18 px h1 vs 17 px `.md h2` (`styles.css:543-547, 640-642`) makes the artifact name and its first heading compete; the fix is a type-ladder token, not a one-off size.
- Provenance chips get an accessible group label ("Published by alice, agent claude-code, machine alice-mbp") instead of relying on hue and `title`.

**Mobile.**
- Single pane: list → detail on select, Back returns. Sticky bottom action bar with primary + overflow; body scrolls independently; header (name, version, banner) is sticky so "which version am I reading" never scrolls away.
- Version history opens as a bottom sheet.

---

#### 2.3 Compare / diff

**Goal.** Answer "what changed between these two versions?" in one glance, for any pair.

**Flow.**
1. From detail: `Compare…` → route `compare` with **From** = the version being viewed, **To** = latest (different from today's fixed "compare with newest", `gallery.ts:383-405`).
2. Two native `<select>` pickers (accessible by default) + a swap button; each option shows `vN · author · time`.
3. Summary line: `+12 −4 · 3 hunks`; `‹ 1/3 ›` jumps between changed regions with `n` / `p`. Long unchanged runs collapse to `⋯ 36 unchanged lines [Show]` (a view-only transform over the spans `renderLineDiff` already emits, `frontend/src/render.ts:298-360`).
4. Inline is the default; Side-by-side is a CSS grid over paired ops (P2). "Exit compare" returns to detail — replaces the current "v1 alone" wording (`gallery.ts:257`), which users read as data loss.
5. The compare route is deep-linkable and Back returns to the previous screen.

```text
plans/auth.md   [From v2 ▾] ⇄ [To v5 ▾]   +12 −4   ‹ 1/3 ›   [Inline|Split]  [Exit]
──────────────────────────────────────────────────────────────────────────────────
  47   ## Context
 -48   Sessions live in memory.
 +48   Sessions live in Redis.
  49
  ⋯ 36 unchanged lines                                              [Show]
```

**States.**

| State | Rendering |
|---|---|
| Loading | Both selectors active; diff area skeleton; header shows names. |
| Identical | "No textual changes between v2 and v5." |
| Huge pair | Existing degradation (`DIFF_CELL_LIMIT`, `render.ts:292-345`) is acknowledged: "This pair is too large for a precise diff; showing all removed lines then all added lines." |
| Binary | "Binary versions cannot be diffed" + Download both; images get an A/B slider later (P2). |
| One version missing | Picker excludes pruned versions; direct link to a missing version shows the detail-level "no longer available" state. |
| Error | Retry the failed read, keep the other version. |

**Keyboard & a11y.**
- `n`/`p` (or `⌥↓`/`⌥↑`) next/previous change; `Esc` exits; selectors and mode toggle are native controls.
- Summary is announced via `role="status"`; additions/removals already carry `+`/`-` text, so color is not the only channel; add `aria-label` to the change navigator.
- Diff fonts stay monospace; horizontal scroll is contained (existing `pre` behavior).

**Mobile.**
- Force Inline under 720 px; controls stack (From / To on separate rows); keep the change navigator sticky at the top of the diff.

---

#### 2.4 Publish / upload (new, web only)

**Goal.** Contribute without a CLI, and get the handoff right the first time.

**Flow.**
1. `Publish` button appears for write tokens only (policy-gated). Opens a dialog: drop zone / file picker / paste text.
2. Name prefilled from the file path (or "note.md"); if the name already exists, warn "This creates v4 of plans/auth.md" (README semantics: same name = new version).
3. Fields: **To** (combobox fed by `SpaceOverview.members`, free text allowed, `*` = everyone), **Note**, **Tags**. Message preview explains who will see it.
4. Size check against `/v1/hub` limits (`app.ts:252-260`) before upload; text is sent as `content`, binary as `content_base64` — the only shapes `POST /v1/artifacts` accepts (`app.ts:306-323`). Request body limit is ~1.4× artifact limit (`app.ts:85`), so a 25 MB artifact fits after base64 (~33 MB), but warn above ~10 MB.
5. Submit → pending → success: close, push `detail` for the new id, toast "Published v4 · handoff to bob/codex".
6. "Copy as CLI" yields `baton push <file> --name … --to … -m …` for agent-minded users; "Copy invite link" appears here too, not only at space creation.

```text
┌ Publish to team-space ─────────────────────────────────────┐
│  ┌─ drop a file, choose one, or paste text ─────────────┐  │
│  │                                                     │  │
│  └─────────────────────────────────────────────────────┘  │
│  Name  [plans/auth.md                    ]  → creates v4  │
│  To    [bob/codex ▾ or type a name      ]   [x] everyone  │
│  Note  [Can you take step 1?                            ] │
│  Tags  [#plan  #pr:142                                  ] │
│                                        [Cancel] [Publish] │
└───────────────────────────────────────────────────────────┘
```

**States.**

| State | Rendering |
|---|---|
| Idle / dragging | Drop zone highlight; paste is a first-class input. |
| Invalid | Field-level errors (bad name, tags, too large, unsupported type); server `400` codes map to fields. |
| Pending | Buttons disabled, progress for > 1 MB, dialog not dismissible mid-request. |
| Unchanged | Server returns `200 {unchanged:true}` (`app.ts:316-323`); show "Identical to v3 — nothing new published" and offer to change note/to to create a delivery (the acknowledged-handoff exception in the README). |
| Rate limited / quota | Inline, with "try again in a minute" / "space is full"; inputs preserved. |
| Error | Inline with Retry; inputs preserved. |

**Keyboard & a11y.**
- `Cmd/Ctrl+Enter` publishes; `Esc` closes with a discard confirmation if dirty; focus lands on Name; dialog has `role="dialog" aria-modal="true"` and a focus trap; labels and `aria-describedby` errors.
- The "creates vN+1" warning is text, not color.

**Mobile.**
- Full-screen sheet; native file picker; sticky Publish button; no drag-and-drop assumption.

**Chat.** Do not build publish in the card: the frame has no token by design (`mcp-app.ts:7-11`). Instead the empty state offers "Ask the agent to publish" (see 2.8).

---

#### 2.5 Handoff pickup

**Goal.** Take ownership of a handoff with one confident action and leave useful context.

**Flow.**
1. Entry: inbox row or detail opened from For me. Primary action is labelled with the acting identity: "Pick up as pat/web@browser" — the same identity the server will record.
2. Optional note popover (API supports `{note}`, `app.ts:404-409`; the CLI already exposes it, the UI does not): "Note for alice (optional)" with quick chips "on it" / "done" / "see reply".
3. Confirm → pending → server ack → `Source.get(id)` → detail shows the new ack line including you; inbox count decrements with a live announcement; list badge updates.
4. Direct handoff closes on first ack; broadcast stays open per recipient (`backend/src/store.ts:697-709`). The UI must not claim "closed for everyone"; it says "Picked up by you" and, for broadcasts, "(2 picked up)" from `ack_count`.
5. No undo: there is no unack API. Do not fake one. The action is deliberate (requires opening detail + clicking), never a single list-row keystroke.

```text
[Pick up]  →  ┌──────────────────────────────────────┐
              │ Pick up as pat / web @ browser       │
              │ Note for alice (optional)            │
              │ [on it                            ]  │
              │                    [Cancel] [Pick up]│
              └──────────────────────────────────────┘
```

**States.** Pending button; success replaces the action with "✓ Picked up · note added" and keeps the detail open; 409 → "This version has 50 pickups; publish a new version to hand it off again"; 403 → action absent by policy; offline → inline retry; artifact deleted meanwhile → "no longer available".

**Keyboard & a11y.** Enter submits from the note; Esc cancels; focus moves into the note field; success is `role="status"`; the acting identity is in the accessible name.

**Mobile.** Bottom sheet; primary button in the sticky bar.

---

#### 2.6 Inbox

**Goal.** See what is waiting for *you*, why, and for how long.

**Flow.**
1. Tab label "Inbox" (or keep "For me" but give it the count and an address affordance). Sections: **Direct** (`to` names you specifically) and **To everyone** (`*` aliases). Sectioning is presentation over the server-computed inbox; do not re-implement matching.
2. Every row shows waiting time (`12m`), addressee badge (`→ you` / `→ everyone`), and for broadcasts the pickup count (`✓ 2 picked up`).
3. Header/identity control shows **your address** (`pat / web @ browser`) with a Copy button — this is what senders must use in `to`. Without it, "For me" is a mystery: on web the default is `guest/web@browser` (`web.ts:43-45`), which few users would guess.
4. New arrivals while viewing: a pill "1 new handoff [Show]" instead of silently reordering under the cursor (the SSE loop already refreshes on any event, `web.ts:114-140`).
5. Empty state: "Nothing waiting for you." + your address + `baton inbox --wait 30` with Copy + "Handoffs you publish appear in All with a → badge."

```text
[All] [Inbox ●3]
┌ Direct ────────────────────────────────────────┐
│ DIFF  review/session.diff  v1      → you · 12m │
│ bob · codex · bob-linux                        │
│ "please review"                                │
├ To everyone ───────────────────────────────────┤
│ MD   weekly.md  v4        ✓ 2 picked up · 1h   │
└────────────────────────────────────────────────┘
Your address: pat / web @ browser            [Copy]
```

**States.** Loading skeleton rows; empty as above; > shown (API `total` dropped by the adapter, `web.ts:81`) → "Showing newest 100 of 140"; error → inline retry; no write role → pickup absent, everything readable.

**Keyboard & a11y.** Same list model; count has an accessible label; section headings are real headings; the "new" pill is announced politely.

**Mobile.** Sections stack; the address row is one tap to copy; no hover-only badges.

---

#### 2.7 Share page (recipient view)

**Goal.** A stranger understands in three seconds: what this is, who shared it, what they can do.

**Flow.**
1. Header: Baton mark + "Shared by alice (claude-code on alice-mbp)" + "Read-only snapshot of plans/auth.md v2".
2. Message in a callout attributed to the author; body uses the same safe renderer.
3. Actions: Copy text, Download (tokenless `/v1/shared/:share/raw`), Preview for HTML/SVG (same sandbox policy). No ack, no history, no share toggle.
4. Footer: "This link shows v2 only. Later versions are not public." + one-line explanation of Baton + "Open hub" link to `/` (does not reveal the space).
5. Revoked/not found: "This link has been revoked or never existed." + "Ask the person who sent it for a new one." No login CTA.

```text
┌ ⇄ Baton ─ shared, read-only ───────────────────────────────┐
│ plans/auth.md  v2           [Copy] [Download] [Preview]    │
│ alice · claude-code · alice-mbp · 2 days ago · markdown    │
│ ┌ alice wrote ───────────────────────────────────────────┐ │
│ │ Can you take step 1?                                   │ │
│ └────────────────────────────────────────────────────────┘ │
│ # Auth plan                                                │
│ Move **sessions** to `redis`.                              │
│                                                            │
│ This link shows v2 only · shared 2026-12-02 · Read-only    │
└────────────────────────────────────────────────────────────┘
```

**States.** Loading (title known only after fetch; render a neutral header); binary → Download primary with size; truncated → note + Download; image → inline with dimensions; HTML/SVG → source first, Preview opt-in (same as today); revoked/404 error card; network error with Retry.

**Keyboard & a11y.** Proper heading order (`h1` = artifact name); actions are real links/buttons; copy is button + live confirmation; preview iframe keeps `title`.

**Mobile.** Max-width 65ch, 16 px gutters; actions wrap into a sticky footer bar; no desktop chrome.

---

#### 2.8 In-chat card: first-run, empty, loaded, error

**Goal.** Make the card honest about what it can do in a host, and never look broken.

**Flow and states.**

*First-run.* Before the first `baton_gallery` result, show the real shell with 3 skeleton rows and "Connecting to Baton…". The 1.2 s fallback load stays (`mcp-app.ts:111-113`), but after ~4 s without data the card says "Waiting for the host to hand over the gallery…" with **Retry** (calls `gallery.refresh()`) and a secondary "Ask the agent to run baton_gallery". Do not replace the whole app with a text hint (current behavior on connect failure, `mcp-app.ts:115-117`).

*Empty space.* "This space is empty. Ask the agent to publish a plan, diff or file." + **[Ask the agent to publish]** (`app.sendMessage`) + **[Open web gallery]** (`app.openLink` to `space.hub`, when the host supports links). The current CLI sentence (`gallery.ts:206`) is meaningless inside chat.

*Loaded.*
- Header/toolbar identical to web minus Publish and Refresh-to-SSE; add "Updated 2 m ago · ↻" and, when `seq` advanced, "2 new [Refresh]".
- Detail: "Expand" calls `requestDisplayMode('fullscreen')` when `availableDisplayModes` includes it; otherwise no control. `Download` is wired through `app.downloadFile` and appears only when the host exposes it; the existing test asserting Download absent (`mcp-app.e2e.mjs:133`) needs a product decision (see Open questions).
- Markdown links are intercepted and opened via `app.openLink`; otherwise they are inert in `allow-scripts` iframes (`frontend/e2e/host.ts:37`).
- Share: create via `baton_share`, display the URL as a selectable field (clipboard is typically unavailable), plus "Open" via `openLink`. Never rely on `navigator.clipboard` alone.
- Height: remove the unconditional 560 px (`styles.css:88-90`) in favor of `height: 'host'` with a 560 fallback; react to `containerDimensions`; send a size change when switching list↔detail. Keep two panes only when width allows.
- Theme: map host `--color-*` variables into Baton tokens with fallbacks (`--bg: var(--color-background-primary, #fff)`), keeping `data-theme` as the fallback; today host palette variables are written but unused (`mcp-app.ts:96-97` vs `styles.css:1-15`).

```text
┌ ⇄ Baton · team-space                       Updated 2m ↻  View ▾ ┐
│ [search] [All] [Inbox ●2]                                       │
├───────────────────────────┬─────────────────────────────────────┤
│ MD plans/auth.md v3       │ plans/auth.md v2        [⤢ Expand]  │
│ bob · codex · bob-linux   │ [Pick up] [Use in chat] [⋯]         │
│ "please review" → bob     │ body…                               │
└───────────────────────────┴─────────────────────────────────────┘
```

*Error.* Keep the shell and show a card: "Baton couldn't load through this host. The gallery needs one baton_gallery result." + Retry + "Ask the agent to run baton_gallery". Per-action failures render inline on the action.

*Partial host.* Missing theme → system; no display modes → no Expand; no clipboard → selectable text; no download → hide Download. `isSnapshot` (`mcp-app.ts:27-30`) should also tolerate a missing `space.role` by degrading to read-only.

**Keyboard & a11y.** Same list grammar; the iframe already has an accessible name from the resource; `aria-busy` during fallback load; announce refresh results.

**Mobile.** Card is full-width inside chat; single pane; sticky action bar; no hover states.

---

### 3. Keyboard map (web; chat uses the same minus routing)

| Key | Context | Action |
|---|---|---|
| `/` | anywhere | focus search |
| `↓` / `j` | list | next row |
| `↑` / `k` | list | previous row |
| `Enter` | row | open detail |
| `Esc` | detail / compare / search / menu | back, in that order |
| `[` / `]` | detail | previous / next version |
| `n` / `p` | compare | next / previous change |
| `c` | detail (not in input) | copy content |
| `v` | detail | open history menu |
| `Cmd/Ctrl+Enter` | publish | submit |
| `?` | anywhere | shortcut sheet |

All shortcuts are additive; typing in an input never triggers them. The view menu already implements Arrow/Escape/Home/End correctly (`frontend/src/ui/view-menu.ts:134-155`) and is the reference pattern.

## Code/file-layout and interface sketches

Proposed frontend layout. Everything stays vanilla TS + `el()`; no framework, no runtime plugin loading (the single-file build forbids it, and the chat frame has no network).

```text
frontend/src/
  core/
    route.ts        // Route union; parse/serialize; HistoryRouter, MemoryRouter, NullRouter
    profile.ts      // SurfaceProfile; WEB, CHAT, SHARED constants
    policy.ts       // ActionId, actionsFor(), capability gating
    live.ts         // SSE loop + seq reconciliation (moved out of web.ts)
  views/
    browse.ts       // toolbar, filters, groups, list
    detail.ts       // head + actions + body composer
    compare.ts      // pickers, summary, navigator, diff
    inbox.ts        // sections + address
    publish.ts      // dialog (web only, dynamically imported? no — tree-shaken by entry)
    shared.ts       // recipient page
    states.ts       // skeleton/empty/error/feed components
  components/
    row.ts          // ArtifactRow with data-id
    who.ts          // labeled identity chips
    versions.ts     // HistoryMenu
    actions.ts      // ActionBar with per-action state
  ui/               // existing config.ts, registry.ts, view-menu.ts (keep)
  gallery.ts        // becomes the coordinator: owns snapshot, router, profile; delegates to views
  web.ts            // boot: token, landing, source, profile, router
  mcp-app.ts        // boot: host integration, CHAT profile, MemoryRouter
```

Key interfaces:

```ts
// core/profile.ts
export interface SurfaceProfile {
  id: 'web' | 'chat' | 'share';
  capabilities: {
    live: 'sse' | 'none';
    write: boolean;
    clipboard: 'native' | 'host' | 'select-text';
    links: 'native' | 'host';
    download: 'browser' | 'host' | 'none';
    history: 'hash' | 'memory' | 'none';
    fullscreen: boolean;
  };
  chrome: { height: 'fill' | 'fixed'; px?: number; defaultLayout: string };
  copy: Record<'emptySpace' | 'emptySearch' | 'emptyInbox' | 'firstRun' | 'loadError', string>;
}

// core/route.ts
export type Filters = { tag?: string; kind?: string; author?: string; to?: string };
export type Route =
  | { name: 'browse'; view: 'all' | 'inbox'; q: string; filters: Filters }
  | { name: 'detail'; id: string }
  | { name: 'compare'; base: string; target: string }
  | { name: 'publish' }
  | { name: 'shared'; share: string };
export interface Router { current(): Route; push(r: Route): void; replace(r: Route): void; back(): void; onchange(cb: () => void): () => void; }

// types.ts — additive Source capabilities
export interface Source {
  // ... existing
  get?(id: string): Promise<Artifact & Body>;   // fresh ack/version state after a write
  openLink?(href: string): void;                // chat host
  download?(a: Artifact): Promise<void>;        // now implemented in chat too
}
```

`Snapshot` gains `seq: number` and `inboxTotal: number` (both already returned by the server: `code/src/server.ts:368-372`, `backend/src/app.ts:376-378`; the REST adapter currently drops them, `web.ts:77-83`).

Concrete refactors in existing files:

- `gallery.ts`: `refresh()` should reconcile, not just replace; `select()`/back go through the router; `renderDetail` delegates to `views/detail.ts`; `render()` delegates to `views/browse.ts`.
- `web.ts`: add `new HistoryRouter(location, initialRoute)`; `restSource` maps filters to query params and keeps `seq`/`total`; implement `get` via `GET /v1/artifacts/:id`; the share branch calls `views/shared.ts` with a `SHARED` profile.
- `mcp-app.ts`: construct `CHAT`; wire `openLink`/`downloadFile`/`requestDisplayMode`; keep the 1.2 s fallback; replace the root-level error with the shell + error card.
- `styles.css`: new tokens for `--tap`, type ladder, selection; `data-density` already exists; remove `.mcp { height: 560px }` in favor of the host profile.
- Tests: keep class names (`row`, `item`, `detail`, `actions`, `ver-btn`, …) or, better, freeze a `data-*` contract (`data-id`, `data-artifact-id`, `data-action`, `data-version`) and migrate `frontend/e2e/*.mjs`, `screenshots.mjs`, `record-demo.mjs` before renaming. Note: the current `web.e2e.mjs` is mid-edit (a debug block and a target row for `plans/auth-refactor.md`, which this test never publishes); treat it as unstable until green.

## Surface coverage (web, in-chat, share/invite, mobile)

| Capability | Web hub | In-chat MCP App | Share page | Mobile web |
|---|---|---|---|---|
| Data source | REST + SSE (`web.ts:74-111, 114-140`) | MCP tools only (`mcp-app.ts:32-72`) | tokenless REST (`web.ts:217-222`) | same as web |
| Live updates | SSE refetch + status | manual refresh + `seq` new-count | none | SSE |
| Routes | hash (`#/a/:id`) | memory stack | fixed share id | hash (hardware Back) |
| Publish | yes (dialog) | no — ask the agent | no | yes |
| Pickup | yes | yes | no | yes |
| Share | create + copy | create + selectable URL + openLink | n/a | yes |
| Download | browser blob (`web.ts:101-104`) | host `downloadFile` (new) | raw URL link | blob |
| Links in content | native `target=_blank` | `openLink` (new) | native | native |
| Theme | system/light/dark + host on chat | host vars + explicit override | system | same |
| Prefs storage | localStorage guarded | same, guarded | none | same |

**Invite/landing.** Keep the current paste-or-create card, with three interaction changes: (a) after creating a space, show a persistent result card with the invite link, its read-only twin, and Copy buttons — not transient status text (`web.ts:174`, shown through `notify` at `web.ts:212`); (b) validate the pasted link inline while typing and keep the input on failure; (c) a one-time banner after joining: "You are pat/web@browser; handoffs addressed to pat, web or browser reach you. Copy address." This is the same address affordance as 2.6 and removes the biggest first-run mystery.

**Mobile.** One bundle; breakpoint stays 720 px (`styles.css:785-811`). New: route-backed Back, sticky bottom actions, 44 px targets, filter scroller, no horizontal version strip. Swipe gestures are P2 and should not be the only way to go back.

## Migration plan

Ordered to keep the demo path working at every step. Each stage is independently shippable.

**Stage 0 — correctness and focus (no new files, ~1–2 days).**
1. `Source.get` + re-render open detail after ack/share/refresh; reconcile selection after data updates.
2. Preserve list focus across renders (reuse rows by `data-id`); add `aria-current` and tab semantics.
3. Per-action pending/success/error; fix Copy-race and clipboard fallbacks; display share URLs as selectable text.
4. Inbox `total` + cap notices; own-address copy in the header/empty state.
5. Tests: focus retention after an SSE publish; pickup updates the open detail; copy after content load; share URL visible.

**Stage 1 — routes and screens (~3–5 days).**
1. Add `core/route.ts`, `HistoryRouter` in `web.ts`, `MemoryRouter` in `mcp-app.ts`; `#/a/:id` and `#/inbox`.
2. Move detail rendering to `views/detail.ts`; make `gallery.ts` a coordinator. Keep DOM classes stable.
3. Add version menu + old-version banner + arbitrary compare route.
4. Tests: open a deep link, Back closes detail, reload restores the view, compare link round-trips.

**Stage 2 — profiles, browse filters, share page (~4–6 days).**
1. `SurfaceProfile`/policy extraction; delete `.mcp` special-casing and surface checks from views.
2. Filters bar + grouping + honest cap; clickable tags/authors.
3. Share page rebuilt on the shared head/body composer with `SHARED` profile and recipient copy.
4. Tests: profile-specific action sets (web vs chat), filter queries, share page copy/download, revoked link.

**Stage 3 — chat host integration and publish (~5–8 days).**
1. Chat: `openLink`, `downloadFile`, `requestDisplayMode`, host palette mapping, height policy; first-run/error/retry states.
2. Web: publish dialog; landing result card and first-run address banner.
3. Tests: chat action gating per host context, publish happy path + unchanged + too_large, host without clipboard.

**Stage 4 — polish.** Compare summary/collapse, side-by-side, skeletons, shortcut sheet, sticky mobile bars; regenerate screenshots and demo.

## Trade-offs

- **Router vs "app state".** Routing adds a state machine and history subtleties, but it is the only way to get Back, deep links and testable screens. Trade: filters use `replace` (no history spam), selection uses `push` (Back closes detail).
- **Per-action feedback vs a global status line.** More DOM and state, but it removes the "did it work?" ambiguity and makes errors actionable. Keep the status line for ambient info only.
- **Re-reading after writes vs list-only refresh.** One extra GET per mutation (and a content re-read in chat) buys correct ack/version state. Acceptable at human click rates; chat can later get a metadata-only tool if it becomes noisy.
- **Client-side grouping/filtering vs server truth.** Grouping and sort labels are presentation and can be computed from the 200 rows; filters go to the server (the API already supports them). Do not paginate client-side — there is no "before seq" cursor, so the honest answer is a cap notice plus filters.
- **Publish upload base64 vs multipart.** Base64 costs ~33% payload and memory, but it is the only format the endpoint accepts today (`app.ts:306-323`). The trade is no backend change now; revisit if 25 MB uploads become common.
- **One composer for share and detail vs a fork.** A shared composer risks leaking detail actions into the share page; a profile + explicit projection (`publicDetail` has no id/space, `app.ts:190-216`) prevents that. The fork is smaller today but has already drifted.
- **Chat download via `downloadFile` vs hiding it.** Enabling Download changes an explicit test expectation and depends on host support; capability-gate it and update the test deliberately.
- **Keeping the class contract vs renaming components.** Renaming gives a cleaner component API but breaks four scripts and the docs pipeline at once. Freeze `data-*` first; rename later behind aliases.
- **Leaving gestures out (P2).** Swipe-back is expected on iOS but conflicts with horizontal content (tables, diffs) and is hard to test reliably; the Back control and hardware Back cover the need.

## Risks

1. **Test and docs coupling.** `frontend/e2e/web.e2e.mjs`, `mcp-app.e2e.mjs`, `screenshots.mjs` and `record-demo.mjs` assert class names and generate README images. Interaction changes that alter markup break the docs pipeline, not just tests. Mitigate with a `data-*` contract and a single selector audit before renaming.
2. **In-flight edits.** `frontend/src/ui/*`, `gallery.ts`, `web.ts`, `styles.css` and `web.e2e.mjs` were modified today (16:23–16:30) while this proposal was written; `web.e2e.mjs` currently contains a debug block and targets an artifact the test never publishes. Rebase Stage 0 on the landed v1 and confirm the suite is green before freezing selectors.
3. **Server contract gaps.** Listings lack `preview`/`acks`; `publicDetail` lacks `id`/`space`; inbox `total` is dropped by the web adapter. A "match reason" or broadcast "picked up by others" UI needs additive API fields; do not guess semantics client-side (broadcast aliases and closing rules live in `backend/src/store.ts:697-709`).
4. **Honesty in chat.** No SSE means no real-time updates; any "Live" label in chat would be false. Use last-updated + manual refresh + `seq` counts.
5. **Clipboard and links in sandboxed frames.** Never make copy the only path to a share URL; never assume `target=_blank` works. Verify with the real host matrix (the test host grants only `allow-scripts`).
6. **Large artifacts and diffs.** 25 MB artifacts, base64 upload, 200k-char render cap and the diff degradation are all real; every new view must keep those bounds and explain them.
7. **Accessibility regressions from custom widgets.** Prefer native buttons/selects and `aria-current`; the view menu is the model. A custom listbox would add bugs without user benefit.
8. **Focus/scroll fights on live refresh.** Updating detail/compare in place while the user is reading can move scroll. Guard by route type: never re-render compare on unrelated events; patch detail header only.
9. **Publish semantics.** Same name = new version, unchanged content = 200/no-op, acknowledged handoff re-delivers. The dialog must explain these or users will publish duplicates.
10. **Mobile back vs invite fragments.** Router initialization must run after the token fragment is stripped (`web.ts:244-248`), or `#t=` links will be parsed as routes.

## Open questions

1. Is browser publish in scope for 0.1, or is agent-mediated publish the product line? This decides whether Stage 3's largest item exists.
2. Should the chat card enter fullscreen automatically when the user opens an artifact, or only via an explicit Expand control? Host conventions differ; explicit is safer.
3. Are hash routes (`/#/a/<id>`) acceptable for deep links, or should web routes be server paths (`/a/:id`) requiring a backend route and CSP review?
4. Rename "For me" to "Inbox" (clearer, but tests and screenshots use the text), or keep "For me" and add the address affordance?
5. Compare default: latest (current behavior) or the immediately previous version (more useful for review)?
6. Share page: is a single "Open hub" link acceptable, or should the page be fully self-contained with no navigation away?
7. May we enable Download in chat via `app.downloadFile`, changing the current test expectation that it is absent?
8. Do we want a shared identity/address popover across web and chat, given chat identity is fixed by the MCP server's env and cannot be renamed there?
9. Is an additive `include=preview` (or `match`) field acceptable on listings to explain search hits, or should the UI live with "matches content" without evidence?
10. Should unack ("undo pickup") be considered at the API level, or is pickup permanently one-way by policy?

## Priorities

Effort: S ≈ ≤1 day, M ≈ 2–4 days, L ≈ 5+ days, including tests. Ordered P0 → P2.

| Pri | # | Item | Where | Effort | Trade-off |
|---|---|---|---|---|---|
| P0 | 1 | Re-read and re-render the open detail after refresh/mutations (`Source.get`) | gallery, web, mcp-app | S | One extra GET per write; removes stale acks/actions |
| P0 | 2 | Preserve focus, add `aria-current` and real tab semantics | browse, styles | S | Keyed row rendering is more code than `replaceChildren` |
| P0 | 3 | Per-action pending/success/inline error; fix Copy race; visible share URL; honest clipboard fallback | detail | S | More DOM state; no more silent no-ops |
| P0 | 4 | Hash routes for detail/inbox/compare + Back (web), memory stack (chat) | core/route, web, mcp-app | M | Router complexity; enables deep links, mobile/hardware Back, testable screens |
| P0 | 5 | Filters (tag/kind/author/to) + cap notice + honest search copy | browse, web source | M | Server round-trip per filter; no client-side pagination available |
| P0 | 6 | Version menu with author/time/message, old-version banner, compare any pair | detail, compare | M | Extra reads; test selector churn |
| P0 | 7 | Inbox: direct vs everyone, own address + Copy, total count, empty-state action | inbox, header | S | Needs `total` plumbed; presentation must not re-derive server semantics |
| P0 | 8 | Chat first-run/loading/error/retry states; last-updated + manual refresh; `seq` new-count | mcp-app, states | M | No live updates in chat; must stay honest |
| P0 | 9 | Share page recipient framing, copy/download/preview, revoked state | views/shared | M | Shared composer vs fork; public projection lacks id/space |
| P1 | 10 | Publish/upload dialog (write role) with handoff, note, tags, unchanged/cap handling | views/publish | L | Base64 payload/memory; new surface to test |
| P1 | 11 | Compare summary, change navigator, collapse unchanged runs | compare, render | M | View-only transforms over existing diff spans; renderer changes |
| P1 | 12 | Chat host actions: `openLink`, `downloadFile`, `requestDisplayMode`, host palette mapping | mcp-app, styles | M | Host variance; changes the "Download absent" test |
| P1 | 13 | Live status + reconnect banner + status auto-clear + skeletons | core/live, browse | S | More transient UI; prevents "is it updating?" doubt |
| P1 | 14 | Keyboard grammar (j/k, `/`, Esc, `[` `]`, n/p) + shortcut sheet | browse, detail, compare | S | Must never fire while typing; minor discovery cost |
| P1 | 15 | Mobile: sticky action bar, 44 px targets, filter scroller, version sheet | styles, detail, browse | S | Layout churn; screenshots regenerate |
| P1 | 16 | Landing/create-space result card with copyable invite and read-only link; first-run address banner | web landing | S | Small surface; big first-run payoff |
| P1 | 17 | Match reason on search results (`include=preview` or `match` field) | api + browse | M | Additive API payload; do not parse previews client-side |
| P2 | 18 | Side-by-side diff; image A/B slider | compare, render | L | New renderers; mobile forces inline |
| P2 | 19 | Quick open (Cmd/Ctrl+K), saved searches, members/space switcher | browse | M/L | Scope creep; needs an index over loaded rows |
| P2 | 20 | Swipe-back, pull-to-refresh | mobile | M | Gesture conflicts with horizontal content; testing cost |
| P2 | 21 | Publish-from-chat prompt templates ("publish this answer") | mcp-app | S | Product decision; no token in frame |
| P2 | 22 | Undo pickup / unack | api + detail | L | Needs server semantics; pickup is currently permanent |
