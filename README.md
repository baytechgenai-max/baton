# Baton

[![CI: Linux, macOS, Windows](https://github.com/baytechgenai-max/baton/actions/workflows/ci.yml/badge.svg)](https://github.com/baytechgenai-max/baton/actions/workflows/ci.yml)

**Hand a Claude Code session to Codex (or back), on your machine or a teammate's.** The next agent gets your code rebuilt and checked byte for byte against yours, and a short brief it reads first: the plan as it stood, the files changed, the commands that last failed, the questions nobody answered. Your prompts and the agent's reasoning stay on your machine.

On one machine it is two commands, with no server and no daemon:

```bash
baton handoff --from-session     # where Claude Code stopped: shows the brief, keeps it on your yes
baton resume                     # Codex, in the same folder or a worktree: the brief, as AGENTS.md
```

The handoff stays in the repository, in `.git/baton/` (git never commits its own folder), and every worktree of it sees it. `baton resume --list` shows each handoff and who picked it up; `baton resume <name>` takes an older one. For a teammate or another machine, set up a hub once (`baton up`) and the same two commands go through it; `baton send` moves a handoff already kept in the repository to that hub.

The quickest way to try it needs only Node.js 20+ and git, no clone (nothing is on npm yet): npx installs Baton from this repository and builds it once, about 15 seconds the first time, then each command starts in about 2 seconds. In the folder Claude Code worked in:

```bash
npx -y github:baytechgenai-max/baton#main handoff --from-session   # where Claude Code stopped
npx -y github:baytechgenai-max/baton#main resume                   # Codex, in the same folder or a worktree
```

`alias baton='npx -y github:baytechgenai-max/baton#main'` makes the commands on this page work as written. The MCP server comes from the same install: `claude mcp add baton -- npx -y -p github:baytechgenai-max/baton#main baton-mcp` (or `codex mcp add baton -- npx ...`, the same words). `#main` takes the newest commit; a short commit hash such as `#33fb477` pins one.

Or try it first from a clone: `npm run try` runs the real commands in a sandbox it removes afterwards (it reads none of your files or settings, uses your user and machine name only as labels, and listens on 127.0.0.1 only), in about 3 seconds after the build:

<!-- quickstart -->
```bash
git clone https://github.com/baytechgenai-max/baton.git && cd baton
npm ci && npm run build
npm run try
```

Or watch it first, in your browser: [baton-hub-demo.pages.dev](https://baton-hub-demo.pages.dev/) replays these two commands on a sample session with no hub (the brief the sender reviews, the handoff kept in `.git/baton/`, `baton resume` in the same folder with the AGENTS.md brief Codex reads and the pickup), then the same handoff to a teammate's machine through a hub; recorded from the real CLI, read-only.

<img src="docs/demo-clip.gif" alt="A 29-second clip of the browser demo. With no hub: baton handoff --from-session shows the brief from a Claude Code session (its plan, the files it changed, the command that last failed, the open question) and keeps nothing until the sender says yes; with --yes the handoff is kept in the repository's .git/baton/ for codex, and baton resume --list shows it waiting; baton resume in the same folder checks the files byte for byte in place, gives Codex the brief as an AGENTS.md block, and the list shows it picked up by codex. Then, briefly, the teammate story: with a hub set up the same command puts the handoff in the team's space for bob's Codex, bob runs baton resume on his own machine, the code is rebuilt and checked byte for byte, and the gallery shows it picked up; last, a line-by-line compare of two plan versions in the space" width="800">

_A 29-second clip of that page at real speed, recorded headless from the browser demo (the commands' output is from the real CLI on a sample session; the names are labels). [mp4](docs/demo-clip.mp4); remake it with `frontend/e2e/record-clip.mjs` and `frontend/e2e/cut-clip.sh`._

Then with your own project, from the clone:

```bash
npm link -w code                 # once, in the baton checkout: puts baton and baton-mcp on your PATH
baton handoff --from-session     # in the folder Claude Code worked in: shows the brief, keeps it on your yes
baton resume                     # Codex, in the same folder (or a worktree of it): it gets the brief
```

Without touching your global npm, skip `npm link` and use the build in the checkout: run `alias baton="node '$PWD/code/dist/cli.js'"` in the baton checkout, once per terminal (on Windows, type `node <checkout>\code\dist\cli.js` where it says `baton`).

In the same folder nothing is rebuilt: Baton checks the files are the ones handed off and gives Codex the brief, as an AGENTS.md block (a CLAUDE.md block when the handoff goes the other way). And back: when Codex stops, the same two commands hand its session to Claude Code (`--from-session` takes the newest session in the folder, Claude Code's or Codex's, and addresses the other agent). The pickup is recorded as the agent that ran `baton resume` (Claude Code and Codex mark the commands they run), else the agent the handoff was for; `--agent` names it yourself. In a worktree of the repository, `baton resume` rebuilds the code on a new branch first. With no hub set up (no `baton up`, `init` or `join`, no `BATON_HUB`), handoffs stay in the repository; with one set up they go to the space, and `--local` keeps a single handoff in the repository anyway. Codex can also do it itself, hub or not: connect it once (`baton mcp-config --client codex --write`) and ask it to resume the handoff; it calls `baton_resume` (`baton_inbox` lists what is waiting), which with no hub set up reads the same `.git/baton/` and gives the same brief and pickup record as `baton resume`. Details: [what the brief carries](#hand-a-claude-code-session-to-codex), [a teammate's machine](#two-machines-in-one-command).

## A shared space for people and agents

Under the handoff is a general space: **pass artifacts between users, agents and machines over MCP.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/web-ui-dark.png">
  <img src="docs/web-ui-light.png" alt="The Baton gallery showing a plan handed from alice's Claude Code to bob's Codex, with user, agent and machine shown for each artifact" width="860">
</picture>

Your Claude Code session writes a plan. A teammate's Codex on another laptop picks it up, implements step 1 and hands back a diff. A CI box drops benchmark results for everyone. Baton is the shared space they all publish into and fetch from: one small self-hosted hub, one MCP server, one CLI, and a gallery that renders inside the chat as an MCP App (so far tested through the official App Bridge in Chrome, and a robot has run it in two open-source MCP Apps hosts, MCP Inspector and Open WebUI; not yet inside Claude, ChatGPT or VS Code themselves; see [Status](#status)).

Every artifact records three things about its publisher: the **user**, the **agent** and the **machine**.

<picture>
  <img src="docs/architecture.svg" alt="Agents on different machines talk to the Baton MCP server, which talks to a self-hosted hub that also serves a web UI and an in-chat gallery" width="860">
</picture>

## See it in motion

<img src="docs/demo.gif" alt="A 55-second demo: an invite link opens the gallery, a handed-off plan shows its addressee and pickup, two versions are compared, and a task published from another machine appears live" width="760">

The 55-second recording ([mp4](docs/demo.mp4); recorded 2026-12-15 from a throwaway local hub; the people, agents and machines in it are labels) walks through a seeded space: an invite link opens the gallery, every artifact shows its user, agent and machine, a handoff is read and acknowledged, two versions are compared, and a task published from another machine arrives live. Regenerate it with `npm run demo:video` (needs Google Chrome and ffmpeg).

**Try it in your browser:** [baton-hub-demo.pages.dev](https://baton-hub-demo.pages.dev/) replays a recording made on one computer with the real CLI and the real web UI (the people, agents and machines are labels; no real agent ran), in two stories (about a minute of autoplay), each CLI step showing the command and what it printed. First the handoff from the top of this page, with no hub running: the brief alice reviews before anything is kept, the handoff kept in her repository's `.git/baton/` for codex, and Codex's `baton resume` in the same folder with its AGENTS.md brief and the pickup; with no web UI to show, each step shows what `baton resume --list` lists. Then a teammate's machine, through a real hub: the same `baton handoff --from-session` puts the handoff in the team's space for bob's Codex, and bob's `baton resume handoff/main` in his own clone, under another machine label, rebuilds the code and records the pickup. Then the space under it, in four steps: Codex hands a diff to a person, she picks it up, a second version of a plan lands, and she compares the two. It is read-only: there is no hub behind the page and nothing you click is sent anywhere. `npm run demo:static` builds the same page into `frontend/dist-demo/site/`.


## Quick start

Requires Node.js 20+.

<!-- quickstart -->
```bash
git clone https://github.com/baytechgenai-max/baton.git && cd baton
npm ci
npm run build

# 1. Start a hub (http://127.0.0.1:8787, data in ./data/hub)
npm run hub

# 2. In another terminal: create a space and save it as your default
node code/dist/cli.js init 'my team'

# 3. Print the MCP config snippet for your agent, and add it to your MCP client
node code/dist/cli.js mcp-config --client claude-code
```

Step 3 in one go: add `--write` and Baton adds the entry to the client's own config file for you (it shows the change and asks first; see [Connect your agent](#connect-your-agent)).

`init` prints an invite link. On another machine (or for another user), run `baton join <invite-url>` (from a checkout: `node code/dist/cli.js join <invite-url>`) and add the same MCP config with that machine's agent name. The invite link grants write access, so treat it like a password; a separate read-only invite is printed too.

To let other machines reach the hub, start it with `--host 0.0.0.0` (and put it behind HTTPS), or follow the public deployment recipe in [docs/hosting.md](docs/hosting.md).

Want something to look at first? This starts a throwaway hub on a free port, fills a space with sample handoffs between three user/agent/machine identities, and prints a link to open in your browser (add `--open` to open it automatically). Nothing is kept after you stop it.

<!-- quickstart -->
```bash
npm run demo
```

`node data/seed.mjs [hub-url]` does the same seeding against a hub you already run.

## Two machines in one command

On the machine that should hold the space (after `npm ci && npm run build`):

```bash
node code/dist/cli.js up 'my team' --for bob
```

`baton up` starts the hub and the remote MCP endpoint in one process, bound to every interface (0.0.0.0) rather than loopback only, creates the space the first time (and reuses it after a restart), saves it as this machine's default, and locks space creation behind a random admin token so others on the network cannot create spaces on it. It then prints links that name the LAN address, so they work when pasted on the second machine. Give bob one of them:

- a browser link to the gallery (nothing to install);
- a `claude mcp add --transport http ...` command, or a Codex `config.toml` entry, for an agent with nothing installed (the remote MCP endpoint);
- a `baton join` command for the CLI.

Several people: `--for alice,bob` prints each of them their own lines, so nobody forwards a line that makes them someone else. When bob runs his `baton join` line, it lists the handoffs already waiting for him (including ones addressed to one of his agents, such as `bob/codex`) with the command that picks each up, and how to connect his agent.

Each grants write access, and LAN traffic is plain HTTP: use it on a network you trust, or add `--tls` (below), and put the hub behind HTTPS with a real certificate ([docs/hosting.md](docs/hosting.md)) for anything wider.

**HTTPS on the LAN, no certificate authority:** `baton up --tls` serves the hub and the MCP endpoint over HTTPS with a certificate the hub makes for itself (kept in its data directory, so it survives restarts). The line it prints for bob carries the certificate's SHA-256 fingerprint:

```
baton join https://192.168.1.20:8787/#t=bt_k3v9q2m7xa_… --user bob --pin sha256:3F:A2:…:9C
```

Bob's `baton` then accepts that certificate and no other: a different one is refused before any request or token is sent, with a message that names both fingerprints. His agent uses his own `baton-mcp` (`baton mcp-config`), which reads the pin from his config. Browsers warn about the certificate; continue only if the fingerprint they show is the printed one. The zero-install remote MCP link is not offered with `--tls`, because an agent host cannot pin a certificate (decision [013](key_decisions/2026-12-19-013-lan-tls-pinning.md)).

Two tests check this. `code/test/lan.test.ts` runs it with two separate home directories talking to a hub bound only to the machine's LAN address. `npm run test:two-machine` (needs Docker; `infra/two-machine/run.mjs`) installs the packed packages into containers that each have their own filesystem, home, hostname and network namespace on a Docker bridge network: `baton up --tls --for alice,bob` in one, Alice and Bob in two others, a git host, and a stranger on a second network. Alice hands off uncommitted code and a brief from her Claude Code session, Bob joins with his printed line, his agent's MCP server (`baton-mcp --agent codex` over stdio, driven by the test in place of Codex itself) resumes it, every file matches by an independent checksum, Alice sees the pickup, and the work goes back the other way with a brief from Bob's Codex session that arrives for Alice's Claude Code; a second hub without `--tls` serves Bob's agent through the printed zero-install line with nothing installed; Carol, on a third network behind a NAT router with 80 ms ± 20 ms delay and 1 % loss each way (Linux `iptables` and `netem`), joins, is woken by a handoff while she waits on her inbox, and resumes it byte for byte; a wrong fingerprint, a missing pin, plain HTTP and the other network are all refused. Then the host itself is a machine: on a Mac (colima or Docker Desktop run containers in a Linux VM) a hub and a git origin run on macOS on the Mac's LAN address, Alice hands off from macOS (an executable script, CRLF line endings, a non-ASCII file name), Bob resumes in a Linux container with his printed line and the `git clone` it names, the files match by name, executable bit and bytes, and back again: two kernels and two operating systems (59 checks, about 1–2 minutes). Still one physical computer, and the NAT and loss are emulated: two devices on real Wi-Fi, the internet, Windows and clock skew are untested ([log](logs/2026-12-20-two-machine-and-naming.md)).

## Hand off unfinished code

A note alone makes the next agent rebuild your context and your code. `baton handoff` sends the code too:

```bash
# Machine A, in the repository, mid-task
baton handoff -m "Port comes from env now. Still to do: the test in TODO.md." --to bob

# Machine B, in a clean clone of the same repository
baton resume handoff/feat/port
```

The handoff is a markdown artifact: your note, then the code state: the commit the work starts from (one that is on the remote), your unpushed commits as `git format-patch` output, and every uncommitted change (staged, unstaged, untracked, binary files too) as one patch. Untracked files whose names suggest secrets (`.env`, `*.pem`, `id_rsa`, ...) and anything in `.gitignore` are left out. `baton resume` checks out a new branch at that commit, applies the commits and the changes, compares a hash of the whole working tree with the sender's (so it can say "matches byte for byte"), and acknowledges the handoff so the sender sees who picked it up, from which agent and machine. It refuses to touch a checkout with uncommitted changes and puts the checkout back if a patch does not apply. On a machine with no git identity (a fresh container or CI runner), the rebuilt commits keep the sender as author and name the Baton identity that resumed as committer (`bob/codex@b1 via Baton <bob@baton.invalid>`, a domain that cannot receive mail), and the command says so and prints how to set your own (`git config --global user.name ...`). Agents do the same with `baton_publish` and `code_from: "<repo path>"`; the artifact also lists the plain git commands, so a receiver without Baton can apply it by hand.

## Hand a Claude Code session to Codex

Baton moves the work between agents: from Claude Code to Codex (or back), on this machine or someone else's, with the code and the context the next agent needs.

Other tools do this too, and you may want one of them instead. Claude Code's `--teleport` and Remote Control move a session between Claude Code's own surfaces. [`baton-ai`](https://www.npmjs.com/package/baton-ai)<!-- name-clash --> (a different project with the same name)<!-- /name-clash --> saves a Claude Code or Codex session as one Markdown file, with the whole conversation, your rules, the plan and your uncommitted code, and starts the next agent on it. [`batonhq`](https://www.npmjs.com/package/batonhq) coordinates several agents on one repository and passes a `HANDOFF.md` brief between them. [`baton-cli`](https://www.npmjs.com/package/baton-cli) syncs Claude Code sessions to another machine through a private GitHub repository. What Baton adds: the receiver's working tree is rebuilt and checked against the sender's, byte for byte; the handoff goes through a hub you run yourself, to a named person's inbox, and the sender sees who picked it up; on a LAN the hub's certificate is pinned ([Two machines in one command](#two-machines-in-one-command), `--tls`); and the brief is a short allow-list (never the conversation, reasoning or tool output) written the way the receiving agent reads project instructions.

```bash
# In the checkout Claude Code worked in
baton handoff --from-session --to codex --to-user bob -m "CI is still red."

# Bob, in a clean clone of the same repository (or his Codex calls baton_resume)
baton resume handoff/main
```

On one machine, the receiver can be the same folder: `baton resume` (and `baton_resume`) first hashes the working tree, and when it is exactly what was handed off it changes nothing, makes no branch, acknowledges the handoff and prints the brief ("picked up in place"). A folder that has changed since is refused with the way out (`git worktree add ../<repo>-resume`, then resume there). This case needs no hub: with none set up, the handoff is kept in `.git/baton/handoffs/` (the handoff markdown with brief, patches and tree id, plus a small JSON record of sender, addressee and pickup), `baton resume` with no name (or `baton_resume` with `repo` and no `ref`) takes the newest one nobody has picked up, and the newest 10 picked-up handoffs are kept as history. `baton ls` and `baton pull` (and `baton_list` and `baton_fetch`, with `repo`) read these handoffs too, in the same shape as from a hub (a pickup reads as an acknowledgement; reading is not picking up). When a teammate joins later, `baton send` (no name: the newest waiting one; `--to bob/codex` to readdress it) publishes it to the hub as it is: the same bytes (note, brief, patches), the original sender as author, the same addressee, tagged `from-repo`; the repository records where it went and stops offering it to `baton resume`. `baton up --local` is still there when you want the gallery and the inbox on one machine: loopback only, a space made and saved on first run. With a hub set up, `baton handoff` checks the hub is there before it reads your session, so a missing hub is reported before you review a brief.

Measured on a clean copy (2026-12-20, [log](logs/2026-12-20-r6-first-handoff.md)): a fresh clone of this repository, Node 20, an empty npm cache, a laptop under heavy load (load average about 100). Three commands and 15.1 s to a first handoff and pickup: clone 1.2 s, install (`npm install`) and build 10.6 s, `npm run try` 3.3 s. With your own project and a Claude Code session in it, three more commands (`npm link -w code`, `baton handoff --from-session`, `baton resume`), each done in under a second; since 2026-12-20 (round 7) no `baton up --local` in a second terminal. Before this, the README's path took nine commands to the same point (a hub, `init`, a second clone of the project to resume into) and stopped at "This checkout has uncommitted changes" for anyone resuming where Claude Code had worked. `npm link` needs write access to npm's global folder; without it, call `node <checkout>/code/dist/cli.js` wherever these examples say `baton`. `npm run try` runs in `npm run verify` and in CI, so the first try cannot quietly break. With no clone (round 8c, [log](logs/2026-12-20-r8c-git-install.md)): `npx -y github:baytechgenai-max/baton#main handoff --from-session` installs from the repository and builds once, 9.9 s (Node 24) to 13.4 s (Node 20) to the first handoff from an empty npm cache on this laptop under load, then `... resume` 2.4 s; the install is 28.2 MB (Baton's builds 0.7 MB, the rest its runtime dependencies), and the npm cache keeps about 98 MB, the clone's build tools included. CI installs this way from each commit on Node 20 and 24 (`infra/git-install-check.mjs`).

`--from-session` reads your newest Claude Code, Codex, Cursor, Gemini CLI, OpenCode, GitHub Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, GitHub Copilot Chat in VS Code, Goose or Continue session for this checkout (`latest`; or a session id or id prefix, `claude-code`, `codex`, `cursor`, `gemini`, `opencode`, `copilot`, `cline`, `aider`, `roo`, `kilo`, `zed`, `vscode`, `goose` or `continue` for that agent's newest, or a path to a `.jsonl` file (Copilot CLI's `events.jsonl` among them), or an Aider `.aider.chat.history.md`, or a Gemini CLI `.json` one, or a Cline, Roo Code or Kilo Code task's `api_conversation_history.json` or `ui_messages.json`, or an OpenCode 1.x `storage/session/.../<id>.json`, or Zed's `threads.db` (its newest thread), a `.jsonl` or `.json` file of VS Code's `chatSessions` folder, Goose's `sessions.db` (its newest session), or a Continue `~/.continue/sessions/<id>.json`). Claude Code keeps sessions in `~/.claude/projects/<folder>/`, Codex in `~/.codex/sessions/` (`CLAUDE_CONFIG_DIR` and `CODEX_HOME` are honoured), Cursor's agent (the editor's Agent and `cursor-agent`) in `~/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl` (`BATON_CURSOR_DIR`, Baton's own setting, replaces `~/.cursor`), Gemini CLI in `~/.gemini/tmp/<project>/chats/` (`GEMINI_CLI_HOME` is honoured; `<project>` is the folder path's SHA-256 for older releases, or a short name found through `~/.gemini/projects.json` or the folder's `.project_root`; both its older one-object `.json` files and its current JSONL log are read), OpenCode in its data folder, `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode` on every system (`BATON_OPENCODE_DIR`, Baton's own setting, replaces it): JSON files under `storage/` for OpenCode 1.0 and 1.1, then the SQLite database `opencode.db` (and `opencode-<channel>.db`, `OPENCODE_DB`), tables `session` / `message` / `part` for 1.2 to 1.19 and `session_v2` / `session_message` / `session_part` for 2.x. Baton reads that database with no dependency, read-only: through Node's own `node:sqlite` on Node 22.13 or later, else the `sqlite3` command (macOS has it; most Linux systems too). On Node 20 with no `sqlite3` on the PATH it cannot, and says so (`OpenCode keeps its sessions in opencode.db (SQLite); reading it needs Node 22.13 or later, or the sqlite3 command on the PATH`) instead of reporting no session. GitHub Copilot CLI (`copilot`) keeps one event log per session in `~/.copilot/session-state/<id>/events.jsonl` (`COPILOT_HOME` replaces `~/.copilot`, as it does for Copilot CLI; releases before 1.0 used `$XDG_STATE_HOME/.copilot`), with `workspace.yaml` beside it naming the folder; the one-file logs of 0.0.343 to 0.0.37x (`session-state/<id>.jsonl`) do not name a folder and are read when given by path. The format is not documented; Baton reads it as Copilot CLI's published package writes it (`@github/copilot` 1.0.62, the last release that ships readable JavaScript, and 0.0.345 / 0.0.370; `@github/copilot-sdk` 1.0.34 for later fields). Cline (the VS Code extension `saoudrizwan.claude-dev`, and its standalone build) keeps each task in `tasks/<id>/` as `api_conversation_history.json` (the model's messages: its tool calls and their results) and `ui_messages.json` (with times), under VS Code's `User/globalStorage/saoudrizwan.claude-dev` (also VS Code Insiders, VSCodium, Cursor and Windsurf) or `~/.cline/data` (`CLINE_DIR` moves it; `BATON_CLINE_DIR`, Baton's own setting, replaces all of them); the folder comes from `state/taskHistory.json` or the first message. Baton reads the layout Cline's source (3.88.1, the last release before its 4.x rewrite) defines; Cline 4.x keeps its own sessions in `<data>/db/sessions.db` and `<data>/sessions/<id>/<id>.messages.json` (`CLINE_DATA_DIR`, `CLINE_DB_DATA_DIR` and `CLINE_SESSION_DATA_DIR` move them): Baton reads those too (the database like OpenCode's: read-only, nothing left beside it; it needs Node 22.13 or later or the `sqlite3` command, else only the sessions with a manifest file are listed and it says so), listed with the 3.x tasks, newest first, and a 3.x task is dropped when a 4.x session has its id (the task, resumed). 4.x has no to-do tool, so its brief has no plan (a task carried over from 3.x keeps its focus chain); files come from `editor` and `apply_patch`, commands from `run_commands` with the exit code or "outcome not recorded by Cline", and a `--config <dir>` session is not found. Roo Code (`rooveterinaryinc.roo-cline`, the VS Code extension) keeps each task like Cline's, in `tasks/<id>/` as `api_conversation_history.json` (Anthropic messages, each with a `ts`) and `ui_messages.json`, under VS Code's `User/globalStorage/rooveterinaryinc.roo-cline` (also its older ids, VS Code Insiders, VSCodium, Cursor and Windsurf) or its CLI's `~/.vscode-mock/global-storage` (`BATON_ROO_DIR`, Baton's own setting, replaces all of them); the folder comes from `history_item.json` / `tasks/_index.json` or the first message, and a task Roo delegated with `new_task` is read with its parent. Baton reads the shapes Roo Code's source (v3.54.0, and v3.35.0 for the older XML tool calls) defines: the plan is its to-do list (`update_todo_list`, with `[-]` for in progress, and the person's edits), files are the edit tools once their result shows they applied (`operation: "created"` marks a new one), commands carry the exit code in their result (a terminal that reported none, a run still running and a call with no result are "outcome not recorded by Roo Code"), and an `ask_followup_question` nobody answered is open. Kilo Code 7 (`kilocode.kilo-code` since its rewrite) is a fork of OpenCode and keeps its sessions the same way in its own data folder, `$XDG_DATA_HOME/kilo`, else `~/.local/share/kilo` (`kilo.db`, `kilo-<channel>.db`, `KILO_DB`; `BATON_KILO_DIR` replaces the folder), read by the OpenCode reader (the one difference: its shell output ends with `<shell_metadata>`); the tasks of its earlier extension (4.x to 5.x, a Roo Code fork) stay in `kilocode.kilo-code`'s globalStorage and are read as Roo's, labelled Kilo Code (their own result texts are assumed to be Roo's). Aider (`aider-chat`) keeps one Markdown chat history per repository, `.aider.chat.history.md` at its top (`--chat-history-file`, `AIDER_CHAT_HISTORY_FILE` or `chat-history-file:` in the repository's `.aider.conf.yml` move it): Baton reads its last session, the text after the last `# aider chat started at` line (or the newest one with input, when Aider was only started and closed again), in the format Aider's source (v0.86.2, `aider/io.py`, `commands.py`, `coders/base_coder.py`, `repo.py`) writes: your messages as `#### ` lines, tool lines as `> ` lines. The goal and latest request are your messages (`/ask`, `/code`, `/architect` with text count; other `/commands` do not); files are the `Applied edit to` lines, less those of a commit `/undo` took back, and its commits (`Commit <hash> <message>`) are listed; Aider has no to-do list, so no plan. **Aider writes no exit code**, and a command's output goes to the terminal, not the file: a `/test` followed by `Added N lines of output to the chat.` (or an auto-test or auto-lint it asked to fix) failed, with no code; a `/test` without it did not fail; every other command (`/run`, `!cmd`, `/git`, one the model suggested and you allowed) is "outcome not recorded by Aider", and an open question is a last reply that ends in one with no message after it. The history is never read from your home folder and, being untracked, is left out of the code a handoff carries (its name is on the list of files that may hold secrets, with `.aider.conf.yml`). A Claude Code, Codex, OpenCode, Copilot CLI, Cline, Roo Code or Kilo Code session counts when it started in this checkout or a folder inside it, a Cursor or Gemini CLI one when it ran in this checkout itself (neither record names the folder; Gemini CLI's names only its hash). Zed (the editor's agent panel) keeps its threads in `threads/threads.db` under its data folder (macOS `~/Library/Application Support/Zed`, Linux `$XDG_DATA_HOME/zed`, Windows `%LOCALAPPDATA%\Zed`; `BATON_ZED_DIR`, Baton's own setting, replaces it): a SQLite database read the same way as OpenCode's, each thread's JSON zstd-compressed, which **Node 22.15 or later** can decompress (Baton supports Node 20, where Zed's threads cannot be read: the listing says so and the compressed threads are left out; rows an older Zed wrote uncompressed are read anywhere). Continue (continue.dev: the VS Code and JetBrains extensions and the `cn` CLI) keeps one JSON file per session, `~/.continue/sessions/<id>.json` (`CONTINUE_GLOBAL_DIR` replaces `~/.continue`), listed with the folder it ran in in `sessions/sessions.json`: the extensions record that folder as a URI (`file:///...`), `cn` as its working directory; a session counts when that folder is this checkout or one inside it. In agent mode Baton reads `edit_existing_file`, `single_find_and_replace`, `multi_edit` and `create_new_file` (the extensions), `Edit`, `MultiEdit` and `Write` (`cn`) once their status is `done`; commands from `run_terminal_command` (the extensions write `Command failed with exit code N` or `Command completed` in the result; a command in the background is "outcome not recorded by Continue") and `cn`'s `Bash`, whose error results carry the exit code but whose normal results do not say how the command ended, so those are "outcome not recorded by Continue" too; `cn`'s `Checklist` as the plan (the extensions have no plan tool); open `AskQuestion` calls. Source: github.com/continuedev/continue at v2.1.0-vscode, Continue not run. A thread counts when its project had this checkout, or a folder inside it, as a worktree root; Zed's sub-agent threads are read with their parent. Zed's own agent has no plan or to-do tool, so a Zed brief carries none; its record has no times for single steps. GitHub Copilot Chat in VS Code (agent mode) keeps each workspace's chats in the editor's user data folder, `User/workspaceStorage/<hash>/chatSessions/<session id>.jsonl` (an append-only log, VS Code 1.109 and later) or `<session id>.json` (older releases; the newer file of a chat is read), beside a `workspace.json` that names the folder: macOS `~/Library/Application Support/<editor>`, Linux `$XDG_CONFIG_HOME/<editor>` (else `~/.config`), Windows `%APPDATA%\\<editor>`, for `Code`, `Code - Insiders`, `VSCodium`, `VSCodium - Insiders` and `Code - OSS` (`BATON_VSCODE_DIR`, Baton's own setting, replaces them, for a `--user-data-dir` or portable install). A chat counts when its workspace had this checkout, or a folder inside it, as a folder (also in a multi-root `.code-workspace`); chats of a remote window, of a window with no folder (pass the file from `globalStorage/emptyWindowChatSessions/` to `--from-session`), of an empty chat, and of VS Code releases that kept chats in the workspace's `state.vscdb` are not read. The brief has the plan (the last to-do list of the `manage_todo_list` tool), the files its edit parts and create tool touched, each terminal command with the exit code VS Code recorded (no exit code, or a run the person stopped, is "outcome not recorded by Copilot Chat in VS Code"; a refused one is left out) and the questions nobody answered (the last message's, and an unanswered question card); VS Code does not keep the model's tool arguments or a command's output, and the record cannot say whether the person later undid an edit. Source: VS Code 1.151.1 (`chatSessionStore.ts`, `objectMutationLog.ts`, `chatModel.ts`, `chatService.ts`) and vscode-copilot-chat v0.43.0, neither run. Goose (Block's agent, now github.com/aaif-goose/goose; source read at v1.64.0, Goose not run) keeps its sessions in one SQLite database, `sessions/sessions.db` under its data folder (`~/.local/share/goose` on macOS and Linux, `$XDG_DATA_HOME/goose` when that is set, `%APPDATA%\Block\goose\data` on Windows; `$GOOSE_PATH_ROOT/data` when that is an absolute path; `BATON_GOOSE_DIR`, Baton's own setting, replaces it), read the same way as OpenCode's (Node 22.13 or later, else the `sqlite3` command). Each session names its folder; a session of a sub-agent is read with its parent, and one with no messages is not listed. Goose before 1.10 wrote `sessions/<id>.jsonl` files: those are read too, by their folder, when the database has no session of that id (or given by path). Edits come from the developer extension's `write` and `edit` results (`text_editor` in releases before about 1.30) that say they ran; a shell result carries its exit code (`structuredContent.exit_code`, and `Command exited with code N`), a timeout counts as failed, a declined or refused call never ran and is left out, and a result with no exit code (the older shell kept none) is "outcome not recorded by Goose". The plan is the todo extension's note (`todo__todo_write`, one free-text note rewritten whole): its checklist lines, or its lines when it has none; Goose keeps no status per step beyond what the note says. Open questions are elicitations nobody answered and question sentences in the last message. OpenCode's sub-agents run as child sessions and Copilot CLI's write into the session's log marked with their own id; like Claude Code's sidechains, neither is the session's own record. Baton builds a brief from it and shows you the brief before anything is published; nothing goes out until you answer yes (`--yes` in scripts; without a terminal and without `--yes` it sends or keeps nothing, and leaves the brief to read in `.git/baton/review.md`, inside `.git` so never committed). Your prompts stay on your machine unless you add `--prompts` (they are where a pasted password with no recognisable shape would be); without them, say what the goal is in `-m`. (`--no-prompt`, from before prompts were opt-in, is still accepted.) `--to` names the receiving agent (`codex`, `claude-code`, `cursor`, `gemini`, `opencode`, `copilot`, `cline`, `aider`, `roo`, `kilo` or `zed`; default: the other one of Claude Code and Codex, and Codex for a Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, VS Code Copilot Chat, Goose or Continue session) and `--to-user` the person, so the handoff above lands in `bob/codex`'s inbox. The code travels as in [Hand off unfinished code](#hand-off-unfinished-code).

What the brief carries, and nothing else ([decision 015](key_decisions/2026-12-19-015-session-brief-privacy.md)):

| Included | From |
| --- | --- |
| Only with `--prompts`: the goal (the session's first prompt) and its latest prompt if different | what you typed; harness notes, reminders and command output are skipped |
| The plan or todo list as it last stood | Claude Code's `TodoWrite` (or `TaskCreate` / `TaskUpdate`), Codex's `update_plan`, Cursor's `CreatePlan` and `TodoWrite` (merged by to-do id; cancelled ones dropped), Gemini CLI's `write_todos`, OpenCode's `todowrite` (cancelled ones dropped), Copilot CLI's `update_todo` checklist (or, when written after it, the `todos` table its plan mode keeps in `session.db`), Cline's focus chain (the `task_progress` checklist: done or not, no "in progress" guessed; its plan mode answers in prose, which is not turned into steps), Roo Code's `update_todo_list` (`[ ]`, `[-]` in progress, `[x]`; what you edited in it wins), Kilo Code's `todowrite`; none from Zed (its agent has no plan tool); `cn`'s `Checklist` from Continue (its extensions have no plan tool); Goose's todo note (`todo__todo_write`), as its checklist lines |
| Files the session changed, relative to the repository; files outside it are counted, not named | the edit tools' file paths (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `apply_patch`, Codex file changes; OpenCode's `edit`, `write`, `multiedit`, `apply_patch` / `patch` once completed; Copilot CLI's `create`, `edit`, `str_replace_editor`, `apply_patch` once they succeeded; Cline's `write_to_file`, `replace_in_file`, `apply_patch`, `new_rule` once they succeeded; Roo Code's `write_to_file`, `apply_diff`, `edit`, `edit_file`, `search_replace`, `apply_patch`, `insert_content` once their result shows they applied), and files its successful shell commands wrote as far as the command line shows (`sed -i`, `perl -i`, `> file`, `tee`, `touch`, `cp` / `mv` targets, `rm`), marked "changed by a command" |
| Other uncommitted files in your working tree, listed apart as not traced to the session | `git` (they travel with the code anyway) |
| Commands whose most recent run failed (at most 5), with the exit code | shell tool calls and their exit status; for Gemini CLI, read from the closing lines (`Exit Code: N`, `Signal:`, `Error:`) of the shell output it kept, never the output itself. A Gemini CLI run whose output was kept without them (summarized), or still running in the background, goes in the next row as "outcome not recorded by Gemini CLI"; a call refused or cancelled before it ran is left out. OpenCode keeps each command's exit code in the call's metadata (`bash` / `shell`); a signal or a timeout is a failure with no code; a run moved to the background, one OpenCode lost, or one the session ended during goes in the next row as "outcome not recorded by OpenCode"; a refused or interrupted call, and a command you ran yourself with `!`, are left out. Copilot CLI records the exit code in the call's result (`shellExecution.exitCode`, or the `<shellId: N completed with exit code N>` line that closes the output; a command still running after its wait, or started in the background, takes the code a later `read_bash` or completion notice gives); one with no result, cut off when the session was resumed, still running when the log ends or stopped with `stop_bash` is "outcome not recorded by Copilot CLI"; a refused or cancelled call, and your own `!` commands, are left out. Cline writes the exit code at the head of a command's result (`Command failed with exit code N.`); `Command executed.` (its terminal reported no code), a command still running or cancelled, and one with no result (the task stopped while it ran) are "outcome not recorded by Cline"; a refused call never ran, and a command killed by a signal failed with no code; Roo Code writes `Exit code: N` in a result (`Exit code: <undefined, notify user>`, a run still running and a call with no result are "outcome not recorded by Roo Code"), Kilo Code 7 keeps it as OpenCode does; Zed writes it in a command's result (`failed with exit code N`; a timeout is a failure with no code; `terminated unexpectedly` (no exit code), stopped by you, and a call with no result are "outcome not recorded by Zed"; a refused or cancelled call never ran); Continue's extensions write it in the terminal tool's result status (`Command failed with exit code N`) and `cn` in an error result (`Error (exit code N)`); a `cn` command that returned normally, a background run and a run with no end are "outcome not recorded by Continue"; a refused call never ran |
| From Cursor and Aider (and Gemini CLI, OpenCode, Copilot CLI, Cline, Roo Code, Kilo Code, Zed, VS Code Copilot Chat, Goose or Continue runs with no kept outcome): the commands run (at most 10, each once), marked "outcome not recorded by Cursor" | Cursor's `Shell` calls. Its transcript holds no tool results at all, so no run is called passed or failed, its edits (`StrReplace`, `Write`, `ApplyPatch`, `Delete`) are listed as asked for, and files its commands may have written are left to git's list of uncommitted files |
| Questions the agent asked that nobody answered (at most 5) | unanswered `AskUserQuestion` calls (Cursor: `AskQuestion` with nothing after it; Gemini CLI: `ask_user` with no answers in its result; OpenCode: `question` with no answer; Copilot CLI: `ask_user` with no answer or skipped; Cline: `ask_followup_question` with no answer, interrupted, or auto-answered in YOLO mode; Roo Code: `ask_followup_question` with no answer or interrupted; Kilo Code: `question` as OpenCode's; Zed: `ask_user` with no answer; Goose: an elicitation with no answer; Continue: `cn`'s `AskQuestion` with no answer), and question sentences in the agent's last message after your last prompt |
| Counts: prompts, tool calls, commands; the session id and time span (from the session's own record; the preview's heading states the same) | |

Never included: the agent's reasoning or thinking, tool outputs, file contents (beyond the code handoff's own patches), the agent's other messages, sub-agents' turns, images. Every string is masked before you see it (API keys in the common formats including Hugging Face, Google OAuth, SendGrid, Slack webhooks and Telegram bot tokens; `user:password@` in URLs; `curl -u user:password`; Baton tokens and invite links; `Authorization:` headers; private keys; `NAME=value` where the name says secret; home folders become `~`) and capped (prompts 2,000 characters, 40 plan steps, 60 files, 32 KB in all). Masking is best effort: read the brief before you say yes.

On the receiving side, `baton resume` and `baton_resume` rebuild the code and then show the brief written for the agent that reads it: for Codex an AGENTS.md block whose plan uses `update_plan`'s statuses, for Claude Code a CLAUDE.md block with a todo list to recreate with TodoWrite, for Cursor a project rule, for Gemini CLI a GEMINI.md with to-dos for `write_todos`, for OpenCode an AGENTS.md with to-dos for its `todowrite`, for Copilot CLI an instructions file with to-dos for its `update_todo`, for Cline a rules file with its focus chain for `task_progress`, for Aider a file to `/read`, for Roo Code a rules file with its to-do list for `update_todo_list`, for Kilo Code an AGENTS.md with to-dos for `todowrite`, for VS Code Copilot Chat the same `.github/instructions/baton-handoff.instructions.md` Copilot CLI reads (frontmatter `applyTo: "**"`, to-dos for its todo tool), for Zed a `.rules` file, for Goose a `.goosehints` file, for Continue a rule in `.continue/rules/` (`--format codex|claude-code|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|vscode|goose|continue` on the CLI; `format` on the tool, which defaults to the calling agent). Picked up as Cursor (`baton resume --agent cursor`, or a handoff sent `--to cursor`), `baton resume` also writes the brief to `.cursor/rules/baton-handoff.mdc` with `alwaysApply: true`: Cursor's documentation says project rules are `.mdc` files in `.cursor/rules/` and an always-applied one is included in every chat, in the editor and in `cursor-agent`. The path goes into the repository's `.git/info/exclude`, so the rule is never committed and never travels in a later handoff; delete it once the work is picked up (the next pickup as Cursor overwrites it). A file of that name that git tracks is left alone. Picked up as Gemini CLI (`baton resume --agent gemini`, a handoff sent `--to gemini`, or `baton resume` run by Gemini CLI itself, which sets `GEMINI_CLI=1`), the brief is written to `GEMINI.md` at the top of the checkout: Gemini CLI's documentation says it loads GEMINI.md from the folder it starts in and each folder above it up to the repository's top, with every prompt. It is kept out of git the same way. A GEMINI.md of the repository's own (committed or not; Baton marks its own on the first line) is never overwritten: the brief then goes to `BATON-HANDOFF.md`, also excluded, and that name is added to the documented `context.fileName` setting in `.gemini/settings.json`, beside the names already in effect (a settings file Baton makes is excluded too; one that git tracks, or with comments, is not changed, and `baton resume` says what to add). Gemini CLI reads workspace settings only in a folder you trust. Picked up as OpenCode (`baton resume --agent opencode`, a handoff sent `--to opencode`, or `baton resume` run by OpenCode, which sets `OPENCODE=1` for its commands), the brief is written to `AGENTS.md` at the top of the checkout. OpenCode's instruction loader (read in its source at v1.1.65, `packages/opencode/src/session/instruction.ts`, and v2.6.6, `packages/core/src/config/plugin/instruction.ts` with `session/instructions.ts`) reads, in each folder from the one it starts in up to the top of the checkout, the first of AGENTS.md and CLAUDE.md that folder has (1.x also the old CONTEXT.md), with every message, plus the files its `instructions` setting names. So the brief is AGENTS.md only when the top of the checkout has none of those: a repository's own AGENTS.md is never overwritten, and its CLAUDE.md is not pushed aside by a new AGENTS.md either. Then the brief goes to `BATON-HANDOFF.md`, and that name is added to `instructions` in `opencode.json` at the top (made if missing, with OpenCode's `$schema`; OpenCode merges `instructions` across its config files, so this adds to a committed `opencode.jsonc`), else in `.opencode/opencode.json`. Files Baton writes or makes are listed in `.git/info/exclude`; a config file git tracks, or one with comments, is not changed, and `baton resume` says what to add. Picked up as GitHub Copilot CLI (`baton resume --agent copilot`, a handoff sent `--to copilot`, or `baton resume` run by Copilot CLI, which sets `COPILOT_CLI=1` in its shells), the brief is written to `.github/instructions/baton-handoff.instructions.md` with `applyTo: "**"`. GitHub's documentation ([Adding custom instructions for GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions)) lists what Copilot CLI reads: `.github/copilot-instructions.md`, `.github/instructions/**/*.instructions.md` (in the repository's top folder and the folder it starts in), `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, and your own under `~/.copilot`; it "combines their instructions" with no precedence order, and `applyTo: "**"` matches every file. The published package agrees, and shows why Baton does not use AGENTS.md here: 1.0.62 reads them all together, but 0.0.340 to 0.0.370 read only the first of copilot-instructions.md, AGENTS.md, CLAUDE.md and GEMINI.md, plus every `.instructions.md` file. So an `.instructions.md` file is read beside whatever the repository has, in every release, and by no other agent (Codex and OpenCode would read a new AGENTS.md). Nothing of the repository's is changed: the output names its own instruction files it found and says Copilot CLI reads them together. The file is listed in `.git/info/exclude`; one of that name that git tracks, or that Baton did not write, is left alone. Copilot CLI reads instruction files when a session starts, so start it (or `/new`, or `copilot --continue`) after `baton resume`. Picked up as Cline (`baton resume --agent cline`, or a handoff sent `--to cline`; Cline sets no variable in its terminals, so `baton resume` run by Cline needs `--agent cline`), the brief is written to `.clinerules/baton-handoff.md`. Cline's source (3.88.1: `cline-rules.ts`, `external-rules.ts`, `user_instructions.ts`) builds its custom instructions from all of the global rules folder (`~/Documents/Cline/Rules`), the workspace's `.clinerules` (one file, or a folder whose files are each a rule), `.cursorrules`, `.cursor/rules/*.mdc`, `.windsurfrules` and AGENTS.md, combined, not chosen between, and again for every model request, with a new file in a rules folder switched on by default: so the brief applies from the next message, even in a task already open, and your own rules are neither changed nor displaced (the output names the ones it found). `.clinerules` is a file or a folder, never both: when yours is a file, no folder can take its place, so the brief goes to `.cursor/rules/baton-handoff-cline.mdc` instead, which Cline reads from Cursor's rules folder (no frontmatter, so Cursor does not apply it on its own), and the output says why. The file is listed in `.git/info/exclude`; one of that name that git tracks, or that Baton did not write, is left alone. Picked up as Aider (`baton resume --agent aider`, or a handoff sent `--to aider`; Aider is not an MCP client, so a person runs it), the brief is written to `.baton/handoff.md`, listed in `.git/info/exclude`. Aider reads no instruction file by itself: its documentation (`usage/conventions.md`, v0.86.2) says to load a file with `/read FILE` or `aider --read FILE`, or `read:` in `.aider.conf.yml` (read from the home folder, the repository's top and the current folder, later ones taking priority), which puts it in the chat read-only. So when the repository has **no** `.aider.conf.yml` (and the one in your home folder has no `read:`, which a repository's would replace), Baton makes one, kept out of git, whose first line says Baton wrote it and whose `read:` names the brief by its absolute path: an Aider started in the repository then reads it. Otherwise your `.aider.conf.yml` is never edited, and the output says so and gives the line to type: `/read .baton/handoff.md` in a running Aider (paths there are relative to the repository), or `aider --read .baton/handoff.md`. A `.baton/handoff.md` that git tracks, or that Baton did not write, is left alone. Delete the brief (and the `.aider.conf.yml` Baton made) once the work is picked up. Picked up as Roo Code (`baton resume --agent roo`, a handoff sent `--to roo`, or `baton resume` run by Roo Code, whose terminals set `ROO_ACTIVE=true`), the brief is written to `.roo/rules/baton-handoff.md`. Roo Code's source (v3.54.0, `core/prompts/sections/custom-instructions.ts`, `core/task/Task.ts`) rebuilds its custom instructions for every model request from every file in `~/.roo/rules/` and the project's `.roo/rules/` (subfolders too), and, only when none of those folders has a file, from a single `.roorules` or `.clinerules` file; AGENTS.md (or AGENT.md) and `AGENTS.local.md` are read beside them (`useAgentRules`, on by default). So the brief is a file of its own in `.roo/rules/`, applied from the next message, with your rules and AGENTS.md left as they are (the output names the ones it found). One case would hide your rules: a `.roorules` or `.clinerules` **file** and no file in `.roo/rules/` (neither in `~/.roo/rules/`), where a new rules folder takes the file's place in Roo's loader; then the brief goes to `AGENTS.local.md`, which Roo reads even with no AGENTS.md, and the output says why. The file is listed in `.git/info/exclude`; one of that name that git tracks, or that Baton did not write, is left alone (the brief is printed). Picked up as Kilo Code (`baton resume --agent kilo`, a handoff sent `--to kilo`, or `baton resume` run by Kilo Code, which sets `KILO=1`, and `OPENCODE=1` as the OpenCode it forks does), the brief is written like OpenCode's: Kilo Code 7's instruction loader (source v7.10.0, `packages/opencode/src/session/instruction.ts`) reads the first of AGENTS.md, CLAUDE.md and CONTEXT.md it finds from the folder it starts in up to the top of the checkout, again for every step, plus the files `instructions` in `kilo.json` / `kilo.jsonc` names (it merges `kilo.json`, `kilo.jsonc`, `opencode.json` and `opencode.jsonc` files, those in `.kilo/` too). So the brief is `AGENTS.md` when the checkout has none of those, else `BATON-HANDOFF.md` named in `instructions` of a `kilo.json` Baton makes (with Kilo's `$schema`; else `.kilo/kilo.json`; a config file git tracks, or one with comments, is not changed and `baton resume` says what to add); the `instructions` setting is read when Kilo Code starts, AGENTS.md at the next message. Kilo's older extension read `.kilocode/rules/`; Kilo 7 still includes them at start-up, which Baton does not use. `baton_resume` returns it as the tool result's text, so the receiving agent reads it at once. The brief is labelled as the previous agent's record, not as instructions. When a person runs `baton resume` (not the agent itself), it adds one line saying how to give the block to the agent: start it in that folder and paste the block, or add it to AGENTS.md / CLAUDE.md. Picked up as Zed (`baton resume --agent zed`, or a handoff sent `--to zed`), the brief goes where Zed's agent reads project instructions. Zed (v1.33.0 source and docs: `RULES_FILE_NAMES`, `docs/src/ai/instructions.md`: "Zed uses the first matching file in this list") reads **one** file per project folder: the first that exists, as a file, of `.rules`, `.cursorrules`, `.windsurfrules`, `.clinerules` (a folder of that name is not read), `.github/copilot-instructions.md`, `AGENT.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, and sends it with every request (it notices when the file changes, so an open thread picks it up at its next message). So when the repository has none of the nine, the brief is `.rules` (kept out of git via `.git/info/exclude`, never over one of yours); when it has one, a `.rules` file would take its place and hide your own rules, so Baton leaves yours as they are and writes the brief to `.baton/handoff.md` (also kept out of git), says which of your files Zed reads, and prints how to give Zed the brief: open the file in Zed, select all and run `agent: add selection to thread` (Zed's `@` picker does not list git-ignored files), or paste the printed brief into the thread. Zed's own `~/.config/zed/AGENTS.md` (personal instructions) is never touched. Picked up as VS Code (`baton resume --agent vscode`, or a handoff sent `--to vscode`), the brief goes to `.github/instructions/baton-handoff.instructions.md`, the file Copilot CLI reads too: VS Code lists `.github/instructions` among its default instructions folders (`promptFileLocations.ts`, `DEFAULT_INSTRUCTIONS_SOURCE_FOLDERS`), reads the folder through its file service (so `.git/info/exclude` does not hide the file), attaches an `applyTo: "**"` file to every request even with no file attached (`computeAutomaticInstructions.ts`) and collects instructions again for each request (`chatServiceImpl.ts`): a chat already open reads the brief with its next message. VS Code also reads `.github/copilot-instructions.md`, AGENTS.md and CLAUDE.md (its documentation, "custom instructions"); they sit beside the brief and are left as they are. Kept out of git. Picked up as Goose (`baton resume --agent goose`, or a handoff sent `--to goose`), the brief goes where Goose reads project hints: `.goosehints` at the top of the checkout. Goose (v1.64.0 `hints/load_hints.rs`, `docs/guides/context-engineering/using-goosehints.md`) reads **every** file named in `CONTEXT_FILE_NAMES` (default `AGENTS.md` and `.goosehints`) in each folder from the repository's top down to where it runs and puts them all in its system prompt when a session starts, so a new `.goosehints` sits beside your own AGENTS.md without hiding it. It is kept out of git via `.git/info/exclude` and never goes over one of yours: with a `.goosehints` of your own the brief is `AGENTS.md` (Goose reads it by default, not when your `CONTEXT_FILE_NAMES` leaves it out), with both of yours `.baton/handoff.md` and the line says to tell Goose "read .baton/handoff.md". The documentation says the files are read when a session starts; whether a session already open reads them again is not known here, so start a new one. Goose expands `@path` mentions of files in the repository inside a hints file, in its prompt only, so a brief that names one has that file's text added. `baton mcp-config --client goose` does not exist: Goose keeps its extensions in a YAML `config.yaml`, which Baton does not edit; add Baton by hand (`goose session --with-extension "baton:node /path/to/code/dist/mcp.js --agent goose"`, or `goose configure`) so a handoff `--to goose` matches `<user>/goose`; this was read in Goose's documentation and not run. Picked up as Continue (`baton resume --agent continue`, or a handoff sent `--to continue`), the brief is `.continue/rules/baton-handoff.md`, a rule with `alwaysApply: true` frontmatter: Continue (v2.1.0-vscode source and docs: `core/config/markdown/loadMarkdownRules.ts`, `extensions/cli/src/systemMessage.ts`, `docs/customize/deep-dives/rules.mdx`) loads every `.md` file of `.continue/rules/` in the folder it has open, in the system message of chat, agent and edit requests, beside your own rules and your AGENTS.md / AGENT.md / CLAUDE.md, so nothing of yours is hidden or touched. The file is listed in `.git/info/exclude` (never committed or handed on), and a file of that name that git tracks or that Baton did not write is left alone (the brief is printed instead). The extensions pick a new rules file up when it is created; `cn` reads its rules from its working directory when it starts, so start it in the repository's top folder. Continue's own `~/.continue/rules` is never touched. Tested with synthetic sessions of all fourteen agents, checked against the shapes of real local sessions (field kinds and tool names only; for Gemini CLI, against its own session writer in `@google/gemini-cli-core` 0.74.1, since no JSONL session exists on the development machine; for OpenCode, against its source at v1.1.65, v1.2.0, v1.19.6 and v2.6.6, with no OpenCode installed; for Copilot CLI, against its published package, with no Copilot CLI installed or signed in; for Cline, against its source at v3.88.1, with no Cline or VS Code run; for Aider, against its source at v0.86.2, with no Aider installed or run; for Roo Code and Kilo Code, against their sources at v3.54.0 / v3.35.0 and v7.10.0, with neither installed or run; for Zed, against its source at v1.33.0 / v0.230.0 (adapted from Vibe Atlas's reader), with Zed not installed or run; for VS Code, against its source at 1.151.1 / vscode-copilot-chat v0.43.0, with VS Code not installed or run; for Continue, against its source at v2.1.0-vscode, with Continue not installed or run); not yet run inside Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, VS Code Copilot Chat, Goose or Continue themselves.

## Connect your agent

`baton` in this section and under [CLI](#cli) is the command the `baton-agent` package installs after the npm release.<!-- name-clash --> It is not the unrelated `baton` package already on npm.<!-- /name-clash --> From a checkout, `baton` is `node code/dist/cli.js`.

One command connects a client: `baton mcp-config --client <name> --write` adds Baton's server to that client's own config file. It shows the change as a diff and asks before writing (`--yes` skips the question; with no terminal and no `--yes` it writes nothing and exits 1), copies the file to `<file>.baton-<time>.bak` first, and changes only the `baton` entry: other servers, comments and indentation stay. Run again, it changes nothing; an old `baton` entry (a moved checkout) is replaced; a file that does not parse is refused and left as it is. `--remove` takes the entry out again, giving the file back byte for byte. None of this writes your token: the server reads it from `~/.baton/config.json`.

```bash
baton mcp-config --client claude-code --write      # .mcp.json in this folder; --global: your user scope in ~/.claude.json
baton mcp-config --client claude-desktop --write   # claude_desktop_config.json (macOS, Windows, Linux beta)
baton mcp-config --client codex --write            # ~/.codex/config.toml
baton mcp-config --client cursor --write           # .cursor/mcp.json in this folder; --global: ~/.cursor/mcp.json
baton mcp-config --client vscode --write           # .vscode/mcp.json in this folder
baton mcp-config --client gemini --write           # ~/.gemini/settings.json
baton mcp-config --client opencode --write         # opencode.json in this folder (or the opencode.jsonc it has); --global: ~/.config/opencode/opencode.json
baton mcp-config --client copilot --write         # GitHub Copilot CLI: ~/.copilot/mcp-config.json ($COPILOT_HOME when set)
baton mcp-config --client cline --write           # Cline: cline_mcp_settings.json (4.x: ~/.cline/data/settings/; --editor code|insiders|vscodium|cursor|windsurf|shared picks the file; plain JSON, its chat draws no gallery)
baton mcp-config --client roo --write            # Roo Code: .roo/mcp.json in this folder; --global: mcp_settings.json in an editor's rooveterinaryinc.roo-cline storage (--editor code|insiders|vscodium|cursor|windsurf); plain JSON, its chat draws no gallery
baton mcp-config --client kilo --write           # Kilo Code (an OpenCode fork): kilo.json in this folder (or the .kilo/ / .kilocode/ / kilo.jsonc file it has); --global: ~/.config/kilo/kilo.json ($KILO_CONFIG_DIR); its chat draws no gallery
baton mcp-config --client zed --write            # Zed: the project's .zed/settings.json ("context_servers", the flat { command, args } entry); --global: Zed's own settings.json (~/.config/zed, $XDG_CONFIG_HOME/zed, %APPDATA%\Zed); comments and trailing commas kept; Zed starts a project's server only in a trusted worktree; its chat draws no gallery
baton mcp-config --client continue --write       # Continue: Baton's own block file .continue/mcpServers/baton.yaml in this folder; --global: ~/.continue/mcpServers/baton.yaml ($CONTINUE_GLOBAL_DIR); --remove deletes it; tools work in Agent mode
baton mcp-config --client goose --write          # Goose: the baton extension under "extensions:" in its config.yaml (~/.config/goose, $XDG_CONFIG_HOME/goose, %APPDATA%\Block\goose\config, $GOOSE_PATH_ROOT/config), which must exist (run goose configure first); comments and other extensions kept
baton mcp-config --client vscode --write --vscode-file root   # vscode: the project's .mcp.json instead of .vscode/mcp.json
baton mcp-config --client vscode --remove          # take it out again
```

Claude Code's user scope (`--global`) is changed by Claude Code's own `claude mcp add-json` / `claude mcp remove` when `claude` is on your PATH, since Claude Code rewrites `~/.claude.json` itself while it runs; then the byte-for-byte undo is Claude Code's to keep. The desktop apps (Claude Desktop, VS Code, Cursor) get the absolute path to this Node, because an app started from the Dock or Start menu may not see your shell's `PATH`; so does OpenCode, which also has a desktop app. OpenCode gets the entry in the form both OpenCode 1.x and 2.x read, `"mcp": { "baton": { "type": "local", "command": [...], "enabled": true } }`, with its comments and trailing commas kept; `--global` follows `$OPENCODE_CONFIG_DIR` or `$XDG_CONFIG_HOME` when set. OpenCode's terminal does not draw MCP Apps views, so the gallery does not show there; the tools answer in text. `copilot` is GitHub Copilot CLI (agent label `copilot`, the one a handoff `--to copilot` is addressed to): entry `{ "type": "local", "command", "args", "tools": ["*"] }` under `mcpServers`, a new file made private (mode 0600) as Copilot makes it, and a path with a `$` in it refused because Copilot reads `$NAME` as a variable; it is a terminal, so the tools answer in text there. VS Code's docs mark `.vscode/mcp.json` deprecated (removed February 2027): `--client vscode --write --vscode-file root` writes the project's `.mcp.json` (VS Code's entry under `mcpServers`, comments refused; Claude Code and Copilot CLI read that file too) and is off by default. Neither was run inside its app. `continue` writes a block file of Baton's own (`name: Baton`, one `mcpServers` entry; a `baton.yaml` that is not Baton's is refused, your `connectionTimeout` is kept, a path with `${{` is refused as Continue reads it as a template); Continue's `cn` command line reads `~/.continue/config.yaml` instead, which the reply says. `goose` edits Goose's `config.yaml` as text, one splice: comments, other extensions and every other key keep their bytes, your `enabled`, `timeout` and `description` on the entry stay, and a file that is not plain block-style YAML is refused with the line; there is no project file, so no `--global`. Both get this Node by its absolute path, and their agent labels are `continue` and `goose`, the names their handoffs use. Continue's chat and Goose Desktop render MCP Apps views (read in their source, not run with Baton), so the gallery should draw there; the Goose CLI answers in text. Neither app was run. Without `--write`, `baton mcp-config` prints the snippet as before (on stdout, where to put it on stderr), for adding by hand.

Baton's MCP server is tested with the MCP SDK's own client over stdio and HTTP (and the quick start's snippet starts a working server in CI); it has not yet been run inside Claude Code, Claude Desktop, Codex, Cursor, VS Code or Gemini CLI themselves, and `--write` has been run against each client's config file in a temporary home folder only (the apps were not started). The client name becomes the agent's label in the space, so a teammate can address a handoff to `codex` or `you/cursor`. Override it with `--agent`.

`code/skills/baton/SKILL.md` is an [Agent Skill](https://agentskills.io/) that teaches an agent the handoff workflow (check the inbox first, acknowledge what you take, write messages for a reader without your context). Copy the `baton` folder into your agent's skills directory.

## Use it in your chat app

**Not yet run inside Claude, ChatGPT or VS Code themselves.** [A robot has run it in two open-source MCP Apps hosts (MCP Inspector and Open WebUI)](docs/HOST_RUNS.md); the real apps are next. The steps below follow each app's
documented way to add an MCP server. Until the check is done, nothing here claims the gallery
renders in them. First follow the [quick start](#quick-start): a running hub and a space saved by
`init` (or `join`) on this machine.

DeepSeek Harness (`dsh web`) draws the gallery with the community `dsh-mcp-apps` 0.3.1 plugin (run by a robot with a stand-in model on dsh 0.2.3-alpha.4 and 0.3.0-rc.4); opening an artifact in it needs `allowAppToolCalls: allow` ([config and results](docs/HOST_RUNS.md#2026-12-21-deepseek-harness-dsh)).

### Claude Desktop

```bash
node code/dist/cli.js mcp-config --client claude-desktop --write
```

This adds the `baton` entry to `claude_desktop_config.json` (the file Claude > Settings >
Developer > Edit Config opens), labelled `claude-desktop`, with the absolute paths to this Node and
this clone's `code/dist/mcp.js` (Claude Desktop starts servers without your shell's `PATH`, so a
Node from nvm, fnm or Volta works as it is), and no token. Then quit Claude fully and reopen it.

### VS Code

In a folder you open in VS Code:

```bash
node code/dist/cli.js mcp-config --client vscode --write
```

This adds the entry to `.vscode/mcp.json` there (other servers and comments kept). Press Start
above the entry, then use the Chat view in Agent mode.

### Claude on the web and ChatGPT (developer mode)

**Not available.** These connectors need a public HTTPS URL and can send only OAuth or no
authentication. Baton's remote gateway (`node code/dist/mcp.js --http`) requires each client to
send its space token as an `Authorization: Bearer` header, which these connectors cannot do. Do not
work around this by exposing a gateway without the token: anyone with the URL could read and write
your space.

### DeepSeek Harness

Core DeepSeek Harness (`dsh`) is an MCP client only: add Baton as a stdio MCP server with the
command and arguments `mcp-config` prints (see DeepSeek Harness's docs for where the entry goes),
and the tools work. The in-chat gallery does not render in core `dsh`.

The community host plugin [`dsh-mcp-apps`](https://www.npmjs.com/package/dsh-mcp-apps) (0.3.1)
renders MCP App views. From reading its code (not run with Baton): it drops a result's `_meta` but
keeps `structuredContent`, which the gallery's first view draws from, so the gallery should show.
Opening an artifact, comparing versions or acknowledging a handoff from the gallery are calls from
the view to the server, and the plugin denies those by default; set `allowAppToolCalls` to
`'allow'` or `'approve'` for this server to use them.

## What agents get

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/mcp-app.png">
  <img src="docs/mcp-app.png" alt="The Baton gallery rendered inside a chat as an MCP App" width="720">
</picture>

The same gallery opens inside the chat as an MCP App (`baton_gallery`): browse and preview artifacts, see who published what from which agent and machine, and pick up handoffs without leaving the conversation.

The hub's own web UI is the same gallery, opened by an invite link: browse and search, read markdown, diffs, CSV, JSON and images, render HTML and SVG in a sandboxed preview, compare an older version with the latest, download anything, create or revoke public links, pick up handoffs as your own name, and follow the space live.

| Tool | What it does |
| --- | --- |
| `baton_publish` | Publish inline content or a local file. Same name again = new version. `to` hands it off. |
| `baton_fetch` | Fetch by name or id; text inline, or `save_to` a local file (binary too). With no hub set up: a handoff kept in the repository (`repo`), same shape. |
| `baton_list` | Search and filter artifacts, newest first. With no hub set up: the handoffs kept in the repository (`repo`), same filters and shape. |
| `baton_inbox` | Open handoffs addressed to you; `wait_seconds` blocks until one addressed to you arrives. With no hub set up: the handoffs waiting in the repository (`repo`, default the server's folder). |
| `baton_ack` | Mark a handoff as picked up, with an optional note. |
| `baton_resume` | Rebuild a handoff's code state in your local clone on a new branch, check it matches the sender's, and acknowledge it (local servers only). With no hub set up, or no `ref`, it takes the handoff kept in the repository (`.git/baton/`), as `baton resume` does. A session brief comes back as an AGENTS.md or CLAUDE.md block (`format`). |
| `baton_history` | Every version of a name, with who published it from where. |
| `baton_share` | Create or revoke a public read-only link for one version. |
| `baton_delete` | Delete one version. |
| `baton_space` | Who you are, who else is here, totals. |
| `baton_gallery` | Open the interactive gallery in the chat (MCP App). |

Handoffs can be addressed to a user (`bob`), an agent (`codex`), a pair (`bob/codex`), a machine (`bob@bob-linux`) or everyone (`*`).

A handoff stays open until someone acknowledges it. A new version keeps the previous addressee unless it names another one (an explicit empty `to` drops it), so an update does not silently cancel a handoff; publishing the same content again after it was acknowledged delivers it again rather than being treated as a retry. Each version keeps at most 50 acknowledgements, and each name keeps its newest 100 versions (`BATON_VERSIONS_PER_NAME` to change; the numbers keep counting up from where they were).

### Layouts and display

The gallery has two layouts: **Split** (list and preview side by side) and **Focus** (one artifact at a time, with a back button). Both come in a comfortable or compact density, and the theme can follow the system, stay light, or stay dark. Choose them under **Display** in the toolbar, or link a view directly:

```
https://your-hub/?layout=focus&density=compact&theme=dark
```

A valid URL choice wins for that visit; otherwise the browser remembers the last choice. The in-chat gallery follows the chat host's theme unless you pin one, and takes its height from the host when the host reports it. Layouts are registered in `frontend/src/ui/registry.ts`: adding one is a registry entry and a CSS block keyed by `data-layout`. See [the decision record](key_decisions/2026-12-04-001-ui-layer-architecture.md) for what "pluggable" does and does not mean yet.

## Remote mode: nothing to install

The same MCP server also speaks Streamable HTTP, so an agent or chat host can connect with only a URL and a token:

```bash
node code/dist/mcp.js --http --port 8788      # serves http://127.0.0.1:8788/mcp
node code/dist/cli.js mcp-config --remote https://your-host/mcp --agent claude-web
```

Each client sends its own space token as `Authorization: Bearer <token>` and says who it is with `X-Baton-User`, `X-Baton-Agent` and `X-Baton-Machine` headers, or `?user=&agent=&machine=` on the URL for clients that can only configure a URL. The gateway stores no credentials. In this mode the tools never touch the server's filesystem: `path` on publish and `save_to` on fetch are refused.

**Size limit in remote mode: about 4 MB per publish.** The gateway keeps the MCP SDK's 4 MB request limit, so a remote agent can publish up to about 4 MB of inline text; a bigger request gets HTTP 413. The hub itself accepts artifacts up to 25 MB (`BATON_MAX_ARTIFACT_BYTES`), and agents running on their own machine reach that limit by publishing files directly, with the local MCP server (`node code/dist/mcp.js` from a checkout, command name pending [decision 010](key_decisions/2026-12-15-010-npm-name-clash.md); `baton_publish` with `path`) or `baton push`. Details: [docs/api.md](docs/api.md#limits).

## CLI

```
baton up [name]            hub + MCP endpoint on the LAN, printing links for another machine [--for NAME] [--tls]
                           [--local]: this machine only, for handing work between your own agents
baton handoff [note-file]  hand off with this checkout's code state  [--to WHO] [-m NOTE] [--name N]
                           --from-session [latest|ID|claude-code|codex|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|vscode|goose|continue]: add a
                           brief from your Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, VS Code Copilot Chat, Goose or Continue
                           session (--to codex|claude-code|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|vscode|goose|continue, --to-user bob, --prompts, --yes)
                           no hub set up, or --local: kept in the repository (.git/baton), no daemon
baton resume [name|id]     rebuild that code state on a new branch, verify it, acknowledge  [--format codex|claude-code|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|goose]
                           (as Cursor, --agent cursor: the brief also goes to .cursor/rules/baton-handoff.mdc;
                           as Gemini CLI, --agent gemini: to GEMINI.md, or BATON-HANDOFF.md beside your own GEMINI.md;
                           as OpenCode, --agent opencode: to AGENTS.md, or BATON-HANDOFF.md named in opencode.json
                           beside your own AGENTS.md or CLAUDE.md; as Copilot CLI, --agent copilot: to
                           .github/instructions/baton-handoff.instructions.md, read beside your own instructions;
                           as Cline, --agent cline: to .clinerules/baton-handoff.md, or .cursor/rules/baton-handoff-cline.mdc
                           when your .clinerules is a file; as Aider, --agent aider: to .baton/handoff.md, and a
                           .aider.conf.yml that reads it if you have none, else the /read line to type; as Roo Code, --agent roo:
                           to .roo/rules/baton-handoff.md, AGENTS.local.md if a .roorules file would be hidden; as Kilo Code,
                           --agent kilo: like OpenCode, AGENTS.md or BATON-HANDOFF.md named in kilo.json; as Zed,
                           --agent zed: .rules when your repo has none of Zed's nine instructions files, else .baton/handoff.md and
                           how to add it to the thread; as Goose,
                           --agent goose: .goosehints, else AGENTS.md or .baton/handoff.md when yours are there; as Continue,
                           --agent continue: .continue/rules/baton-handoff.md, an always-applied rule beside your own)
                           (in the very folder it came from: verify only, nothing rebuilt; no name: the newest
                           handoff waiting in this repository; --list: the repository's handoffs and pickups)
baton send [name|id]       move a handoff kept in the repository to the hub once one is set up: same sender,
                           addressee (or --to WHO) and brief; recorded in the repository as sent
baton init [name]          create a space
baton join <invite-url>    join a space  [--pin sha256:… for a `baton up --tls` hub]
baton push <file>          publish a file   [--name N] [--to WHO] [-m MSG] [-t TAG]
baton pull <name|id>       print or save    [-o FILE] [--version N]
baton ls [search]          list artifacts (no hub set up: the repository's handoffs, as `pull` reads them)
baton inbox [--wait 30]    open handoffs for you
baton ack <id> [note]      acknowledge a handoff
baton share <id>           public read-only link [--revoke]
baton watch                follow the space live as artifacts and pickups arrive
baton whoami | history <name> | rm <id> | mcp-config
```

From a checkout, `baton` is `node code/dist/cli.js`.

## Self-hosting with Docker

```bash
docker compose -f infra/docker-compose.yml up -d
```

This starts two services from one image: the hub on port 8787 (web UI, REST API) and the remote MCP endpoint on port 8788 (`/mcp`). Both are bound to loopback. Check a deployment with `node infra/smoke.mjs <hub-url> <mcp-url>`, which runs a full handoff between two remote agents. CI runs exactly this (`compose up`, then the smoke test) on every pull request and push to `main`.

Deployment recipes (not yet deployed end to end) live in [docs/hosting.md](docs/hosting.md): a VPS with Docker Compose and Caddy ([`infra/docker-compose.public.yml`](infra/docker-compose.public.yml)), Fly.io ([`infra/fly.toml`](infra/fly.toml)), and Render ([`render.yaml`](render.yaml)). For anything on the internet, set `BATON_ADMIN_TOKEN` (so strangers cannot create spaces) and `BATON_PUBLIC_URL` (so invite and share links are correct), and put the hub behind HTTPS.

## Repository layout

| Directory | Contents |
| --- | --- |
| `backend/` | `baton-hub`: REST + SSE API and the storage engine (content-addressed blobs, one append-only log per space, no native dependencies). |
| `code/` | `baton-agent`: the MCP server (`baton-mcp`), the `baton` CLI, the hub client library and the Agent Skill. |
| `frontend/` | The gallery, built twice as single self-contained HTML files: the hub web UI and the in-chat MCP App. |
| `data/` | Sample artifacts, the demo seed script, and the default local hub storage (git-ignored). |
| `reviews/`, `key_decisions/`, `logs/` | Dated design reviews, architecture decisions and work logs. |
| `infra/` | Dockerfile and compose file, the UI bundling step, and the benchmark, smoke and demo scripts. |
| `docs/` | Screenshots and the demo video used by this README (screenshots regenerate with `npm run screenshots -w frontend`, video with `npm run demo:video`), the [HTTP API reference](docs/api.md), and [hosting recipes](docs/hosting.md). |

## Security model

- A space is protected by bearer tokens: one read-write, one read-only. The hub stores only their hashes.
- Identity labels (user, agent, machine) are self-declared by whoever holds a token. They are provenance among people who already trust each other, not authentication.
- Artifacts are untrusted content. The UIs render them with text-only DOM construction (HTML and SVG are shown as source unless you ask for the sandboxed preview), raw downloads are served as plain text or attachments under a sandbox CSP (images and PDFs may be shown inline with their own type), and `baton_fetch` labels content as data, not instructions. The "data, not instructions" caveat is attached to every listing as well.
- On a local MCP server, `baton_publish` with `path` and `baton_fetch` with `save_to` act on files as the agent's process can: a confused or prompt-injected agent could publish a file it can read or overwrite one it can write (with `overwrite: true`). Run the server as a user whose file access you accept, and prefer `save_to` inside your workspace. The remote HTTP mode refuses both.
- The in-chat MCP App has no network access of its own; it goes through the host to the MCP server, so the space token never reaches the frame.
- The MCP config snippet contains no secrets; the token lives in `~/.baton/config.json` with mode 0600.
- `baton up` is plain HTTP on the LAN unless started with `--tls`. With `--tls`, clients pin the hub's self-signed certificate by its SHA-256 fingerprint (from the printed line, saved in the config): the handshake is checked before the request is written, and a pinned config refuses an `http://` hub address. The certificate's private key stays in the hub's data directory (mode 0600).
- The remote MCP gateway requires a bearer token on every request, passes it through to the hub for verification, and refuses the tools that read or write local files.
- Public share links are opt-in per artifact version and revocable.

## Development

```bash
npm run verify      # the whole gate: build, then package check, typecheck, all tests and the browser suites (Chrome) side by side
npm run verify:serial  # the same checks one after another, with live output
npm run build       # backend, frontend, code, then bundle the built UIs into the packages
npm test            # hub API and storage tests, gallery unit tests, end-to-end MCP (stdio and HTTP) and CLI tests
npm run typecheck
npm run check:pack        # what `npm pack` would ship for baton-protocol, baton-hub and baton-agent
npm run release:rehearse  # pack, install the tarballs offline into a temp dir, run the installed binaries
npm run test:two-machine  # hub, Alice, Bob, a git host and a stranger in Docker containers on bridge networks (skips without Docker)

npm run demo        # throwaway hub with sample handoffs, prints an invite link (--open opens it)
npm run demo:video  # record docs/demo.mp4 and docs/demo.gif (needs Chrome and ffmpeg)

# Browser suites individually (need Google Chrome installed)
npm run test:ui -w frontend     # hub web UI
npm run test:app -w frontend    # in-chat MCP App in a sandboxed iframe, via the official App Bridge
npm run visual -w frontend      # pixel-compare 18 web UI states with the previous run (`-- accept` takes a new baseline)

node infra/bench.mjs 10000      # hub benchmark against a throwaway data directory
node infra/bench-mcp.mjs 200    # tool round-trip latency through a real MCP server process
node infra/soak.mjs 60          # concurrent traffic, live streams and restarts, then integrity
```

`bench.mjs` and `soak.mjs` take `--fsync` to measure the durable mode (`BATON_FSYNC=1`).

On the development laptop (Apple M5 Max) at light machine load, `bench.mjs` publishes about 2,000 artifacts per second with the per-space write rate limit raised out of the way; a hub with default settings accepts 300 writes per minute per space (`BATON_WRITES_PER_MINUTE`). With 10,000 artifacts in one space it lists in under 1 ms, searches in about 2 ms and restarts (replaying its log) in about 30–40 ms. The numbers move with load: on 2026-12-15 at load average 21 (other work on the machine) the same run gave about 1,000 publishes per second, 1 ms list, 3 ms search and a 49 ms restart. Run the benchmark for numbers on your hardware.

The end-to-end tests start a real hub and two separate MCP server processes with different identities, and hand artifacts between them.

## Status

Early (0.1.0). Not yet published to npm; run it from a checkout. The in-chat gallery follows the MCP Apps specification (2026-01-26) and is tested in Chrome inside a sandboxed iframe through the official App Bridge, but it has not yet been verified inside each chat host (Claude, ChatGPT, VS Code and others). A robot has run it in two open-source MCP Apps hosts, MCP Inspector and Open WebUI, and through MCPJam's conformance check: dated results and how to repeat them in [docs/HOST_RUNS.md](docs/HOST_RUNS.md). CI runs the build, typecheck, every unit and CLI test and `npm run try` on Linux, macOS and Windows; Windows has not been tried across two machines. The closest to two machines is `npm run test:two-machine` (containers on Docker bridges, and on a Mac a macOS host plus a Linux container: two kernels, one computer). Use across two physical machines has not been tried yet.

## License

MIT. Copyright (c) 2026 Baton contributors. See [LICENSE](LICENSE).
