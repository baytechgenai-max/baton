# 011 — `baton up` and resumable handoffs (the wedge)

- **Status:** Accepted for the hexagon branch (2026-12-17, hx-baton). The lead merges; the owner reviews.
- **Record:** ADR 011
- **Review:** [`../reviews/2026-12-17-hexagon.md`](../reviews/2026-12-17-hexagon.md)
- **Builds on:** [008](./2026-12-11-008-npm-packaging.md) (packages), [010](./2026-12-15-010-npm-name-clash.md) (name, still open)

## Context

At least eight npm packages and two well-starred repos now do "agent handoff" (review, competitor table). Nearly all are single-machine: they copy a session or a `HANDOFF.md` between agents on one laptop or one repo. Baton's difference is the hub: addressed handoffs across users and machines, with a pickup record. But two gaps made that difference hard to feel:

1. **The second party was the hard part.** `npm run hub` binds loopback, so `init` printed an invite that named 127.0.0.1 and was useless on another machine; reaching the LAN needed `--host 0.0.0.0`, a separate gateway process for zero-install agents, and open space creation on the network.
2. **A handoff carried a note, not the work.** The receiver had to rebuild context and code by hand: exactly the pain every competitor's README names.

## Decision

1. **`baton up`**: one command starts the hub and the remote MCP gateway in one process, bound to the LAN (default `0.0.0.0`, or `--host <addr>`), with space creation locked by a random admin token kept in `<data>/up.json` (0600). It creates a space once and reuses it, saves it as this machine's default (`127.0.0.1` URL, so the local config survives a DHCP change), and prints links built from the LAN address: browser invite, `claude mcp add --transport http ...` and a Codex entry for agents with nothing installed, and `baton join`.
2. **Resumable handoffs**: `baton handoff` / `baton_publish {code_from}` add the checkout's code state to the note: the base commit on the remote, unpushed commits as `format-patch`, uncommitted changes as one binary patch; untracked files whose names suggest secrets are left out. `baton resume` rebuilds it on a new branch and compares a tree hash of the whole working tree (built with a throwaway index on both sides) before acknowledging. The format is plain markdown with the git commands in it, so it is readable in the gallery and usable without Baton.
3. **`baton-agent` depends on `baton-hub`** at runtime (it was a dev dependency) so `baton up` works from one install. The hub is imported lazily, so the MCP server and other commands do not load it. This reverses the "agent keeps no runtime import of the hub" note in `code/src/shutdown.ts` for `up` only.
4. **The tool count stays at ten.** Code state is a parameter of `baton_publish`, not an eleventh tool; resuming is a CLI step (and plain git commands in the artifact).

## Consequences

- The remote gateway refuses `code_from`, as it refuses `path`: it never reads files on the hub's machine.
- A handoff whose base commit was never pushed cannot be resumed elsewhere; `resume` says so. Pushing (or the remote's default branch) is the contract.
- Patches are capped at 5 MB per handoff; beyond that, commit and push.
- LAN links are plain HTTP. `up` says so when it prints them; HTTPS stays the hosting recipes' job.
- Not done: running `up` between two physical machines, Windows (the `/dev/null` no-index diff is POSIX-only and untested on Windows), and a `resume` MCP tool.
