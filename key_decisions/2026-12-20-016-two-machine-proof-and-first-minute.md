# 016 — Two "machines" in containers, and what a second person sees when they join

- **Status:** Accepted on branch `r5/r5-baton` (2026-12-20, Claude, agent `r5-baton`; pending owner review). The lead merges.
- **Record:** ADR 016
- **Builds on:** [011](./2026-12-17-011-baton-up-and-resumable-handoffs.md) (`baton up`, resumable handoffs), [013](./2026-12-19-013-lan-tls-pinning.md) (`--tls`), [015](./2026-12-19-015-session-brief-privacy.md) (session briefs)
- **Log:** [`../logs/2026-12-20-two-machine-and-naming.md`](../logs/2026-12-20-two-machine-and-naming.md)

## Context

Baton's claim is "across machines", and until tonight every test ran on one network stack (`code/test/lan.test.ts` uses the machine's own LAN address: the kernel routes it internally). Running the journey in separate containers then found that the second person's first minute had a hole: Alice's `baton handoff --from-session --to-user bob` addresses `bob/codex`, Bob joins by CLI as `bob/cli`, and `baton join` said only "Joined space ... Saved to ...". Nothing told Bob that work was waiting, which repository to clone, or the command to pick it up. Separately, `baton up --for bob` printed one line per run, so on a hub that serves a team the operator had to edit `--user` by hand for everyone else (the run itself had to), and a line forwarded unedited makes the next person "bob".

## Decision

1. **`infra/two-machine/run.mjs` is the cross-boundary proof**, and `npm run test:two-machine` runs it as a test (one subtest per check). It packs the three packages, installs them offline into an image, and runs a hub, Alice, Bob and a git host as containers on one user-defined bridge network, and a stranger on a second one; each has its own filesystem, home, hostname and network namespace. The hub runs `baton up team --tls --for alice,bob` as typed by a person, and every later step uses what was printed. Without Docker, or with a daemon that does not answer, it skips with the reason (the skip path is tested every run).
2. **It is not in `npm run verify`.** It needs Docker and takes 40–230 s depending on load and the image cache, which would make the everyday gate slow and flaky on a shared laptop. It runs in the CI `docker` job, after the compose smoke test, and by hand.
3. **`baton join` lists what is waiting for the person**, not only for the identity that joined: the inbox (addressed to them, this agent or everyone) plus open handoffs addressed to one of their other agents or machines (`bob/codex`, `bob@desktop`). Each comes with its command: for a code handoff, the branch, commit and file counts, the repository to `git clone` and `baton resume <name>`, and "or ask your codex to resume" when it was addressed to an agent; otherwise `baton pull` then `baton ack`. Then how to connect an agent. `baton inbox` lists the same extra handoffs apart ("Also for your other agents"). The hub's inbox semantics are unchanged (an agent's inbox is still only its own); the merge happens in the CLI, from `GET /v1/inbox` and `GET /v1/artifacts`, and a failure there never fails the join.
4. **`baton up --for alice,bob` prints one line per person** (duplicates dropped, at most 20), each naming that person, in both plain and `--tls` modes; `--json` gains `joins` (by name) next to the existing `join` (the first person).
5. **The zero-install Claude Code line names its agent** (`--header "X-Baton-Agent: claude-code"`), like the Codex and JSON snippets already did; without it the run recorded Bob's agent as `bob/remote@remote`.

## What the run proves, and what it does not

Proves: the printed link names the hub's bridge address and works from another network namespace; the certificate on the wire (read by `openssl` on Bob's machine) is the one the line pins; a wrong fingerprint, a missing pin and plain HTTP are refused and save nothing; code state (an unpushed commit, staged, unstaged and untracked changes, a binary) arrives byte for byte by an independent `sha256sum` of every file on both sides, and a secret-named file and the session's reasoning, tool output and secrets do not; provenance carries the real container hostnames; the pickup reaches Alice; the same works in the other direction; on a hub without `--tls`, an agent with only the MCP client package and the printed Claude Code line publishes as `bob/claude-code`; a machine on another network cannot resolve or reach the hub, and the same container joins once connected to it (the control).

Also (added later the same night): a third person behind a NAT router on a third network, with netem delay and loss both ways, joins pinned, is woken on a long-poll she opened from behind the NAT, and resumes byte for byte.

And on a Mac, the host as a machine: a hub and a git origin on macOS on the Mac's LAN address, Alice on macOS and Bob in a Linux container, both directions, an executable bit, CRLF and a non-ASCII name intact: two kernels and two operating systems.

Does not prove: two physical machines (the containers share the Docker VM's kernel; with the host, one computer), real Wi-Fi (client isolation), the internet (the NAT and loss are emulated with iptables and netem), clock skew, macOS or Windows on the receiving side, or a real Codex or Claude Code process (Bob's agent is `baton-mcp --agent codex` over stdio, driven by the script).

## Consequences

- A change that breaks the cross-machine path (the printed line, pinning, packaging, capture or resume) now fails a test that crosses a network boundary; a planted pin-check bypass failed 2 of the checks.
- `baton join` makes two more requests (inbox and a list of up to 500 latest artifacts) and one small read per waiting code handoff (64 KB cap, header only); on the bridge network the whole join took 0.18–0.75 s.
- The "for my agents" match is by user name prefix (`bob/`, `bob@`); a user literally named like another's agent is not special-cased, as everywhere else in addressing.
