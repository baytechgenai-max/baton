# Adversarial challenge: the five UI-layer proposals

Date: 2026-12-04. Status: challenge, input to `key_decisions/`.
Method: read the five proposals and the code they cite; tried to refute each. Documentation only — no product, test, config or asset files changed, and no suites or browsers were run.

**Snapshot and moving tree.** The proposals were computed against the 16:26–16:44 tree; line numbers here are from that snapshot unless stated. While this review was being written, another track landed edits at 16:52–16:59: `frontend/src/gallery.ts` grew from 425 to 460 lines (`addressLabel`, `data-id`, in-place selection), `frontend/src/mcp-app.ts` from 117 to 132 (`containerDimensions`, `--baton-height`), `frontend/src/styles.css` changed `.mcp .baton`, and the test runner was wired (`frontend/package.json` now has `tsx --test test/*.test.ts`; root `npm test` includes `-w frontend`). Treat the per-proposal objections as challenges to the proposals, and re-baseline effort estimates against the current tree before scheduling.

Proposals challenged:

- A `reviews/2026-12-04-ui-layer-proposal-a-registry.md`
- B `reviews/2026-12-04-ui-layer-proposal-b-packs.md`
- C `reviews/2026-12-04-ui-layer-proposal-c-interaction.md`
- D `reviews/2026-12-04-ui-layer-proposal-d-theming-config.md`
- E `reviews/2026-12-04-ui-layer-proposal-e-minimal-extraction.md`

---

## 0. Verdict first

The five are not five alternatives. They sit on three axes, and only A vs E is a real either/or:

| Axis | Proposal(s) | What the owner is actually choosing |
| --- | --- | --- |
| Component composition | A, E (B is a heavier variant) | How much machinery to put between the monolith and a second skin |
| Interaction design | C | Whether to fix the gallery's behavior now |
| Theming / configuration | D | How much config surface to promise, and at what trust level |

**Bottom line.** E survives best as the architecture. D's token and pre-paint pass is the best value per day and should be folded into E. C's Stage 0 (stale detail, focus, dead Copy/Share) is the only work that improves what users experience today; its architecture duplicates E and its later stages are a product roadmap, not a layer decision. A is E plus a registry that has one consumer; defer it until a second skin is funded. B is the largest bet on the least verified demand, and its only unique capability — operator-injected packs — is a security liability. Do not pick one proposal wholesale; pick E + D-M1/M2 + C-Stage-0, one config schema, and revisit A when "pluggable" means a second shipped skin rather than a knob.

**Refuted vs. merely expensive:**

| Proposal | Survives as stated? | What survives | What does not |
| --- | --- | --- | --- |
| A | No — unjustified at this demand | Slot vocabulary, surface descriptor idea, `policy.ts` | Heterogeneous component registry, `UiConfig.components`, preset matrix now |
| B | No | Env ports, headless controller as a test seam | Pack registry, VM contract, operator-injected packs |
| C | No — not as "the layer" | Stage 0/1 interaction fixes, route model | Surface profile as architecture, 22-item scope, publish dialog in this decision |
| D | Partly | Tokens, precedence, pre-paint, host mapping | Space policy, locks, flags, `components` map, `/_a/` brand asset, height clamp |
| E | Yes, with two caveats | Preset seam, component extraction, import rules | "Substrate for A/B" claim; `listLimit` parity claim |

---

## 0.1 Ground truth corrections before trusting any proposal

Five proposals written in parallel disagree about facts in the same tree. Fix these before freezing behavior:

1. **Vocabulary is already inconsistent.** A says `web | mcp | share`; B `hub | chat | share`; C `web | chat | share`; D `web | app | share`; E `web | mcp`. `data-surface` values become a CSS and test API — pick one set before any proposal writes attributes. This is a one-hour decision that otherwise costs a rename across every future test.

2. **The invalid-URL rule was ambiguous, and is now pinned by a test.** `reviews/2026-12-04-ui-test-matrix.md` recorded `?layout=nope` with stored `focus` as red under a `??` resolver; `frontend/src/ui/config.ts:97-110` as read uses nested ternaries that fall back to the stored value, and the new `frontend/test/config.test.ts` ("an invalid URL value falls back to the stored choice") now pins that rule. The proposals predate the test; any proposal that changes precedence must extend it rather than add a second resolver.

3. **C's risk 2 is based on a file that is not there.** It says `frontend/e2e/web.e2e.mjs` contains a debug block and targets `plans/auth-refactor.md`. As read, that file contains neither; `plans/auth-refactor.md` belongs to `frontend/e2e/screenshots.mjs` and `data/seed.mjs:24`. The suite may still be unstable, but the stated evidence is wrong, and C's gates lean on it.

4. **E's `listLimit` parity claim is dead config in chat.** E's `SurfaceLimits` sets `listLimit: 200` for the MCP preset, but the chat list is fetched by the MCP server at `limit: 100` (`code/src/server.ts:360`), not by `frontend/src/mcp-app.ts`. `mcp-app.ts:39` only caps *bytes*. The preset cannot control the chat list size without a server/tool change E does not propose.

5. **D's `brand.logo` path does not exist.** The schema validates `/_a/...`, and §11 says same-origin `/_a/` assets, but the hub serves only `/`, `/s/:share`, `/favicon.ico` and `/v1/*` (`backend/src/app.ts:466-484`). A config would validate and then 404.

6. **D's height formula contradicts its own floors.** `min(containerDimensions.maxHeight ?? 560, 560)` with a "floor 360 px" produces 360 for a host that grants `maxHeight: 320`, which clips; the host-constraints recon explicitly flags the 320 px case (`reviews/2026-12-04-mcp-app-host-constraints.md` §1). The concurrent edit in `mcp-app.ts:100-110` now uses `Math.max(240, Math.min(1200, granted))`, which still exceeds a grant below 240 and names the variable `--baton-height` while D specifies `--baton-app-height`. Pick one name, and never clamp above the host grant.

