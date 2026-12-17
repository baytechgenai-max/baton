# Reviews

Point-in-time reviews. Each file is named `YYYY-MM-DD-<slug>.md` and preserves what was found at that moment; later reviews link back instead of rewriting history.

A review should say what was inspected, list findings with evidence (file:line or screenshot), rate severity, and end with a recommendation. Reviews are input to decisions, not decisions themselves. Decisions live in `../key_decisions/`.

Status values used below: **Baseline** (current-state reference), **Open** (findings/recommendations not yet acted on), **Partially landed** (some recommendations shipped), **Proposal** (design option awaiting an owner decision), **Reference** (kept for context; superseded in part).

| Document | Date | Purpose | Status |
|---|---|---|---|
| [UI layer review — current state](./2026-12-04-ui-layer-review.md) | 2026-12-04 | Current UI architecture: what holds, ranked issues with evidence, invariants, do-nothing vs redesign risk, scope recommendation | Baseline — feeds `key_decisions/2026-12-04-pluggable-ui-layer.md` |
| [Pluggable UI architecture](./2026-12-04-pluggable-ui-architecture.md) | 2026-12-04 | First survey of architecture options and a six-slice incremental plan | Reference — options expanded by proposals A–E |
| [A — Registry proposal](./2026-12-04-ui-layer-proposal-a-registry.md) | 2026-12-04 | Grow the layout registry into the full composition model: typed components, slots, capability context | Proposal — awaiting owner |
| [B — Packs proposal](./2026-12-04-ui-layer-proposal-b-packs.md) | 2026-12-04 | Split the entries and `Gallery` into surface packs with a pack contract | Proposal — awaiting owner (recommended defer) |
| [C — Interaction proposal](./2026-12-04-ui-layer-proposal-c-interaction.md) | 2026-12-04 | Surface profiles plus a serializable route; keyboard, focus, deep links, trust bugs | Proposal — awaiting owner |
| [D — Theming/config proposal](./2026-12-04-ui-layer-proposal-d-theming-config.md) | 2026-12-04 | Design tokens, JSON presentation config, precedence, host-theme and display-mode adoption | Proposal — awaiting owner |
| [E — Minimal extraction proposal](./2026-12-04-ui-layer-proposal-e-minimal-extraction.md) | 2026-12-04 | Extract the two entries and `Gallery` behind one `SurfacePreset` + `UiConfig` seam; no pack system | Proposal — awaiting owner |
| [UI/UX review](./2026-12-04-ui-ux-review.md) | 2026-12-04 | Visual and interaction critique with prioritized fixes (identity, type ladder, contrast, density) | Partially landed — View menu, focus layout and density shipped; H1–H4 open |
| [Component isolation audit](./2026-12-04-component-isolation-audit.md) | 2026-12-04 | Package/module boundaries; what to isolate, what not to package | Open — recommendations pending |
| [MCP App host constraints](./2026-12-04-mcp-app-host-constraints.md) | 2026-12-04 | What ext-apps 2.x hosts provide and limit: theme, sizing, sandbox, result contract | Partially landed — theme precedence and storage-safe config shipped; sizing, host actions open |
| [Browser tests](./2026-12-04-ui-test-matrix.md) | 2026-12-04 | Coverage map for both Chrome suites and gaps around the new UI layer | Open — re-check its §1b assertions against the current resolver (`frontend/src/ui/config.ts:105-112`) |
| [Release readiness, 0.1.0 npm packages](./2026-12-11-release-readiness.md) | 2026-12-11 | Local release rehearsal of `baton-protocol`, `baton-hub` and `baton-agent`: pack contents, dependencies, offline install, installed smoke, README commands; ready / blocked / needs-owner checklist | Open — packages ready; publishing waits on owner items (repository URL, names, protocol at 0.1) |
| [Hexagon push](./2026-12-17-hexagon.md) | 2026-12-17 | Six-axis scorecard before/after with evidence, competitor table (npm and GitHub), user profiles, the wedge (`baton up`, resumable handoffs), the two-home LAN test and what it does not prove | Open — owner items: name (010), interviews (V3), two physical machines |
