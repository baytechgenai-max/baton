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

- `baton-mcp`: an MCP server with eleven tools (`baton_publish`, `baton_fetch`, `baton_list`, `baton_inbox`, `baton_resume`, `baton_ack`, `baton_history`, `baton_share`, `baton_delete`, `baton_space`, `baton_gallery`), over stdio or as a remote HTTP gateway (4 MB body limit).
- An MCP App: the gallery renders inside the chat through the host, with no token in the frame.
- `baton` CLI: `init`, `join`, `push`, `pull`, `ls`, `history`, `inbox`, `ack`, `share`, `watch`, `rm`, `whoami`, `version` and `mcp-config` for Claude Code, Codex, Cursor and VS Code.
- `baton up`: the hub and the remote MCP gateway in one process, bound to the LAN, with space creation locked by an admin token and links (browser, `claude mcp add --transport http`, Codex, `baton join`) that name the LAN address. `baton-agent` now depends on `baton-hub` for this; the hub is loaded only by `up`.
- Resumable handoffs: `baton handoff` and `baton_publish` with `code_from` attach a checkout's code state (base commit on the remote, unpushed commits, uncommitted changes; files named like secrets left out); `baton resume` rebuilds it on a new branch, checks a working-tree hash against the sender's, and acknowledges.
- `baton up --tls`: HTTPS for the hub and the MCP gateway with a self-signed certificate the hub makes and keeps; the printed `baton join ... --pin sha256:...` line pins its SHA-256 fingerprint, and the client accepts that certificate only (checked before any request is sent). `--pin` / `BATON_PIN` / the saved config carry the pin; a pinned config refuses an `http://` hub. The library exports `pinnedFetch`, `selfSignedCert` and `hubFetch`.
- Session briefs: `baton handoff --from-session [latest|id]` reads the sender's Claude Code or Codex session for the checkout and adds a brief to the code handoff (plan or todo list, files changed, commands whose last run failed, open questions, and the goal and latest prompt only with `--prompts`; masked and capped; shown to the sender before publishing; `--no-prompt` is accepted and changes nothing). Masking covers the common key formats (including `hf_`, `ya29.`, SendGrid, Slack webhooks, Telegram bot tokens), URL passwords, `curl -u`, `Authorization:` headers and `NAME=value`, in linear time; `maskSecrets` is exported. `--to codex|claude-code` and `--to-user` address it. `baton resume` and `baton_resume` (new optional `format`) show it as an AGENTS.md block for Codex or a CLAUDE.md block for Claude Code. Reasoning, tool output and file contents are never included (decision 015).
- `baton up --for alice,bob` prints each person their own lines; the zero-install Claude Code line sets `X-Baton-Agent: claude-code`. `baton join` lists the open handoffs for the person who joined (including ones addressed to their other agents, such as `bob/codex`), each with the command that picks it up (for code: the branch, the repository to clone, `baton resume`), and how to connect an agent.
- Same-machine handoffs with no hub (decision 017): with no hub set up, or with `--local`, `baton handoff` keeps the handoff in the repository (`.git/baton/handoffs/`: never committed, seen from every worktree) with sender, addressee and tree id; `baton resume` with no name takes the newest waiting one (or `<name>`, `<name>@N`, `<id>`), verifies it byte for byte, writes the AGENTS.md / CLAUDE.md brief and records the pickup; `--list` lists them; the newest 10 picked-up handoffs are kept. With a hub set up nothing changes. The MCP tools do the same: with no hub set up, `baton_resume` (`repo`, `ref` now optional) resumes the repository's handoff through the code `baton resume` runs, with the same brief and pickup record, and `baton_inbox` (new optional `repo`) lists the waiting ones. `baton_list` and `baton_fetch` (new optional `repo`), `baton ls` and `baton pull` read them too, in the hub's artifact shape. `baton send [name|id]` moves one to a hub once one is set up: the same bytes, the original sender and addressee (or `--to`), tagged `from-repo`, recorded in the repository as sent and no longer offered to `baton resume`.
- Briefs after a stranger's QA: files a session's successful shell commands wrote (`sed -i`, `perl -i`, `> file`, `tee`, `touch`, `cp` / `mv` targets, `rm`; read from the command line) are listed as "changed by a command", and other uncommitted files in the working tree apart as not traced to the session (`files_untraced`); the preview's heading states the session's own times, as the brief does (not when its file was last written); without `--yes` and without a terminal, the brief is also kept in `.git/baton/review.md` to read; `baton resume` run by a person adds one line saying how to give the AGENTS.md / CLAUDE.md block to the agent.
- An Agent Skill (`skills/baton/SKILL.md`).

### baton-protocol

- The wire format as TypeScript types only (no JavaScript), used by the hub, the agent and the web UI.