7. **Docs images are not a CI gate.** Only `frontend/e2e/mcp-app.e2e.mjs:136` writes `docs/mcp-app.png`, as a side effect of the test. `docs/web-ui-{light,dark}.png` come from the manual `frontend/e2e/screenshots.mjs`, and neither `screenshots.mjs`, `record-demo.mjs` nor `npm run verify` are run by CI: `.github/workflows/ci.yml` runs `npm test` (backend, frontend and code) in one job and `test:ui`/`test:app` in another. Any proposal that says "the docs pipeline gates this step" is overstating; the real cost is a committed PNG silently drifting.

8. **The frontend unit runner now exists; do not add a second one.** As of 16:54 `frontend/package.json` has `"test": "tsx --test test/*.test.ts"`, `frontend/test/config.test.ts` exists, and root `test` includes `-w frontend` (`package.json:18`), so CI's test job runs it. B's `node --test`, D's `tsx --test` and E's `node:test` proposals predate this; the decision should name the existing `tsx --test` as the one runner and add policy/config tests to its glob.

9. **The chat clipboard may not be impossible.** `McpUiResourcePermissions` includes `clipboardWrite` (`node_modules/@modelcontextprotocol/ext-apps/dist/src/spec.types.d.ts:525-548`), and `registerAppResource` (`code/src/server.ts:379-387`) declares no `_meta.ui.permissions`. All five proposals treat Copy in chat as unavailable by surface design; at least part of that is a missing resource declaration, which hosts may honor or ignore. Similar unused resource metadata: `_meta.ui.domain` (stable sandbox origin, which would make storage meaningful) and `prefersBorder`.

10. **The MCP resource is a fixed URI.** `UI_URI = 'ui://baton/gallery.html'` (`code/src/server.ts:13`) and `mcp-app.ts` hardcodes version `0.1.0` (proposal-era line 15; current line 20). Hosts may cache resources by URI. Every proposal that delivers config or new UI through the resource text assumes the frame re-reads it; none proposes versioning the URI or proving the cache is bypassed.

11. **The built bundles are not the same size.** `frontend/dist/index.html` is 35,138 bytes and `frontend/dist/mcp-app.html` is 265,338 bytes (build of 16:39). The chat bundle is dominated by `@modelcontextprotocol/ext-apps`, not by gallery code. Bundle-size arguments in A/B that talk only about "a few KB of variants" miss where the weight is — and D's token CSS is noise next to it.

12. **The tree moved during review.** `gallery.ts` 425→460 and `mcp-app.ts` 117→132 (16:52–16:59) already contain pieces of C Stage 0 (`addressLabel`, `data-id`, in-place selection) and D/height work (`containerDimensions` → `--baton-height`). This does not invalidate the objections below — none of the composition proposals owns or tests those changes — but it means the first step for the owner is to establish which track may modify `gallery.ts`/`mcp-app.ts` and to re-run `npm run verify` before further architecture work. It also makes the proposals' line-number citations a snapshot, not a contract.

---

## 1. A — Registry

**Claim.** Turn `ui/registry.ts` into the full composition model: typed components, slots, capability-derived context, surface descriptors, `UiConfig.components`, presets; six steps, steps 1–2 behavior-preserving.

**What it gets right.** It is the only composition proposal with a coherent *replacement* story for components (not just packs), it correctly identifies `Source` as the existing capability seam, and it puts permission rules in one `policy.ts`. The slot list is a useful design artifact even if the registry never ships.

### Strongest objection

A is a component plugin framework built to fix a problem that is not composition. The gallery's user-visible failures are interaction and state failures: the open detail goes stale after refresh (`gallery.ts:118-121` vs `242-424`), every refresh destroys focus (`gallery.ts:203`), Copy reports success on empty text (`gallery.ts:309-313`), and Share swallows failures (`gallery.ts:319-325`). A explicitly keeps the wholesale re-render model (Design §1: "Re-renders stay wholesale per section"), so at the snapshot none of those improve. The owner asked for "better UI and interaction" *and* a switchable layer; A delivers only the second, at the price of touching every render path. Its further claim that a swapped component "must not change behavior asserted by tests" (Trade-offs) is self-defeating: a component variant that cannot change behavior is not a variant.

A close second objection: the migration is not behavior-preserving at the step that matters. Steps 1–2 move state and leaves without touching copy — fine. Step 3 moves action assembly into `policy.ts` and step 4 rewrites all three surfaces. Both happen before step 6 freezes `data-*` selectors. The tests do not merely assert classes; they assert **button text** (see below), so "keep every current selector green" is not a property of steps 3–5.

### Hidden migration and test costs

Name the tests that must change; A names none of these:

- `frontend/e2e/web.e2e.mjs`: `.detail .actions button` with `hasText: 'Preview'` (:104), `'Compare with v2'` (:127), `'v1 alone'` (:131), `'Mark picked up'` (:140); `.detail .body button` `'View source'` (:113); `.tab` `'For me'` (:137); `.shared .md h2` / `.shared h1` text (:211-212). An `ActionBar` rendering `ActionSpec[]` changes the DOM contract even if class names survive.
- `frontend/e2e/mcp-app.e2e.mjs`: `.actions button` text assertions `'Mark picked up'` and `'Ask the agent to use this'` (:131-132, :139, :145); the explicit "no Download" assertion (:133).
- `frontend/e2e/screenshots.mjs` and `frontend/e2e/record-demo.mjs`: the same row/text locators; `screenshots.mjs` is manual, so a label change does not fail CI — it silently changes or breaks the README generation later.
- `frontend/e2e/mcp-app.e2e.mjs:136` writes `docs/mcp-app.png` on every run, so a step-4 render change dirties a committed asset even when the suite is green.
- Step 4 deletes the hand-rolled share page (`web.ts:217-240`). The `.shared` wrapper and exact `h1` text are asserted; a `boot()`-based share surface must reproduce both, and A's "regenerate screenshots" is not a substitute for the DOM assertions.
- A adds ~15 modules and a heterogeneous generic registry. A runner now exists (`frontend/package.json` → `tsx --test test/*.test.ts`); use it for `policy.ts` instead of A's suggestion that components be "driven with fake contexts in a real browser page". The pure policy is exactly the part that should not need Chrome.

