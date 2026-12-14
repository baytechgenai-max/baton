# 2026-12-04 — UI layer design session

Design-only session. Product code, tests, config and assets were not modified here, and no suites were run in this pass; the earlier UI-layer v1 slice and its verification are recorded in [the day log](./2026-12-04.md). This file summarises what the documentation set now contains and what the owner must decide.

## What ran

The day log records a parallel review sweep: five independent reviews, five independent design proposals written in parallel, and an adversarial challenge. Two judgments followed, then decision synthesis.

| Phase | What ran | Output |
| --- | --- | --- |
| 0 — Input | UI layer v1 had already landed: `frontend/src/ui/config.ts`, `registry.ts`, `view-menu.ts`, edits in `gallery.ts` / `web.ts` / `mcp-app.ts`, `frontend/test/config.test.ts`, both Chrome suites updated | Recorded in [logs/2026-12-04.md](./2026-12-04.md) |
| 1 — Recon | Five independent reviews plus a separate current-state baseline review | `reviews/2026-12-04-ui-ux-review.md`, `…-pluggable-ui-architecture.md`, `…-component-isolation-audit.md`, `…-ui-test-matrix.md`, `…-mcp-app-host-constraints.md`; baseline in `…-ui-layer-review.md` |
| 2 — Design proposals | Five proposals written independently (A registry, B packs, C interaction, D theming/config, E minimal extraction) | `reviews/2026-12-04-ui-layer-proposal-{a,b,c,d,e}-*.md` |
| 3 — Adversarial challenge | One review refuting and correcting all five, with a ranked shortlist | `reviews/2026-12-04-ui-layer-challenges.md` |
| 4 — Judgments | Maintainer rubric (E 3.95 > A 3.15 > B 2.40) and a self-hoster/user impact-effort judgment | `reviews/2026-12-04-ui-layer-judgment-maintainer.md`, `…-judgment-user.md` |
| 5 — Synthesis | One accepted free-form working decision, then numbered ADRs 001–003 (all proposed), plus indexes and the day log | `key_decisions/2026-12-04-pluggable-ui-layer.md`, `…-001-…`, `…-002-…`, `…-003-…` |
| 6 — This log | Documentation-only summary of the set above | This file |

## Files created (or updated) today

### Reviews

| Path | Purpose |
| --- | --- |
| `reviews/2026-12-04-ui-layer-review.md` | Baseline: what works, ranked issues with `file:line` evidence, invariants, scope recommendation |
| `reviews/2026-12-04-ui-ux-review.md` | Visual/interaction critique; H1–H4 findings and first-release acceptance criteria |
| `reviews/2026-12-04-pluggable-ui-architecture.md` | First options survey (static registry, runtime plugins, extracted package) and a phased plan |
| `reviews/2026-12-04-component-isolation-audit.md` | Package/module boundaries; what to isolate as components, what to keep in one package |
| `reviews/2026-12-04-ui-test-matrix.md` | Coverage map for the two Chrome suites and gaps around the new UI layer |
| `reviews/2026-12-04-mcp-app-host-constraints.md` | What ext-apps 2.x hosts provide and limit (theme, sizing, sandbox, result contract) |
| `reviews/2026-12-04-ui-layer-proposal-a-registry.md` | Proposal A: grow the layout registry into a full component registry (slots, typed `ComponentDef`, `UiConfig.components`, presets) |
| `reviews/2026-12-04-ui-layer-proposal-b-packs.md` | Proposal B: headless controller + `GalleryVM`, surface packs, `Env` ports, `ChangedRegions` |
| `reviews/2026-12-04-ui-layer-proposal-c-interaction.md` | Proposal C: `SurfaceProfile`, serializable routes, 22 interaction items, publish dialog |
| `reviews/2026-12-04-ui-layer-proposal-d-theming-config.md` | Proposal D: semantic tokens, JSON presentation config, precedence, host theme/displayMode adoption |
| `reviews/2026-12-04-ui-layer-proposal-e-minimal-extraction.md` | Proposal E: one `SurfacePreset` + `UiConfig` seam, adapters, prop-and-callback components; no pack system |
| `reviews/2026-12-04-ui-layer-challenges.md` | Adversarial challenge: refutations, ground-truth corrections, cross-cutting misses (§6), ranked shortlist (§7) |
| `reviews/2026-12-04-ui-layer-judgment-maintainer.md` | Maintainer weighted rubric and hybrid recommendation |
| `reviews/2026-12-04-ui-layer-judgment-user.md` | Self-hoster/user view, impact-vs-effort table, reordering, two owner questions |
| `reviews/README.md` | Review index with status per document |

