# 2026-12-20 round 6d: the live demo shows the handoff the README sells

Independent QA, acting as a stranger: the README leads with "Hand a Claude Code session to Codex (or back)", but the browser demo (baton-hub-demo.pages.dev, built by `npm run demo:static`) told the older story, an artifact gallery (a plan published, a diff handed to a person, two versions compared). It never showed a session handoff or the brief the receiving agent gets.

## What the demo now shows

The replay has two parts, eight steps, about 45 seconds of autoplay (8 s on a terminal step, 4 s otherwise).

1. **Brief.** Claude Code stopped halfway in alice's `greeter/` folder (uncommitted edits to `greet.js`, a new `NOTES.md`). A terminal panel shows `baton handoff --from-session -m "..."` and what it printed: the brief as the sender reviews it (plan from TodoWrite with the step in progress, files changed, `node test.js` (exit 1), the open question) and "Nothing published" (no `--yes`, no terminal to answer in). The space below is still empty.
2. **Handoff.** The same command with `--yes`: "Handed off: handoff/main v1 ... by alice/claude-code@alice-mbp ... | to: codex". The gallery opens `handoff/main` from alice/claude-code, addressed to codex, tagged handoff and session, its body the brief plus the code state and patch.
3. **Resume.** `baton resume handoff/main` in the same folder: picked up in place (files checked byte for byte, nothing rebuilt), "Acknowledged as alice/codex@alice-mbp", then the `# AGENTS.md: handoff from a Claude Code session` block Codex reads. The gallery shows the pickup by alice/codex.
4.–8. **The space under it** (kept, as the README's second section): a plan published, a diff handed to maya, her pickup, version 2, the compare.

The intro above the replay is the README's first screen: the bold line ("Hand a Claude Code session to Codex (or back), on your machine or a teammate's.") and the paragraph after it, word for word; then what the replay is and how to get it (`npm run try`). The page title and description say the same. At 390 px the steps are one row that scrolls sideways, so the handoff's terminal starts at 561 px of 844 (light and dark), under the intro.

Why keep the gallery as part 2: the README's second section is the shared space and its clip is recorded from that part; dropping it would leave the README's "See it in motion" clip and the space description without a demo. The handoff comes first and has its own steps, so a visitor from the README sees the job first.

## How it is recorded (nothing hand-written)

`infra/export-demo.mjs` starts a throwaway hub (as before) and, for part 1, runs the real CLI (`code/dist/cli.js`) against it in a sandbox: a scratch git project pushed once to a bare origin, then edited; a synthetic Claude Code transcript written where Claude Code keeps them (sandbox `CLAUDE_CONFIG_DIR`); `BATON_USER=alice`, `BATON_MACHINE=alice-mbp`; no agent variables from the shell. Each step keeps the command line and its output word for word (step 1: stderr, as the terminal shows it; steps 2 and 3: standard output, marked so on the page, since stderr repeats the brief of step 1). The project's remote is set to `https://git.example.com/alice/greeter.git` after the push, so the handoff names a public-looking repository rather than the sandbox folder. The synthetic sessions are shared with `npm run try`: `writeClaudeSession` / `writeCodexRollout` moved from `infra/try-handoff.mjs` to `infra/synthetic-sessions.mjs` unchanged. No real agent ran and no account was used.

## Checks

- `infra/check-demo.mjs`: the leak check now also looks for this machine's host name (when it is 4+ characters; this laptop's is shorter, and the machine label is set explicitly). New story check (`findStoryProblems`, also run by `export-demo.mjs`): `replay.json` must open on step 1 = `baton handoff --from-session` without `--yes`, whose output has the brief, a plan, files changed, a failing command, an open question and "Nothing published", with an empty space; step 2 = the `--yes` run opening `handoff/main` from `<user>/claude-code` to `codex`, tagged handoff and session, its body carrying the brief; step 3 = `baton resume handoff/main` with the AGENTS.md block, "Acknowledged as <user>/codex@", and a pickup by codex in the space. The old gallery-only replay fails it (unit test).
- `frontend/e2e/demo.e2e.mjs`: reads README.md and requires the intro's headline and next paragraph to be the README's; checks steps 1–3 through the terminal panel and the gallery (above), steps 4–8 as before, renumbered; at 1280 px and 390 px light and dark: intro visible and above the replay, no sideways scroll, the handoff's terminal starts in the first screen. Still: no write buttons, no foreign request, autoplay reaches step 2.
- `frontend/test/static-source.test.ts`: `parseReplay` rejects a malformed terminal step; the story check passes a handoff replay and names what is missing (not addressed to codex, no pickup by codex); the host-name leak.

## Gates (copy under the cache folder, Node 24.22.0)

| Check | Result |
| --- | --- |
| `npm run verify` | exit 0, 22.3 s at load ~87: backend 110/110, frontend **72/72** (+1 story check; parse and host-name cases added to existing tests), code 94/94, gallery DOM 7/7, web UI e2e ok, MCP App e2e ok, `check:pack` ok, typecheck ok (37 scripts parse), `npm run try` ok |
| `npm run demo:static` | 8 steps, 4 bodies, replay.json 53,848 bytes; leak check ok; story check ok |
| `node infra/check-demo.mjs frontend/dist-demo/site` | leak check ok (3 files); story check ok |
| `npm run test:demo -w frontend` | ok (local build), 10.5 s |
| Headless 390 px look (playwright-core, Chrome, own temp profile) | light and dark, steps 1–4: no sideways scroll, no console errors, terminal top at 521–561 px of 844 |

## Not done here

- Not deployed: the live site still has the old story until the lead redeploys `frontend/dist-demo/site/` (`npm run demo:static`). `demo.e2e.mjs --url https://baton-hub-demo.pages.dev/` will fail against the old deployment by design (it checks for the handoff).
- The README clip (`docs/demo-clip.gif`) still shows the space part (it sits in the README's space section); a handoff clip is not recorded yet.
