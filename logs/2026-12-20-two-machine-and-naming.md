# 2026-12-20 — Two machines over a network boundary, naming research, the second person's first minute

Agent `r5-baton`, branch `r5/r5-baton`, night of 2026-12-19 → 20 (HKT). Brief: `.lead/ROUND5.md`. Built and tested from copies under `~/.cache/vibe-r5/r5-baton/` (never `/tmp`); committed in the worktree. Machine load (1-minute average) was 13–120 through the night; every number below says when it was taken.

## 1. Two machines in containers (`infra/two-machine/`)

### What was built

- `infra/two-machine/run.mjs`: packs the three packages (`infra/pack-lib.mjs`, now shared with `infra/check-pack.mjs`), vendors their third-party packages from `node_modules`, builds one image from `infra/two-machine/Dockerfile` (`node:24-bookworm-slim` + git, openssl, iproute2; the tarballs installed with `npm install --offline` into `/opt/baton`), then runs five containers:

  | Container | Hostname | Network | Runs |
  | --- | --- | --- | --- |
  | hub | `team-hub` | `<prefix>-lan` | `baton up team --tls --for alice,bob` (as a person types it; the script reads only its printed text) |
  | git | `git-host` | `<prefix>-lan` | `git daemon` with a bare `app.git` (the shared origin) |
  | alice | `alice-laptop` | `<prefix>-lan` | her clone, git identity, home and a Claude Code session file |
  | bob | `bob-desktop` | `<prefix>-lan` | his clone, git identity and home; `baton-mcp --agent codex` over stdio, driven by the script |
  | stranger | `stranger` | `<prefix>-elsewhere` | the same image on a second bridge network |

  59 checks (31 in the first runs; the zero-install step added 4, Carol behind NAT 9, the Codex brief back 3, the host phase 12); each step timed. `--keep` leaves everything for inspection; otherwise containers, both networks, the image and the build context are removed, also after a failure (checked with `docker ps -a`, `docker network ls`, `docker images` after runs: nothing left).
- `infra/two-machine/two-machine.test.mjs` (`npm run test:two-machine`): one subtest per check. Two skip-path tests run every time: `DOCKER_HOST` at a socket that does not exist, and a `PATH` without `docker`.
- CI: the `docker` job runs `npm run test:two-machine` after the compose smoke test (not run tonight: nothing outward-facing).
- `infra/check-scripts.mjs` now also parses `infra/two-machine/*.mjs` (35 scripts).

### Bug found in the harness itself

`docker info --format '{{.ServerVersion}}'` exits **0** with an empty answer when the daemon is unreachable, so the first version did not skip: it packed and then failed at `docker build`. The skip test caught it (exit 1 instead of 0). Now `docker version --format '{{.Server.Version}}'` (exits 1) and a non-empty version are both required.

### Evidence from one run (2026-12-19 22:26 HKT, load ~40)

| Machine | Hostname | Network namespace | Address | Kernel |
| --- | --- | --- | --- | --- |
| hub | team-hub | net:[4026532791] | 172.19.0.3/16 | 6.8.0-50-generic |
| alice | alice-laptop | net:[4026532856] | 172.19.0.4/16 | 6.8.0-50-generic |
| bob | bob-desktop | net:[4026532921] | 172.19.0.5/16 | 6.8.0-50-generic |
| git | git-host | net:[4026532661] | 172.19.0.2/16 | 6.8.0-50-generic |
| stranger | stranger | net:[4026532986] | 172.20.0.2/16 | 6.8.0-50-generic |

Five namespaces, two subnets (`172.19.0.0/16`, `172.20.0.0/16`), one kernel (the colima VM's). The printed link was `https://172.19.0.3:8787/#t=...` (the hub's bridge address, picked by `baton up` itself); `openssl s_client` from Bob's container read fingerprint `9A:0E:...:9A:3F`, the one printed. Alice's handoff: `handoff/feat/port`, to `bob/codex`, 1 commit, files `README.md` (staged), `server.js` (unstaged), `port.test.js`, `logo.png` (untracked, binary), skipped `.env`. Digests of every file (`git ls-files -co --exclude-standard | sha256sum` per file, then of the list): Alice without `.env` `108bf809…`, Bob `108bf809…`; HEAD trees `e33a5dc3…` on both. Pickup seen by Alice: `{ user: bob, agent: codex, machine: bob-desktop }`, note "resumed on branch baton/feat/port: 1 commit(s), 4 file(s); working tree matches the sender". The brief reached Bob's agent as an AGENTS.md block with the plan and the open question; `REASONING-STAYS-HOME`, `TOOL-OUTPUT-STAYS-HOME` and `abc123secretvalue` did not (the failed command arrived as `export API_TOKEN=*** && npm test`). Stranger: `getent hosts team-hub` nothing; `fetch` to the hub's address `TimeoutError` after 4 s; the join line `exit=124` under `timeout 8`; after `docker network connect` the same container joined (control).