### Decisions

| Path | Purpose |
| --- | --- |
| `key_decisions/2026-12-04-pluggable-ui-layer.md` | Accepted free-form working decision: keep vanilla/single-file, keep the config seam, fix interaction first, defer registry/packs/policy. Superseded by 001 on acceptance |
| `key_decisions/2026-12-04-001-ui-layer-architecture.md` | ADR-001 (proposed): E as substrate; graft D tokens/pre-paint, C Stage 0, B `Env` ports, A vocabulary as documentation; milestones M0–M5; eight owner questions |
| `key_decisions/2026-12-04-002-interaction-model.md` | ADR-002 (proposed): principles D1–D5, route model, feedback grammar, P0–P2 roadmap (23 items), open questions |
| `key_decisions/2026-12-04-003-theming-and-config.md` | ADR-003 (proposed): `--baton-*` tokens, deployment config and precedence, host-theme mapping, height rule, delivery slices M1–M4 |
| `key_decisions/README.md` | ADR index and numbering convention |

### Logs

| Path | Purpose |
| --- | --- |
| `logs/2026-12-04.md` | Day log of the UI-layer v1 implementation and the accepted working decision |
| `logs/README.md` | Log convention (one file per working day, short and factual) |
| `logs/2026-12-04-ui-layer-design-session.md` | This session log |

## Decisions pending owner review

| Record | Status | What it decides | The question you must answer |
| --- | --- | --- | --- |
| [ADR-001 — UI layer architecture](../key_decisions/2026-12-04-001-ui-layer-architecture.md) | Proposed | Adopts E (minimal extraction) as the UI substrate, grafts D's token/pre-paint work, C Stage 0, B's `Env` ports and A's slot vocabulary as documentation; defers the component registry and pack system | **Do you approve E as the architecture with these grafts, and no registry/packs until a second shipped skin is funded?** (Recommended defaults are given for all eight questions.) |
| [ADR-002 — Interaction model](../key_decisions/2026-12-04-002-interaction-model.md) | Proposed | Principles (state as data, one feedback channel, re-read after writes, capabilities gate actions, focus is a feature), `SurfacePreset`, `Route`, feedback grammar, P0 roadmap P0-1…P0-8 | **Do you approve the interaction principles and the P0 roadmap as the behaviour contract for 0.1?** |
| [ADR-003 — Theming and configuration](../key_decisions/2026-12-04-003-theming-and-config.md) | Proposed | `--baton-*` token layer with legacy aliases, per-key precedence (URL > stored > deployment > host > built-in), injected deployment defaults (`BATON_UI_CONFIG_JSON` / `BATON_APP_UI_CONFIG_JSON`), host theme/height rules, slices M1–M4 | **Do you approve the token/config model and the four delivery slices?** |
| [Working decision — pluggable UI layer](../key_decisions/2026-12-04-pluggable-ui-layer.md) | Accepted (in force; superseded by 001 on acceptance) | The free-form decision the numbered ADRs formalise | None now; it stays in force until 001 is accepted |

Two answers change scope and are flagged by the user judgment (§11) as owner-only:

1. **Is browser publish part of 0.1?** Default in ADR-001 Q1: no; empty states say "ask the agent". If yes, the publish dialog (ADR-002 P1-17) becomes mandatory and needs its own suite.
2. **Does "pluggable" ever mean a second shipped skin?** Default in ADR-001 Q2: not now. If yes, design that skin before extraction so component boundaries are shaped by a real consumer.

## Suggested review order (~15 minutes)

1. **1 min** — [`key_decisions/README.md`](../key_decisions/README.md): status model and which records are proposed. (Note: its table does not yet list 002/003; see Housekeeping.)
2. **6 min** — [ADR-001](../key_decisions/2026-12-04-001-ui-layer-architecture.md): the option/verdict table in Context, Decision items 1–3, and "Open questions for the owner" (all eight carry defaults, so you can answer "defaults").
3. **3 min** — [ADR-002](../key_decisions/2026-12-04-002-interaction-model.md): Decision D1–D5 headings and the P0 rows of the Roadmap only.
4. **3 min** — [ADR-003](../key_decisions/2026-12-04-003-theming-and-config.md): D1–D2 (token layer, hard security rule) and D10 (delivery slices).
5. **2 min** — [User judgment](../reviews/2026-12-04-ui-layer-judgment-user.md) §8 "Recommended smallest set" and §11 "Two questions only the owner can answer".