### Where the claimed isolation breaks

- `ComponentContext` carries `actions`, `notify`, `refresh`, `openArtifact` — i.e. the controller and environment under another name. A "pure function" that calls `ctx.actions.share()` is not pure; it has more authority than E's prop-and-callback components.
- `Capabilities` mixes facts with different lifetimes: `surface` is static, `caps.write` comes from the loaded snapshot's `role`, `caps.copy` is a host property (and, per §0.1.9, a *permission* request, not a surface constant), `maxBodyBytes` is a per-source constant. One object with four lifetimes invites stale values after a token change or a host context change.
- Kind dispatch forks: A adds `registerViewer`, but `render.ts:376-388` keeps its own `if` chain and `gallery.ts:6-18` keeps `KIND_LABEL`. Until all three collapse into one table, the "registry" is a third place that knows kinds.
- `policy.ts` re-encodes server semantics (`presence`, `addressedTo` broadcast aliasing). C's principle "the server owns semantics" is the safer rule; A acknowledges the risk but still duplicates the rules client-side.

### Simpler alternative

Do E's extraction and `policy.ts` now. Add a tiny layout/theme registry (the one that exists) and `data-*` hooks. Introduce slots only when a second real skin is funded; at that point A's slot vocabulary is ready to lift, but its `UiConfig.components` map and preset matrix can wait. If the owner wants visible change sooner, spend the same days on C Stage 0 + D M1/M2.

**Verdict.** Not refuted as a design, refuted as a next step. Keep the slot table as the target shape; do not build the registry now.

---

## 2. B — Packs

**Claim.** A headless `BatonController` publishes a versioned `GalleryVM`; packs consume the VM and dispatch commands; `Env` ports isolate clipboard/download/links/presence; a `PackManifest` registry resolves a pack per surface; deployment defaults ride a `<meta name="baton-ui">`; later, operators can inject packs.

**What it gets right.** The `Env` ports split is the correct answer to `Source` accumulating capability flags (`types.ts:68-80`), and a headless controller is genuinely testable. `ChangedRegions` names the focus problem. The honesty about "compile-time only" is better than A's.

### Strongest objection

A pack is a file layout, not a capability. Under the fixed stack — single-file bundles (`frontend/vite.config.ts:7-16`), `script-src 'unsafe-inline'` with no `'self'` (`backend/src/app.ts:57-67`), and a no-network chat frame (`mcp-app.ts:8-11`) — a "pack" is a module compiled into the same bundle, selected by an id. That is a folder convention. The one capability B adds beyond A/E is operator-injected packs via inline `<script>` in the hub HTML; B itself documents that such a pack runs same-origin with access to `baton.token`. For a project whose security posture is "artifact content is untrusted, text nodes only" (`frontend/src/render.ts:1-5`, `SECURITY.md`), adding a second code-execution channel into the page that holds the invite token is a net negative, not a feature. Everything else B buys — one controller, env ports, a VM — is obtainable without packs, and the VM is the expensive part.

The VM is a second API with the same failure mode it claims to fix. B admits "a controller field added without a VM field is invisible to packs"; the mitigation (golden fixtures, `contract: 1`) is process, not structure. Worse, the rule "the VM carries every string and decision that needs a domain rule" means packs cannot own interaction policy — only layout and styling. That is a theme/skin system wearing a pack name, and D already scopes a safer one.

### Hidden migration and test costs

- Step 2 intentionally changes `frontend/e2e/mcp-app.e2e.mjs:130-133` (Download appears). But `frontend/e2e/host.ts` builds `AppBridge` with `{ serverTools: {}, openLinks: {}, logging: {} }` and implements no `ondownloadfile`; `downloadFile` is a host capability (`McpUiHostCapabilities.downloadFile`, spec.types.d.ts:361-373) and `AppBridge` has an `ondownloadfile` handler (app-bridge.d.ts:505-533). The host harness must advertise and implement it before the button can be shown or tested. B's step 2 files do not include `host.ts`.
- The dead Copy is fixed by omission, not by capability: B's chat `Env` sets `clipboard: false` and hides Copy. The protocol's `_meta.ui.permissions.clipboardWrite` is not used, so hosts that would grant clipboard still get no Copy.
- Step 1 is a "pure move", but `Gallery` becomes a renderer that subscribes to the VM. The full selector set in `web.e2e.mjs` must be reproduced exactly: `.item`, `.row`, `.sel` behavior, `.detail .head/.by/.handoff/.ack/.tags`, `.actions` button text, `.ver-btn`, `.status`, `.list .empty`, `.count`, `.view-menu`. The text locators (`'Mark picked up'`, `'Compare with v2'`, `'For me'`) are the brittle ones, and B does not list them.
- Step 3 changes `readUiConfig` to accept deployment defaults; the only browser guard is `web.e2e.mjs:189-195`, and the new unit test (`frontend/test/config.test.ts`) now pins the same rule (§0.1.2). A `?pack=` needs the same two-level coverage, not just a "mirror `layout=nope`" note.
- Step 5 retires `.mcp`; `styles.css:75-90` is the only consumer, but there is no assertion of frame height in `mcp-app.e2e.mjs`, and `host.ts` is a fixed 900×580 iframe with no `containerDimensions`. B says "height behavior checked in the host harness" — it is not, and adding it is new work.
- Step 6's per-pack conformance suite runs the whole scenario per pack. CI's browser job is serial and already runs one real MCP child plus Chrome; pack count multiplies wall time and flake surface without sharding.
- VM golden fixtures should use the existing `tsx --test` runner (`frontend/test/*.test.ts`), not B's proposed `node --test`; a second runner splits the CI story for no benefit (§0.1.8).

### Where the claimed isolation breaks

