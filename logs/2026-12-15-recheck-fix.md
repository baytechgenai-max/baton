# 2026-12-15 — second claims check fixes

Source: the lead's second-pass claims check (`.lead/recheck-2026-12-15.md`, Baton section), against main 5ec7186. Branch `docs/recheck-fix`.

## What changed

1. **Web demo wording.** The replay bar (`frontend/src/demo.ts`) said "Read-only replay of a real Baton hub: two agents on two machines hand work to a person." and the meta description (`frontend/demo.html`) said "agents on two machines". The replay is recorded from one hub on one machine; the agent and machine names are labels. New bar text: "Read-only replay of a scripted story recorded from a real Baton hub (agent and machine names are labels)." The step 2 caption in `infra/export-demo.mjs` no longer says "another machine". Rebuilt with `npm run demo:static` from a `/tmp` copy of the worktree; `infra/check-demo.mjs` leak check ok. Not deployed (the lead deploys).
2. **README remote mode.** `baton-mcp after the npm release` pointed at a name another project owns on npm. Now: `node code/dist/mcp.js` from a checkout, command name pending decision 010.
3. **Launch post HN comment.** The `[OWNER: ...]` note sat inside the quoted comment text meant to be pasted. It is now a separate line above the quote.
4. **Review wording.** "An independent read-only review" is now "A separate review pass (an agent that had not written the code)" in `docs/launch-post.md` and `docs/launch-post.html`.
5. **One machine.** README Status, the launch post's limits list and the launch page's limits card now say: "All tests run on one machine; use across two real machines not tried yet." The launch page's screenshot caption says "different machine labels" instead of "two machines".
6. **md vs html drift.** The html clone command now uses `<repository-url>` like the md; the html soak sentence now carries the date (last run 2026-12-13).
7. **Decision 010.** Added npm `batonhq` 0.2.4 (2026-08-27, "Hand a unit of coding work from one AI agent to another …", installs a `baton` command, 85 downloads 2026-11-14 to 2026-12-13; registry lookup 2026-12-15 about 05:00 HKT). The `code/README.md`, STATUS, launch post owner note and decision index now list it too.