### Timings (ms)

| Step | Run 1 (cold, load 65) | Run 2 (cached image, load ~40) | Run after the join change (load ~90) |
| --- | --- | --- | --- |
| pack + vendor | 21,888 | 3,884 | 8,504 |
| image build | 55,508 | 7,813 | 18,376 |
| start 5 containers + 2 networks | 3,233 | 1,465 | 1,355 |
| hub ready (printed text) | 60 | 20 | 22 |
| Alice: join | 385 | 190 | 254 |
| Alice: handoff with session brief | 607 | 233 | 365 |
| wrong pin + no pin + plain HTTP | 1,539 | 495 | 847 |
| Bob: join | 749 | 176 | 293 |
| Bob: clone | 193 | 155 | 172 |
| Bob's agent: MCP initialize | 466 | 191 | 320 |
| Bob's agent: `baton_inbox` | 50 | 21 | 25 |
| Bob's agent: `baton_resume` | 150 | 48 | 81 |
| Alice sees the pickup | 582 | 385 | 591 |
| back the other way (handoff + resume + checks) | 1,378 | 993 | 1,597 |
| stranger (timeouts by design) | 12,634 | 12,455 | 12,722 |
| **total** | **101,468** | **29,658** | **47,065** |

The machine part of Bob's first minute (join, clone, connect, inbox, resume) is about 0.5–1.6 s; the rest is reading.

### Mutant

`code/src/tls.ts`: the pin comparison replaced by `finish(null)` (accept any certificate). Built, run (31-check version): 28/31; failed "a line with a wrong fingerprint is refused" and "nothing was saved on Bob's machine by the refused joins". Restored.

### Zero install across the boundary (added at 23:12)

A second hub container (`home-hub`) runs `baton up home --for bob` without `--tls`. On Bob's machine a 9-line script that uses only `@modelcontextprotocol/client` (what Claude Code would do with the printed `claude mcp add --transport http ...` line: the URL and every `--header` on it) publishes `notes/from-bob.md` to `ops`; the hub's own CLI sees it from bob. The first run recorded the author as **`bob/remote@remote`**: the printed Claude Code line carried `Authorization` and `X-Baton-User` but no agent, so the gateway fell back to `remote` (the Codex and JSON snippets already set `X-Baton-Agent`). The line now adds `--header "X-Baton-Agent: claude-code"`; the rerun recorded `bob/claude-code@remote` (machine stays `remote`: the gateway cannot know it). Check "the zero-install line names the agent" fails on the old line (run at 23:11, evidence `author: { agent: 'remote' }`); `cli.test.ts` asserts the header.

### The host as a machine: macOS and Linux (added at 23:30)

`hostPhase` in `run.mjs`: the packed tarballs installed offline on the host (macOS), a bare origin served read-only by `git daemon --listen=<the Mac's LAN address>`, and `baton up crossos --tls --for alice,bob --port 0 --mcp-port 0` on the host; both bind the LAN address for the minute the phase takes (the macOS application firewall is off on this machine, so nothing prompted; the hub needs its token and pin, the daemon serves a throwaway repository read-only). Alice works on macOS in a temporary home: an unpushed commit, a staged change, `run.sh` mode 755, `windows.txt` with CRLF, `café.md`. Bob is a fresh Linux container (`linux-bob`): the printed `--user bob` line unchanged, then the `git clone git://<LAN address>:<port>/app.git` his join output names, then `baton resume`. Equality is checked by a 9-line Node digest run on both sides (each file's name, whether it is executable, its bytes). Then Bob adds an executable `check.sh` on Linux and hands it back; Alice resumes it on macOS in a fresh clone.

Run at 23:31 HKT (load ~80): all 12 host checks green (59 in all), 7.8 s for the phase; kernels `Darwin 25.6.0` (host) and `Linux 6.8.0-50-generic` (container); `stat -c %a run.sh` 755, `od -c` shows `\r \n`, `café.md` present; digests equal both ways. The first attempt failed "Alice clones the origin" with `Connection refused`: the script cloned before `git daemon` was listening; it now waits for the port. Traffic path: container → the colima VM's kernel → colima's port forwarding/NAT → the Mac's network stack at its LAN address.

### Codex back to Claude Code (added at 23:25)

Bob's handoff back now carries a brief from a Codex CLI rollout in his checkout (`~/.codex/sessions/2026/12/20/rollout-...jsonl`, synthetic, in the fixture's shapes): `baton handoff --from-session -y --to-user alice` addresses `alice/claude-code`. Alice's `baton inbox` (as `alice/cli`) did not list it: the same per-identity gap as `join`. `baton inbox` now lists the person's other agents' handoffs apart ("Also for your other agents (1; ...)", `also_for_your_agents` in JSON); `cli.test.ts` covers it and fails on the old code. Alice's `baton resume` printed a `# CLAUDE.md: handoff from a Codex session` block with the Codex plan as a TodoWrite list (`[x] Write the PORT fallback test`, `[ ] Run the suite on CI`), the failed command masked (`git push https://gh_***@example.com/app.git` (exit 128)) and the open question; no reasoning, tool output or token. 47 checks green at 23:26 HKT (load ~100).

