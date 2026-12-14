# Browser tests and the new UI layer

Date: 2026-12-04. Read-only review; no application code changed.
Snapshot: UI layer landed 16:23-16:26 (`frontend/src/ui/{config,registry,view-menu}.ts` plus wiring); e2e extended 16:27-16:32. `typecheck` passes. One new assertion is currently red (1b).

## 1. Coverage

**Good.** Process isolation is real: temp dir, port 0 (`web.e2e.mjs:17-18`), a real `baton-mcp` child and local host (`mcp-app.e2e.mjs:52-89`). Rendering safety is thorough (`web.e2e.mjs:85-114`), and core flows hold: invite token stripping (`:65-69`), rename attribution (`:72-75,146`), compare (`:122-133`), one live event (`:149-152`), anonymous share (`:206-212`). The new blocks genuinely cover: menu open/Arrow/Escape (`:157-162`), layout/density/theme switching plus URL rewrite (`:164-172`), focus layout select/back (`:174-180`), and the same menu in the chat frame including explicit-vs-host theme (`mcp-app.e2e.mjs:110-125`).

**1b. Defects at this snapshot.**
1. **`web.e2e.mjs:189-195` is red.** It expects `?layout=nope&density=nope` to fall back to the stored `focus`/`compact`, but `config.ts:106-108` uses `params.get(...) ?? stored...`, so a present-but-invalid value skips storage and yields the default (`classic`/`comfortable`, `:22-26`). Change the resolver or the assertion; document the rule.
2. **The reload case does not test storage.** Menu picks rewrite the URL (`web.ts:204-209`), so `page.reload()` (`:183`) keeps the query and `:185-187` re-asserts URL precedence. Navigate to `${hub.url}/` first, and read `localStorage.getItem('baton.ui')` to pin the blob, including that defaults are omitted from the query (`config.ts:134-139`).
3. **Keyboard coverage is thinner than it reads.** `:159-160` only checks "some option focused"; no `aria-expanded`, `aria-checked` uniqueness, Escape focus return, Tab-from-open (`view-menu.ts:140-143` hides the focused element), or outside click.
4. **Chat coverage stops at switching.** No host-context change after load (`mcp-app.ts:104`), no proof that `localStorage` throws in the sandboxed frame (`host.ts:31`; `mcp-app.ts:74-80`), and `baton_gallery` may run twice (fallback `mcp-app.ts:110-113` plus the push at `host.ts:48`) while `mcp-app.e2e.mjs:164-166` only checks presence.

**1c. Remaining gaps.**
- Invite links drop config: `web.ts:244-248` rewrites to `location.pathname` before `start()` reads `location.search` (`:203`), so `?layout=focus#t=…` renders classic.
- `/s/` and landing never read config (`web.ts:217-240`); `?theme=dark` on a share page is inert.
- No test for blocked storage (`web.ts:33-39`), malformed `baton.ui` JSON (`config.ts:60-73`), or `setItem` throwing (`:86-94`).
- Theme and density are asserted as attributes only, not computed color/size (`styles.css:396-416`).
- Mobile: one 420px check (`:197-204`); no 720/721 boundary (`styles.css:785`) or 320px overflow.
- SSE reconnect, 401 exit, event bursts (`web.ts:114-140`; retry `:138`, per-event refresh `:131`), 200-row lists (`web.ts:70`), scroll retention on rebuild (`gallery.ts:202-209`), landing and clipboard flows.

**1d. Flakiness and isolation.** Screenshots land in the repo: `data/tmp` (`web.e2e.mjs:14-15,202`) and `docs/mcp-app.png` (`mcp-app.e2e.mjs:20,136`) — parallel runs and parallel agents race. The 4 s markdown budget (`:92-95`) and 8 s live wait (`:151`) against a 3 s retry are load-sensitive/arbitrary. One page and one space per suite: config cases will leak storage unless each uses `browser.newContext()`; fixed counts 5 and 3 (`:67`; `mcp-app.e2e.mjs:105`) couple assertions to seeds. Browser tests run only on Node 20 (`ci.yml:32-34`).

## 2. Contract the matrix encodes

