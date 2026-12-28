# baton-agent

The agent side of Baton: the `baton-mcp` MCP server, the `baton` CLI, and a small client library for the Baton hub. With it, coding agents and people on different machines publish, hand off and fetch artifacts through a shared, self-hosted `baton-hub`. Every artifact records the user, the agent and the machine that published it.

## Install and connect

> **Not on npm yet.** `baton-agent`, `baton-hub` and `baton-protocol` are not published, so `npm install -g baton-agent` and `npx baton-hub` only work after the npm release. Until then, from a checkout of the repository (`npm install && npm run build`): `baton` is `node code/dist/cli.js`, `baton-mcp` is `node code/dist/mcp.js`, and the hub is `node backend/dist/cli.js`. With no checkout, npx installs and builds them from the repository: `npx -y github:baytechgenai-max/baton#main <command>` is `baton`, and `npx -y -p github:baytechgenai-max/baton#main baton-mcp` is `baton-mcp` (about 15 s the first time, then about 2 s).<!-- name-clash --> The packages named `baton`, `baton-mcp`, `baton-cli`, `baton-ai` and `batonhq` on npm are other projects, not this one.<!-- /name-clash -->

Requires Node.js 20 or later, and a running hub (`npx baton-hub` after the npm release).

```bash
# After the npm release (not runnable yet). From a checkout, replace `baton` with `node code/dist/cli.js`.
npm install -g baton-agent
baton init 'my team'                 # create a space on the hub at BATON_HUB (default http://127.0.0.1:8787)
baton mcp-config --client claude-code   # print the MCP config snippet (also: claude-desktop, codex, open-interpreter, cursor, vscode, gemini, opencode, copilot, cline, roo, kilo, zed, continue, goose, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, amazon-q, deepcode, mimocode, omp, pi, jcode, janus, reasonix, qoder, qodercn, droid, devin, dsh)
baton mcp-config --client claude-desktop --write   # or add it to that client's own config file: shows the change, asks, keeps a backup
```

`init` saves the space to `~/.baton/config.json` (mode 0600) and prints an invite link. On another machine, run `baton join <invite-url>`. The MCP config snippet contains no token: `baton-mcp` reads it from the config file. `--write` changes only the `baton` entry in the client's file (other servers, comments and indentation stay); `--remove` takes it out again.

## MCP server

`baton-mcp` speaks stdio by default. Its twelve tools are `baton_publish`, `baton_fetch`, `baton_list`, `baton_inbox`, `baton_resume`, `baton_ack`, `baton_history`, `baton_share`, `baton_delete`, `baton_space`, `baton_template` and `baton_gallery`. `baton_gallery` opens the gallery inside the chat as an MCP App; `baton_template` lists the built-in handoff-note templates (`bug-fix`, `review`, `release`) or returns one to fill in (read-only; no hub or repository needed). `baton_publish` with `code_from` makes a code handoff; add `from_session` (latest, an agent name, a session id or a transcript path) for a brief from the agent's session, as `baton handoff --from-session` does, and `prompts: true` to include the first and latest request (left out by default). With no hub set up, a code handoff goes to the repository's `.git/baton/` store (`baton_inbox` and `baton_resume` with `repo` read it), as `baton handoff` does.

Over stdio, `baton-mcp` reads one JSON-RPC message per line and frames lines itself (`code/src/stdio.ts`): a line may be up to 150 MiB (6 × the 25 MB content limit + 256 KiB, enough for any request the tool schemas accept after JSON escaping), so a large inline publish works. A bigger line is dropped and answered once with JSON-RPC error `-32000` (`Payload Too Large: ...`, id `null`), and the session keeps serving. A line that is not JSON gets `-32700` Parse error; JSON that is not a valid JSON-RPC 2.0 message gets `-32600` Invalid Request (with the id it carried, if any; a notification-shaped line with no id is never answered). When stdin closes or stdout breaks (EPIPE), the server exits promptly (status 0 within about 100 ms), even if a tool call is still waiting on the hub.