- The VM must carry `HeaderVM.statsLine`, `ArtifactRowVM.metaLine`, `EmptyStateVM.text`, action labels and `kindLabel` — all English copy. Packs cannot localize or restyle meaning without asking the controller to change; that is the opposite of isolation and blocks i18n.
- Packs still import shared renderers and `el()` (B allows it). So "pack" means "a DOM function that may call shared DOM functions", not a component boundary.
- "Pack CSS scoped by `data-pack`" is manual prefixing: CSS has no shadow scope, and the existing sheet is 811 lines of global selectors. Re-homing the gallery-specific rules into pack CSS is a 600+ line diff with screenshot review, not the "trivial KB" B describes.
- Two surface truths during migration: `Env.capabilities` and the optional `Source` members. Until `Source` is actually shrunk, a pack sees both, and the old flag wins wherever the adapter forgot to move.
- Operator-injected packs run in the same realm as `baton.token`; B documents the boundary but builds the mechanism, which invites the exact misuse the note warns about.

### Simpler alternative

Extract `Env` ports and the controller as a **test seam** (B step 1 + step 2 without the VM), keep `gallery.ts` as the only renderer, and stop. If a third surface or a real external pack ever appears, revisit. If packs are genuinely wanted, build them on E's components with D's token/config contract, and never load them from a URL or an untrusted source.

**Verdict.** Refuted as stated. The unique capability is unsafe; the useful part is E with a headless controller.

---

## 3. C — Interaction

**Claim.** Make interaction a configuration: `SurfaceProfile`, a serializable `Route` and router, a feedback grammar, filters, detail/compare/publish/share/chat redesigns, keyboard map; five stages, 22 prioritized items.

**What it gets right.** C is the only proposal grounded in the actual user failures, the only one that treats accessibility as a requirement rather than an open question, and the only one that specifies host honesty (no fake "Live" in chat, `seq` new-count, selectable share URLs). Its Stage 0 list is the highest-value work in all five documents: re-read the detail after writes, preserve focus, fix Copy-Share feedback, surface inbox totals and the viewer's own address.

### Strongest objection

C is a product roadmap wearing an architecture label, and its architecture is a duplicate. The proposal is 22 priorities, ~2–3 weeks, plus API additions (`Source.get`, `Snapshot.seq`, `inboxTotal`, `include=preview` or a `match` field, `space.ui`). The UI-layer question — what the switchable/pluggable seam is — is answered by `SurfaceProfile`, which is the same object as E's `SurfacePreset` and A's `Surface` under a third name. C's `views/` modules own data and rendering, so `gallery.ts` remains a 400-line coordinator and the "isolate components" goal is only partly served (`components/row.ts`, `who.ts`, `versions.ts`, `actions.ts`). If the owner adopts C as *the* layer, they pay for a router, a profile, a context, filters and a publish dialog, and still have not decided the component boundary.

The specific architectural conflict: C's `actionsFor` is excellent, but it lives in `core/policy.ts` next to `SurfaceProfile`, while E puts the equivalent in `ui/policy.ts` + `presets.ts` and A in `app/policy.ts`. Three proposals, three homes, one decision. Landing C and E together without merging them produces two copies of the same policy.

### Hidden migration and test costs

- Copy changes collide with text locators: `'Mark picked up'` (`web.e2e.mjs:140`; `mcp-app.e2e.mjs:131,145`; `record-demo.mjs:234,256`) becomes "Pick up as pat/web@browser"; `'For me'` (`web.e2e.mjs:137`; `record-demo.mjs:227`) becomes "Inbox"; `'Compare with v2'` (`web.e2e.mjs:127`; `record-demo.mjs:212-213`) and `'v1 alone'` (`web.e2e.mjs:131`) are reworded by 2.3. C acknowledges only the "For me" rename as an open question; the other four are unlisted.
- Router + reload: `web.e2e.mjs:183` reloads at the current URL while the `focus` layout is active, then waits for `.item` (default state visible). If route restoration opens `#/a/:id` in `focus`, `.list` is hidden and the wait times out. Stage 1 must restore browse on reload or the test must change; C does not say which.
- Router + invite: `web.ts:244-248` rewrites to `location.pathname` and drops `location.search`, so `?layout=focus#t=…` already renders classic (test-matrix A8). C's risk 10 mentions ordering of token stripping but not the search drop; D's pre-paint work inherits the same bug.
- `web.e2e.mjs:191` navigates to `/?theme=light&layout=nope&density=nope`; with a hash router the previous hash must be cleared or the first view differs. Untested.
- `Source.get` adds a GET per mutation, and in chat `baton_fetch` re-reads content even with `max_bytes: 1` (C notes this). At human click rates fine; the chat tool-call count is asserted only by presence (`mcp-app.e2e.mjs:163-166`), so extra calls will not fail but will cost host quota/latency.
- Publish dialog is a new surface with no test; it must exercise base64 (~33% overhead), the 1.4× body limit (`backend/src/app.ts:85`), unchanged `200 {unchanged:true}`, 409/413/429. That is a substantial new suite, not a UI detail.
- C's gates are weaker than claimed because the suite facts are stale (§0.1.3). Any migration step that says "keep `web.e2e` green" must start by re-reading it.

### Where the claimed isolation breaks

- `views/browse.ts` and `views/detail.ts` combine data access, state, and rendering; the extracted "components" are leaves. The controller still knows every screen, so a new surface (VS Code webview) registers a profile but must also reuse or fork the views — the same fork problem C says the profile prevents.
- `SurfaceProfile.capabilities.clipboard` is surface-static, but clipboard availability is host- and permission-dependent (spec `clipboardWrite`). It will be wrong on the first host that grants it.
- Adding `openLink`/`download` to `Source` (rather than an env port) reintroduces capability flags into the data contract — the pattern the component-isolation and host-constraints recons both say to remove.
- English copy lives in the profile (`copy.emptySpace`, etc.). There is no message-key layer, so i18n remains impossible without reworking the object.

### Simpler alternative