Five-minute path: read user judgment §8, then ADR-001's Decision section. Everything else elaborates those two.

## Open questions collected across the docs

"Default" is what the docs currently recommend; "none stated" means the question is genuinely open.

| # | Question | Where asked | Default in the docs |
| --- | --- | --- | --- |
| 1 | Is browser publish part of 0.1? | ADR-001 Q1; ADR-002 Q1; C Q1; user §11 | No; "ask the agent" in empty states |
| 2 | Will "pluggable" ever mean a second shipped skin? | ADR-001 Q2; user §11; D Q1; A Q1 | Not now; revisit A when one is funded |
| 3 | Confirm the surface vocabulary `web \| chat \| share` | ADR-001 Q3; ADR-002 inconsistency 2; challenge §0.1.1, §6.12 | Adopt and freeze at M0 |
| 4 | Keep "For me" or rename to "Inbox"? | ADR-001 Q4; ADR-002 Q3; C Q4 | Keep the label through M1–M4 (copy is pinned by five scripts) |
| 5 | Enable Download in chat via `app.downloadFile`? | ADR-001 Q5; ADR-002 Q5; C Q7 | Yes in M3; one intentional test change |
| 6 | Share page: one "Open hub" link, fully self-contained, or a no-JS/print fallback? | ADR-001 Q8; ADR-002 Q10; C Q6; challenge §6.9; user §5 | Record the no-JS/print gap; link depth undecided |
| 7 | Deep links via hash routes or server paths? | ADR-001 Q7; ADR-002 Q2; C Q3 | Hash (`#/a/:id`); no backend route or CSP review |
| 8 | Compare default: latest or the immediately previous version? | ADR-002 Q4; C Q5 | None stated |
| 9 | Shared identity/address popover across web and chat? | ADR-002 Q8; C Q8 | None stated; chat identity is fixed by server env |
| 10 | Additive `match` / `include=preview` field for search explanations? | ADR-002 Q6; C Q9 | None stated |
| 11 | Unack / undo pickup at the API? | ADR-002 Q7; C Q10 | One-way until server semantics exist; no fake undo |
| 12 | Config helper: shared workspace or duplicated in `backend` and `code` with a fixture? | ADR-001 Q6 vs ADR-003 Consequences | **Conflict:** 001 defaults to a shared workspace; 003 accepts duplication plus `infra/ui-config.fixture.json` |
| 13 | Is `--baton-*` the permanent public token vocabulary? | ADR-003 Q1; D Q7 | Yes; legacy aliases die at M4 |
| 14 | Default density in chat: `compact` or `comfortable`? | ADR-003 Q2; D Q3 | Decide after the height fix, with a screenshot |
| 15 | Keep the Display menu in chat, or host-native only? | ADR-003 Q3; D Q5 | Keep, with `surfaces.chat.show_menu:false` as the escape hatch |
| 16 | Who may set a space's look: a creator/admin flag or deployment-only? | ADR-003 Q5; D Q2; challenge §6.7 | Deployment-only; `space.ui` deferred until the store has an authority model |
| 17 | When do locks / allow-lists ship? | ADR-003 Q6 | Default off; ship with the first kiosk/branded deployment |
| 18 | Drop unknown v1 keys when migrating `baton.ui`? | ADR-003 Q7 | Drop silently; the keys are ours |
| 19 | Build-time branded palettes, or accent-plus-tokens only? | ADR-003 Q4; D Q1 | Wait until someone asks; then a Vite define, not runtime config |
| 20 | What form does the accessibility gate take: axe run or computed-style/contrast assertions? | ADR-001 item 6; challenge §6.4; A Q7 | Gate confirmed; mechanism not chosen |
| 21 | Full i18n/RTL pass timing? | ADR-001 deferred backlog; challenge §6.3 | Copy becomes props during M4; full pass unscheduled |

Settled during the session (do not re-open):

