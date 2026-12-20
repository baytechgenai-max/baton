# 2026-12-20 round 6: a stranger's first handoff on one machine

Goal (lead): the auditor scored Baton 6/5/3/7/7/5, lowest on fit and real problem. Its sharpest job is "hand a Claude Code session to Codex (or back), on your machine or a teammate's". Make that job work end to end for someone who just cloned the public repository, on one machine, in as few steps as possible, with clear errors, and measure it.

## Before: the README's path, run as written on a clean copy

Clean copy: `git clone` of `main` (`3433eb7`) into a cache folder, an empty npm cache, Node 20.19.4, a throwaway `HOME` (own `~/.baton`, `~/.claude`, git identity), a scratch project with a bare origin, one pushed commit and two uncommitted files, and a Claude Code session transcript for it (the shape of `code/test/session-fixtures.ts`).

| Step | Command | Result |
| --- | --- | --- |
| 1 | `git clone ... && cd baton` | 1 s |
| 2 | `npm install` | 4 s |
| 3 | `npm run build` | 3 s |
| 4 | `npm run hub` (a second terminal) | up |
| 5 | `node code/dist/cli.js init 'my team'` | space saved |
| 6 | `cd <project>; node <checkout>/code/dist/cli.js handoff --from-session --to codex` | brief shown; published on yes. Published as `<you>/cli`, not as the Claude Code session |
| 7 | `node <checkout>/code/dist/cli.js resume handoff/main` in the same folder | **`baton: This checkout has uncommitted changes. Commit or stash them, or resume in a fresh clone.`** |
| 8–9 | `git clone <project> ../project-2 && cd ../project-2`, then resume | works |

Nine commands, `baton` not on the PATH (the README says `baton` everywhere), and a wall for the most common one-machine case: Codex continuing in the folder Claude Code worked in. Errors seen on the way: with no hub, "Cannot reach the Baton hub at http://127.0.0.1:8787 (fetch failed). Is it running?" (no way to start one); with no space, "Run `baton join <invite-url>` or set BATON_TOKEN" (no invite exists on one machine); both appear only after the sender has reviewed and accepted the brief.

## What changed (commit `669f19d` and the README/doc commit after it)

- **Resume in place.** `resumeHandoff` hashes the folder's working tree first (leaving out the files the sender's handoff left out as secret-looking). When it equals the handed-off tree, it returns `in_place: true`: nothing rebuilt, no branch, the handoff acknowledged, the brief printed ("Same folder as the previous agent ... nothing was rebuilt"). A folder that changed since is refused with its hash, the sender's, and the way out (`git worktree add ../<repo>-resume`). The CLI and `baton_resume` share the wording (`resumeSummary`, `resumeAckNote`).
- **`baton up --local`.** A hub on 127.0.0.1 only, a space made and saved on first run (reused after), and the next two commands printed as they paste: `baton` when run from the installed or linked bin, `node <absolute path>/cli.js` from a checkout. `--local` with `--host`, `--public-host`, `--for` or `--tls` is refused.
- **Clear errors, early.** `baton handoff` reaches the hub before it reads the session, so a missing hub or space is reported before the brief. A loopback hub that does not answer says "start `baton up --local` in another terminal"; no space names `baton up --local` and `baton join`.
- **The right sender.** A `--from-session` handoff from a CLI with no agent configured is published as the session's agent (`<you>/claude-code`), so the receiver and the pickup record say who really handed off. `--agent` or a configured agent still wins.
- **`npm run try`** (`infra/try-handoff.mjs`): the real CLI, sandboxed (own config, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, git identity; loopback only; removed afterwards): `baton up --local`, a scratch project with a session transcript, `baton handoff --from-session --yes -m ...`, `baton resume` in the same folder (in place) and in a fresh clone (rebuilt, byte for byte). It exits 1 if any step does not say what it should. It is in `npm run verify` and in CI's test job, and the README block that runs it is a quick-start block, so `infra/quickstart-check.mjs` runs it too.
- **README first screen**: the job in the first line, the three-command try, then the four commands with your own project; the shared-space description follows under its own heading.

## After: measured on a clean copy

Clone of `r6/baton` at `669f19d`, an empty npm cache, Node 20.19.4, load average about 100 (other sessions on the laptop):