Split C in two. **Now:** Stage 0 only (1–2 days) — `Source.get`, detail re-read, focus retention, per-action feedback, Copy race, share URL visibility, inbox total, own address. **Later:** the router, filters, version menu and compare rewrite as a product plan, and the publish dialog gated on "browser publish is a launch requirement". If a profile object is wanted, make it E's `SurfacePreset` and put `actionsFor` in E's `policy.ts`; do not create a second one.

**Verdict.** Refuted as the layer; strongly survives as the interaction backlog, with Stage 0 as the only thing that should be scheduled before the architecture decision.

---

## 4. D — Theming and config

**Claim.** Two layers — semantic `--baton-*` tokens plus a validated JSON policy config; per-key precedence with locks; `localStorage` for personal look, server injection for policy; host-theme mapping and `displayMode`/height adoption; JSON schema; flags; component overrides; security model; tests.

**What it gets right.** D is the only proposal that treats theming as a system (tokens, density by indirection, motion, reduced-motion), the only one that fixes the web theme flash (apply before the `/v1/space` await, `web.ts:190-202`), and the only one that maps host variables instead of dumping them (`mcp-app.ts:96-97` writes `--color-*` that `styles.css` never reads — verified: zero `--color-` in the sheet). Its security rule — config is data, never CSS text, never a selector, never `innerHTML` — is the right contract and the only one that states it. The schema and the injection test ideas are worth keeping.

### Strongest objection

D designs a configuration contract for authorities and components that do not exist yet, and its chat delivery path can be silently stale. The precedence table puts "space policy" above deployment defaults, but Baton has no space owner: identity is self-declared headers (`backend/src/app.ts:120-129`), every write token is equal, and the store has no creator/admin flag. D acknowledges this and defers to deployment-only, yet still ships `space.ui` in the schema, precedence and `baton_gallery` result — a compatibility promise with no legitimate author. The same is true of `components.<id>.<prop>`: it presumes a component registry (A/B/E) that does not exist and may never exist; until then it is dead config or couples D to whichever composition proposal wins. Flags (`deep_links`, `keyboard_nav`) gate code paths that belong to C.

Second objection: in chat, D's deployment config rides the single-file resource HTML. The resource URI is fixed and the version is a constant (§0.1.10). A host that caches `ui://baton/gallery.html` will keep serving the old config and old UI; D's test 2 starts a hub and checks the served HTML, which proves the hub, not the frame. There is no version/cache-busting test and no mention of resource caching in the risks.

Third: the height design has a concrete bug (§0.1.6), and the brand asset path validates a route that does not exist (§0.1.5).

### Hidden migration and test costs

- Token rename with aliases is mechanical but touches every rule in `frontend/src/styles.css` (811 lines) indirectly. The committed `docs/web-ui-*.png` are regenerated only by the manual `screenshots.mjs`; `docs/mcp-app.png` is rewritten by `mcp-app.e2e.mjs:136`. There is no pixel-diff CI, so the review is manual by construction.
- The height rule has already moved in the tree: `.mcp .baton` is now `height: var(--baton-height, 560px); min-height: 0` (`styles.css:88-91`), while `.baton` keeps `min-height: 360px` (`:85`). D specifies `--baton-app-height` and a 360 px floor; pick one variable name and one clamp that never exceeds the host grant. The e2e host sends no `containerDimensions`, so D's test 4 requires extending `frontend/e2e/host.ts`; that is real host-harness work, not a config test.
- D's test 3/4 assert computed styles and `requestDisplayMode`; `host.ts` currently sets only `{ theme: 'dark', displayMode: 'inline' }`, advertises no display modes, and has no `ondownloadfile`/`onopenlink` handlers (`AppBridge` exposes `onrequestdisplaymode` at `app-bridge.d.ts:580-594`). New assertions need new host code and a way to observe requests.
- D's host-theme mapping must clear stale inline properties. `applyHostStyleVariables` writes inline custom properties on `documentElement`; if the host later omits a key, or the user pins light while the host is dark, previously written `--baton-color-*` remain unless explicitly removed. D says "re-apply" and "stop applying host colors" but not "clear". This is the exact failure mode the host-constraints recon calls out for pinned themes.
- D's `tsx --test frontend/test/ui-config.test.ts` happens to match the runner that landed at 16:54; keep it inside the existing `test/*.test.ts` glob and `npm test`, not behind `verify` only. D's test 2 (injection) and test 4 (displayMode) still need new hub/host harness work.
- Duplicating `ui-config.ts` in `backend/src` and `code/src` is a deliberate coupling. The fixture pins output, but the two packages publish independently; the isolation audit already flags the UI copy in `infra/bundle-ui.mjs` as an unstated contract. D adds a second one.
- `readInjectedConfig` must run before `start()`'s `await api('/v1/space')`, and the invite handler must preserve `location.search` when it strips `#t=`. D fixes the first, not the second.

### Where the claimed isolation breaks

- Tokens are a genuine isolation layer; config is not, until there is a component contract. `components` and `surfaces` in the schema reach into a UI that does not exist.
- Host variables are global inline properties on `documentElement`; they interact with every token and with `data-theme`, and there is no scope or cleanup story.
- The space policy's authority problem is structural, not cosmetic: without accounts, "who may brand a space" cannot be answered, so any `space.ui` field is either unauthenticated (spoofable) or unenforceable.
- The accent contrast check is described as "simple relative-luminance"; accent is used both as a fill behind `--accent-fg` and as text/links. One check cannot cover both; WCAG needs pairwise contrast for each use.
- The `/_a/` asset route assumption means the "same-origin brand logo" isolation is fictional in this repo.

### Simpler alternative