- Runtime/third-party component switching is out; "pluggable" means compile-time pluggable, runtime-switchable presets (ADR-001; A Q1, E Q2).
- Proposal A's registry is deferred, B's pack system is rejected; A's slot vocabulary is kept as documentation only.
- Unit tests stay in the existing `frontend/test/*.test.ts` glob (`tsx --test`); no second runner (B Q3, D Q6, E Q7).
- `data-role` hooks land before any extraction (E Q3; P0-1).
- The Copy capability lives in policy/preset, not in `Source` (E Q4; ADR-001 graft 1).
- Landing/invite is a flow of `web`, not its own surface (B Q2; ADR-002 D2).
- Expand is explicit only, never auto-fullscreen (ADR-003 D8 answers ADR-002 Q9).
- `auto` layout resolves to `focus` below 720 px (ADR-003 D3 answers D Q4).
- Density stays global, not pack-defined (B Q6; packs rejected).

### Housekeeping (index and link drift)

- `key_decisions/README.md` still says "Next decision number: 002" and lists only 001 and the legacy record; numbered files 002 and 003 exist.
- ADR-002 and ADR-003 headers link "ADR-001 — Pluggable UI layer" to `2026-12-04-pluggable-ui-layer.md` (the legacy record) rather than `2026-12-04-001-ui-layer-architecture.md`.
- ADR-002 still lists Expand behaviour as open (Q9) while ADR-003 D8 decides it.
- `logs/2026-12-04.md` predates 002/003 and links only the legacy decision.
- `reviews/README.md` asks for test-matrix §1b assertions to be re-checked against the current resolver (`frontend/src/ui/config.ts:105-112`).

## Next implementation steps after approval

Size follows ADR-002's bands (S ≤ 1 day, M 2–4 days, L 5+ days); the ADRs' own day estimates are shown where they differ.

| # | Step | Size | What ships |
| --- | --- | --- | --- |
| 1 | Answer the two product questions, confirm `web \| chat \| share` | S | Owner decisions recorded in ADR-001; unblocks everything below |
| 2 | M0 / P0-1 — freeze the DOM contract | S (0.5–1 d) | Additive `data-role`, `data-surface`, `data-artifact-id`, `data-action`, `data-version`; e2e, screenshot and demo scripts switch to `data-role`; one owner for `gallery.ts` / `mcp-app.ts`; `npm run verify` baseline; bundle sizes recorded (hub 35 KB, app 265 KB) |
| 3 | M1 / P0-2…P0-5 — interaction correctness | M (1–2 d) | `Source.get` + re-read the open detail after writes; keyed rows, focus retention, `aria-current`/`aria-selected`; per-action pending/success/inline error; Copy disabled until loaded; share URL as selectable text; `seq`/`inboxTotal` plumbed; own address shown; `*` → everyone |
| 4 | ADR-003 M1–M2 — tokens, pre-paint, config | M (1.5–2 d) | `styles/tokens.css` with aliases (pixel-identical); density via token indirection; theme before the first network await; themed landing/share; deployment defaults via `BATON_UI_CONFIG_JSON` / `BATON_APP_UI_CONFIG_JSON`; `baton.ui` v2 + precedence tests |
| 5 | P0-6/P0-7 + ADR-003 M3 — host adoption | M (1–2 d) | Extend `frontend/e2e/host.ts` first (permissions, dimensions, display modes, openLink/download); map host `--color-*` to `--baton-*` with stale-value clearing; height from `containerDimensions`; declare `_meta.ui.permissions.clipboardWrite`; version the resource URI; wire `openLink`/`downloadFile`; shell-preserving Retry card |
| 6 | M4 — substrate extraction | M (3–4 d) | `policy.ts` + components (`identity`, `artifact-row`, `detail-head`, `detail-versions`, `action-bar`, `empty-state`, `shell`); `Env` ports and `data/` adapters; `ui/presets.ts` + `data-surface`; share page reuses the detail head |
| 7 | M5 — cleanup and docs | S (1 d) | Delete legacy token aliases and `.mcp`; one name per concept; write `docs/ui-architecture.md` (module map, dependency rules, slot table, how-to recipes); update `CONTRIBUTING.md` and `docs/hosting.md`; regenerate screenshots and demo once, deliberately |
| 8 | P1 tier — schedule as product work with its own budget | M / S | Routes and view model (M), filters/search (M), version menu and compare (M), share recipient framing (M), keyboard grammar (S), live status/coalescing (S), new-arrival pill (S), mobile pass (S) |
| 9 | Keep deferred | L | Publish dialog (only if Q1 is yes), side-by-side diff (L), quick open (M), gestures (M), unack (L, needs API semantics) |

Ordering note: ADR-002 explicitly amends ADR-001's follow-up order — P0 interaction fixes land first, and extraction happens inside the same files as they are touched, rather than before them.
