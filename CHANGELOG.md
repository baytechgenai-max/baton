# Changelog

All notable changes to the published packages (`baton-protocol`, `baton-hub`, `baton-agent`). The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/). The three packages are released together with one version.

## 0.1.0 — unreleased

First public release. Not on npm yet: publishing waits on the GitHub organization name (see `reviews/2026-12-11-release-readiness.md`).

### baton-hub

- Self-hosted hub: REST API, live events over SSE and long-poll, and the web UI, in one Node.js process.
- Spaces with a write token and a read-only token, invite links, and public read-only share links that can be revoked.
- Every artifact version records the user, agent and machine that published it. Handoffs carry an addressee (a user, an agent, a machine, combinations, or `*`) and pickup records with an optional note.
- Versions per name, kept and comparable; content-addressed blobs; search over names, messages, tags and text.
- Plain-file storage: content-addressed blobs and one append-only JSONL log per space, replayed at start. Crash-safe appends, full-disk handling (`507 disk_full`), clean shutdown on signals.
- Opt-in durable mode (`BATON_FSYNC=1`): flushed writes with group commit, durable reads; off by default.
- Limits: 25 MB per artifact by default, request and connection guards against slow or greedy clients.

### baton-agent

- `baton-mcp`: an MCP server with ten tools (`baton_publish`, `baton_fetch`, `baton_list`, `baton_inbox`, `baton_ack`, `baton_history`, `baton_share`, `baton_delete`, `baton_space`, `baton_gallery`), over stdio or as a remote HTTP gateway (4 MB body limit).
- An MCP App: the gallery renders inside the chat through the host, with no token in the frame.
- `baton` CLI: `init`, `join`, `push`, `pull`, `ls`, `history`, `inbox`, `ack`, `share`, `watch`, `rm`, `whoami`, `version` and `mcp-config` for Claude Code, Codex, Cursor and VS Code.
- An Agent Skill (`skills/baton/SKILL.md`).

### baton-protocol

- The wire format as TypeScript types only (no JavaScript), used by the hub, the agent and the web UI.
