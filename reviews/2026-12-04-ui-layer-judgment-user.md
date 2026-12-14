# UI layer judgment — self-hoster and artifact-hub user perspective

Date: 2026-12-04. Status: judgment, input to `key_decisions/2026-12-04-pluggable-ui-layer.md` (which is already accepted; this file tests that decision from the user side and proposes a reordering).

Inspected: proposals A–E and the adversarial challenge (`reviews/2026-12-04-ui-layer-{proposal-a-registry,proposal-b-packs,proposal-c-interaction,proposal-d-theming-config,proposal-e-minimal-extraction,challenges}.md`), the accepted decision, and the current tree (`frontend/src/gallery.ts` 460 lines, `ui/config.ts` 143, `styles.css` 812, `frontend/test/config.test.ts` present, `tsx --test` wired). Line numbers below come from the proposals' 16:26–16:44 snapshot; the tree moved at 16:52–16:59.

Perspective: I am judging as the person who self-hosts Baton and uses it daily to hand artifacts between people, agents and machines — not as the maintainer paying down architecture debt.

## 1. Verdict

The five documents answer three different questions and only A vs E is a real either/or. From the user side:

- **None of the architecture options improves what a user sees.** A, B and E are all invisible refactors; they change who can build the UI, not the UI. That is not a reason to skip them, but the owner should not expect "a better UI" from any of them.
- **The UI actually gets better only through C's Stage 0 and D's token/pre-paint/host-mapping slices**, plus three small protocol fixes nobody proposed (`_meta.ui.permissions.clipboardWrite`, a versioned resource URI, host-variable mapping). Those are days, not weeks.
- **The in-chat surface has the most headroom.** It starts from the lowest base: dead Copy, no Download, fixed 560 px, host palette written but never read (`mcp-app.ts:96` writes `--color-*`; zero `--color-` usages in `styles.css`), and no retry model.
- **"Configurable without editing code" is honored only by one small slice**: D's deployment-default injection (`BATON_UI_CONFIG_JSON` / a JSON block or meta tag in the served HTML). A's presets and B's packs still require a rebuild; B's operator-injected packs remove the rebuild by adding a same-origin code channel next to `baton.token` — a security liability disguised as configurability.

## 2. Ratings — architecture options

Scale: user-visible benefit 1 = nothing changes on screen, 5 = a daily user notices immediately. Configurability without editing code 1 = every change needs a source edit and build, 5 = entirely config-file driven for the things the option claims to make configurable.

| Option | User-visible benefit | Configurability w/o code | Judgment |
|---|---|---|---|
| **A — registry** | **2** | **3** | Defer. A says it plainly itself: "not a runtime plugin system… fork-and-build." Presets via `BATON_UI_PRESET` still need a rebuild; `UiConfig.components` is dead until variants exist, and no variant is designed in A. |
| **B — packs** | **2** | **4** | Reject as stated. The 4th configurability point is exactly the unsafe part: operator-injected packs run inline next to the invite token, and the chat frame cannot fetch packs at all. Meta-injected defaults + `?pack=` are the only sane pieces and D does the former better. |
| **E — minimal extraction** | **2** | **2** | Adopt as substrate, not as outcome. The challenge is right: alone it is "a two-to-three-day refactor with no user-visible improvement." Its value is that C Stage 0 and D work land inside small components instead of a monolith. |

Reading the table as a user: pick E because it is cheap and honest, not because it is a feature. A becomes worth revisiting only after a second skin is actually designed and funded; B should not be revisited without an iframe-plus-message-protocol sandbox story.

## 3. Ratings — interaction (C) and theming (D), impact vs effort

| Proposal | Impact | Effort | Ratio / verdict |
|---|---|---|---|
| **C — interaction, whole** | 5 | 5 (~2–3 weeks, 22 items, plus API additions: `Source.get`, `Snapshot.seq`, `inboxTotal`, `include=preview`) | Low per day. It is a product roadmap wearing an architecture label; most of it should be planned as product work, not as "the layer." |
| **C — Stage 0 only** | 5 | 1 (1–2 days, no new files) | **Highest value in the entire document set.** Stale open detail, focus destroyed on every refresh, Copy reporting success on empty text (`gallery.ts:309-313`), Share swallowing failure (`:319-325`), invisible 200/100 caps, own address never shown. A daily user feels all six. |
| **D — theming, M1+pre-paint** | 4 | 1–1.5 (tokens with legacy aliases; apply theme before the `/v1/space` await at `web.ts:190-202`; theme the share/landing pages; one deployment-default injection) | **Second-highest value per day.** Removes the white flash, fixes the theme-less share page, gives a self-hoster the one no-code knob they actually asked for. |
| **D — policy half** (locks, allow-sets, flags, `components`, `surfaces`, space policy, `/_a/` brand logo) | 1 | 3 | Defer. Space policy has no legitimate author (identity is self-declared headers); `components` presumes a registry that does not exist; `/_a/` validates a route the hub does not serve (challenge §0.1.5). |

