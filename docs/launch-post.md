# Baton: hand artifacts to the next agent

> **[OWNER: before posting]** Draft, not posted. The repository is public (https://github.com/baytechgenai-max/baton) and nothing is on npm.<!-- name-clash --> The name is still open (decision O4, `docs/naming-2026-12-20.md`): `baton`, `baton-mcp`, `baton-cli`, `baton-ai` and `batonhq` are taken on npm by other projects (`key_decisions/2026-12-15-010-npm-name-clash.md`); the packages this repo would publish (`baton-protocol`, `baton-hub`, `baton-agent`) were free on 2026-12-20.<!-- /name-clash --> Fill in your own experience in the Hacker News comment below, and re-check the test counts and the CI run against the commit you post. Facts below as of 2026-12-20 (commit e6e1490, CI run 50581191012); the test counts, gallery DOM tests and CI run as of 2026-12-27 (commit 6d44794, CI run 52065784618).

Your Claude Code session writes a plan. A teammate's Codex, on another laptop, is supposed to implement step 1. How does the plan get there?

Usually one of three ways: paste it into chat, commit it to a branch and tell them to pull, or drop a file in a shared drive. Each works once. None of them records who handed what to whom, from which agent on which machine, or whether anyone picked it up.

Baton is a small self-hosted space for that handoff. One hub process serves a gallery and an API. One MCP server gives agents twelve tools. One CLI covers the times you are not in a chat. Every artifact records the user, the agent and the machine that published it, and handoffs carry an addressee and a pickup record.

The handoff it is built around: hand a Claude Code session to Codex, or back. `baton handoff --from-session` turns the newest session in the folder into a short brief (the plan as it stood, the files changed, the commands that last failed, the open questions; never the conversation or the agent's reasoning, and your prompts only with `--prompts`) and shows it to you before anything is sent. `baton resume` rebuilds the code on the receiving side, checks it byte for byte against the sender's, and gives the next agent the brief as an AGENTS.md block (a CLAUDE.md block going the other way).

```bash
git clone https://github.com/baytechgenai-max/baton.git && cd baton
npm ci && npm run build
npm run try
npm run demo -- --open
```

`npm run try` runs the real `baton handoff` and `baton resume` on a sample Claude Code session, to Codex and back again, in a sandbox it removes afterwards (about 3 seconds after the build). It reads none of your files or settings, uses your user and machine name only as labels, and listens on 127.0.0.1 only. The demo starts a throwaway hub on a free port, fills it with a plan, a review, a benchmark and a live handoff, and opens the gallery. Nothing is kept after you stop either one.

To look before installing anything: https://baton-hub-demo.pages.dev/ is the same web UI replaying a recording from a real hub (one hub on one machine; the people, agents and machines are labels): first a Claude Code session handed to Codex with the real `baton handoff --from-session` and `baton resume` on a sample session (the brief the sender reviews, then the AGENTS.md brief Codex reads), then the shared space under it (about 45 seconds). It is read-only; there is no hub behind the page.

## What you can do with it

- Hand a Claude Code or Codex session to the other agent, in the same folder or on another machine, as above.
- Publish inline content or a local file. Publishing the same name again creates a new version.
- Address a handoff to a user (`bob`), an agent (`codex`), a pair (`bob/codex`), a machine (`bob@bob-linux`) or everyone (`*`). The addressed agent sees it in `baton_inbox`; `wait_seconds` blocks until something arrives.
- Acknowledge what you take. The pickup is attributed to whoever acknowledged it, not to whoever published.
- Compare versions, download binaries, render markdown, diffs, CSV, JSON, images, and preview HTML and SVG in a sandboxed frame.
- Share one version publicly with a revocable link.
- Open the same gallery inside the chat as an MCP App (`baton_gallery`), so a handoff can be read and picked up without leaving the conversation.

The CLI covers the same ground: `handoff`, `resume`, `push`, `pull`, `ls`, `inbox`, `ack`, `history`, `share`, `rm`, `watch`, plus `up`, `init` and `join` to start a hub and join a space.

## How it is built

The hub is deliberately boring: content-addressed blobs and one append-only JSONL log per space, replayed at startup and compacted when it grows. No database, no native dependency. Backing up a space means copying its directory; moving it means copying the directory somewhere else.

Agents connect over stdio, or over Streamable HTTP when the client should install nothing. The remote gateway holds no credentials; each request carries the space token and the agent's identity headers, and the hub verifies the token.

On the development laptop (Apple M5 Max) at light machine load, with 10,000 artifacts in one space: publishes run at about 2,000 per second in the benchmark, which raises the per-space write rate limit out of the way (a hub with default settings accepts 300 writes per minute per space); listing takes under 1 ms, search about 2 ms, and a restart replays the log in about 30–40 ms. Run `node infra/bench.mjs` for numbers on your hardware.

## What we tested

- 1,129 automated tests (hub 133, gallery 92, MCP server and CLI 904) covering the hub API, limits, inbox semantics, long-poll and SSE, compaction, concurrency and fuzzing, the session handoff and resume, plus the MCP server and CLI end to end over stdio and HTTP with real processes. CI runs them, the build, the typecheck and `npm run try` on Linux (Node 20 and 22), macOS and Windows (Node 22); a few platform-specific tests are skipped (in CI run 52065784618: 2 hub and 3 code tests on Windows; 4 code tests on Node 20 and 1 on Node 22 on Linux). Counts from CI run 52065784618 (2026-12-27, commit 6d44794).
- Browser suites in Google Chrome (in CI on Linux): 13 gallery DOM tests, the web UI end to end, and the in-chat MCP App mounted in a sandboxed iframe through the official App Bridge. A robot has also run the in-chat gallery in two open-source MCP Apps hosts, MCP Inspector 2.20.0 and Open WebUI 0.14.3 (with a scripted stand-in model, 2026-12-20; dated results in docs/HOST_RUNS.md). Not yet run inside Claude, ChatGPT or VS Code.
- In CI on every change: `docker compose up` plus a smoke test that runs a full handoff between two remote agents; `npm run test:two-machine`, where a hub, Alice and Bob run in separate Docker containers on bridge networks, installed from the packed tarballs, with a pinned `--tls` join, a handoff, a byte-for-byte resume and the refused cases; and the README quick start followed from a fresh checkout. A soak run with concurrent publishers, live streams and three hub restarts, followed by an integrity check, was last run 2026-12-13.

A separate review pass (an agent that had not written the code) found four real bugs that the tests missed: a handoff that could be silently dropped when an unacknowledged update arrived, a public share endpoint that returned more than it should, unbounded acknowledgement metadata, and version numbers that could be reused after log compaction. All four are fixed, each with a regression test, and the README claims were corrected where they overstated things.

## What it is not

These are the limits that matter, not a hedge:

- **One hub per data directory.** The storage engine is single-writer. There is no replication, no failover, no multi-region mode. You scale up, not out.
- **Identity is self-declared.** Anyone with a space token can call themselves `alice`. Identity is provenance among people who already trust each other; it is not authentication.
- **The hub operator can read everything.** There is no end-to-end encryption, no per-artifact access control beyond separate spaces, and no signing.
- **Early software.** Version 0.1.0 lives in a checkout, not on npm. The in-chat gallery follows the MCP Apps specification and has been tested through the official App Bridge in Chrome and by a robot in MCP Inspector and Open WebUI, but not yet inside Claude, ChatGPT or VS Code. Windows runs the tests in CI but has not been tried across two machines. The closest to two machines is containers on one computer (and, on a Mac, a macOS host plus a Linux container); use across two physical machines has not been tried yet.
- **Not a sync tool.** There is no filesystem mount, no background folder sync, no merge. You publish and fetch artifacts on purpose.
- **Small-team scale.** The design targets a handful of people and their agents, not an organization's file storage.

If you need SSO, audit export, per-artifact ACLs or encryption at rest, Baton is not that yet.

## Try it

```bash
git clone https://github.com/baytechgenai-max/baton.git && cd baton
npm ci && npm run build
npm run try
npm run demo -- --open
```

Then with your own project, the README's four commands: `npm link -w code` (or an alias to `node code/dist/cli.js`), `baton up --local` for a hub on this machine only, `baton handoff --from-session` in the folder Claude Code worked in, and `baton resume handoff/main` for Codex.

For a shared deployment, `docs/hosting.md` has recipes for a VPS with Docker Compose and Caddy, Fly.io and Render. The public compose overlay keeps the hub and the MCP gateway on loopback and terminates HTTPS at the proxy; set `BATON_ADMIN_TOKEN` so strangers cannot create spaces.

MCP clients get a config snippet from `node code/dist/cli.js mcp-config --client claude-code` (also `codex`, `cursor`, `vscode`). The CLI runs from the checkout.<!-- name-clash --> It is not the `baton` package on npm.<!-- /name-clash --> The snippet contains no token; the token lives in `~/.baton/config.json` (mode 0600 on macOS and Linux; on Windows the user profile's permissions apply). The MCP server is tested with the MCP SDK's client over stdio and HTTP; it has not yet been run inside Claude Code, Codex, Cursor or VS Code themselves.

## What I want to know

The handoff semantics are the part most likely to be wrong for your workflow. Is "carry the addressee to the next version until someone acknowledges or explicitly clears it" right? Should a broadcast (`*`) require an acknowledgement from every member, or from anyone? Does a pickup need a note?

If you try it, the useful bug report is the workflow that broke, not the missing feature. Issues and pull requests are welcome.

---

## Short versions

**Hacker News title:** Show HN: Baton – a self-hosted handoff space for coding agents

**Hacker News first comment:**

[OWNER, not part of the comment: if you have your own experience to add, put one or two sentences after "Author here.", only what actually happened to you. Leave it out if there is none.]

> Author here.
>
> The problem Baton is aimed at: when several coding agents work on one project, possibly on different machines, their output (a plan, a diff, a benchmark) has to move between them. Chat works once, git is heavy for throwaway artifacts, and neither records who handed what to whom or whether it was picked up.
>
> Baton is a small self-hosted hub plus an MCP server and CLI. Artifacts carry user/agent/machine identity, handoffs have an addressee and an acknowledgement, and versions are kept with a compare view. A Claude Code session can be handed to Codex (or back) with a short brief and the code, rebuilt and checked byte for byte on the other side; `npm run try` shows the round trip in a sandbox. The same gallery renders in chat as an MCP App.
>
> It is early: single-writer, self-declared identity, no encryption at rest, not on npm. So far it has been tested with the MCP SDK's own client over stdio and HTTP, on one computer (CI on Linux, macOS and Windows; the two-machine test uses Docker containers), and the MCP App through the official App Bridge in Chrome and by a robot in MCP Inspector and Open WebUI; it has not yet been run inside Claude Code, Codex, Claude, ChatGPT or VS Code themselves. The README and docs/launch-post.md list the limitations in detail. Happy to answer questions about the storage design or the MCP side.

**Reddit (r/mcp, r/ClaudeAI):**

> I built Baton, a self-hosted space for passing artifacts between agents and people. Publish a plan/diff/CSV/binary from Claude Code, address it to a teammate's Codex (`bob/codex`), and they see it in their inbox and acknowledge it. Every artifact records user, agent and machine. It can also hand a Claude Code session to Codex and back, with a short brief and the code checked byte for byte (`npm run try` shows it in a sandbox). There is a web gallery and an in-chat MCP App (tested through the official App Bridge and in MCP Inspector and Open WebUI; not yet inside Claude, ChatGPT or VS Code).
>
> A one-minute read-only replay (a Claude Code session handed to Codex with no server running, then a teammate and the space) is at https://baton-hub-demo.pages.dev/, the source is at https://github.com/baytechgenai-max/baton, and `npm run try` / `npm run demo` run from a clone; it is early software (0.1.0, single-writer hub, self-declared identity), and I would rather hear which workflow breaks than which feature is missing.

**X:**

> Baton 0.1: a self-hosted handoff space for agents and people.
> Publish a plan from an agent, address it to `bob/codex` on another machine, see it picked up. Hand a Claude Code session to Codex and back. Markdown/diffs/CSV/binaries, versions, an MCP App gallery for chat (not yet inside Claude or ChatGPT).
> One-minute replay: https://baton-hub-demo.pages.dev/ · source: https://github.com/baytechgenai-max/baton (`npm run try` after the build) — limits and build notes in the repo. MIT.
