# 2026-12-20 round 6f: the README clip shows the handoff first

The README leads with "Hand a Claude Code session to Codex (or back)" and the browser demo opens on that handoff
(round 6d), but `docs/demo-clip.gif` still showed only the older gallery story. Re-recorded it from the built demo.

## What changed

- `frontend/e2e/record-clip.mjs` walks the replay in the README's order: 1. the brief `baton handoff --from-session`
  shows (jumping the terminal to the plan, the files changed and the failing command, then the open question and
  "Nothing published"); 2. `--yes`: `handoff/main` lands in the space for codex; 3. `baton resume` in the same folder
  (jumping to the AGENTS.md block, then its plan and working tree); then 5. maya's For me inbox and 8. the compare,
  scrolled to the changed lines. 800x640 viewport, recorded at that size (one pixel per CSS pixel, so the 13 px
  terminal text stays readable in an 800 px README image; Playwright's recording ignores device scale, so a 2x
  recording only padded the frame). Steps change and the page scroll are set in the same task as the click, holding
  the page height while the gallery re-renders, so no frame jumps to the top. Terminal and compare scrolls are jumps,
  not smooth: each in-between frame costs a whole GIF frame (smooth scrolling made the GIF 1.6 MB).
- `frontend/e2e/cut-clip.sh`: no speed-up unless longer than 30 s (it was 14.5 s: the text is meant to be read);
  GIF 800 px wide (was 960), 8 fps sampling, `mpdecimate` so a held screen is one long frame, 128-colour full-stats
  palette without dithering (dithering and per-frame encoder noise were most of the size), `-final_delay 250` for the
  last view; caption 14 px.
- README: the clip moved from "See it in motion" (the space section) to right under the quickstart's "Or watch it
  first" line, `width="800"`, alt text and caption describe the handoff steps and the space steps that follow.

## Numbers

- `docs/demo-clip.gif` 1,082,609 bytes, 800x640, 27.5 s, 12 frames; `docs/demo-clip.mp4` 419,136 bytes, 800x640,
  25 fps. (The old clip: 0.83 MB GIF, 960 px, 13 s, gallery story only.)
- Frames checked: no local paths or host names; the names in them are the demo's labels (alice, bob, maya;
  alice-mbp, bob-linux, browser). `replay.json` has no home-folder or temp paths and no `.local` host names.
- Two brief (0.25 s) frames remain at step changes where a short page settles at its bottom.
- `npm run verify` exit 0 (14.8 s): backend 110, frontend 72, code 94, DOM 7, web UI and MCP App e2e, pack, typecheck, try.