Adopt D's M1 (tokens + aliases + density indirection) and M2 (schema for personal + deployment config, precedence, pre-paint, share/landing theme) only. Defer locks, allow-lists, flags, `components`, `surfaces`, and space policy until (a) an operator asks for a lock, (b) a component registry exists, and (c) accounts exist. Put `loadUiConfig/renderUiHtml` in one shared module (or the proposed `baton-protocol` package) instead of two copies; use a `<meta>`-style attribute or escaped JSON, and test `</script>` escaping. Fix the height clamp (`min(available, 560)`, no floor above `available`) and remove `min-height` for the app surface. Drop `/_a/` until an asset route exists.

**Verdict.** Half survives. The token/pre-paint/host-mapping half is the best engineering in the set; the policy half is premature.

---

## 5. E — Minimal extraction

**Claim.** Keep vanilla TS, single-file, one controller; move surface differences into a `SurfacePreset`, data I/O into adapters, and `Gallery`'s DOM builders into prop-and-callback components; ~2–3 days; no build/serving changes.

**What it gets right.** E is the only proposal whose cost, risk and invariants match the repository as it exists: no new server route, no new bundle, no new trust boundary, no new dependency. It correctly identifies the real seam (`Source` + `UiConfig`), the four things that diverge (surface defaults, theme ownership, height, limits), and the test coupling. It is the only one that says plainly what "pluggable" will not mean. Its dependency table and the `ArtifactView` mapping for the share page are the right shape.

### Strongest objection

E is necessary but not sufficient, and it says otherwise. It claims to be "the common substrate for A and B", but A needs slot-typed contracts and a registry that E deliberately does not build; E's component functions are not A's `ComponentDef<K, M>` and cannot be dropped in without rework. More importantly, E leaves `flows/gallery.ts` as the orchestrator and keeps the wholesale re-render, so it does not fix the interaction failures either. If adopted alone to satisfy "better UI and interaction", the owner gets a two-to-three-day refactor with no user-visible improvement. E is a substrate, not an outcome; it must be paired with C Stage 0 (or an explicit decision to do UX later).

Two smaller refutations: E's "zero blast radius" is overstated — steps 1–4 touch every frontend file and the share page, so the blast radius is the whole frontend (minus server/build). And its `SurfacePreset.limits` claim is false for the chat list limit (§0.1.4), so the "parity constants can no longer drift" line is wrong in exactly the case that already drifts.

### Hidden migration and test costs

- Step 0 adds `data-role` without renaming; good, and the only proposal that sequences the contract first. But it does not say which tests switch to `data-role`; until they do, the contract is aspirational.
- Step 2 is a one-day big-bang extraction of `gallery.ts` into `flows/gallery.ts` plus `ui/*`. The DOM must be identical: `.item`/`.row`/`.sel`, `.head`, `.by`, `.handoff`, `.ack`, `.tags`, `.actions` and its button text, `.ver-btn`, `.versions`, `.status`, `.list .empty`, `.count`, `.who-edit`/`.who-form`/`.who-input`, `.chip.user`. The identity editor (`gallery.ts:128-161`) is not in E's extraction table and must stay somewhere; if it lands in `flows/gallery.ts`, the `web.e2e.mjs:72-75` rename flow still works, but it is untreated.
- Step 3 reuses `detail-head` on the share page; `web.e2e.mjs:211-212` asserts `.shared .md h2` and the exact `plans/auth.md v1` h1. The mapping from `publicDetail` (no `id`, `space`, `to`, `acks`) must be exact or the shared page silently loses metadata.
- Step 4 changes `applyChrome` to take a surface and adds `data-surface`; keeps `.mcp` as an alias. No test asserts `.mcp`, so the alias is only for CSS and screenshots; the mcp screenshot is rewritten by the e2e, so a height/attr change is visible in the diff, not in a failure.
- No new test runner is required: use the existing `tsx --test` (`frontend/test/*.test.ts`), which is already in `npm test` and CI. E's `node:test` suggestion uses the same API under the existing runner, so this is a naming fix, not a dependency.
- The two-day estimate excludes the selector audit and the docs diff; the actual step 2 + 3 review is closer to three to four days for one person, still the cheapest of the five.

### Where the claimed isolation breaks

- `flows/gallery.ts` still owns selection, tickets, detail orchestration and rendering decisions; components are leaves. That is honest ("extract only if reused twice or has its own state/policy"), but it means "pluggable" is a preset/value choice, not a component choice.
- Dependency rules are enforced by review + a grep. One accidental `import '../flows/gallery'` from `ui/` reintroduces the coupling; a grep catches imports, not callbacks or globals.
- `ArtifactView` is a fourth wire-shape alongside `types.ts`, `backend/src/store.ts` and `code/src/client.ts` (the isolation audit counts three already). Without the proposed `baton-protocol`, E adds to the drift it is trying to contain.
- `SurfacePreset` conflates presentation defaults with data limits; the chat list limit is server-side, so the preset's `listLimit` is dead there.

### Simpler alternative

E is the simpler alternative. The only further simplification worth considering is "E minus step 2": land adapters, presets, `data-role`, and `policy.ts` first, then extract components only as C's Stage 0 touches them. That keeps the refactor and the behavior change in the same PRs instead of doing a big-bang move and then editing the moved code.

**Verdict.** Survives best. Adopt with three amendments: add D's token/pre-paint pass, pair with C Stage 0, and drop or correct the list-limit claim.

---

## 6. What all proposals missed

Ordered by how much they change the decision.

### 6.1 The chat clipboard is a declared permission, not a missing capability

Every proposal designs around "no clipboard in the sandbox". The protocol supports `_meta.ui.permissions.clipboardWrite` (`spec.types.d.ts:525-548`); `registerAppResource` (`code/src/server.ts:379-387`) declares none. A one-line resource metadata addition may turn Copy from dead to working on hosts that honor it. Even if hosts differ, the capability must be `host && permission`, not `surface === 'chat'`. None of A–E mention `_meta.ui`. The same metadata has `domain` (a stable sandbox origin — the only route to meaningful `localStorage` in chat) and `prefersBorder` (chrome). This is the cheapest untried lever in the whole set.

### 6.2 Resource caching and versioning

