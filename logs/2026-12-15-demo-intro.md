# 2026-12-15 — demo intro (audit gap)

Branch `fix/audit-gaps`. Demo shell only; the hub page, the MCP App and the gallery are unchanged.

## Problem

An independent audit found that https://baton-hub-demo.pages.dev/ never said on screen what Baton is. The description was only in `<title>` and the meta tag. The replay bar said "Read-only replay of a scripted story recorded from a real Baton hub (agent and machine names are labels)." A first-time visitor could not tell the value in 20 seconds.

## Change

- `frontend/demo.html`: a static intro above the replay (`[data-role="demo-intro"]`), so it shows before the script runs:
  - "Baton is a self-hosted handoff space where people and coding agents publish work, hand it to someone, and see who picked it up."
  - What the replay is: a read-only replay of a scripted story recorded from a real Baton hub on one machine; the five steps in one sentence; agent and machine names are labels; nothing on the page writes or sends anything.
  - "How to get it: you run your own hub from source. The repository opens at launch." No install lines (nothing is on npm).
- `frontend/src/demo.ts`: the replay bar line now says how to move through the story ("The story in 5 steps: pick one, or use Back, Play and Next."), so the caveats are not said twice.
- `frontend/src/styles/demo.css`: intro styles from the token layer (works in light and dark); smaller heading under 480 px.
- `frontend/e2e/demo.e2e.mjs`: checks the intro at 1280 px, 390 px and 390 px dark: visible, the four sentences, no `npm install`/`npx` line, above the replay, inside the first screen, no sideways scroll. With `--shots` it also saves `demo-phone.png` and `demo-phone-dark.png`. The old page fails this check (it has no intro element).

## Checks

- `npm run verify`: exit 0, 10.4 s, load 19–35. backend 109/109, frontend 70/70, code 36/36, gallery DOM 7/7, web UI e2e ok, MCP App e2e ok, check:pack ok.
- `npm run demo:static`: 5 steps, replay.json 28,622 bytes, leak check ok.
- `npm run test:demo -w frontend`: ok on the local build. Screenshots looked at: desktop step 1, phone light, phone dark. The CSP `_headers` file is unchanged; the e2e still checks no write buttons and no request outside the page's origin.

## Not done

- Deploy: `deploy_pages.sh` failed. Wrangler's Cloudflare login returns an auth error (code 9109, "Max auth failures reached"); the lead says the owner must log in again. The built folder is kept for a later deploy: `frontend/dist-demo/site/` in this worktree (copy at `/tmp/gap-baton-site`). After deploying, run `node frontend/e2e/demo.e2e.mjs --url https://baton-hub-demo.pages.dev/`.
