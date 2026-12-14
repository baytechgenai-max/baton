# 2026-12-04 — Pluggable UI layer

Status: **superseded** (2026-12-11) by [ADR 001 — UI layer architecture](./2026-12-04-001-ui-layer-architecture.md), which the owner accepted that day. Previously **accepted**. Supersedes nothing; the earlier `ui/config.ts` slice was adopted as the starting point rather than replaced.

Related reviews:

- [UI layer review](../reviews/2026-12-04-ui-layer-review.md) — current state, ranked issues, invariants
- [UI/UX review](../reviews/2026-12-04-ui-ux-review.md) — visual/interaction findings
- [Pluggable UI architecture](../reviews/2026-12-04-pluggable-ui-architecture.md) — options survey
- [Proposals A–E](../reviews/2026-12-04-ui-layer-proposal-a-registry.md) and the [adversarial challenge](../reviews/2026-12-04-ui-layer-challenges.md)
- [MCP App host constraints](../reviews/2026-12-04-mcp-app-host-constraints.md)
- [Browser test matrix](../reviews/2026-12-04-ui-test-matrix.md)
- [Component isolation audit](../reviews/2026-12-04-component-isolation-audit.md)

## Context

The owner asked for three things: better UI and interaction, a UI layer that is switchable/pluggable/configurable, and the rest of the system isolated into components where that pays off. The gallery is shared by two single-file builds: the hub web UI and the in-chat MCP App.

The binding constraints:

- Both UIs are one self-contained HTML file per surface. The hub's CSP allows inline script but not `'self'`, so runtime-loaded chunks or third-party plugin code cannot work without weakening a deliberate security boundary.
- The MCP App runs in a sandboxed iframe (`allow-scripts`, opaque origin) with no network of its own; `localStorage` may throw, and host context is partial and optional.
- Artifact content is untrusted. The renderer is text-node-only; HTML and SVG are previewed only inside a `sandbox=""` frame.

Five independent proposals were reviewed and challenged. They converged on one point: the failures users feel are interaction and state failures (focus lost on every refresh, a stale open detail, illegible handoff state), not a missing plugin framework. The challenge ranked E (minimal extraction) as the substrate, D's token/pre-paint pass as the theming contract, and C's Stage 0 as the user-visible work. A (full component registry), B (packs), and the rest of C/D were deferred or rejected.

## Decision

1. **Adopt E's substrate as the architecture.** Keep vanilla TS, the single-file builds, one `Gallery` controller, and a static layout registry. Move surface differences into a `SurfacePreset` and data I/O into adapters; extract components only when they are reused or own policy. No runtime plugin system, no framework rewrite.
2. **Define "pluggable" for v1 as compile-time, runtime-switchable variants.** A new layout/theme/density is one registry entry plus CSS, selected by URL, storage or host context. Third-party skins, hub-supplied UI code and per-space branding are explicitly out of scope until there is a second shipped skin and an authority model for spaces.
3. **Ship the configuration seam now** (already landed): `UiConfig { layout, density, theme }`, precedence **valid URL > stored > default** (an invalid URL value falls through to storage, not to the default), a three-state theme where `system` hands control to the page or chat host, persistence with URL mirroring, and a `Display` popover separate from the All/For me views.
4. **Fix the interaction failures first** (C Stage 0): selection updates in place instead of rebuilding the list, keyboard focus survives list refreshes, the open detail re-reads when its acknowledgement or version changes, and addressees are humanized (`*` → everyone) instead of printed raw.
5. **Adopt host facts where they exist**: the MCP App takes height from `containerDimensions` when the host provides it, keeps its own theme pinned when the user chooses light/dark, and returns to the host theme on `system`. Host colour variables still need mapping onto Baton's tokens (follow-up).
6. **Keep one frontend package.** Add a dependency-free `baton-protocol` types package only as a follow-up; do not package the UI layers. Component boundaries are enforced by folder rules and an import-boundary check, not by a workspace split.
7. **Components are functions of props and callbacks.** They do not import a `Source`, read `location`/`localStorage`, or touch the host SDK. The existing `Source` interface remains the only data seam.

## Consequences

What gets easier:

- A new layout or theme is a registry entry plus CSS, covered by the same config resolver and browser suites. The `focus` layout shipped this way.
- Web and chat share the same config semantics; the chat surface degrades to memory-only preferences when storage is blocked, without an error.
- Focus-preserving selection and detail patching remove two of the most visible "is this live?" failures without changing the DOM contract.
- The decision leaves a clear extraction path: `artifactRow`, `detailHead`, `actionBar`, `versionBar`, `identity`, `policy.ts`, `SurfacePreset`, adapters. Each slice can land with the existing suites green.

What gets harder or stays open:

- The `Gallery` class is still the composition root. Component-level swapping is not possible yet; only arrangement, density and theme are.
- Selector and copy coupling: four scripts and two README images depend on class names and button labels. Any extraction must add `data-role` hooks before moving DOM.
- Host theming is half-wired: `applyHostStyleVariables` writes `--color-*`, while the stylesheet reads `--bg/--fg/...`. The token mapping is a follow-up, not a claim.
- The in-chat clipboard may be available only if the resource declares `_meta.ui.permissions.clipboardWrite`; today Copy can fail silently in the sandbox. Treat it as a host-and-permission capability.
- No routes/deep links yet; selection and compare are not URL-addressable (only display config is).
- The chat list limit (100) is server-side and does not belong in a surface preset; do not repeat proposal E's parity claim for it.

## Follow-ups, in order

1. **Freeze the DOM contract, then extract**: add `data-role` next to existing classes; move `artifactRow`, `detailHead`, `actionBar`, `versionBar`, `identity` out of `gallery.ts` with no behavior change; move action policy into a pure `policy.ts` with unit tests.
2. **One surface preset + adapters**: move REST/tool sources and SSE into `data/`; replace the `.mcp` document class and `renameUser`/`askAgent` branches with preset data; let the share page reuse the detail head.
3. **Tokens and host mapping**: introduce the token layer, map host `--color-*` onto Baton tokens, apply the web theme before the first network await to avoid a flash, and keep host typography when a user pins a theme.
4. **Interaction backlog**: keyboard navigation (arrows/Home/End/Esc, `/` to search), a "N new" indicator, bounded refresh coalescing, a two-slot version compare, and URL-addressable selections.
5. **Protocol package**: move wire types into `baton-protocol`, drop the agent's dependency on `baton-hub`, and add a wire-contract test. No UI packaging.
6. **MCP App gaps**: declare clipboard permission on the resource, version the resource URI (hosts may cache it), race `connect()` against a timeout with a text fallback, and advertise display modes only when the host lists them.

## What was not chosen

- **A — full component registry**: correct vocabulary, premature machinery. One consumer, no funded second skin. Revisit when a second shipped skin exists.
- **B — packs**: a file layout plus a VM, with the only unique capability being operator-injected same-origin code next to the invite token. Rejected on the security posture alone.
- **C as the layer**: its profile/router duplicates E's preset. Stage 0 was adopted; the rest is a product plan, not this decision.
- **D's policy half**: space branding, locks and per-component config presume an authority model and a component registry that do not exist. Tokens and precedence survive; the policy contract waits.