C Stage 0 and D M1+pre-paint together are roughly three days and outperform A, B or E on anything a user can point at. That is the crux of this judgment.

## 4. In-chat experience — where the visible wins actually are

The proposals all treat the chat sandbox as a set of hard limits. Two of those limits are self-inflicted and cheap to lift:

1. **Clipboard is a declared permission, not a missing capability.** `_meta.ui.permissions.clipboardWrite` exists in the ext-apps spec; `code/src/server.ts`'s `registerAppResource` declares no `_meta.ui` at all. One metadata addition may turn Copy from dead to working on hosts that honor it. Treat copy as `host && permission`, not `surface === 'chat'` (challenge §6.1).
2. **The resource URI is fixed (`ui://baton/gallery.html`) while the app version is a constant.** Any UI or injected config delivered through the resource assumes the host re-reads it. Version the URI (or embed a config hash the frame compares) or the D injection can be silently stale in chat (challenge §6.2).

Add the two host-adoption items D already specifies — map `--color-*` onto Baton tokens and take height from `containerDimensions` (partly landed as `--baton-height`) — plus C's shell-preserving error/retry card, and the chat card goes from "looks broken" to "native." None of this needs a pack system, a registry or a router. All of it needs the e2e host (`frontend/e2e/host.ts`, fixed 900×580, no `containerDimensions`, no `ondownloadfile`) extended first, which every proposal under-estimated.

## 5. How much better does the UI actually get?

With the recommended set below, honestly: **noticeably better at the edges, unchanged in shape.**

- Fixed: focus retention, stale detail, copy/share honesty, silent caps, invisible theme flash, unthemed share page, dead chat buttons, fixed-height chat.
- Unchanged: the shell, the two-pane browse model, navigation (no deep links until C Stage 1), and the fact that a browser user still cannot publish.
- Not addressed by any proposal: the public share page remains client-rendered, JS-required, with no print or no-JS fallback — the one page a stranger sees (challenge §6.9). Worth recording as a product gap.
- Also unaddressed: i18n/RTL. Copy is a literal inside every proposal's components; `timeAgo` uses the ambient locale. A self-hosted project with a public share page meets non-English users before it meets a second skin (challenge §6.3).

That is a fair trade: the brief asked for better UI and a switchable layer, and three days of interaction/theming work followed by a cheap substrate refactor is the only path where both arrive without a rewrite.

## 6. How configurable without editing code?

Today: layout, density and theme per viewer, via URL and `baton.ui`; nothing for the operator.

After the recommended slice: the operator gets **deployment defaults** (theme/layout/density, `show_menu`) from one JSON env var, injected into both served HTML files, applied before first paint. A self-hoster's real asks are exactly that plus a brand accent and maybe a logo. Brand accent is cheap and schema-safe; the logo is blocked until an asset route exists.