`baton-mcp --http --port 8788` serves the same tools over Streamable HTTP at `/mcp` for remote clients. Each client sends its own space token as a bearer token. In this mode the tools that read or write local files are refused. The gateway keeps the MCP SDK's 4 MB request limit, so a remote client can publish about 4 MB of inline text at most (larger requests get HTTP 413), while the hub accepts up to 25 MB; local agents publish files directly with `baton_publish {path}` or `baton push`.

The gateway answers malformed JSON with HTTP 400 and a JSON-RPC `-32700` error, JSON that is not a valid JSON-RPC message with HTTP 400 and `-32600`, a notification with 202 and no body, and a body over 4 MiB with HTTP 413 and `-32000` (`Payload Too Large: Request body must not exceed 4194304 bytes`); a body of exactly 4 MiB is served. A bad or busy `--port` stops `baton-mcp --http` with one `baton-mcp: ...` line and exit status 1.

## CLI

```
baton up [name]          # hub + MCP gateway on the LAN, with links another machine can use at once
                         # --for alice,bob: one line per person; `baton join` then lists what is waiting
                         # --port 8787 --mcp-port 8788 --host 0.0.0.0 --public-host ADDR --data DIR; --local: loopback only, this machine
                         # --tls: HTTPS with the hub's own certificate; the printed join line pins it (--pin sha256:...)
baton handoff -m NOTE    # hand off with this checkout's code state (unpushed commits, uncommitted changes)
baton handoff --from-session --to codex [--to-user bob] [--prompts] [--yes] [--repo DIR] [--local]
                         # ... plus a brief from your Claude Code, Codex, Open Interpreter, Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, Copilot Chat in VS Code, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, Janus, Reasonix, Qoder CLI, Qoder CLI CN, Factory Droid CLI or Devin CLI session, shown to you first
                         # (--from-session cursor | gemini | opencode | copilot | cline | aider | roo | kilo | zed | vscode | goose | continue | qwen | crush | kimi | codebuff | codewhale | freehand | forge | openhands | vibe | amazon-q | deepcode | mimocode | omp | pi | jcode | janus | reasonix | qoder | qodercn | droid | devin | open-interpreter | claude-code | codex picks that agent's newest)
                         # no hub set up (or --local): kept in the repository, .git/baton/, no daemon
baton resume [name|id] [--branch NAME] [--repo DIR]  # rebuild that code state here on a new branch, check it matches, acknowledge
                         # no name: the newest handoff waiting in this repository; --list: all of them
                         # [--format codex|open-interpreter|claude-code|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|vscode|goose|continue|qwen|crush|kimi|codebuff|codewhale|freehand|forge|openhands|vibe|amazon-q|deepcode|mimocode|omp|pi|jcode|janus|reasonix|qoder|qodercn|droid|devin]: how to write the session brief, if any;
                         # as Cursor (--agent cursor) it also goes to .cursor/rules/baton-handoff.mdc,
                         # as Gemini CLI (--agent gemini) to GEMINI.md (never over your own: then BATON-HANDOFF.md),
                         # as OpenCode (--agent opencode) to AGENTS.md (beside your own AGENTS.md or CLAUDE.md:
                         # BATON-HANDOFF.md, named in opencode.json "instructions"), as Copilot CLI
                         # (--agent copilot) to .github/instructions/baton-handoff.instructions.md (applyTo "**"), as Cline
                         # (--agent cline) to .clinerules/baton-handoff.md (.cursor/rules/baton-handoff-cline.mdc when your
                         # .clinerules is a file), as Aider (--agent aider) to .baton/handoff.md (plus a .aider.conf.yml that
                         # reads it when you have none; else the /read line to type), as Roo Code (--agent roo) to
                         # .roo/rules/baton-handoff.md (AGENTS.local.md when a .roorules file would be hidden), as Kilo Code
                         # (--agent kilo) like OpenCode (AGENTS.md, or BATON-HANDOFF.md named in kilo.json "instructions"), as Zed (--agent zed) to
                         # .rules when the repo has none of Zed's nine instructions files, else .baton/handoff.md and how to add it (Zed reads only the first),
                         # (--agent vscode) .github/instructions/baton-handoff.instructions.md, the file Copilot CLI reads too (VS Code Copilot Chat reads it with every request)
                         # as Goose (--agent goose) to .goosehints (AGENTS.md or .baton/handoff.md when you have your own; Goose reads all its hints files)
                         # (--agent continue) to .continue/rules/baton-handoff.md, an always-applied rule beside your own
                         # as Crush (--agent crush) to CRUSH.local.md, a context file Crush reads when it starts (.baton/handoff.md when you have your own)
                         # as Kimi CLI (--agent kimi) to .kimi/AGENTS.md, read with the AGENTS.md files when a session starts (.baton/handoff.md when you have your own);
                         # as pi (--agent pi) to .pi/APPEND_SYSTEM.md, appended to its system prompt when a session starts at the top of the repo in a trusted project (.baton/handoff.md when you have your own)
                         # as jcode (--agent jcode) to .jcode/prompt-overlay.md, read into its system prompt when a session starts at the top of the repo (.baton/handoff.md when you have your own)
                         # as janus (--agent janus) to .janus/APPEND_SYSTEM.md, appended to the pi engine's system prompt when a session starts at the top of the repo in a trusted project (.baton/handoff.md when you have your own);
                         # as reasonix (--agent reasonix) to REASONIX.md, loaded with AGENTS.md and CLAUDE.md when a session starts at the top of the repo (.baton/handoff.md when you have your own)
                         # as Qoder CLI (--agent qoder) to .qoder/rules/baton-handoff.md, a project rule read with AGENTS.md when a session starts in a trusted workspace (.baton/handoff.md when you have your own)
                         # as Qoder CLI CN (--agent qodercn) to the same .qoder/rules/baton-handoff.md (its project config folder is .qoder too; its home is ~/.qoder-cn)
# as Factory Droid CLI (--agent droid) to .factory/AGENTS.md, a Factory project instruction file read with AGENTS.md when a session starts at the top of the repo in a trusted folder (.baton/handoff.md when you have your own)
                         # as Devin CLI (--agent devin) to .devin/rules/baton-handoff.md (trigger: always_on), or .baton/handoff.md when you have your own
                         # as Deep Code CLI (--agent deepcode) to .deepcode/AGENTS.md, its project instructions read instead of AGENTS.md when a session starts (.baton/handoff.md when you have your own) as Codebuff (--agent codebuff) to AGENTS.md, read into the system prompt when a chat starts (.baton/handoff.md when you have your own AGENTS.md or CLAUDE.md); as Codewhale (--agent codewhale) to .codewhale/rules/baton-handoff.md, a project rule read beside AGENTS.md and .codewhale/rules (.baton/handoff.md when you have your own); as Freehand (--agent freehand) to AGENTS.md when the repository has no instruction file of its own (read into the first message of a new session in a folder you trust; .baton/handoff.md when it has one); as Forge (--agent forge) to AGENTS.md, read with the git root's when a session starts (.baton/handoff.md when your repository has its own); as OpenHands (--agent openhands) to .openhands/skills/baton-handoff.md, a project skill read with the AGENTS.md files when a conversation starts (.baton/handoff.md when you have your own); as Mistral Vibe (--agent vibe) to AGENTS.md at the top of the checkout, read into the system prompt when a session starts (.baton/handoff.md when you have your own); as Open Interpreter (--agent open-interpreter) the Codex AGENTS.md block, printed (it reads AGENTS.md, and AGENTS.override.md before it); as Amazon Q Developer CLI (--agent amazon-q) to .amazonq/rules/baton-handoff.md, a rule read with .amazonq/rules when a session starts
                         # as Qwen Code (--agent qwen) to .qwen/QWEN.local.md, its personal context file (.baton/handoff.md when you have your own)
                         # as MiMo Code (--agent mimocode) to AGENTS.md (read with CLAUDE.md when a session starts; BATON-HANDOFF.md named in mimocode.json "instructions" when you have your own AGENTS.md)
                         # as oh-my-pi (--agent omp) to .omp/AGENTS.md, read as project context when a session starts at the top of the repo (.baton/handoff.md when you have your own)
baton export-handoff [name] [--out FILE | --md FILE | --html FILE] [--version N] [--repo DIR] [--json]
                         # one local handoff from .git/baton/handoffs (the named one, or the newest) as one portable JSON file: the record, the masked markdown content and a sha256 checksum (format "baton-handoff-export", version 1); no --out: the file JSON on stdout; --out FILE writes it and prints how to import it; --json prints the file JSON to stdout either way; secrets and home folders masked as in the brief and the report; --json prints { format, version, created_at, masked, truncated, record, content, checksum }
                         # --md FILE or --html FILE writes the same export as a readable document instead (Markdown with the content verbatim; one self-contained, print-friendly HTML page with no scripts and no external requests) and embeds the export JSON at its end, so `baton import` reads the .md or .html back the same way as the .json (same checksum and field checks); one of --out, --md, --html at a time
baton export <session-id|latest|AGENT> --out FILE.baton.json
                         # one versioned JSON file with what a brief is built from (masked, capped, sha256 checksum)
baton import FILE.baton.json | FILE.md | FILE.html
                         # check version/checksum/fields; register it in .git/baton/sessions (never committed); a handoff export from `baton export-handoff` (or its readable --md / --html document, read from the embedded export JSON) is checked the same way and added to .git/baton/handoffs, so `baton resume <name>` picks it up
baton verify <FILE.baton.json> [--json]
                         # check a bundle without importing or writing anything: format, version, checksum and fields; print OK and a masked summary (session id, agent, title, time, files changed, commands, next steps, exported at), or exit 1 with the reason; --json prints { ok, errors, summary }
baton compare-bundles <A.baton.json> <B.baton.json> [--json]
                         # what changed between two exported bundles: validates both the way verify does (errors name the file), then lists differences in their session records — id, agent, folder, times, tool calls, plan tool, prompts (count, added, removed, order), files touched (added, removed, changed), plan steps (added, removed, status), commands (added, removed, outcome), open questions and commits — as only in A, only in B or changed; "identical content" when the records match (export metadata is not compared); masked and capped; read-only; --json prints { a, b, same, differences: [{ field, a, b }] }
baton bundles [--repo DIR] [--json] [--tag TAG]...
                         # list the bundles in this folder (*.baton.json at the top and one level down, skipping node_modules and .git) newest first: file, short session id, agent, exported at, title, tags (a Tags column appears when any listed bundle has tags), ok or broken with the checksum error, and a summary line; --tag (or -t) keeps only bundles that have every named tag; read-only; --json prints [{ file, ok, error?, session, agent, exportedAt, title }] (tags when a bundle has tags)
baton tag <bundle> <tag>... [--repo DIR] [--json]
                         # put one or more tags on a handoff bundle (*.baton.json): local labels kept in the bundle's own JSON (top-level tags, outside the checksum, so the bundle still verifies and imports); lowercase, 1-40 chars of a-z, 0-9 and ._:- (the hub's tag rule), at most 20 per bundle; the bundle must verify; --json prints { file, tags, added }
baton untag <bundle> <tag>... [--repo DIR] [--json]
                         # take one or more tags off a handoff bundle; a tag the bundle does not have is an error and nothing is changed; the last tag removed drops the tags field; --json prints { file, tags, removed }
baton tags [<bundle>] [--repo DIR] [--json]
                         # without a bundle: every tag across the bundles in this folder (the same *.baton.json scan as bundles), count first, with the bundles that carry each (up to 8 shown); with a bundle: that bundle's own tags; read-only; --json prints { tags: [{ tag, count, bundles }], total, bundles, tagged } or { file, tags }
baton lint [file...] [--space S] [--repo DIR] [--json]
                         # is this handoff good enough for another agent to pick up? Checks handoff files (.md or .json) or every local handoff in .git/baton/handoffs: summary or goal, next steps, files or code state, test state, prompts or context, record fields; read-only, exit 1 when any has an error; --json prints { ok, handoffs: [{ id, file, ok, findings: [{ severity, code, message, hint }] }] }
baton gc [--days N] [--space S] [--repo DIR] [--apply]
                         # clean up old handoffs and imported sessions in this repository's local store (.git/baton) older than N days (default 30), except pinned ones; dry run by default (count by kind, total bytes, oldest 5 with age, then the pinned records kept apart); --apply deletes only unpinned local records (never the hub, the pins file or another machine); --space names the space (only "local" is cleaned); --json prints { days, candidates: [{ kind, id, ageDays, bytes }], totals, pinned?, removed? }
baton pin <bundle...> [--space S] [--repo DIR] [--json]
                         # pin handoffs and imported sessions in this repository's local store (.git/baton/pins.json) so baton gc keeps them whatever their age; a bundle is a handoff id, name or name@N, or an imported session's id, id prefix (4+), latest, agent name or already-imported *.baton.json file; unknown ref is an error and nothing is written; --json prints { action: "pin", items: [{ kind, id, name?, agent?, changed }], total }
baton unpin <bundle...> [--space S] [--repo DIR] [--json]
                         # take pins out again so baton gc may remove those records; same refs as pin, and an id still clears a pin whose record is gone; --json prints { action: "unpin", items: [{ kind, id, name?, agent?, changed }], total }
baton doctor [--repo DIR] [--json]
                         # check this Baton setup, read-only: config file, hub reachability (2 s, http or pinned TLS), certificate pin, .git/baton handoffs and identity; a small table and a summary line, exit 1 on a failed check; --json prints { ok, checks: [{ name, state, detail, fix? }] }
baton brief --from-bundle FILE.baton.json --agent TARGET [--prompts] [--write] [--json]
                         # build the brief from a bundle alone (no session store, no hub) and print it as TARGET reads it
baton report <session-id|latest|AGENT|bundle.baton.json> [--html FILE | --md FILE] [--no-prompt] [--repo DIR] [--json]
                         # the brief as a readable handoff report (Markdown to stdout, or one self-contained print-friendly HTML file); reads a session as handoff does or a bundle from `baton export`
baton archive export [--out FILE] [--json]
                         # back up the configured hub space to one versioned JSON file (format "baton-space-archive", version 1): every live artifact version's metadata (name, version, kind, MIME, size, sha256, tags, message, addressee, parent, author, time, acknowledgements) and each distinct content blob once (text as UTF-8, binary as base64), with a sha256 checksum; content is NOT masked; no --out: the archive JSON prints to stdout; --out FILE writes it and prints a summary
baton archive import <FILE> [--json]
                         # check the archive (size, format, version, checksum, blobs against their sha256, fields and caps), then publish its versions oldest first into the configured space (this hub or another: baton init, baton join or --hub/--token): names, bytes, MIME, tags, message, addressee and parent references restored; versions already there unchanged are skipped; the hub records the import as you now
baton diff <A> <B> [--repo DIR] [--json]  # compare two agent sessions: prompts only in one and shared, files added / removed / with another status, commands only in one, plan steps added / removed / changed (A and B: an id, an id prefix, a path, an agent name or latest)
baton search <query> [--agent A] [--repo DIR] [--limit N] [--json]  # search this folder's sessions across agents: prompts, file paths and commands (case-insensitive; most matches then newest; masked as in the brief)
baton timeline [--agent A] [--repo DIR] [--days N] [--json]  # this folder's sessions oldest first: time, agent, short id, title, prompts, files changed, commands; handoff / bundle marks from .git/baton (masked; no prompt text, command lines or outputs)
baton stats [--agent A] [--repo DIR] [--days N] [--json]  # per-agent totals for this folder's sessions: sessions, prompts, files changed inside the repo (outside counted apart), commands, first / last activity, average session length; a totals row and the busiest agent (counts and times only)
baton digest [--days N] [--space S] [--repo DIR] [--md FILE] [--html FILE] [--json]  # a digest of what happened in this folder over the last N days (default 7): handoffs published with their states (waiting / picked up / sent), active agents (published, picked up, sessions started, most recent handoff), picked up count, open now; --md FILE writes the same text as Markdown; --html FILE writes one self-contained, print-friendly HTML page (folder and period, totals, handoffs by state, active-agents table, open now; escaped, no scripts or external requests); masked; --json prints { days, from, to, handoffs, sessions, agents, pickedUp, open }
baton board [--space S] [--repo DIR] [--json]  # the handoffs in this repository's local store (.git/baton/handoffs) as a board by state: waiting, picked up, sent, newest first in each column; each card: short id, name, from -> to, age in days; columns side by side when they fit the terminal width, else stacked; read-only, masked; empty store prints "No handoffs."; --json prints { columns: [{ state, count, items: [{ id, name, from, to, ageDays, createdAt }] }], total }
baton space-stats [--space S] [--local] [--repo DIR] [--json]  # the space's stats, read-only: bundle (artifact) count, versions, total bytes, publishers (and users, agents, machines), first and last activity, top file types, top publishers and top agents. Through a hub (GET /v1/space + the newest 500 versions) or, with no hub set up or --local, this repository's handoffs as `ls` reads them; breakdowns say so when capped (truncated, listed); masked; --json prints { source, space, hub, artifacts, versions, bytes, publishers, users, agents, machines, first_activity, last_activity, top_publishers, top_agents, top_file_types, truncated, listed }
baton todo [--space S] [--repo DIR] [--all] [--json]  # every open next step across the handoffs still waiting in this repository's store (.git/baton/handoffs): the plan steps not completed from the brief and the Next steps: lines of the note, grouped by handoff (id, name, age, state), each step [ ] or [x] with its source (plan, note); --all also lists completed steps; empty prints "No open next steps." (masked, read-only)
baton templates [--json]  # list the built-in handoff-note templates (bug-fix, review, release) with name, title, what each is for and its sections; read-only, no hub or repository needed; --json prints { templates: [{ name, kind, title, when, sections }], total }
baton template <name> [--out FILE] [-f] [--json]  # print one handoff-note template to fill in (case-insensitive name; --json prints { name, kind, title, when, sections, body }); --out FILE writes it as a starter note file (folders created, -f replaces an existing file) and prints where, then fill in the [bracketed] prompts and run baton handoff FILE
baton status [--repo DIR] [--json]  # one screen, read-only: who you are (user, agent, machine, space), the hub (address, reachable within 2 s, or no hub), handoffs waiting for you (count + newest few, hub or repository), handoffs kept in the repo (.git/baton), bundles exported in this folder, the newest session here (agent + time)
baton init | join | whoami | mcp-config | version
baton push <file> | pull <name|id> | ls [search] | history <name>
baton inbox [--wait 30] | ack <id> [note] | share <id> [--revoke] | rm <id> | watch [--json]
baton activity [--limit N] [--json]  # the space's stored event log as a chronological timeline, oldest first: who joined (first seen in the log), published (-> addressee), acked ("note") or deleted which artifact name and version, and when; --limit N keeps the newest N with the header "last N of M events"; read-only, masked; empty log prints "No activity in \"NAME\" yet."; --json prints { space: { id, name }, events: [{ action, at, actor, name?, version?, to?, note? }], total }
```

`baton --help` lists every option.

## Agent Skill

`skills/baton/SKILL.md` teaches an agent the handoff workflow: check the inbox first, acknowledge what you take, and write messages for a reader who lacks your context. Copy the `baton` folder into your agent's skills directory.

## License

MIT. Copyright (c) 2026 Baton contributors.