| Step | Command | Time |
| --- | --- | --- |
| 1 | `git clone ... && cd baton` | 1.2 s |
| 2 | `npm install && npm run build` | 10.6 s |
| 3 | `npm run try` | 3.3 s (the script's own count: 2.8 s) |
| | **to a first handoff and pickup** | **3 commands, 15.1 s** |

With your own project (same clean copy, throwaway `HOME`, npm prefix in a temp folder so nothing global was touched):

| Step | Command | Result |
| --- | --- | --- |
| 4 | `npm link -w code` | `baton` and `baton-mcp` on the PATH, under 1 s |
| 5 | `baton up --local` (second terminal) | "Baton is up on this machine only ...", next steps printed as `baton ...` |
| 6 | `baton handoff --from-session`, answered `y` in a pseudo-terminal | published as `<you>/claude-code`, to `codex` |
| 7 | `baton resume handoff/main` in the same folder | "Picked up handoff/main v1 ... in place, on main. This checkout already has the sender's files, byte for byte; nothing was rebuilt." `git status` unchanged |

Steps 6 and 7 took 2.2 s together including 1.5 s of simulated typing. `node infra/quickstart-check.mjs` on the clean copy (with the new README): "8 README commands and 4 checks passed".

## Gates

- `npm run verify` (copy under the cache folder, load 82–107): exit 0, 33.8 s; backend 110/110, frontend 71/71, code **91/91** (+6: in-place resume unit test; one machine one folder by CLI and `baton_resume`; the session's agent as publisher; no hub before the brief; `up --local`; the no-space error), gallery DOM 7/7, web UI e2e ok, MCP App e2e ok, `check:pack` ok, typecheck ok (36 scripts), `npm run try` ok (8.4 s under load).
- After rebasing on `e1c34cc` (main with the macOS and Windows CI jobs): `npm run verify` exit 0, 32.3 s at load 127–133, same counts. `npm run demo:static` ok, `node infra/check-demo.mjs frontend/dist-demo/site` leak check ok (3 files), `npm run test:demo -w frontend` ok.
- `npm run test:two-machine`: a first run at load 112–181 failed 1 check (2 counting the parent) by design: Bob's join now lists the handoff as from `alice/claude-code@alice-laptop` (the session's agent) where the harness expected `alice/cli@alice-laptop`. Expectation updated; rerun **62/62** in 77 s at load 95–164.
- Windows (main now runs `npm test` on windows-latest): the new tests use `homeEnv` (HOME and USERPROFILE), `path.basename` for the worktree hint, and no POSIX modes. The printed next steps say `baton` also when Windows' `baton.cmd` shim runs `...\node_modules\baton-agent\dist\cli.js`. `npm run try` is not in the Windows job; nothing here has run on Windows.

## Not done, and why

- Not run inside a real Claude Code or Codex: the try uses a synthetic transcript, and the own-project run used one too. Running Codex itself needs its API (network).
- `npm link` writes to npm's global folder; where that is not allowed, `node <checkout>/code/dist/cli.js` works (the README says so). On Windows nothing of this has run.
- The receiver's identity on one machine is `<you>/cli` unless the person passes `--agent codex` or Codex calls `baton_resume`; Baton does not guess the calling agent from the environment.

## Second item: the Linux fsync numbers (from STATUS "Next loop")

Why this one: of the "Next loop" items, the physical two-device run and O4 are the owner's, the registry install and the Windows CI run need the network (and the lead has since added Windows CI), and the owner review is the owner's. The Linux fsync run is engineer-only, needs neither a second machine nor the network (colima was up with `node:24-bookworm-slim` cached), and it is the one measurement an owner decision is waiting on (007, question 2: durable by default in the Docker image), and the first Known gap in STATUS.

Run: `node infra/bench.mjs 2000 [--fsync]` ABBA ×2 and `node infra/bench-fsync.mjs 600` (twice) in a container, data on the VM's ext4 through a Docker volume, the build mounted read-only. Numbers and caveats are in decision 007, section "Linux: first numbers". In short: at store level durable mode cost ~2.2–2.4× on Linux (683 vs 1,646 and 191 vs 428 per second), against ~100× on macOS; a raw `append` + `datasync` took p50 1.0–2.5 ms. The HTTP ABBA was not usable: the host's load (100–147) swung the CPU-bound off arm 5×. Still needed before the owner decides: an HTTP run on a quiet Linux host or a small cloud VM.
