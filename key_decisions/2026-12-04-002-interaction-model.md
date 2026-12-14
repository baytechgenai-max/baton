# 2026-12-04 — Interaction model

Status: **Accepted (2026-12-11, owner)**. Proposed 2026-12-04. Numbered ADR-002. Architecture is set by [ADR-001 — UI layer architecture](2026-12-04-001-ui-layer-architecture.md); this record decides how the UI behaves and in what order the behaviour ships. Theming and configuration are ADR-003.

**Decision:** Accepted as written, with the defaults for the open questions (see [Owner answers](#owner-answers-2026-12-11)). The route shape was later fixed by [006](2026-12-11-006-deep-links-presets-connect-deadline.md) (query parameters, no history entries), which overrides the `HistoryRouter`/hash design below.

Inputs:

- [UI layer review](../reviews/2026-12-04-ui-layer-review.md) — ranked interaction/state failures, invariants
- [UI/UX review](../reviews/2026-12-04-ui-ux-review.md) — H1–H4 and the acceptance baseline
- [Proposal C — interaction](../reviews/2026-12-04-ui-layer-proposal-c-interaction.md) — the interaction design this record adopts
- [Proposal E — minimal extraction](../reviews/2026-12-04-ui-layer-proposal-e-minimal-extraction.md) — the `SurfacePreset` seam
- [Adversarial challenge](../reviews/2026-12-04-ui-layer-challenges.md) — what in C is roadmap, not layer
- [Maintainer judgment](../reviews/2026-12-04-ui-layer-judgment-maintainer.md) and [user judgment](../reviews/2026-12-04-ui-layer-judgment-user.md) — ordering and the 4–6 day smallest set
- [MCP App host constraints](../reviews/2026-12-04-mcp-app-host-constraints.md) — what the chat host does and does not provide

All paths below are relative to the repository root and refer to the tree on 2026-12-04. Line numbers drift; treat function and file names as the contract.

## Context

The gallery is one `Gallery` class (`frontend/src/gallery.ts`, ~460 lines after the 16:52 edits) composing both surfaces: the hub web UI and the in-chat MCP App. Config v1 (`frontend/src/ui/config.ts`, `registry.ts`, `view-menu.ts`) shipped, and three Stage-0 fixes landed with it: in-place row selection, `data-id` on rows, and humanized addressees. What users still hit, all with evidence in the reviews:

1. The open detail never re-reads after a refresh, an SSE event, or a successful write (`gallery.ts` `setData`/`render` render the list only).
2. Every list refresh rebuilds rows, destroying keyboard focus; selection and tabs are class-only (`aria-current`/`aria-selected` absent).
3. Copy can "succeed" on an empty string before the body loads, and Share can fail silently; the share URL in chat only lands in a status line.
4. The list silently caps at 200 (web) / 100 (chat) with no notice; inbox `total` is returned by the API but dropped by the adapter; the viewer's own address is invisible.
5. There are no routes: selection, tab, search, compare and version are closures on the controller, so there are no deep links, no Back, and no reload restoration.
6. The chat frame ignores most of the host: `--color-*` variables are written but never read by `frontend/src/styles.css`, height is pinned (`styles.css` app block), `app.openLink`/`downloadFile`/`requestDisplayMode` are unused, and a failed connect replaces the whole app with a dead hint.

The reviews converge: these are interaction and state failures, not missing architecture. C's Stage 0 is the only work in the five proposals a daily user feels; E's `SurfacePreset` and `policy.ts` are the cheapest seam that lets the fixes live in small components; C's profile/router as *the* layer duplicates E.

Binding constraints (from ADR-001, unchanged): one self-contained HTML per surface; hub CSP allows inline script only; chat frame is an opaque-origin sandbox with no network; artifact content is untrusted; no runtime plugin loading.

## Decision

### D1 — Principles

1. **State is data.** Anything a user can point at (open artifact, view, filter, compare pair) is a serializable `Route`, not a closure. This is what makes deep links, Back, reload restoration and testable screens possible.
2. **One action, one feedback channel.** A control owns its pending/success/error state next to itself. The status line is for ambient information (live, last sync), never the result of a click.
3. **After a write, re-read the entity.** List refetch alone is not enough; ack, pickup and share must refresh the open detail from the server.
4. **The server owns semantics.** Do not re-derive inbox membership, broadcast closing rules, addressee matching or share redaction in the UI.
5. **Capabilities gate actions.** A missing capability or permission changes the control's shape (hidden, disabled with reason, or replaced by a copyable fallback) — never a failure after the click. Clipboard is `host && permission`, not `surface === 'chat'`.
6. **Focus is a feature.** Selecting, going back and live refresh must land focus somewhere sensible and keep it there.

### D2 — One surface seam

Use one vocabulary everywhere: surface ids `web | chat | share`, written as `data-surface` on the shell and as keys in config (ADR-003). Landing/invite is a flow of `web`, not a surface; mobile is a mode of `web`, not a preset.

`SurfacePreset` (E) and `SurfaceProfile` (C) are the same object; define it once in `frontend/src/ui/presets.ts`:

```ts
export type SurfaceId = 'web' | 'chat' | 'share';

export interface SurfacePreset {
  id: SurfaceId;
  capabilities: {
    live: 'sse' | 'none';
    write: boolean;                       // publish/ack/share allowed by the surface
    clipboard: 'native' | 'host' | 'select-text' | false;
    links: 'native' | 'host';
    download: 'browser' | 'host' | 'none';
    history: 'hash' | 'memory' | 'none';
  };
  copy: Record<'emptySpace' | 'emptySearch' | 'emptyInbox' | 'firstRun' | 'loadError', string>;
  defaults: UiConfig;                     // layout/density/theme fallbacks
  frameHeight?: number;                   // fallback only; host grant wins (ADR-003)
  limits: { maxBytes: number };           // list size is server-side, not a preset field
}
```

Environment capabilities that are not data (clipboard, download, openLink, presence, theme application) move out of `Source` into an `Env` ports object owned by the entry/adapters, following proposal B's split as endorsed by the maintainer judgment. `Source` stays data-only and gains one optional method: `get?(id): Promise<Artifact & Body>`.

Action gating lives in one pure module, `frontend/src/ui/policy.ts`:

```ts
export type ActionId = 'pickup' | 'copy' | 'download' | 'preview' | 'share' | 'compare' | 'askAgent' | 'useInChat';

export interface ActionContext {
  role: 'read' | 'write';
  inInbox: boolean;
  hasText: boolean;
  previewable: boolean;
  caps: SurfacePreset['capabilities'];
  clipboard: boolean;                     // host capability AND granted permission
}

export function actionsFor(ctx: ActionContext): ActionId[];   // no DOM, unit-tested
```

A new surface is a preset entry plus an adapter; it never forks `gallery.ts`.

### D3 — Route model

```ts
export type Filters = { tag?: string; kind?: string; author?: string; to?: string };

export type Route =
  | { name: 'browse'; view: 'all' | 'inbox'; q: string; filters: Filters }
  | { name: 'detail'; id: string }
  | { name: 'compare'; base: string; target: string }
  | { name: 'publish'; draftId?: string }
  | { name: 'shared'; share: string };
```

- **Web:** `HistoryRouter` over `location.hash` (`#/a/<id>`, `#/inbox`, `#/compare/<base>/<target>`). UI preferences stay in the query string; selection and filters use `push` (Back closes detail), typing and live reconciliation use `replace`. The invite fragment is consumed and stripped **before** routing starts, and stripping it must preserve `location.search` — `frontend/src/web.ts` currently drops `location.search` when it removes `#t=`.
- **Chat:** `MemoryRouter` with a stack; Back is the existing control. Host history is irrelevant inside the iframe.
- **Share:** fixed route from `/s/:share`; no router.

### D4 — Feedback grammar

| State | Where it lives | Rule |
|---|---|---|
| Pending | On the control | Disabled + progress label ("Picking up…"), `aria-busy="true"`, size unchanged. |
| Success | On the control / entity | Replaces the control's outcome ("Picked up just now", "Copied"); announced via `role="status"`. |
| Failure | Next to the control | Inline error with the server message and Retry; classified by stable `error.code`, never by parsing text. |
| Ambient | Status bar | Live/offline, last sync, "N new since you looked". |
| Empty | Screen body | One sentence, one primary action, one copyable command where relevant. |

Content-dependent actions (Copy, Preview, Compare) are disabled until `read()` resolves — this is the empty-copy fix, not a new capability.

### D5 — Truth and live states

- **After every mutation** call `Source.get(id)` (web: `GET /v1/artifacts/:id`; chat: `baton_fetch`), update the open detail, then refresh the list. One extra read per human write is accepted.
- **On data updates** reconcile by `data-id` instead of `replaceChildren`; if the open artifact was pruned, show "no longer available" with Jump to latest.
- **Plumb `seq` and `inboxTotal`** into `Snapshot` (both already returned by the server); chat shows "Updated 2 m ago · Refresh" and "N new"; web shows `Live · updated 3 s ago` / `Reconnecting…`.
- **Chat never claims "Live"** — no SSE exists there.
- **Partial data stays partial:** listings omit previews and acks by design; the detail is never built from list data.

### Roadmap

Effort: S ≈ ≤1 day, M ≈ 2–4 days, L ≈ 5+ days, including tests. P0 targets one week (~4–6 engineer-days).

| Pri | # | Item | Surfaces | Effort | Acceptance criteria |
|---|---|---|---|---|---|
| P0 | 1 | Freeze the DOM contract additively | all | S | `data-role` on row, detail head, action bar, version bar, status; `frontend/e2e/{web,mcp-app}.e2e.mjs`, `screenshots.mjs`, `record-demo.mjs` select by `data-role`; class names unchanged; both Chrome suites green; regenerated screenshots byte-identical. |
| P0 | 2 | Re-read the open detail after writes and live events | all | S | `Source.get(id)` wired in web and chat; an ack performed in a second client appears in the open pane without reload; pickup updates the action row; test asserts both. |
| P0 | 3 | Keep focus; make selection/tabs legible | web, chat | S | Rows reconciled by `data-id`; Playwright asserts `document.activeElement` stays on the row after a click and after an SSE refresh; selected row `aria-current="true"`; tabs expose `aria-selected`/`aria-pressed`. |
| P0 | 4 | One action, one feedback channel | all | S | Copy disabled until content loads; truncated copy says "Copied the first 400 KB"; share URL rendered as selectable text; clipboard rejection degrades visibly; per-action `aria-busy`, inline error + Retry; no silent `.catch(() => {})`. |
| P0 | 5 | Inbox and identity honesty | web, chat | S | `Snapshot.seq` and `inboxTotal` plumbed; footer says "Showing newest N of M" at the cap; own address visible with Copy; empty inbox offers one action; `*` renders "everyone" (verify the landed `addressLabel`). |
| P0 | 6 | Host theming and sizing in chat | chat | M | Host `--color-*` mapped to `--baton-*` with validation and stale-value clearing; `--baton-frame-height` from `containerDimensions`, never above the grant, 560 only when absent; markdown links via `app.openLink`; `_meta.ui.permissions.clipboardWrite` declared; resource URI versioned. Detail in ADR-003. |
| P0 | 7 | Chat never looks broken | chat | M | Shell renders before the first tool result (skeleton rows); after ~4 s, "Waiting for the host…" with Retry; connect failure keeps the shell and shows a Retry card; status is last-updated + Refresh; no "Live" claim. |
| P0 | 8 | Pre-paint theme; themed share/landing | web | S | Theme applied before the `/v1/space` await; `/s/:share` and landing carry the resolved `data-theme`; fresh-profile dark-default test shows no flash. Owned by ADR-003 M2. |
| P1 | 9 | Routes and view model | all | M | `#/a/:id`, `#/inbox`, `#/compare/:base/:target` load directly; Back closes detail and restores row focus; reload restores the view; invite fragment consumed before routing and `location.search` preserved. |
| P1 | 10 | Filters, grouping, honest search | web | M | tag/kind/author/to map to `/v1/artifacts` query params; active filters are removable chips; cap notice; search copy names content and content matches are explained once the API carries a match field. |
| P1 | 11 | Version menu and arbitrary compare | web, chat | M | History menu lists version/author/time/message; compare any two versions by route; old-version banner + Jump to latest; "v1 alone" wording replaced with "Exit compare". |
| P1 | 12 | Share page recipient framing | share | M | A stranger sees "Shared by …", "read-only snapshot of name vN", copy/download/preview, revoked state; reuses `detail-head` through `ArtifactView` instead of the fork in `web.ts`. |
| P1 | 13 | Inbox sections and new-arrival pill | web, chat | S | Direct vs To everyone sections; "✓ 2 picked up" on broadcasts; a "1 new handoff [Show]" pill instead of reordering under the cursor. |
| P1 | 14 | Keyboard grammar and shortcut sheet | web, chat | S | `/` search, j/k + arrows, Enter open, Esc order (search → detail → menu), `[`/`]` version, n/p change, `?` sheet; shortcuts never fire inside inputs. |
| P1 | 15 | Live status, coalescing, arrivals | web | S | ≤1 refresh per 300 ms burst; "Live · updated 3 s ago" / "Reconnecting…"; retry after 401/403; arrivals marked without stealing focus. |
| P1 | 16 | Match reason for search | web (API) | M | Additive `match` (or `include=preview`) field; rows explain why they matched; no client-side preview parsing. |
| P1 | 17 | Publish dialog (conditional) | web | L | Only if browser publish is a 0.1 requirement: write role only; drop/pick/paste; "creates vN+1" warning; `unchanged:true`; 413/429 inline; `Cmd/Ctrl+Enter`; never in chat (frame has no token). |
| P1 | 18 | Mobile interaction pass | web | S | ≥44 px targets under coarse pointer; sticky bottom action bar; version bottom sheet; no hover-only affordances. |
| P2 | 19 | Side-by-side diff; image A/B | web, chat | L | View-only transforms over existing diff spans; mobile forces inline. |
| P2 | 20 | Quick open, saved searches, members switch | web | M | Cmd/Ctrl+K over loaded rows; no new index until the list paginates. |
| P2 | 21 | Swipe-back, pull-to-refresh | mobile | M | Never the only way to go back; gestures do not conflict with horizontal content. |
| P2 | 22 | Undo pickup / unack | all (API) | L | Requires server semantics; until then the action stays one-way and the UI does not fake an undo. |
| P2 | 23 | Publish-from-chat prompt templates | chat | S | Product decision; no token in the frame. |

## Alternatives rejected

- **Architecture-first ordering** (freeze DOM → extract everything → then fix interaction). Rejected on the user judgment: it delays the only work a daily user feels behind 2–4 days of invisible refactor; the tree already landed parts of Stage 0. Fixes land first, extraction proceeds opportunistically as touched. This amends ADR-001's follow-up order, not its architecture.
- **C's `SurfaceProfile` as a second architecture.** It is E's `SurfacePreset` under another name; shipping both would create two policy homes. One preset, one `policy.ts`.
- **Keeping wholesale re-render.** It is the mechanism behind the focus loss; keyed reconciliation is the fix and is cheap at 200 rows.
- **A global status line as the only feedback.** It cannot express which action failed or succeeded and is the cause of "did it work?" ambiguity.
- **Surface branches in shared code** (`.mcp` document class, `renameUser`/`askAgent` checks). Replaced by preset data and `Env` ports.
- **Server paths (`/a/:id`) for deep links now.** Requires a backend route and a CSP review; hash routes deliver Back and deep links with no server change. Revisit if SEO or no-JS matters for internal pages.
- **Publish dialog in P0.** It is a new surface with base64, 1.4× body limits, `unchanged:true` and 409/413/429 states — product work, conditional on the owner's "browser publish in 0.1?" answer.
- **Optimistic pickup with fake 5 s undo.** There is no unack API; showing undo would lie. Pickup stays deliberate and one-way.
- **Adding `download`/`openLink` to `Source`** (C's sketch). That reintroduces environment flags into the data contract; use the `Env` ports split instead. `Source.get` remains a data read.
- **Swipe-only back and auto-fullscreen on open.** Both are host/gesture conventions that fail silently; explicit Back and an Expand control are testable.

## Consequences

Easier:

- Every screen becomes route-addressable, so e2e tests can navigate directly and stop simulating multi-step flows.
- One `policy.ts` is the only place action gating lives; adding a surface is data, not branches.
- Focus-preserving reconciliation and detail re-reads make "live" true instead of claimed.
- `data-role` decouples tests and the docs pipeline from class names before any visual refactor.
- Chat gains native-feeling theming, sizing and link handling with capability fallbacks.

Harder / stays open:

- One extra `GET` per write, and in chat one extra tool call (`baton_fetch` re-reads content even with `max_bytes: 1`). Acceptable at human click rates; revisit if it becomes noisy.
- Copy changes collide with five copy-coupled scripts (`'Mark picked up'`, `'For me'`, `'Compare with v2'`, `'v1 alone'`). Mitigation: P0-1 lands first; label changes update all scripts in the same PR.
- Router edge cases are real: invite fragments, the dropped `location.search`, reload while the `focus` layout hides the list. Each needs an explicit test.
- `Gallery` remains the orchestrator; components are leaves until extraction proceeds. "Pluggable" still means presets, not third-party skins.
- The bundle stays single-file and Chrome-only testing stays the gate; no new runner.

## Open questions

1. **Browser publish in 0.1?** If yes, P1-17 is not optional and needs its own suite; if no, README and empty states should say "ask the agent."
2. **Routes:** hash (`/#/a/:id`) acceptable, or must internal pages be server paths?
3. **Rename "For me" to "Inbox"?** It is clearer, but copy-coupled scripts and screenshots must change with it.
4. **Compare default:** latest (today) or the immediately previous version (more useful for review)?
5. **May Download appear in chat** via `app.downloadFile`, changing the current test that asserts it is absent?
6. **Match reason:** is an additive `match`/`include=preview` field acceptable on listings?
7. **Unack:** is pickup permanently one-way by policy, or does the API get an undo?
8. **Chat identity:** should the address popover be shared across surfaces even though chat identity is fixed by the MCP server env?
9. **Expand behavior:** resolved by ADR-003 D8 — explicit control only, never auto-fullscreen (kept here for history).
10. **Share page:** keep one "Open hub" link, or make the page fully self-contained?

### Owner answers (2026-12-11)

The owner accepted the defaults. Where this record states none, the default is today's behaviour or this record's own roadmap:

1. No browser publish in 0.1; README and empty states say "ask the agent" (ADR-001 question 1).
2. Superseded by [006](2026-12-11-006-deep-links-presets-connect-deadline.md): query-parameter routes with `replaceState`; selections create no browser history entries.
3. Keep "For me" through M4 (ADR-001 question 4).
4. Compare defaults to the latest version, as today.
5. Yes, Download in chat when the host advertises `app.downloadFile`, in M3 (ADR-001 question 5).
6. Yes, an additive field is acceptable when P1-16 ships.
7. Pickup stays one-way; no undo until the API has unack semantics (P2-22).
8. No change: chat identity stays fixed by the MCP server environment, and renaming stays a web-only `Env` port.
9. Resolved by ADR-003 D8.
10. No change: the share page stays as it is today.

## Inconsistencies with ADR-001

1. **Ordering conflict (explicit).** ADR-001's decision item 4 says to fix interaction failures first, but its follow-up list starts with "freeze the DOM contract, then extract" and places the interaction backlog fourth. The user judgment (§7) calls this out. This ADR resolves it: P0-1–P0-8 land first, extraction happens inside the same touched files; ADR-001's architecture and component vocabulary are unchanged.
2. **Surface vocabulary.** The review set uses four spellings (`web|mcp|share`, `hub|chat|share`, `web|chat|share`, `web|app|share`). This ADR adopts `web | chat | share` for `data-surface` and config, matching ADR-001. ADR-003's schema uses `chat`, not proposal D's `app`.
3. **`Source` growth.** Proposal C adds `openLink`/`download` to `Source`; the maintainer judgment and component-isolation audit want environment ports. This ADR keeps only `Source.get` on `Source` and puts environment actions in `Env`.
4. **Landed work.** ADR-001 records in-place selection and `addressLabel` as landed; this roadmap marks P0-3/P0-5 as partially landed. Verify both suites green before starting; the challenges (§0.1.12) note the tree moved during review.
5. **Effort numbers.** Proposal C estimates 2–3 weeks for 22 items; the user judgment estimates 4–6 days for the P0 subset. This roadmap uses the latter for P0 and treats P1 as product work with its own budget.
6. **Proposal C's evidence about `web.e2e.mjs`** (debug block, unpublished artifact) is refuted by the challenge (§0.1.3); this record does not rely on it.