`UI_URI` is fixed and the app version is a constant. D's injected deployment config, B's meta defaults, and any UI change delivered through the resource all assume the host re-reads the HTML. Hosts may cache by URI. No proposal versions the URI or tests a second read; D's test proves the hub response, not the frame. Add a build hash to the resource URI (or include a config version in the tool result and make the frame compare), and test that a restarted server with a new config changes what a fresh frame sees.

### 6.3 i18n, RTL and locale

The host context carries `locale` and `timeZone` (`McpUiHostContext`, per the host-constraints recon); none of the proposals read them. Copy is embedded in components (A), the VM (B), profiles (C), config (D) and function bodies (E). `timeAgo` (`render.ts:30-35`) calls `toLocaleDateString()` with the ambient locale, and all times are relative-only. Arrows (`←`, `→`), chips and the `back` control have no `dir` handling. A self-hosted project with a public share page will meet RTL and non-English users before it meets a second skin. The composition decision should at least make copy a prop/key, not a literal inside a slot.

### 6.4 Accessibility is a gate only in C

C is the only proposal that treats a11y as a requirement (tabs, `aria-current`, `aria-busy`, focus return, 44 px targets, visible selection). A leaves it as open question 7 ("manual review or automated checks"), B and E do not mention it, D covers motion/tap targets and accent contrast but not semantics. Today's UI is poor: `.sel` (`gallery.ts:231`) carries no `aria-current`, tabs are buttons with `.on` (`gallery.ts:73-78`), chips rely on hue + `title` (`gallery.ts:21-29`). Any refactor that keeps classes but changes structure can regress the little semantics that exist. At minimum: keep C's a11y items in Stage 0, and add one computed-style/contrast assertion or axe run to whichever proposal lands; D's token layer is the natural place for contrast checks, but its check must be pairwise (text-on-surface and accent-fg-on-accent), not a single luminance test.

### 6.5 Bundle size, measured

`frontend/dist/mcp-app.html` is 265 KB (mostly ext-apps) against 35 KB for the hub. A/B estimate variant cost in KB but never state the baseline or a budget; D's token pass is negligible next to the client library. If bundle size is a constraint, the lever is the host SDK and duplicate renderers, not component variants. Measure and record the two sizes in the decision so future work has a baseline.

### 6.6 One config schema and one precedence model