Cosmetic, left as is: the returned handoff is named after Bob's branch `baton/feat/port`, so Alice's branch is `baton/baton/feat/port` (stripping the prefix could collide with a branch she already has).

### Behind NAT on a lossy link (added at 23:20)

Two more containers: `cafe-router` (on the hub's network and a third bridge network `<prefix>-cafe`, `NET_ADMIN`, `ip_forward=1`, `iptables -t nat -A POSTROUTING -o <lan if> -j MASQUERADE`, `tc qdisc ... netem delay 80ms 20ms loss 1%` towards the cafe) and `carol-cafe` (on the cafe network only, default route via the router, the same netem on her side; `git-host` resolved by `--add-host` as public DNS would). The hub runs `--for alice,bob,carol`. Run at 23:24 HKT (load ~60):

| What | Result |
| --- | --- |
| Carol's route to the hub | `172.19.0.3 via 172.21.0.2 dev eth0 src 172.21.0.3` (her subnet 172.21/16, the hub's 172.19/16) |
| Carol's pinned join with her printed line | ok, 2,576 ms (Bob's on the plain bridge: 408 ms) |
| `baton inbox --wait 25` opened by Carol, then Alice's `baton handoff --to carol` (322 ms) | the waiting inbox returned with `handoff/for-carol` 133 ms after the publish returned |
| `baton resume handoff/for-carol` | "matches the sender's byte for byte", 1,046 ms; independent digest equal to Alice's |
| Alice's view | ack by `carol` from `carol-cafe` |
| Router NAT counter | 5 connections masqueraded (the rule counts each connection's first packet) |
| Carol's netem | `delay 80ms 20ms loss 1%`, sent 13,316 bytes in 66 packets, 1 dropped |

44 checks in all; the first run of this version (23:20, cold image build 80 s) and the second (23:24) were both green.

### What it does not prove

One computer: the containers share the VM's kernel and the host phase adds macOS as a second kernel and OS on the same hardware; the NAT and the loss are emulated (iptables, netem), not real Wi-Fi or the internet; no clock skew; no Windows; Bob's agent is `baton-mcp --agent codex` driven over stdio, not a Codex process; Alice's session is a synthetic transcript in Claude Code's file shape.

## 2. The second person's first minute (fit to user)

Found by the run, not guessed: Alice's `baton handoff --from-session --to-user bob` addresses `bob/codex`. Bob joins by CLI (`bob/cli@bob-desktop`), and `baton join` printed:

```
Joined space "team" (hv12ngmbf3) on https://172.19.0.3:8787 as bob/cli@bob-desktop, access: write, certificate pinned
Saved to /root/.baton/config.json
```

and, after a first fix that used only the inbox, "Nothing is waiting for you yet" — wrong, because the inbox is per identity. Also, `baton up --for bob` printed one line, so the run had to edit `--user bob` to `--user alice` for Alice.

After (same run, 23:06 HKT):

```
Joined space "team" (dwr4fc6i78) on https://172.19.0.3:8787 as bob/cli@bob-desktop, access: write, certificate pinned
Saved to /root/.baton/config.json

Waiting for you: 1 handoff
  handoff/feat/port v1 from alice/cli@alice-laptop to bob/codex: "PORT comes from env now; the test is next. See the plan."
    carries code: branch feat/port, 1 unpushed commit, 4 changed files, from git://git-host/app.git
    in your clone of it (no uncommitted changes), run  baton resume handoff/feat/port
    no clone yet:  git clone git://git-host/app.git
    or ask your codex to resume handoff/feat/port (it calls baton_resume once it is connected, below)
Connect your agent to this space:  baton mcp-config --client claude-code   (or codex, cursor, vscode)
```

The run now clones with the `git clone` line it printed, run as printed from Bob's home. What Bob must know beyond the line he was sent, before → after: `baton inbox` (and that it would miss `bob/codex`), the repository URL, `baton resume <name>`, `baton mcp-config` → nothing; each is printed.

`baton up --for alice,bob` prints one line per person (plain: the zero-install Claude Code line and the `baton join` line for each; `--tls`: one pinned `baton join` line each); `--json` adds `joins`.

Tests (each fails on the code before it; run against `HEAD~` `cli.ts` in a copy: 3 failed): `cli.test.ts` "join says what is already waiting and the command that picks each up" (a note, a `handoff`-tagged artifact to `carol`, one to `carol/codex` that the plain inbox would miss, one to `carolyn/codex` that must not show; JSON form; the empty case), "baton up --for alice,bob prints one line per person" (duplicates dropped, each line joins as its person), the no-identity resume test gains a second-machine join that must name the branch, counts and `git clone <origin>`; `tls.test.ts` "baton up --tls --for hana,ivan prints one pinned line per person". Code tests 81 → 85.

Also: r5-atlas reported that Claude Code 2.1.346+ transcripts repeat each `tool_use` in an `api-request-blob` entry. Baton already reads only `user` and `assistant` entries; a guard test was added (`session.test.ts`), and a mutant that lets those entries through fails it.

## 3. Naming research for O4

`docs/naming-2026-12-20.md`. 39 names checked between 22:40 and 23:05 HKT: npm (`<name>`, `-hub`, `-agent`, `-protocol`, `-mcp`, `-cli`, bins, downloads), GitHub (`users/<name>`, `gh search repos <name>` and `"<name> agent"` as `baytechgenai-max`), Debian `apt-file` for `/bin/<name>`, `-mcp`, `-hub` (control: finds `git`, `/usr/sbin/courier`, `/usr/bin/tandem`), Homebrew, RDAP for `.com`/`.dev`. The web search tool returned "not available" and scripted Bing results were unrelated, so trademark checks are limited to these sources and what is known from memory; the doc says so.

Compact results (npm names taken among the six; GitHub account; top repository):

```
passdown   npm none | gh User(0 repos) | freddyb/passdown 13 (vunm-io/passdown 8: AI shift-handover)
relaypoint npm none | gh free          | Interstice-Systems/Relaypoint 1 (handoff tooling)
nextleg    npm none | gh Org(2 repos)  | hdev505/nextleg 5
staffel    npm none | gh User(0 repos) | diku-dk/staffeli 14
trailnote  npm none | gh Org(0 repos)  | raghad372/trailnotes-flutter 1
passel     npm none | gh User(1 repo)  | sanjanacheerla/passel_public 6 (mostafa-nematpour/passel 3: LAN drop)
shiftnote, workpass, pickline, carrypass, estafeta: npm none (rejected for meaning or existing brands)
waypost, handback, relevo, tasuki, carryforward, legwork, relayhq, relayline, nextshift: same space (npm or GitHub)
cairn, courier, tether, shuttle, tandem, handover, hitch, lanyard, handrail, skiff, takeover, turnover, stint, satchel, carryon, passon, ekiden, passline: bare npm name taken, several with a command of that name
```

Ranked: relaypoint, nextleg, passdown, staffel, trailnote, passel.

`scripts/rename.mjs` now treats `docs/naming-<date>.md` as a dated record (left as written, links into it protected); `rename.test.ts` extended, fails on the old script.

## Hexagon (0–10; before = the 2026-12-17 review, which round 4 did not rescore)

| Axis | Before | After | Evidence |
| --- | --- | --- | --- |
| 1. Best product | 7 | 7 | Stronger underneath (the cross-boundary journey is a test; three first-minute defects fixed), but the things that hold it back are unchanged: no name (O4 open, research done), not on npm, not run inside a real chat host. |
| 2. Fit to user | 6 | 7 | The second person's first minute, observed in the run rather than imagined: before, `baton join` said nothing about the handoff waiting for `bob/codex`, the team operator had to edit `--user` per person, and a zero-install Claude Code was recorded as `bob/remote@remote`. After: join lists it with branch, counts, `git clone <origin>` and `baton resume`, and Bob's clone in the run uses the printed command; one line per person; provenance `bob/claude-code`. Still: the receiver installs `baton` for `--tls`, and no person has tried it. |
| 3. Product-market fit | 2 | 2 | No new user evidence. |
| 4. Technical innovation | 6 | 6 | Unchanged features; the new part is the proof harness (packed install, per-file digests on both sides, fingerprint read off the wire, a network-boundary negative with a control). |
| 5. Performance | 8 | 8 | New numbers across namespaces: Bob's join 0.18–1.07 s, `baton_resume` 0.05–0.23 s, Alice's handoff with a session brief 0.23–1.4 s, the whole journey 30–100 s of which the image build and the stranger's deliberate timeouts are most. |
| 6. Solving real problems | 6 | 7 | The core claim ("across machines") now holds across a real network boundary with the packaged install: code state (commit, staged, unstaged, untracked, binary) identical by an independent checksum, secrets and session internals stay home, TLS pinned, pickup back to the sender, both directions, through an emulated NAT on a delayed, lossy link with a long-poll woken from behind it, and between macOS and Linux (two kernels) with exec bits, CRLF and non-ASCII names intact. Not yet: two physical devices, real Wi-Fi or the internet, Windows. |

## Gates

(See STATUS "Latest loop" for the numbers on the last commit.)