Still code-and-build: new layouts, new themes, new component variants, any third-party skin. That is the honest meaning of "pluggable" under the single-file/CSP/no-network constraints, and the decision record should keep saying so in `docs/hosting.md`. What A or B would add beyond this — component swapping and pack selection — has no funded consumer; promising it now creates dead config (D's `components` map is the proof).

## 7. Does the design respect the owner's brief?

Mostly yes, with one reordering.

- "Better UI and interaction" — only C Stage 0 and D's visible slices serve it; the architecture proposals do not. The accepted decision says this, but its follow-up order puts "freeze the DOM contract, then extract" first. From the user side, that ordering delays the only visible work behind a multi-day refactor. Invert it: land C Stage 0 and D M1/pre-paint first, and let the extraction happen in the same files rather than before them.
- "UI layer switchable/pluggable/configurable" — E + D define this honestly as compile-time pluggable, runtime-switchable presets. A is the fullest answer but unbought; B is over-built with an unsafe edge.
- "Everything else isolated as components" — E's props/callbacks, `policy.ts`, adapters and `ArtifactView` are the right level for this repo. A's heterogeneous registry and B's VM are machinery without a second consumer; the challenge's verdicts hold.

## 8. Recommended smallest set (ordered, ~4–6 engineer-days)

1. **C Stage 0** (1–2 d): `Source.get` + re-read the open detail after refresh/ack/share; keyed rows so focus survives refresh; per-action pending/success/inline error; fix the Copy race and show share URLs as selectable text; surface inbox `total` and the viewer's own address; humanize `*` → everyone. Gate: both Chrome suites green with only label-literal edits, plus new assertions for focus-after-refresh, detail-after-pickup, and the chat retry card.
2. **D M1 + pre-paint + share/landing theming + one deployment-default injection** (1–1.5 d): `styles/tokens.css` with legacy aliases moved from `styles.css:1-55`; density via token indirection; apply resolved theme before the first network await; apply theme on `/s/:share` and the landing card; read defaults from one env-driven JSON block (escape `<`, cap size, parse failure = defaults). Defer locks, allow-sets, flags, `components`, `surfaces`, space policy, `/_a/`.
3. **In-chat protocol and host fixes** (1–2 d): declare `_meta.ui.permissions.clipboardWrite`; version the resource URI; map host variables onto Baton tokens with `CSS.supports` validation and stale-value cleanup; finish the `containerDimensions` height policy without a floor above the host grant; shell-preserving error card with Retry. Extend `frontend/e2e/host.ts` to advertise clipboard, display modes and container dimensions so these are testable.
4. **E step 0 + `policy.ts` only** (0.5–1 d): `data-role` hooks next to existing classes; move action gating into a pure `policy.ts` with tests in the existing `frontend/test/*.test.ts` glob. Skip the rest of E's step 2 until the code above has landed; extract each component as C/D work touches it.

Together: every P0 interaction defect fixed, no theme flash, themed public page, an operator default without a rebuild, and a chat card that stops looking broken — for under a week. The accepted decision's later follow-ups (routes, filters, version menu, publish dialog, full extraction) stay valid as the next tier; they should be scheduled as product work with their own test budgets, not as part of this layer decision.

## 9. What not to schedule now

- A's registry, `UiConfig.components`, preset matrix — no second skin exists; revisit when one is designed.
- B's pack registry, `GalleryVM` contract and operator-injected packs — the last is a second code-execution channel next to `baton.token`.
- C Stages 1–4 wholesale — routes are a reasonable next increment once the harness is stable; the publish dialog only if "contribute from the browser" is a launch requirement.
- D's policy half and space branding — no authority model; `space.ui` unauthenticated is worse than absent.
- Any token rename without aliases, and any change that renames button copy without updating the five copy-coupled scripts (challenge §6.8).

## 10. Risks that would erase the visible gain

1. **Selector/copy coupling.** Five scripts plus the demo recorder pin classes and button text (`'Mark picked up'`, `'For me'`, `'Compare with v2'`, `'v1 alone'`). The `data-role` step must land first; otherwise Stage 0's wins arrive as red CI and get reverted.
2. **A moving tree.** `gallery.ts` and `mcp-app.ts` already changed mid-review. Establish one owner for those two files before any of the recommended work starts, and re-run `npm run verify`.
3. **Docs images drift silently.** `mcp-app.e2e.mjs` rewrites `docs/mcp-app.png` as a side effect; `screenshots.mjs` and `record-demo.mjs` are not in CI. Any theming change needs a deliberate regeneration and one visual review, or the README will show the old UI.
4. **Host harness lag.** Every chat fix is untestable until `frontend/e2e/host.ts` grows permissions, dimensions and display modes. Budget it inside item 3, not after it.
5. **Config schema drift.** One owner for `frontend/src/ui/config.ts`, one versioned `baton.ui` blob, one precedence model (D's per-key table), and the invalid-URL rule pinned in `frontend/test/config.test.ts`. Every later proposal consumes it; none extends it privately.

## 11. Two questions only the owner can answer

1. **Is browser publish part of 0.1?** If yes, C's publish dialog is not optional and belongs in the next tier with its own suite (base64, 1.4× body limit, `unchanged:true`, 409/413/429). If no, say so in the README and make empty states say "ask the agent."
2. **Does "pluggable" ever mean a second shipped skin?** If a second skin (e.g., a table layout for CI/benchmark spaces, or a print/share-first layout) is a real near-term product goal, design it now so E's component boundaries are shaped by a real consumer and A can be reevaluated against it. If it is a someday feature, stop paying architecture tax for it.

Until those are answered, the recommended set is the correct default: it delivers the visible improvement, keeps every invariant, and leaves the door open to A without having built it.