- Params `layout|density|theme` (`config.ts:97-110`); values `classic|focus`, `comfortable|compact`, `system|light|dark`; defaults classic/comfortable/system (`:22-26`).
- Storage: one JSON blob `baton.ui` (`:28,86-94`); malformed JSON and unknown members ignored (`:60-73`).
- Resolution per key: URL > stored > default, except an invalid URL value currently beats storage and gives the default (the rule at issue in 1b).
- `data-layout`/`data-density` on the shell (`:113-116`); theme is `data-theme` + inline `color-scheme`, cleared for system (`:122-131`). Web menu writes storage and URL; the chat menu is session-only (opaque origin).

## 3. Matrix

| # | Scenario | Assertion | State / home |
|---|---|---|---|
| A1 | `?layout=focus` | `.baton[data-layout=focus]` | new `ui-config.e2e.mjs` |
| A2 | stored `{layout:focus}` only | focus; no param needed | new |
| A3 | stored focus + `?layout=classic` | classic; storage unchanged | new |
| A4 | stored focus + `?layout=bogus` | classic today; pin or change resolver | red (`web.e2e.mjs:193`) |
| A5 | stored `{`, `null`, array, junk keys | defaults; no console error | new |
| A6 | menu → focus/compact/dark, then load `/` | exact `baton.ui` blob; query holds only non-defaults; all persist | partial (`:182-187`) |
| A7 | `getItem`/`setItem` throw | invite opens with defaults; menu applies; URL updates; no pageerror | new |
| A8 | invite `?layout=focus#t=…` | focus survives token stripping | new (fails, `web.ts:244-248`) |
| A9 | `?density=compact&theme=nope` | density applies, theme defaults per key | new |
| B1 | Focus layout at 1200px | select hides list; Back restores | covered (`:174-180`) |
| B2 | theme dark/light/system | computed body background equals token; system follows context | add |
| B3 | density compact | `.msg` hidden; `.row` padding smaller | add |
| B4 | `/s/<share>?theme=dark` | theme applies without token | add (fails today) |
| C1 | Enter/Space on trigger | `aria-expanded=true`, first option focused | add |
| C2 | arrows, Home/End, wrap | focus moves as specified | partial (`:159`) |
| C3 | option select | one `aria-checked=true` per group; close policy pinned | add |
| C4 | Escape / outside / Tab | close, focus returns to trigger; Tab never drops to body | add |
| C5 | tabs | `aria-selected` + arrow switching (markup change) | add |
| D1 | 720/721px, both layouts | single vs two panes; Back visibility | new `web-resilience.e2e.mjs` |
| D2 | 320px | no horizontal overflow; menu fits | new |
| E1 | abort first `/v1/events`, allow next | ≥2 requests; later publish appears | new |
| E2 | `/v1/events` 401 | retries stop for 4 s; UI usable | new |
| E3 | 10 quick publishes | ≤2 refreshes (one per event today, `web.ts:131`) | new |
| F1 | 200 artifacts | 200 rows, first < 2 s, search filters | new |
| F2 | bottom row + live publish | scrollTop and `.sel` retained | new |
| G1 | localStorage in the frame | throws `SecurityError` | add (`mcp-app.e2e.mjs`) |
| G2 | host dark → light, theme=system | attribute and colors flip | add (+`host.ts` setter) |
| G3 | explicit dark, host light | stays dark; System follows host | partial (`:118-121`) |
| G4 | first render | exactly one `baton_gallery` before rows | add |
| G5 | host skips replay | fallback loads once after ~1.2 s | add |

## 4. Order

0. Fix A4 (resolver vs test), make the reload case query-free, and add the blob assertion; delete leftover debug output if any reappears.
1. Harness hygiene: screenshots to `mkdtemp`, `e2e/lib/space.mjs` (hub/token/seed), per-case `browser.newContext()`, exact tool-call assertion.
2. A1-A9 in `ui-config.e2e.mjs` — resolver-first, token-only, fast; proves A8's invite fix.
3. B, C in `web.e2e.mjs`; C4/C5 drive small markup fixes (Tab focus handoff, `role=tablist`).
4. G1-G5 with two host hooks (`setContext`, skip-replay).
5. D, E, F in `web-resilience.e2e.mjs`; E3's coalescing is a small `live()` change, F2 exposes the list rebuild.
6. Wire `test:ui-config` and `test:ui-resilience` into the CI `browser` job and add Node 22.

Every case stays a plain ESM script: `node:assert/strict`, `startHub`, `chromium.launch({ channel: 'chrome' })`, console/pageerror collector asserted empty at the end.
