# 2026-12-20 round 8: the demo and the README clip open on the no-hub handoff; four brief fixes

## Demo and clip

The README's first screen leads with `baton handoff --from-session` and `baton resume` on one machine, with no hub (round 7c),
but the live demo and the README clip still opened on the hub-based handoff.

- `infra/export-demo.mjs` records two stories. Story 1 runs the real CLI with no hub set up and none running (the hub is
  started only afterwards): `baton handoff --from-session -m ...` (brief, exit 1, "Nothing handed off"), the same with
  `--yes` ("Handed off, in this repository (no hub)", kept in `.git/baton/`), and a bare `baton resume` in the same folder
  (in place, byte for byte, AGENTS.md brief, "Pickup recorded as alice/codex@alice-mbp in this repository"). After each it
  runs `baton resume --list` and keeps that output as the step's `store`: with no hub there is no web UI to show. Story 2:
  a throwaway hub, the same `baton handoff --from-session --yes --to-user bob` (to `bob/codex` in the space), and bob's
  `baton resume handoff/main` in his own clone with `BATON_USER=bob BATON_MACHINE=bob-linux` (rebuilt on a branch,
  acknowledged as `bob/codex@bob-linux`). Then the space: a plan and a diff to maya, her pickup, plan v2, compare. 9 steps.
- Replay format: a step carries either the gallery's data (`snapshot`, `history`, `records`, `route`) or `store`;
  `parseReplay` rejects a mix and a replay with no hub step. `ReplayTerminal.machine` labels the terminal
  ("Terminal on bob-linux, in greeter/"). The page renders a no-hub step's `store` where the gallery goes
  (`data-role="replay-store"`, `body[data-no-hub]`); a late gallery refresh reads the nearest hub step.
- `infra/check-demo.mjs` story check: steps 1–3 no hub (list present, no space), the brief parts, "Nothing handed off",
  kept for codex and listed waiting, bare `baton resume` in place with AGENTS.md and the pickup listed; step 4 a hub
  handoff from `<user>/claude-code` to another user's codex, tagged, with a brief; step 5 the teammate's resume on another
  machine label, byte for byte, acknowledged and picked up in the space.
- `frontend/e2e/demo.e2e.mjs`: all 9 steps, the intro (still the README's first screen, checked at 1280 and 390 px,
  light and dark), back from a hub step to a no-hub step, autoplay to step 2, no foreign requests.
- Clip: `record-clip.mjs` walks 1 (scrolled to the plan, then the open question), 2, 3 (scrolled to the AGENTS.md block),
  4, 5 (then scrolled to show the gallery's pickup), 9. Each step now finishes its re-render in microtasks before the
  browser paints, so a step costs one GIF frame, not two (1.42 MB before that change, 1.09 MB after). 29.5 s, 11 frames.

## Brief fixes from a stranger's QA

(a) Files changed by shell commands: `commandFiles()` in `code/src/session.ts` reads a successful command line for
`sed -i`, `perl -i`, `>` / `>>` / `&>`, `tee`, `touch`, `cp` / `mv` targets, `rm` (deleted), following a leading `cd`;
globs, variables, `/dev/*` and unbalanced quotes name nothing. They show as "(changed by a command)". Uncommitted files the
record does not explain are listed apart ("Also uncommitted, not traced to the session ..."; `files_untraced`).
(b) The preview heading now states the session's own span from its record (the brief's), not the file's mtime.
(c) `baton resume` run by a person (no `CLAUDECODE` / `CODEX_*` marker) adds "Next: start Codex in this folder and give it
the AGENTS.md block below ..." (CLAUDE.md for Claude Code), both with and without a hub.
(d) No `--yes` and no terminal: the brief is also written to `.git/baton/review.md` and the message names it.

## Gates (copy under the cache folder, load ~35–40)

| Check | Result |
| --- | --- |
| `npm run verify` | exit 0, 23.8 s: backend 110, frontend 73, code 107, DOM 7, UI e2e, App e2e, check:pack, typecheck, try |
| `npm run demo:static` | 9 steps, 4 bodies, replay.json 52,117 B; leak ok; story ok |
| `node infra/check-demo.mjs frontend/dist-demo/site` | leak ok (3 files); story ok |
| `npm run test:demo -w frontend` | ok |

Not deployed: the live page changes when the lead redeploys `frontend/dist-demo/site/`. `docs/launch-post.md` still says
"45-second replay"; the replay now autoplays in about a minute (5 terminal steps at 8 s, 4 at 4 s).