A adds `components`, B adds `pack`, D adds `v:2` with locks/allow-lists, C adds `filters`/routes (URL), E adds `SurfacePreset` defaults. All write the same `baton.ui` key (`config.ts:28`). The persistent blob becomes a union of whatever lands, and the scheme that wins is whichever proposal ships last. Decide now: one owner for `frontend/src/ui/config.ts`, one versioned schema, one precedence order (D's per-key table is the most defensible), and require every proposal to consume it rather than extend it privately. The invalid-URL rule is now pinned in `frontend/test/config.test.ts`; extend that test rather than re-litigating the rule.

### 6.7 Space authority

D's space policy and A/B's operator defaults all assume someone may set a deployment or space look. Deployment config has an operator (env/file), fine. Space policy does not: identity is self-declared and write tokens are equal (`backend/src/app.ts:120-129`). Until accounts or a creator flag exist, `space.ui` should not be shipped; if it is, it must be read-only from the server and unmodifiable by write tokens.

### 6.8 The test harness and CI reality

- CI runs `npm test` (now including frontend `tsx --test`) and the two browser scripts. It does not run `verify`, `screenshots.mjs` or `record-demo.mjs`. New unit tests belong in `test/*.test.ts`; new browser matrices need a CI step.
- `mcp-app.e2e.mjs` writes `docs/mcp-app.png`; `web.e2e.mjs` writes `data/tmp`. A layer refactor that changes any pixel dirties the repo during a green run. The test-matrix recon already recommends `mkdtemp` and per-case contexts; none of the five adopts it.
- The suites are copy-coupled more than class-coupled (§0.1, §1, §3). Any proposal that changes labels must update five files and the demo recorder, or keep the old labels behind a temporary alias. "Keep classes green" is not enough.
- Browser coverage is Chrome-only, Node 20-only, one page/space per suite, fixed counts (5 items, 3 items). Adding pack matrices or config cases on this harness without sharding will lengthen CI and increase flake.

### 6.9 The share page is the product's public face

All five keep the share page client-rendered, JS-required, and (except D's theme fix) chrome-less. It is the only page a stranger sees. No proposal adds a server-rendered fallback, print styles, or a no-JS/meta summary; C adds recipient framing but still after a fetch. This is out of scope for the UI-layer decision, but it should be recorded as an open product gap rather than lost in the composition debate.

### 6.10 Contributor onboarding

A adds ~15 modules, B ~20, C ~12, D 6 (two servers), E ~8. Only E touches `CONTRIBUTING.md`, with one paragraph. For an OSS project, the first question a contributor asks is "where do I change the row?". The current `CONTRIBUTING.md` says "`src/gallery.ts` and `src/render.ts` are shared" and nothing else. Any of A/B/C should ship with `docs/ui-architecture.md` (module map, data flow, where to add a component/layout/theme) and a one-screen "how to add a skin" recipe; otherwise the plugin system exists only in the heads of the proposals.

### 6.11 The interaction defects are the actual user value

H1/H2/H3/M3 from `reviews/2026-12-04-ui-ux-review.md` — focus destroyed on refresh, stale detail, dead Copy/Share, silent caps — were untouched by all five proposals; the concurrent `gallery.ts` edit at 16:52 has started on focus/selection and address labels, which is evidence that C Stage 0 is the right immediate work. The objection stands against the *proposals*: none of A/B/D/E owns those fixes, and C buries them under 22 items. Whatever architecture is chosen, schedule the Stage 0 fixes first or alongside step 0/1 of the chosen refactor; they are 1–2 days and they are what users feel.

### 6.12 Naming and vocabulary

Already covered in §0.1.1; repeated here because it is the cheapest cross-cutting miss: five proposals, four spellings of the three surfaces, and `data-surface` values will become CSS selectors and test attributes.

---

## 7. Ranked shortlist

Ranking is by "survives the challenge best as the UI-layer decision", not by how much work it contains.

**1. E — minimal extraction (survives, with amendments).**
It is the only proposal whose scope, risk and invariants match the repository, the only one honest about "pluggable" meaning presets, and the only one that can land in days without a server or trust-boundary change. It produces the contracts (props/callbacks, `ArtifactView`, `policy.ts`, `SurfacePreset`) that A, B and D need. Amend it with D's token/pre-paint pass and C's Stage 0; correct the `listLimit` claim; keep the `data-role` step.

**2. D — theming and config, M1–M2 only (survives partially).**
Tokens, density indirection, per-key precedence, pre-paint theming, host-variable mapping and the schema are the best engineering in the set and are compatible with E. The policy half (locks, allow-lists, flags, `components`, `surfaces`, space policy) is a promise to authorities and components that do not exist; defer it. Fix the height clamp, remove the app-surface `min-height`, and drop `/_a/` until an asset route exists. Do not duplicate `ui-config.ts`; put it in one shared module.

**3. C — interaction (survives as a backlog, not as the layer).**
Stage 0 is the highest user value in all five documents and is already partly landing (16:52); it should be owned explicitly and finished, not left as a side effect of a refactor. Stage 1 (routes) is a reasonable follow-up once the harness is stable. The profile/router architecture duplicates E's preset and E's `policy.ts`; if both are adopted, merge them. Stages 2–4 (filters, publish, full chat host integration) are product work with API and test costs that should be planned, not smuggled into a layer decision.

**4. A — registry (viable, over-built, not now).**
The slot vocabulary and `policy.ts` are worth keeping as a design note. The heterogeneous registry, `UiConfig.components` and the preset matrix have one consumer and no funded second skin; the "behavior-preserving" claim fails at step 3–4 because tests assert copy and share markup. Withdraw it and re-propose when a second shipped skin exists.

**5. B — packs (refuted as stated).**
The controller/VM rewrite is the most machinery for the least verified demand, and the only unique capability (operator-injected same-origin packs) is a security liability next to `baton.token`. Keep `Env` ports and a headless controller as an optional test seam; drop the pack registry and the VM-as-contract until an external pack is actually funded and a sandbox story exists.

### Recommended combination

1. **Adopt E** as the frontend substrate (steps 0–4), with D's `styles/tokens.css`, precedence, pre-paint and host mapping folded into its step 4.
2. **Land C Stage 0** in the same window (detail re-read, focus, feedback, copy/share honesty, inbox total, own address), because it is the only work that improves the product now.
3. **Write one config schema** (`baton.ui` v2) and one surface vocabulary before any of the above merges; pin invalid-URL precedence with a test.
4. **Revisit A** when a second skin is funded; **revisit B** only if an external pack with a sandbox story appears.
5. **Add the missed items** as explicit follow-ups: resource URI versioning, `_meta.ui.permissions.clipboardWrite`/`domain`/`prefersBorder`, a measured bundle baseline, a11y gates, i18n-ready copy props, `docs/ui-architecture.md`, keeping new unit tests inside the existing `frontend/test/*.test.ts` glob, and a decision on the share page's no-JS/print story.

The single sentence for the decision record: **E is the substrate, D's token pass is the theming contract, C Stage 0 is the reason users will notice, and A/B wait for a demand that does not exist yet.**

---

## Evidence index

Proposals: `reviews/2026-12-04-ui-layer-proposal-{a-registry,b-packs,c-interaction,d-theming-config,e-minimal-extraction}.md`.
Recon: `reviews/2026-12-04-{ui-ux-review,ui-test-matrix,mcp-app-host-constraints,component-isolation-audit,pluggable-ui-architecture}.md`.

Code citations used above (all read, none run; proposal-era snapshot — see §0.1.12 for the 16:52–16:59 changes): `frontend/src/gallery.ts` (425 lines; 6-18, 21-29, 39-56, 73-99, 118-161, 163-210, 212-240, 242-330, 332-424); `frontend/src/web.ts` (251; 13-22, 74-140, 142-214, 217-251); `frontend/src/mcp-app.ts` (117; 8-16, 18-72, 74-117); `frontend/src/ui/config.ts` (143; 22-28, 60-110, 113-131, 134-140); `frontend/src/ui/registry.ts` (62; 24-50); `frontend/src/ui/view-menu.ts` (161; 29-64, 134-155); `frontend/src/types.ts` (80; 13-30, 52-56, 68-80); `frontend/src/render.ts` (413; 1-5, 21-36, 298-360, 376-413); `frontend/src/styles.css` (811 proposal-era; 1-56, 75-91, 256-267, 372-417, 785-811); `frontend/test/config.test.ts` (new, 16:54); `frontend/e2e/web.e2e.mjs` (220; selectors at 66-214); `frontend/e2e/mcp-app.e2e.mjs` (175; 104-166); `frontend/e2e/host.ts` (sandbox/900×580/context); `frontend/e2e/screenshots.mjs` (41; `plans/auth-refactor.md`, manual); `frontend/e2e/record-demo.mjs` (302; 189-257); `frontend/package.json` scripts (test runner at 16:54); `package.json` scripts/verify; `.github/workflows/ci.yml`; `backend/src/app.ts` (CSP 57-67; identity 120-129; summary 154-168; list 333-350; inbox 352-378; ack 404-409; share 413-423; shared 426-430; ui 466-484); `backend/src/server.ts:36-60`; `code/src/server.ts` (13, 36-50, 340-387); `infra/bundle-ui.mjs`; `frontend/dist/{index,mcp-app}.html` sizes (16:39 build); `@modelcontextprotocol/ext-apps@2.0.4` `spec.types.d.ts:361-399,525-548` and `app-bridge.d.ts:505-533`.

— Reviewed at `reviews/2026-12-04-ui-layer-challenges.md`; feeds `key_decisions/2026-12-04-pluggable-ui-layer.md`.
