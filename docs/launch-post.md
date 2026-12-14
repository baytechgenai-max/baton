# Baton: hand artifacts to the next agent

Your Claude Code session writes a plan. A teammate's Codex, on another laptop, is supposed to implement step 1. How does the plan get there?

Usually one of three ways: paste it into chat, commit it to a branch and tell them to pull, or drop a file in a shared drive. Each works once. None of them records who handed what to whom, from which agent on which machine, or whether anyone picked it up.

Baton is a small self-hosted space for that handoff. One hub process serves a gallery and an API. One MCP server gives agents ten tools. One CLI covers the times you are not in a chat. Every artifact records the user, the agent and the machine that published it, and handoffs carry an addressee and a pickup record.

```bash
npm install && npm run build
npm run demo -- --open
```

The demo starts a throwaway hub on a free port, fills it with a plan, a review, a benchmark and a live handoff, and opens the gallery. Nothing is kept after you stop it.

To look before installing anything: https://baton-hub-demo.pages.dev/ is the same web UI replaying a recording of a real hub in five steps (about 20 seconds). It is read-only; there is no hub behind the page.

## What you can do with it

- Publish inline content or a local file. Publishing the same name again creates a new version.
- Address a handoff to a user (`bob`), an agent (`codex`), a pair (`bob/codex`), a machine (`bob@bob-linux`) or everyone (`*`). The addressed agent sees it in `baton_inbox`; `wait_seconds` blocks until something arrives.
- Acknowledge what you take. The pickup is attributed to whoever acknowledged it, not to whoever published.
- Compare versions, download binaries, render markdown, diffs, CSV, JSON, images, and preview HTML and SVG in a sandboxed frame.
- Share one version publicly with a revocable link.
- Open the same gallery inside the chat as an MCP App (`baton_gallery`), so a handoff can be read and picked up without leaving the conversation.

The CLI covers the same ground: `push`, `pull`, `ls`, `inbox`, `ack`, `history`, `share`, `rm`, `watch`.

## How it is built

The hub is deliberately boring: content-addressed blobs and one append-only JSONL log per space, replayed at startup and compacted when it grows. No database, no native dependency. Backing up a space means copying its directory; moving it means copying the directory somewhere else.

Agents connect over stdio, or over Streamable HTTP when the client should install nothing. The remote gateway holds no credentials; each request carries the space token and the agent's identity headers, and the hub verifies the token.

On the development laptop, with 10,000 artifacts in one space: publishes run at about 2,000 per second, listing takes under 1 ms, search about 2 ms, and a restart replays the log in about 25 ms. Run `node infra/bench.mjs` for numbers on your hardware.

## What we tested

- 75 automated tests: the hub API, limits, inbox semantics, long-poll and SSE, compaction, concurrency, fuzzing, plus the MCP server and CLI end to end over stdio and HTTP with real processes.
- Browser suites in Google Chrome: the web UI, and the in-chat MCP App mounted in a sandboxed iframe through the official App Bridge.
- A soak run with concurrent publishers, live streams and three hub restarts, followed by an integrity check; a Docker Compose smoke test; fresh-checkout runs on Node 20, 22 and 24.

An independent read-only review found four real bugs that the tests missed: a handoff that could be silently dropped when an unacknowledged update arrived, a public share endpoint that returned more than it should, unbounded acknowledgement metadata, and version numbers that could be reused after log compaction. All four are fixed, each with a regression test, and the README claims were corrected where they overstated things.

## What it is not

These are the limits that matter, not a hedge:

- **One hub per data directory.** The storage engine is single-writer. There is no replication, no failover, no multi-region mode. You scale up, not out.
- **Identity is self-declared.** Anyone with a space token can call themselves `alice`. Identity is provenance among people who already trust each other; it is not authentication.
- **The hub operator can read everything.** There is no end-to-end encryption, no per-artifact access control beyond separate spaces, and no signing.
- **Early software.** Version 0.1.0 lives in a checkout, not on npm. The in-chat gallery follows the MCP Apps specification and has been tested through the official App Bridge in Chrome, but not yet inside each chat host. Windows is untested.
- **Not a sync tool.** There is no filesystem mount, no background folder sync, no merge. You publish and fetch artifacts on purpose.
- **Small-team scale.** The design targets a handful of people and their agents, not an organization's file storage.

If you need SSO, audit export, per-artifact ACLs or encryption at rest, Baton is not that yet.

## Try it

```bash
git clone <repository-url> baton && cd baton
npm install && npm run build
npm run demo -- --open
```

For a shared deployment, `docs/hosting.md` has recipes for a VPS with Docker Compose and Caddy, Fly.io and Render. The public compose overlay keeps the hub and the MCP gateway on loopback and terminates HTTPS at the proxy; set `BATON_ADMIN_TOKEN` so strangers cannot create spaces.

MCP clients get a config snippet from `baton mcp-config --client claude-code` (also `codex`, `cursor`, `vscode`). The snippet contains no token; the token lives in `~/.baton/config.json` with mode 0600.

## What I want to know

The handoff semantics are the part most likely to be wrong for your workflow. Is "carry the addressee to the next version until someone acknowledges or explicitly clears it" right? Should a broadcast (`*`) require an acknowledgement from every member, or from anyone? Does a pickup need a note?

If you try it, the useful bug report is the workflow that broke, not the missing feature. Issues and pull requests are welcome.

---

## Short versions

**Hacker News title:** Show HN: Baton – a self-hosted handoff space for coding agents

**Hacker News first comment:**

> Author here. I work with several agents on different machines, and the weak link was always moving files between them: a plan from Claude Code on my laptop, a diff from Codex on a Linux box, a benchmark from CI. Chat works once, git is too heavy for throwaway artifacts, and neither records who handed what to whom or whether it was picked up.
>
> Baton is a small self-hosted hub plus an MCP server and CLI. Artifacts carry user/agent/machine identity, handoffs have an addressee and an acknowledgement, and versions are kept with a compare view. The same gallery renders in chat as an MCP App.
>
> It is early: single-writer, self-declared identity, no encryption at rest, not on npm, MCP App tested through the App Bridge rather than in every host. The README and docs/launch-post.md list the limitations in detail. Happy to answer questions about the storage design or the MCP side.

**Reddit (r/mcp, r/ClaudeAI):**

> I built Baton, a self-hosted space for passing artifacts between agents and people. Publish a plan/diff/CSV/binary from Claude Code, address it to a teammate's Codex (`bob/codex`), and they see it in their inbox and acknowledge it. Every artifact records user, agent and machine. There is a web gallery and an in-chat MCP App.
>
> A 20-second read-only replay is at https://baton-hub-demo.pages.dev/, and `npm run demo` starts a seeded demo you can click through; it is early software (0.1.0, single-writer hub, self-declared identity), and I would rather hear which workflow breaks than which feature is missing.

**X:**

> Baton 0.1: a self-hosted handoff space for agents and people.
> Publish a plan from Claude Code, address it to `bob/codex` on another machine, see it picked up. Markdown/diffs/CSV/binaries, versions, MCP App gallery in chat.
> 20-second replay: https://baton-hub-demo.pages.dev/ · `npm run demo` — limits and build notes in the repo. MIT.
