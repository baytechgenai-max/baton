# Baton

[![CI: Linux, macOS, Windows](https://github.com/baytechgenai-max/baton/actions/workflows/ci.yml/badge.svg)](https://github.com/baytechgenai-max/baton/actions/workflows/ci.yml)

**Hand a Claude Code session to Codex (or back), on your machine or a teammate's.** The next agent gets your code rebuilt and checked byte for byte against yours, and a short brief it reads first: the plan as it stood, the files changed, the commands that last failed, the questions nobody answered. Your prompts and the agent's reasoning stay on your machine.

On one machine it is two commands, with no server and no daemon:

```bash
baton handoff --from-session     # where Claude Code stopped: shows the brief, keeps it on your yes
baton resume                     # Codex, in the same folder or a worktree: the brief, as AGENTS.md
```

The handoff stays in the repository, in `.git/baton/` (git never commits its own folder), and every worktree of it sees it. `baton resume --list` shows each handoff and who picked it up; `baton resume <name>` takes an older one. `baton status` shows where you are in one screen — who you are, the hub and whether it answers, the handoffs waiting for you, what this folder keeps and its newest session (below). For a teammate or another machine, set up a hub once (`baton up`) and the same two commands go through it; `baton send` moves a handoff already kept in the repository to that hub. To see what two sessions did differently before you hand either on, `baton diff <sessionA> <sessionB>` compares them in place (below). To find something in your own sessions, `baton search <query>` searches their prompts, file paths and commands in place (below). `baton timeline` lists this folder's sessions oldest first, marking the ones with a handoff or bundle kept in the repository (below). To see which agent did how much here, `baton stats` totals the folder's sessions per agent — counts and times only (below). To read a session as a report you can keep or print, `baton report <session-id|latest|AGENT|bundle.baton.json>` writes its brief as Markdown or one self-contained HTML file (below). To check a handoff bundle before importing or trusting it, `baton verify FILE.baton.json` checks its format, version and checksum and says what it holds, without importing or writing anything (below). To check that this machine's Baton setup is healthy — the config file, the hub, a pinned certificate, the repository's handoffs and who you are — `baton doctor` prints a short table (below). To see the handoff bundles sitting in this folder and whether each still verifies, `baton bundles` lists them newest first with ok or the checksum error (below). To clean up old handoffs and imported sessions kept in the repository, `baton gc` lists what is older than 30 days and removes it with `--apply`, and `baton pin` keeps a handoff or imported session out of its way for good (below). To see what happened in this folder over the last N days — handoffs published and their states, which agents were active, sessions started, what is still waiting — `baton digest` prints a short digest, or writes it as Markdown with `--md FILE` or as one self-contained HTML page with `--html FILE` (below). To check whether a handoff is good enough for another agent to pick up — its summary, next steps, files or code state, test state, prompts or context, and the record's required fields — `baton lint` checks named handoff files or the handoffs kept in the repository (below). To see every open next step across the handoffs still waiting in this repository — the plan steps not completed and the `Next steps:` lines of the notes — `baton todo` collects them in one list, handoff by handoff (below). To write a handoff note without starting from a blank page, `baton templates` lists three built-in handoff-note templates (`bug-fix`, `review`, `release`) and `baton template <name> [--out FILE]` prints one to fill in or writes it as a starter note file (below); the MCP tool `baton_template` gives agents the same templates. To send one local handoff over chat as a single portable file — its record, masked markdown and checksum — `baton export-handoff [name] --out FILE.json` writes it, and `baton import FILE.json` adds it to another clone's store; for something a person can read without JSON, `--md FILE` or `--html FILE` writes the same handoff as a Markdown document or one self-contained print-friendly page that `baton import` still reads back (below). To see the repository's handoffs at a glance — waiting, picked up and sent side by side, each with its sender, addressee and age — `baton board` prints them as a board (below). To see what happened in your shared space — who joined, published, acknowledged or deleted an artifact, and when — `baton activity` prints the space's stored event log as a chronological timeline (below). To see what changed between two exported bundles — prompts, files touched, plan steps, commands, open questions and commits — `baton compare-bundles A.baton.json B.baton.json` lists what is only in A, only in B or changed, or says the content is identical (below). To back up a whole hub space — every artifact version's metadata and content bytes — to one file and restore it into another space, `baton archive export --out FILE` writes the archive and `baton archive import FILE` restores it (below). To label the bundles sitting in this folder, `baton tag FILE.baton.json <tag>` writes the tags into the bundle's own JSON, `baton untag` takes them off, `baton tags` lists them and `baton bundles --tag plan` keeps only the bundles that carry a tag (below). To see what a space holds — its bundles (artifacts), total bytes, publishers, agents, first and last activity and top file types, through a hub or for this repository's handoffs — `baton space-stats` prints it (below).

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

The handoff is a markdown artifact: your note, then the code state: the commit the work starts from (one that is on the remote), your unpushed commits as `git format-patch` output, and every uncommitted change (staged, unstaged, untracked, binary files too) as one patch. A handoff saved again by a Windows editor — with a UTF-8 BOM, CRLF line endings, or the two mixed in one file — reads the same as the LF original: a BOM is ignored, each patch block's line endings come from its own opening fence line (so a CRLF file's `\r` bytes stay in the patch), and the note reads with LF line breaks. Untracked files whose names suggest secrets (`.env`, `*.pem`, `id_rsa`, ...) and anything in `.gitignore` are left out. `baton resume` checks out a new branch at that commit, applies the commits and the changes, compares a hash of the whole working tree with the sender's (so it can say "matches byte for byte"), and acknowledges the handoff so the sender sees who picked it up, from which agent and machine. It refuses to touch a checkout with uncommitted changes and puts the checkout back if a patch does not apply. On a machine with no git identity (a fresh container or CI runner), the rebuilt commits keep the sender as author and name the Baton identity that resumed as committer (`bob/codex@b1 via Baton <bob@baton.invalid>`, a domain that cannot receive mail), and the command says so and prints how to set your own (`git config --global user.name ...`). Agents do the same with `baton_publish` and `code_from: "<repo path>"` (adding `from_session` for a brief from their agent session, as `baton handoff --from-session`, and `prompts: true` to include the first and latest request; with no hub set up, the handoff is kept in the repository's `.git/baton/`); the artifact also lists the plain git commands, so a receiver without Baton can apply it by hand.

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

`--from-session` reads your newest Claude Code, Codex, Open Interpreter, Cursor, Gemini CLI, OpenCode, GitHub Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, GitHub Copilot Chat in VS Code, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, Janus, Reasonix, Qoder CLI, Qoder CLI CN, Factory Droid CLI or Devin CLI session for this checkout (`latest`; or a session id or id prefix, `claude-code`, `codex`, `open-interpreter`, `cursor`, `gemini`, `opencode`, `copilot`, `cline`, `aider`, `roo`, `kilo`, `zed`, `vscode`, `goose`, `continue`, `qwen`, `crush`, `kimi`, `codebuff`, `codewhale`, `freehand`, `forge`, `openhands`, `vibe`, `open-interpreter` or `amazon-q` or `deepcode` or `mimocode` or `omp` or `pi` or `jcode`, `janus`, `reasonix`, `qoder`, `qodercn`, `droid` or `devin` for that agent's newest, or a path to a `.jsonl` file (Copilot CLI's `events.jsonl` among them), or an Aider `.aider.chat.history.md`, or a Gemini CLI `.json` one, or a Cline, Roo Code or Kilo Code task's `api_conversation_history.json` or `ui_messages.json`, or an OpenCode 1.x `storage/session/.../<id>.json`, or Zed's `threads.db` (its newest thread), a `.jsonl` or `.json` file of VS Code's `chatSessions` folder, Goose's `sessions.db` (its newest session), or a Continue `~/.continue/sessions/<id>.json`, or a Qwen Code `.jsonl` session or its older `.json` one, or Crush's `crush.db` (its newest session), a Kimi CLI `wire.jsonl`, a Codebuff chat's `chat-messages.json`, a Codewhale saved session `~/.codewhale/sessions/<id>.json`, or a Freehand `transcript.json`, Forge's `.forge.db`, or an OpenHands conversation folder or one of its `events/event-*.json` files), or a Mistral Vibe session folder (its `CURRENT` or `meta.json`, or `messages.jsonl`), an Open Interpreter rollout (Codex's shape), or an Amazon Q Developer CLI `data.sqlite3`, or a Deep Code CLI `<id>.jsonl`, or MiMo Code's `mimocode.db` (its newest session), or an oh-my-pi `~/.omp/agent/sessions/<folder>/<timestamp>_<id>.jsonl`, a jcode `~/.jcode/sessions/<id>.json`, a Janus `~/.janus/agent/sessions/--<folder>--/<timestamp>_<id>.jsonl`, or a Reasonix `~/.reasonix/projects/<folder>/sessions/<timestamp>-<model>.jsonl` (or `~/.reasonix/sessions/<file>.jsonl`)). Mistral Vibe keeps its sessions in `~/.vibe/logs/session` (`$VIBE_HOME`, `BATON_VIBE_DIR`, `session_logging.save_dir` and `session_prefix` in its `config.toml`): Vibe 3.x's Unified store under `unified/<id>/` (its `meta.json`, `CURRENT`, and the current generation's `checkpoint.json`, whose `context.messages` may be split into `chunks/`), and the Vibe 2.0+ `session_<date>_<short id>/` folders (`meta.json` and `messages`). Claude Code keeps sessions in `~/.claude/projects/<folder>/`, Codex in `~/.codex/sessions/` (`CLAUDE_CONFIG_DIR` and `CODEX_HOME` are honoured), Open Interpreter (a distribution fork of Codex; source read at tag `rust-v0.0.71`, not run) in `~/.openinterpreter/sessions/` in the very same rollout files (`$INTERPRETER_HOME` replaces the home folder, as Open Interpreter's own setting; `CODEX_HOME` is deliberately ignored there; `BATON_OI_DIR`, Baton's own setting, replaces both), Cursor's agent (the editor's Agent and `cursor-agent`) in `~/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl` (`BATON_CURSOR_DIR`, Baton's own setting, replaces `~/.cursor`), Gemini CLI in `~/.gemini/tmp/<project>/chats/` (`GEMINI_CLI_HOME` is honoured; `<project>` is the folder path's SHA-256 for older releases, or a short name found through `~/.gemini/projects.json` or the folder's `.project_root`; both its older one-object `.json` files and its current JSONL log are read), OpenCode in its data folder, `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode` on every system (`BATON_OPENCODE_DIR`, Baton's own setting, replaces it): JSON files under `storage/` for OpenCode 1.0 and 1.1, then the SQLite database `opencode.db` (and `opencode-<channel>.db`, `OPENCODE_DB`), tables `session` / `message` / `part` for 1.2 to 1.19 and `session_v2` / `session_message` / `session_part` for 2.x. Baton reads that database with no dependency, read-only: through Node's own `node:sqlite` on Node 22.13 or later, else the `sqlite3` command (macOS has it; most Linux systems too). On Node 20 with no `sqlite3` on the PATH it cannot, and says so (`OpenCode keeps its sessions in opencode.db (SQLite); reading it needs Node 22.13 or later, or the sqlite3 command on the PATH`) instead of reporting no session. GitHub Copilot CLI (`copilot`) keeps one event log per session in `~/.copilot/session-state/<id>/events.jsonl` (`COPILOT_HOME` replaces `~/.copilot`, as it does for Copilot CLI; releases before 1.0 used `$XDG_STATE_HOME/.copilot`), with `workspace.yaml` beside it naming the folder; the one-file logs of 0.0.343 to 0.0.37x (`session-state/<id>.jsonl`) do not name a folder and are read when given by path. The format is not documented; Baton reads it as Copilot CLI's published package writes it (`@github/copilot` 1.0.62, the last release that ships readable JavaScript, and 0.0.345 / 0.0.370; `@github/copilot-sdk` 1.0.34 for later fields). Cline (the VS Code extension `saoudrizwan.claude-dev`, and its standalone build) keeps each task in `tasks/<id>/` as `api_conversation_history.json` (the model's messages: its tool calls and their results) and `ui_messages.json` (with times), under VS Code's `User/globalStorage/saoudrizwan.claude-dev` (also VS Code Insiders, VSCodium, Cursor and Windsurf) or `~/.cline/data` (`CLINE_DIR` moves it; `BATON_CLINE_DIR`, Baton's own setting, replaces all of them); the folder comes from `state/taskHistory.json` or the first message. Baton reads the layout Cline's source (3.88.1, the last release before its 4.x rewrite) defines; Cline 4.x keeps its own sessions in `<data>/db/sessions.db` and `<data>/sessions/<id>/<id>.messages.json` (`CLINE_DATA_DIR`, `CLINE_DB_DATA_DIR` and `CLINE_SESSION_DATA_DIR` move them): Baton reads those too (the database like OpenCode's: read-only, nothing left beside it; it needs Node 22.13 or later or the `sqlite3` command, else only the sessions with a manifest file are listed and it says so), listed with the 3.x tasks, newest first, and a 3.x task is dropped when a 4.x session has its id (the task, resumed). 4.x has no to-do tool, so its brief has no plan (a task carried over from 3.x keeps its focus chain); files come from `editor` and `apply_patch`, commands from `run_commands` with the exit code or "outcome not recorded by Cline", and a `--config <dir>` session is not found. Roo Code (`rooveterinaryinc.roo-cline`, the VS Code extension) keeps each task like Cline's, in `tasks/<id>/` as `api_conversation_history.json` (Anthropic messages, each with a `ts`) and `ui_messages.json`, under VS Code's `User/globalStorage/rooveterinaryinc.roo-cline` (also its older ids, VS Code Insiders, VSCodium, Cursor and Windsurf) or its CLI's `~/.vscode-mock/global-storage` (`BATON_ROO_DIR`, Baton's own setting, replaces all of them); the folder comes from `history_item.json` / `tasks/_index.json` or the first message, and a task Roo delegated with `new_task` is read with its parent. Baton reads the shapes Roo Code's source (v3.54.0, and v3.35.0 for the older XML tool calls) defines: the plan is its to-do list (`update_todo_list`, with `[-]` for in progress, and the person's edits), files are the edit tools once their result shows they applied (`operation: "created"` marks a new one), commands carry the exit code in their result (a terminal that reported none, a run still running and a call with no result are "outcome not recorded by Roo Code"), and an `ask_followup_question` nobody answered is open. Kilo Code 7 (`kilocode.kilo-code` since its rewrite) is a fork of OpenCode and keeps its sessions the same way in its own data folder, `$XDG_DATA_HOME/kilo`, else `~/.local/share/kilo` (`kilo.db`, `kilo-<channel>.db`, `KILO_DB`; `BATON_KILO_DIR` replaces the folder), read by the OpenCode reader (the one difference: its shell output ends with `<shell_metadata>`); the tasks of its earlier extension (4.x to 5.x, a Roo Code fork) stay in `kilocode.kilo-code`'s globalStorage and are read as Roo's, labelled Kilo Code (their own result texts are assumed to be Roo's). Aider (`aider-chat`) keeps one Markdown chat history per repository, `.aider.chat.history.md` at its top (`--chat-history-file`, `AIDER_CHAT_HISTORY_FILE` or `chat-history-file:` in the repository's `.aider.conf.yml` move it): Baton reads its last session, the text after the last `# aider chat started at` line (or the newest one with input, when Aider was only started and closed again), in the format Aider's source (v0.86.2, `aider/io.py`, `commands.py`, `coders/base_coder.py`, `repo.py`) writes: your messages as `#### ` lines, tool lines as `> ` lines. The goal and latest request are your messages (`/ask`, `/code`, `/architect` with text count; other `/commands` do not); files are the `Applied edit to` lines, less those of a commit `/undo` took back, and its commits (`Commit <hash> <message>`) are listed; Aider has no to-do list, so no plan. **Aider writes no exit code**, and a command's output goes to the terminal, not the file: a `/test` followed by `Added N lines of output to the chat.` (or an auto-test or auto-lint it asked to fix) failed, with no code; a `/test` without it did not fail; every other command (`/run`, `!cmd`, `/git`, one the model suggested and you allowed) is "outcome not recorded by Aider", and an open question is a last reply that ends in one with no message after it. The history is never read from your home folder and, being untracked, is left out of the code a handoff carries (its name is on the list of files that may hold secrets, with `.aider.conf.yml`). A Claude Code, Codex, OpenCode, Copilot CLI, Cline, Roo Code or Kilo Code session counts when it started in this checkout or a folder inside it, a Cursor or Gemini CLI one when it ran in this checkout itself (neither record names the folder; Gemini CLI's names only its hash). Zed (the editor's agent panel) keeps its threads in `threads/threads.db` under its data folder (macOS `~/Library/Application Support/Zed`, Linux `$XDG_DATA_HOME/zed`, Windows `%LOCALAPPDATA%\Zed`; `BATON_ZED_DIR`, Baton's own setting, replaces it): a SQLite database read the same way as OpenCode's, each thread's JSON zstd-compressed, which **Node 22.15 or later** can decompress (Baton supports Node 20, where Zed's threads cannot be read: the listing says so and the compressed threads are left out; rows an older Zed wrote uncompressed are read anywhere). Continue (continue.dev: the VS Code and JetBrains extensions and the `cn` CLI) keeps one JSON file per session, `~/.continue/sessions/<id>.json` (`CONTINUE_GLOBAL_DIR` replaces `~/.continue`), listed with the folder it ran in in `sessions/sessions.json`: the extensions record that folder as a URI (`file:///...`), `cn` as its working directory; a session counts when that folder is this checkout or one inside it. In agent mode Baton reads `edit_existing_file`, `single_find_and_replace`, `multi_edit` and `create_new_file` (the extensions), `Edit`, `MultiEdit` and `Write` (`cn`) once their status is `done`; commands from `run_terminal_command` (the extensions write `Command failed with exit code N` or `Command completed` in the result; a command in the background is "outcome not recorded by Continue") and `cn`'s `Bash`, whose error results carry the exit code but whose normal results do not say how the command ended, so those are "outcome not recorded by Continue" too; `cn`'s `Checklist` as the plan (the extensions have no plan tool); open `AskQuestion` calls. Source: github.com/continuedev/continue at v2.1.0-vscode, Continue not run. Qwen Code (QwenLM's fork of Gemini CLI; source read at v0.30.9, Qwen Code not run) keeps each session as linked JSONL records, `<runtime>/projects/<folder>/chats/<session id>.jsonl`, where `<runtime>` is `$QWEN_RUNTIME_DIR`, else the `advanced.runtimeOutputDir` setting (the project's `.qwen/settings.json` over yours), else `~/.qwen` (`$QWEN_HOME` replaces it; `BATON_QWEN_DIR`, Baton's own setting, replaces all of them) and `<folder>` is the folder's path with each character that is not a letter or digit as `-`; a session counts when the folder its records name is this checkout or one inside it, and a background sub-agent's file (`subagents/<id>/`) is read with it. Releases before 0.4.0 wrote Gemini CLI's older one-object `.json` files under `tmp/<SHA-256 of the folder>/chats/`: read by the Gemini CLI reader. The plan is `todo_write`'s list; files are `edit`, `write_file` (and the older `replace`) once they succeeded (a code-mode edit, recorded with its result only, by the file its display names); a command's outcome is Qwen Code's own verdict in its display (`completed`, `failed` with the exit code, `timed_out`), or the `Exit Code: N` line of the text a sub-agent got back; a background run, a run you stopped and a call with no result are "outcome not recorded by Qwen Code", a declined call never ran; an `ask_user_question` with no answers is open. Crush (Charm's terminal agent; source read at v1.1.0, Crush not run) keeps one SQLite database per project, `crush.db` in the project's `.crush` folder (the nearest `.crush` up to the repository's top, or where `--data-dir`, `$CRUSH_DATA_DIR` or the `data_directory` option put it); Baton reads `<checkout>/.crush`, the data folders Crush's `projects.json` lists for the checkout or a folder inside it, `$CRUSH_DATA_DIR`, and `data_directory` from the checkout's `.crush.json` / `crush.json` or Crush's global JSON (a `crushrc` is a shell script Baton does not run; `BATON_CRUSH_DIR`, Baton's own setting, replaces all of these). A sub-agent's session (its `agent` tool) is read with its parent; a title session is not listed. Files come from `edit` and `multiedit` (`File created:` is a new file) and `write` (an edit: Crush does not record whether the file was new) once their result is not an error; a command's outcome is Crush's own last line (`Exit code N`, nothing when it exited 0), a command moved to the background ends with its later `job_output` or job report, and an interrupted run, one with no result, or one whose last line is `Error: ...` (stderr or Crush's verdict, no telling) is "outcome not recorded by Crush"; a refused call never ran; a `question` with no answer is open; the to-dos are its `todos` list (kept in `sessions.todos` too). Kimi CLI (Moonshot AI's terminal agent, `kimi`; source read at tag 1.52.0, Kimi CLI not run) writes a wire log per session, `~/.kimi/sessions/<MD5 of the work folder's path>/<session id>/wire.jsonl` (`$KIMI_SHARE_DIR` replaces `~/.kimi`; `BATON_KIMI_DIR`, Baton's own setting, replaces both); Baton reads the folder of the checkout (as given and its real path) and of each folder inside it that Kimi CLI's `kimi.json` lists. A background sub-agent's own log (`subagents/<id>/wire.jsonl`) is read with the session, a foreground one's from the messages its parent's log carries, each once; a session made by `/fork` or `/undo` skips the turns it copied (up to `wire_mtime` in its `state.json`). Prompts are `TurnBegin` and `SteerInput` (a message typed while it worked); Kimi CLI's own `<system-reminder>` nudges and slash commands are not. Files come from `WriteFile` and `StrReplaceFile` once their result is not an error (a `WriteFile` whose diff blocks all start empty made the file); a command's outcome is `Shell`'s message (`Command failed with exit code: N.`, a timeout is a failure with no code), a background run ends with its task's notification or a later `TaskOutput` report, and a run Kimi CLI could not finish (`Command execution failed`), one stopped with no result, a step tried again (`StepRetry`: its calls never ran) or a background run nobody looked at are "outcome not recorded by Kimi CLI" (or left out); a refused call never ran; an `AskUserQuestion` not answered (dismissed, or no result) is open; the to-dos are its `SetTodoList` list. Commands you run yourself in Kimi CLI's shell mode never reach its log. Records `/branch` copied from another session are not read. pi (earendil-works/pi; source read at tag v1.11.0, pi not run) keeps each session as JSONL at `<agent dir>/sessions/--<encoded work folder>--/<timestamp>_<session id>.jsonl`, the agent dir being `$PI_CODING_AGENT_DIR` or `~/.pi/agent` (`BATON_PI_DIR`, Baton's own setting, replaces it); `$PI_CODING_AGENT_SESSION_DIR` or the `sessionDir` setting (the project's `.pi/settings.json` over the agent dir's) names another folder, whose files are taken only when their header names the checkout. The header names the folder, and a session made by `/fork` or `/clone` names the session it copied in `parentSession`: entries with those ids are left out. Prompts are `user` messages; `edit` and `write` calls that did not fail changed their file (a `write` counts as an edit: pi records no sign of a new file); `bash` (and `powershell` on Windows) results end `Command exited with code N` when it failed, `Command timed out after N seconds` (failed, no code), `Command aborted` (outcome not recorded) or `Command terminated without an exit code` (failed), and any other error means the command never ran; a run with no result is "outcome not recorded by pi". pi has no to-do or question tool of its own, so a brief from a pi session has no plan and its open questions are question sentences in its last message; reasoning, outputs and file contents are never read. jcode (1jehuang/jcode; source read at tag v1.11.7, commit 632b29e, jcode not run) keeps each session as the JSON snapshot of its Session at `~/.jcode/sessions/<id>.json` (`$JCODE_HOME` moves the home; `BATON_JCODE_DIR`, Baton's own setting, replaces it), with a journal of appended entries at `<id>.journal.jsonl` beside it that is replayed over the snapshot as jcode does (lines already in the snapshot by message id, or with no messages and no later than its `updated_at`, are skipped; repeated message ids are dropped). The snapshot names its folder (`working_dir`, else `original_working_dir`), its title (`custom_title`, else `title`, from the first prompt), and `created_at` / `updated_at` (RFC 3339). Messages are `{ id, role: "user" | "assistant", content: [{ type: "text" | "tool_use" | "tool_result" | ... }], display_role?, timestamp? }`; a `display_role` of `system`, `background_task` or `file_activity`, a message starting with `<system-reminder>` and a `[Scheduled task]` message are not prompts. `edit` changes its file once its result is not an error; `write` says "Created" or "Updated" in its result; `apply_patch` and `patch` report each file as `✓ <path>: created | deleted | modified` (and `✗` for one they refused or failed to change). `bash` appends `Exit code: N` after a failed run (only when N is not 0); a command that outlives its foreground timeout is promoted to a background task, and one started with `run_in_background` answers with its task id: both are "outcome not recorded by jcode", as is a call with no result; a tool error is a refusal or a command that could not start, which never ran. The plan is the last `todo` result's list (`name`, `status`; `cancelled` items dropped), and a Jcode Desktop `user_response` reply is the agent's last words for open questions; reasoning, outputs and file contents are never read. Open Interpreter keeps Codex's rollouts, tool names (`update_plan`, `exec_command`, `apply_patch`) and events under its own home, labelled Open Interpreter (told apart from Codex by the home folder the file sits in). Codebuff (CodebuffAI/freebuff, the `freebuff` CLI, `codebuff`; source read at commit 9d361ed, Codebuff not run) keeps each local chat in `~/.config/manicode/projects/<basename of the work folder>/chats/<chat id>/chat-messages.json` (a JSON array of `ChatMessage`s; `$FREEBUFF_CONFIG_DIR`, an absolute path, replaces the config folder, `BATON_CODEBUFF_DIR`, Baton's own setting, replaces both; a development build's folder has an environment suffix; `recent-projects.json` names folders inside the checkout read too). A user message's `content` is its prompt (slash commands are not). In restored history an AI message's words are its `text` blocks (`textType: "reasoning"` is thinking and never read); tool blocks keep the tool's name, input and formatted result (`output`, and `outputRaw` in older builds). Files come from `write_file`, `str_replace` and `apply_patch` once their result says it succeeded (`propose_write_file` / `propose_str_replace` only propose); a command's exit code is read where the chat kept it (the JSON result of your own `!` runs, or the YAML of a result with no output); a command whose output was kept (stdout+stderr), a background run, a timed-out or aborted run and one with no result are "outcome not recorded by Codebuff" (or left out). The to-dos are its `write_todos` list (`completed`; there is no in-progress state), an `ask_user` call is open without answers or `skipped`, and sub-agents (`agent` blocks) contribute their edits and commands, once. Records `/branch` copied from another session are not read. Codewhale (codewhale-hq/Codewhale; source read at v0.10.5, Codewhale not run) saves each terminal session as one JSON document, `~/.codewhale/sessions/<id>.json` (`$CODEWHALE_HOME` moves `~/.codewhale`; `BATON_CODEWHALE_DIR`, Baton's own setting, replaces it; with no `$CODEWHALE_HOME`, `~/.deepseek/sessions` is read while `~/.codewhale/sessions` does not exist), each naming its workspace; its `messages` hold tool calls and their results (text and an error flag), and `work_state.todos` the persisted to-do list. A brief has the prompts (a `<turn_meta>` block is not prompt text; runtime-owned notes and compaction checkpoints are not prompts), the plan (`work_state.todos`, or the last `todo_write` call), the files its `write`, `edit` and `apply_patch` calls changed once their result is not an error (a whole-file write does not say whether the file existed, so it counts as edited; a new file is one `apply_patch` adds), each `bash` command with the closing line its result carries (`Command exited with code N`, `Command failed (exit code N)`; a timeout or kill failed with no code; a refused call never ran and is left out; a background run, one moved to the background, one with no result and an error with no status line are "outcome not recorded by Codewhale") and unanswered `request_user_input` calls (an answer JSON with a choice or typed answer closes it; a skipped answer, an error result or none leaves it open) plus question sentences in the last message. Runtime threads (`tasks/runtime`) are not read. Freehand (Microsoft's MIT coding agent, `freehand`; source read at commit `e8dfbed`, no release tag yet, Freehand not run) keeps each session in its home folder, `~/.freehand/sessions/<session id>/` (`$FREEHAND_HOME` replaces `~/.freehand`; `BATON_FREEHAND_DIR`, Baton's own setting, replaces both): `session.json` (the working folder `cwd`, creation time, `project`, `interactive`), `transcript.json` (`{"items": [...]}` in the shape of the provider the session ran with: OpenAI Responses, Chat Completions or Anthropic) and `log/journal.jsonl`. `session.json` names the folder, so Baton reads the session of the checkout or a folder inside it. The one tool is `bash`; `tool_bash` ends each result with `[exit N, X.Xs]` or `[killed after Ns timeout]`, so a failed command carries its exit code and one killed by its timeout is a failure with no code; a call blocked by a hook, with arguments that could not be read or a bad timeout never ran and is left out; a Freehand error, an interrupted run, an output with no closing line and a call with no result are "outcome not recorded by Freehand"; files are the ones its bash commands wrote (read from the command line). Freehand has no plan or question tool: a brief carries no plan, and questions are sentences in the last answer. The `<context>` block before a session's first message (environment, `~/.freehand/AGENTS.md`, the repository's AGENTS.md files), `[harness]` notes and a compaction summary are not prompts. Published as `<user>/freehand`; a `transcript.json` path is accepted. Forge (Tailcall's terminal agent, `forge`; source read at tag v2.14.0, Forge not run) keeps one SQLite database for every workspace, `~/.forge/.forge.db` (`$FORGE_CONFIG` moves its folder, or the legacy `~/forge` when that folder exists; `BATON_FORGE_DIR`, Baton's own setting, replaces them). A conversation is a row whose `context` JSON holds the messages, and `workspace_id` is Rust's hash of the folder it ran in (`Hash for Path` under `DefaultHasher`), so Baton reads the conversations of this checkout's folder (as given and its real path). Prompts are user messages with `raw_content` (what was typed; a `:command` stays `:name args`), not Forge's compaction summary, reminders or piped input. Files come from `write` (`<file_created>` is a new file), `patch`, `multi_patch`, `remove`, `undo` and `plan` once not an error; commands come from `shell` with the `exit_code` in its `<shell_output>` (an error result never ran the command; a missing `exit_code` or no result is "outcome not recorded by Forge"); a `<permission_denied>` result was refused and left out; the to-dos are `todo_write`'s changes (`cancelled` removes an item); a `followup` without a `<feedback>` answer is open. Conversations the `task` tool started (initiator `agent`) are not listed. OpenHands (All-Hands-AI's open-source coding agent: the CLI, and Agent Canvas, its GUI; source read at tag v1.58.0 with software-agent-sdk v1.73.1 and the CLI 1.16.0, OpenHands not run) keeps each conversation in `<conversations>/<conversation id hex>/`: `base_state.json` (the conversation state, `workspace.working_dir`), Agent Canvas's `meta.json` (title, `tags.workspace`) and `events/event-*.json` (one event per file, index order). `<conversations>` is `$OPENHANDS_CONVERSATIONS_DIR`, else `$OPENHANDS_PERSISTENCE_DIR` or `~/.openhands` + `/conversations` (the CLI); Agent Canvas's `$OH_CONVERSATIONS_PATH` or `<state dir>/dev_conversations` (`$OH_CANVAS_SAFE_STATE_DIR` or `~/.openhands/agent-canvas`) and `~/.openhands/agent-canvas/conversations` (Docker); `BATON_OPENHANDS_DIR`, Baton's own setting, replaces all of them. A conversation belongs to the folder its `base_state.json` `workspace.working_dir` names (a LocalWorkspace), else Agent Canvas's `workspace` tag in `meta.json` (a Docker workspace's `/workspace` is not a host folder). Prompts are `MessageEvent`s with `source: "user"` and no `sender` (relayed messages are not the person's; slash commands are not prompts). Files come from `file_editor` (`create` makes the file; `str_replace`, `insert`, `undo_edit` edit it) and `apply_patch` (each `Add` / `Update` / `Delete File` section, or the observation's `commit.changes`), once their result is not an error. A command's outcome is the terminal observation's `exit_code` (0 passes; `N` fails with N; `is_error` with no `exit_code` never ran; `-1` is still running or timed out: a hard timeout's `[The command timed out after N seconds.` fails it with no code, otherwise the outcome is not recorded), and a call with no result or a terminal failing while it ran is "outcome not recorded by OpenHands"; a refused call never ran. The plan is `task_tracker`'s `plan` (`todo` is pending, `done` is completed); an `ask_user` question shown as a card and not followed by the person's own message is open. Delegated sub-conversations are conversations of their own. A thread counts when its project had this checkout, or a folder inside it, as a worktree root; Zed's sub-agent threads are read with their parent. Zed's own agent has no plan or to-do tool, so a Zed brief carries none; its record has no times for single steps. GitHub Copilot Chat in VS Code (agent mode) keeps each workspace's chats in the editor's user data folder, `User/workspaceStorage/<hash>/chatSessions/<session id>.jsonl` (an append-only log, VS Code 1.109 and later) or `<session id>.json` (older releases; the newer file of a chat is read), beside a `workspace.json` that names the folder: macOS `~/Library/Application Support/<editor>`, Linux `$XDG_CONFIG_HOME/<editor>` (else `~/.config`), Windows `%APPDATA%\\<editor>`, for `Code`, `Code - Insiders`, `VSCodium`, `VSCodium - Insiders` and `Code - OSS` (`BATON_VSCODE_DIR`, Baton's own setting, replaces them, for a `--user-data-dir` or portable install). A chat counts when its workspace had this checkout, or a folder inside it, as a folder (also in a multi-root `.code-workspace`); chats of a remote window, of a window with no folder (pass the file from `globalStorage/emptyWindowChatSessions/` to `--from-session`), of an empty chat, and of VS Code releases that kept chats in the workspace's `state.vscdb` are not read. The brief has the plan (the last to-do list of the `manage_todo_list` tool), the files its edit parts and create tool touched, each terminal command with the exit code VS Code recorded (no exit code, or a run the person stopped, is "outcome not recorded by Copilot Chat in VS Code"; a refused one is left out) and the questions nobody answered (the last message's, and an unanswered question card); VS Code does not keep the model's tool arguments or a command's output, and the record cannot say whether the person later undid an edit. Source: VS Code 1.151.1 (`chatSessionStore.ts`, `objectMutationLog.ts`, `chatModel.ts`, `chatService.ts`) and vscode-copilot-chat v0.43.0, neither run. Goose (Block's agent, now github.com/aaif-goose/goose; source read at v1.64.0, Goose not run) keeps its sessions in one SQLite database, `sessions/sessions.db` under its data folder (`~/.local/share/goose` on macOS and Linux, `$XDG_DATA_HOME/goose` when that is set, `%APPDATA%\Block\goose\data` on Windows; `$GOOSE_PATH_ROOT/data` when that is an absolute path; `BATON_GOOSE_DIR`, Baton's own setting, replaces it), read the same way as OpenCode's (Node 22.13 or later, else the `sqlite3` command). Each session names its folder; a session of a sub-agent is read with its parent, and one with no messages is not listed. Goose before 1.10 wrote `sessions/<id>.jsonl` files: those are read too, by their folder, when the database has no session of that id (or given by path). Edits come from the developer extension's `write` and `edit` results (`text_editor` in releases before about 1.30) that say they ran; a shell result carries its exit code (`structuredContent.exit_code`, and `Command exited with code N`), a timeout counts as failed, a declined or refused call never ran and is left out, and a result with no exit code (the older shell kept none) is "outcome not recorded by Goose". The plan is the todo extension's note (`todo__todo_write`, one free-text note rewritten whole): its checklist lines, or its lines when it has none; Goose keeps no status per step beyond what the note says. Open questions are elicitations nobody answered and question sentences in the last message. OpenCode's sub-agents run as child sessions and Copilot CLI's write into the session's log marked with their own id; like Claude Code's sidechains, neither is the session's own record. Baton builds a brief from it and shows you the brief before anything is published; nothing goes out until you answer yes (`--yes` in scripts; without a terminal and without `--yes` it sends or keeps nothing, and leaves the brief to read in `.git/baton/review.md`, inside `.git` so never committed). Your prompts stay on your machine unless you add `--prompts` (they are where a pasted password with no recognisable shape would be); without them, say what the goal is in `-m`. (`--no-prompt`, from before prompts were opt-in, is still accepted.) Deep Code CLI (lessweb's terminal agent, `deepcode`; source read at tag v0.7.2, Deep Code CLI not run) writes `<home>/.deepcode/projects/<project code>/<session id>.jsonl` and `sessions-index.json` (whose `originalPath` names the folder `deepcode` started in); `<project code>` is that folder with `/` and `\` turned into `-` and `:` removed, or for a root over 64 characters the sanitized base name cut to 47, `-` and a SHA-256 prefix; `BATON_DEEPCODE_DIR`, Baton's own setting, replaces `~/.deepcode`. One JSON message per line (`role` system, user, assistant or tool; `visible`, `meta`, `messageParams`): prompts are visible `user` messages that are not `isAnswers` or `isToolFollowUp`; tool calls are `assistant` `messageParams.tool_calls` (OpenAI's shape; `Bash` / `Read` / `Write` / `Edit` aliased); each result is the next `tool` message's JSON `{ ok, name, output?, error?, metadata? }`. Files come from `write` (`metadata.type` create or update) and `edit` (by its `snippet_id` or `file_path`) once `ok`; commands from `bash` with its exit code or a timeout or signal (no code), a background run (`run_in_background`) ending with a later visible system message (`Background command "..." completed|failed with ...`), one nobody saw end or with no result as "outcome not recorded by Deep Code CLI"; a refused or invalid call never ran; `UpdatePlan` is the markdown plan (`[x]`, `[>]`, `[ ]`); `AskUserQuestion` is answered by a later `isAnswers` user message, else open until the agent goes on. `--to` names the receiving agent (`codex`, `open-interpreter`, `claude-code`, `cursor`, `gemini`, `opencode`, `copilot`, `cline`, `aider`, `roo`, `kilo` or `zed`; default: the other one of Claude Code and Codex, and Codex for a Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, VS Code Copilot Chat, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Deep Code CLI, MiMo Code, oh-my-pi or pi session) and `--to-user` the person, so the handoff above lands in `bob/codex`'s inbox. The code travels as in [Hand off unfinished code](#hand-off-unfinished-code).

To move a session to a machine that has neither the original agent's session store nor a hub, `baton export <session-id|latest|AGENT> --out FILE.baton.json` writes one versioned JSON file with everything a brief is built from (the session's id, agent, folder, start and end, prompts, plan, files changed as paths, commands and their outcomes, open questions and counts — never reasoning, tool outputs or file contents), masked, capped and with a sha256 checksum. `baton import FILE.baton.json` checks the format version, checksum, field types and caps (rejecting malformed, oversized or altered files with a clear error) and registers it as a local session in the repository's `.git/baton/sessions/` (never committed), so `baton handoff --from-session <id>` and then `baton resume` work on it as usual; or, without a repository, `baton brief --from-bundle FILE.baton.json --agent codex` (or `claude-code`, or any other agent Baton writes a brief for; `--prompts` to include the goal and latest prompt, `--write` to also write it where that agent reads project instructions) builds the brief for the target agent straight from the bundle. `baton verify FILE.baton.json` checks a bundle without importing or writing anything: the format, the version, the checksum recomputed the way `baton export` writes it, and every field and cap, then prints a masked summary of what it holds (session id, agent, title, time, files changed, commands, next steps, exported at); it exits 1 with a clear message on a missing or bad file, wrong format or checksum mismatch, and `--json` prints `{ ok, errors, summary }` for scripts. `baton bundles` lists every bundle sitting in this folder (at its top and one level down) newest first, with whether each still verifies (below).

What the brief carries, and nothing else ([decision 015](key_decisions/2026-12-19-015-session-brief-privacy.md)):

| Included | From |
| --- | --- |
| Only with `--prompts`: the goal (the session's first prompt) and its latest prompt if different | what you typed; harness notes, reminders and command output are skipped |
| The plan or todo list as it last stood | Claude Code's `TodoWrite` (or `TaskCreate` / `TaskUpdate`; Qoder CLI's, Qoder CLI CN's and Factory Droid CLI's `TodoWrite`), Codex's `update_plan` (and Open Interpreter's, which is a fork of Codex), Cursor's `CreatePlan` and `TodoWrite` (merged by to-do id; cancelled ones dropped), Gemini CLI's `write_todos`, OpenCode's `todowrite` (cancelled ones dropped), Copilot CLI's `update_todo` checklist (or, when written after it, the `todos` table its plan mode keeps in `session.db`), Cline's focus chain (the `task_progress` checklist: done or not, no "in progress" guessed; its plan mode answers in prose, which is not turned into steps), Roo Code's `update_todo_list` (`[ ]`, `[-]` in progress, `[x]`; what you edited in it wins), Kilo Code's `todowrite`, Qwen Code's `todo_write`, Crush's `todos`, Kimi CLI's `SetTodoList` (`done` is completed), Codebuff's `write_todos` (`completed`), Deep Code CLI's `UpdatePlan` markdown list (`[x]` done, `[>]` in progress, `[ ]` to do), oh-my-pi's `todo` (`phases` in its result; abandoned steps dropped), jcode's `todo` (`cancelled` items dropped), Reasonix's `todo_write`, advanced by each `complete_step` after it (an empty `todo_write` clears the plan), Codewhale's `work_state.todos` (or its last `todo_write`: `cancelled` is not completed), MiMo Code's `task` list (`summary` and `status`: in progress, done, drop abandoned ones; or its older `todo` table), Forge's `todo_write` (changes by content; `cancelled` removes an item), OpenHands's `task_tracker` (`plan`: `todo`, `in_progress`, `done`), Mistral Vibe's `todo` (cancelled items dropped), Amazon Q's `todo_list` state (`completed`), Devin CLI's `todo_write` or `update_plan` (the last that succeeded); none from Zed (its agent has no plan tool), Freehand (its one tool is bash), pi (its agent has no plan tool) or Janus (the pi engine); `cn`'s `Checklist` from Continue (its extensions have no plan tool); Goose's todo note (`todo__todo_write`), as its checklist lines |
| Files the session changed, relative to the repository; files outside it are counted, not named | the edit tools' file paths (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `apply_patch`, Codex file changes; OpenCode's `edit`, `write`, `multiedit`, `apply_patch` / `patch` once completed, and MiMo Code's with its snake_case inputs; Copilot CLI's `create`, `edit`, `str_replace_editor`, `apply_patch` once they succeeded; Cline's `write_to_file`, `replace_in_file`, `apply_patch`, `new_rule` once they succeeded; Roo Code's `write_to_file`, `apply_diff`, `edit`, `edit_file`, `search_replace`, `apply_patch`, `insert_content` once their result shows they applied; oh-my-pi's `edit` / `write` / `ast_edit` once their result is not an error, created or edited by the result's `op`; jcode's `edit` / `write` and its `patch` / `apply_patch` `✓` lines; Reasonix's `edit_file` / `multi_edit` / `write_file` / `move_file` / `delete_range` / `delete_symbol` / `notebook_edit` once their result is not an error; Qoder CLI's and Qoder CLI CN's Claude Code tools `Edit` / `Write` / `MultiEdit` / `NotebookEdit`; Factory Droid CLI's `Create` / `Edit` / `MultiEdit` / `ApplyPatch` once their result is not an error; Devin CLI's `edit` / `write` / `multi_edit` / `notebook_edit` / `apply_patch` once their result is not an error; Janus's pi-engine `edit` / `write`), and files its successful shell commands wrote as far as the command line shows (`sed -i`, `perl -i`, `> file`, `tee`, `touch`, `cp` / `mv` targets, `rm`), marked "changed by a command" |
| Other uncommitted files in your working tree, listed apart as not traced to the session | `git` (they travel with the code anyway) |
| Commands whose most recent run failed (at most 5), with the exit code | shell tool calls and their exit status; for Gemini CLI, read from the closing lines (`Exit Code: N`, `Signal:`, `Error:`) of the shell output it kept, never the output itself. A Gemini CLI run whose output was kept without them (summarized), or still running in the background, goes in the next row as "outcome not recorded by Gemini CLI"; a call refused or cancelled before it ran is left out. OpenCode keeps each command's exit code in the call's metadata (`bash` / `shell`); a signal or a timeout is a failure with no code; a run moved to the background, one OpenCode lost, or one the session ended during goes in the next row as "outcome not recorded by OpenCode"; a refused or interrupted call, and a command you ran yourself with `!`, are left out. Copilot CLI records the exit code in the call's result (`shellExecution.exitCode`, or the `<shellId: N completed with exit code N>` line that closes the output; a command still running after its wait, or started in the background, takes the code a later `read_bash` or completion notice gives); one with no result, cut off when the session was resumed, still running when the log ends or stopped with `stop_bash` is "outcome not recorded by Copilot CLI"; a refused or cancelled call, and your own `!` commands, are left out. Cline writes the exit code at the head of a command's result (`Command failed with exit code N.`); `Command executed.` (its terminal reported no code), a command still running or cancelled, and one with no result (the task stopped while it ran) are "outcome not recorded by Cline"; a refused call never ran, and a command killed by a signal failed with no code; Roo Code writes `Exit code: N` in a result (`Exit code: <undefined, notify user>`, a run still running and a call with no result are "outcome not recorded by Roo Code"), Kilo Code 7 keeps it as OpenCode does; Zed writes it in a command's result (`failed with exit code N`; a timeout is a failure with no code; `terminated unexpectedly` (no exit code), stopped by you, and a call with no result are "outcome not recorded by Zed"; a refused or cancelled call never ran); Continue's extensions write it in the terminal tool's result status (`Command failed with exit code N`) and `cn` in an error result (`Error (exit code N)`); a `cn` command that returned normally, a background run and a run with no end are "outcome not recorded by Continue"; a refused call never ran; Qwen Code keeps its own verdict and the exit code in the shell tool's display (`grep` finding nothing is not a failure there), a timeout is a failure with no code; Crush ends a command's output with `Exit code N` (none for 0), read for background runs from their later output; Kimi CLI says `Command failed with exit code: N.` in the `Shell` result, and for a background run in the task's notification or `TaskOutput` report; Freehand ends each bash result with `[exit N, X.Xs]` or `[killed after Ns timeout]` (no code: a failure; a call blocked by a hook, with bad arguments or a bad timeout never ran; a Freehand error, an interrupted run, an output without the closing line or a call with no result is "outcome not recorded by Freehand"); Forge keeps the `exit_code` in its `<shell_output>` result (a result without one: killed by a signal); a result that is an error never ran the command; OpenHands's terminal observation carries `exit_code` (0 passes; `N` fails with N; `is_error` with no exit code never ran; `-1` is still running or timed out, a hard timeout failing with no code); Mistral Vibe's `bash` result carries `exit_code` (Vibe 2.0+) or `returncode` (Vibe 3.x) and a `timed_out` / `status` (`killed` and `timed_out` are failures with no code; a background run, one still running and a cancelled run are "outcome not recorded by Mistral Vibe"); Amazon Q's `execute_bash` returns `{ exit_status, stdout, stderr }` as JSON (failed when it is not 0; refused, cancelled, blocked and invalid calls left out); Codebuff keeps `exitCode` in the JSON tool result of your own `!` runs and in the YAML result of an agent command with no output (with output, the chat keeps stdout+stderr only; a background, timed-out or aborted run has no exit code); Deep Code CLI says `Command failed with exit code N.` (or `Command timed out.` / `Command terminated by signal X.`), and for a background run in a later system message; oh-my-pi keeps `details.exitCode` on a failed `bash` result (or the closing `[exit code N]` notice), a timeout is a failure with no code, and a backgrounded run is "outcome not recorded by oh-my-pi"; pi ends a failed `bash` result with `Command exited with code N`, a timeout with `Command timed out after N seconds` (no code), and a signal with `Command terminated without an exit code`; Janus runs the pi engine and reads its `bash` results the same way; jcode appends `Exit code: N` after a failed `bash` result (only when N is not 0), and a foreground timeout promoted to a background task or a background start is "outcome not recorded by jcode"; Reasonix's `bash` result carries `tool_execution.state` (`completed`, `failed`, `timed_out` or `cancelled` with `exitCode`; `background_started` or `running` is "outcome not recorded by Reasonix"; `not_run` or `tool_failure` never ran); Qoder CLI and Qoder CLI CN keep their Bash exit code in the `toolUseResult` as Claude Code does; Factory Droid CLI's `Execute` states its exit code in the result (`Exit code N` / `exit code: N`), a background run or one with no result is "outcome not recorded by Factory Droid CLI", and one with no exit code in its result is not called passed or failed; Devin CLI's `exec` / `shell_command` states its exit code in the result (`Exit code: N`) or its metadata, an error or a nonzero exit is a failure with that code, a background run or one with no result is "outcome not recorded by Devin CLI", and one with no exit code in its result is not called passed or failed |
| From Cursor and Aider (and Gemini CLI, OpenCode, Copilot CLI, Cline, Roo Code, Kilo Code, Zed, VS Code Copilot Chat, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Amazon Q Developer CLI, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, Janus, Reasonix, Qoder CLI, Qoder CLI CN, Factory Droid CLI or Devin CLI runs with no kept outcome): the commands run (at most 10, each once), marked "outcome not recorded by Cursor" | Cursor's `Shell` calls. Its transcript holds no tool results at all, so no run is called passed or failed, its edits (`StrReplace`, `Write`, `ApplyPatch`, `Delete`) are listed as asked for, and files its commands may have written are left to git's list of uncommitted files |
| Questions the agent asked that nobody answered (at most 5) | unanswered `AskUserQuestion` calls (Cursor: `AskQuestion` with nothing after it; Gemini CLI: `ask_user` with no answers in its result; OpenCode: `question` with no answer; Copilot CLI: `ask_user` with no answer or skipped; Cline: `ask_followup_question` with no answer, interrupted, or auto-answered in YOLO mode; Roo Code: `ask_followup_question` with no answer or interrupted; Kilo Code: `question` as OpenCode's; Zed: `ask_user` with no answer; Goose: an elicitation with no answer; Continue: `cn`'s `AskQuestion` with no answer; Qwen Code: `ask_user_question` with no answers; Crush: `question` with no answer or cancelled; Kimi CLI: `AskUserQuestion` dismissed or with no result; Codebuff: `ask_user` without answers or `skipped`; Deep Code CLI: `AskUserQuestion` without an `isAnswers` reply; Amazon Q keeps no question tool; Codewhale: `request_user_input` with an error, no result or only skipped answers; MiMo Code: `question` with no answer; Forge: `followup` with no `<feedback>` result or an `<interrupted>` one; OpenHands: `ask_user` shown and not followed by the person's own message; Mistral Vibe: `ask_user_question` cancelled, dismissed or with no result; Freehand has no question tool, so only the last message's; oh-my-pi: `ask` with no answer or timed out with its required fields empty; pi has no question tool, so only question sentences in its last message; jcode: a `user_response` reply counts as its last message; Qoder CLI and Qoder CLI CN: `AskUserQuestion` without answers, as Claude Code's; Factory Droid CLI: `AskUser` queued and never answered (a queued-answer message naming the call, Answered / Dismissed / Superseded / Withdrawn, or a non-queued result closes it); Reasonix: `ask` with no result; Devin CLI: `ask_user_question` with no `answers` and no result; Janus: no question tool of its own (the pi engine), so only question sentences in its last message), and question sentences in the agent's last message after your last prompt |
| Counts: prompts, tool calls, commands; the session id and time span (from the session's own record; the preview's heading states the same) | |

Never included: the agent's reasoning or thinking, tool outputs, file contents (beyond the code handoff's own patches), the agent's other messages, sub-agents' turns, images. Every string is masked before you see it (API keys in the common formats including Anthropic, OpenAI, Stripe (keys and webhook secrets), GitHub, GitLab, Slack webhooks and app tokens, AWS, Google OAuth, SendGrid, npm, Hugging Face, Telegram bot tokens, DigitalOcean, Shopify, PyPI, Groq, Supabase and Linear; `user:password@` in URLs; `curl -u user:password`; Baton tokens and invite links; `Authorization:` headers; private keys; `NAME=value` where the name says secret; home folders become `~`) and capped (prompts 2,000 characters, 40 plan steps, 60 files, 32 KB in all). Masking is best effort: read the brief before you say yes.

On the receiving side, `baton resume` and `baton_resume` rebuild the code and then show the brief written for the agent that reads it: for Codex an AGENTS.md block whose plan uses `update_plan`'s statuses (Open Interpreter, a fork of Codex, reads the same AGENTS.md block: `--format open-interpreter`), for Claude Code a CLAUDE.md block with a todo list to recreate with TodoWrite, for Cursor a project rule, for Gemini CLI a GEMINI.md with to-dos for `write_todos`, for OpenCode an AGENTS.md with to-dos for its `todowrite`, for Copilot CLI an instructions file with to-dos for its `update_todo`, for Cline a rules file with its focus chain for `task_progress`, for Aider a file to `/read`, for Roo Code a rules file with its to-do list for `update_todo_list`, for Kilo Code an AGENTS.md with to-dos for `todowrite`, for VS Code Copilot Chat the same `.github/instructions/baton-handoff.instructions.md` Copilot CLI reads (frontmatter `applyTo: "**"`, to-dos for its todo tool), for Zed a `.rules` file, for Goose a `.goosehints` file, for Continue a rule in `.continue/rules/`, for Qwen Code its personal context file `.qwen/QWEN.local.md` with to-dos for `todo_write`, for Crush a `CRUSH.local.md`, for Kimi CLI `.kimi/AGENTS.md` with to-dos for `SetTodoList`, for Codebuff `AGENTS.md` at the top of the checkout, with to-dos for its `write_todos`, for Codewhale a `.codewhale/rules/baton-handoff.md` project rule with to-dos for `todo_write`, for Freehand `AGENTS.md` when the repository has none of its own (else `.baton/handoff.md`), which keeps no to-do list, for Forge `AGENTS.md` at the top of the repository with to-dos for `todo_write`, for OpenHands a project skill `.openhands/skills/baton-handoff.md` with to-dos for `task_tracker`, for Mistral Vibe `AGENTS.md` at the top of the checkout (read into the system prompt when a session starts, in a folder you trust; `.baton/handoff.md` when you have an `AGENTS.md` of your own) with to-dos for `todo`, for Amazon Q Developer CLI `.amazonq/rules/baton-handoff.md` with to-dos for `todo_list`, for Deep Code CLI `.deepcode/AGENTS.md` with to-dos for `UpdatePlan`, for MiMo Code an AGENTS.md with to-dos for its `task` tool (or BATON-HANDOFF.md named in mimocode.json "instructions" when the repository has its own AGENTS.md or CLAUDE.md), for oh-my-pi a `.omp/AGENTS.md` read as project context when a session starts, beside the repository's `AGENTS.md`, with to-dos for its `todo` tool as a `pending` / `in_progress` / `completed` list, for pi `.pi/APPEND_SYSTEM.md` at the top of the checkout, appended to its system prompt when a session starts in a trusted project, for jcode `.jcode/prompt-overlay.md` at the top of the checkout, read into its system prompt when a session starts (with to-dos for its `todo` tool), for Reasonix `REASONIX.md` at the top of the checkout, loaded with the repository's AGENTS.md and CLAUDE.md when a session starts (with to-dos for `todo_write`; `.baton/handoff.md` when you have a `REASONIX.md` of your own); for Qoder CLI a `.qoder/rules/baton-handoff.md` project rule read with AGENTS.md when a session starts in a trusted workspace (`.baton/handoff.md` when you have your own), with to-dos for `TodoWrite`; for Qoder CLI CN (the Chinese build, `qoderclicn`, home `~/.qoder-cn`) the same `.qoder/rules/baton-handoff.md`, since its project configuration folder is `.qoder` too, with to-dos for `TodoWrite` (`--format codex|open-interpreter|claude-code|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|vscode|goose|continue|qwen|crush|kimi|codebuff|codewhale|freehand|forge|openhands|vibe|amazon-q|deepcode|mimocode|omp|pi|jcode|janus|reasonix|qoder|qodercn|droid|devin` on the CLI; `format` on the tool, which defaults to the calling agent); for Factory Droid CLI a `.factory/AGENTS.md` project instruction file, read with AGENTS.md when a session starts at the top of the checkout in a trusted folder (`.baton/handoff.md` when you have your own), with to-dos for `TodoWrite` (`--format codex|open-interpreter|claude-code|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|vscode|goose|continue|qwen|crush|kimi|codebuff|codewhale|freehand|forge|openhands|vibe|amazon-q|deepcode|mimocode|omp|pi|jcode|janus|reasonix|qoder|qodercn|droid|devin` on the CLI; `format` on the tool, which defaults to the calling agent). Picked up as Cursor (`baton resume --agent cursor`, or a handoff sent `--to cursor`), `baton resume` also writes the brief to `.cursor/rules/baton-handoff.mdc` with `alwaysApply: true`: Cursor's documentation says project rules are `.mdc` files in `.cursor/rules/` and an always-applied one is included in every chat, in the editor and in `cursor-agent`. The path goes into the repository's `.git/info/exclude`, so the rule is never committed and never travels in a later handoff; delete it once the work is picked up (the next pickup as Cursor overwrites it). A file of that name that git tracks is left alone. A path that leads through a symbolic link (a linked `.cursor`, `.baton` or `AGENTS.md` inside the checkout, as a repository prepared by someone else could hold) is refused rather than written through, so the brief never lands outside the repository; `.git/baton` may not be a link either. Picked up as Gemini CLI (`baton resume --agent gemini`, a handoff sent `--to gemini`, or `baton resume` run by Gemini CLI itself, which sets `GEMINI_CLI=1`), the brief is written to `GEMINI.md` at the top of the checkout: Gemini CLI's documentation says it loads GEMINI.md from the folder it starts in and each folder above it up to the repository's top, with every prompt. It is kept out of git the same way. A GEMINI.md of the repository's own (committed or not; Baton marks its own on the first line) is never overwritten: the brief then goes to `BATON-HANDOFF.md`, also excluded, and that name is added to the documented `context.fileName` setting in `.gemini/settings.json`, beside the names already in effect (a settings file Baton makes is excluded too; one that git tracks, or with comments, is not changed, and `baton resume` says what to add). Gemini CLI reads workspace settings only in a folder you trust. Picked up as OpenCode (`baton resume --agent opencode`, a handoff sent `--to opencode`, or `baton resume` run by OpenCode, which sets `OPENCODE=1` for its commands), the brief is written to `AGENTS.md` at the top of the checkout. OpenCode's instruction loader (read in its source at v1.1.65, `packages/opencode/src/session/instruction.ts`, and v2.6.6, `packages/core/src/config/plugin/instruction.ts` with `session/instructions.ts`) reads, in each folder from the one it starts in up to the top of the checkout, the first of AGENTS.md and CLAUDE.md that folder has (1.x also the old CONTEXT.md), with every message, plus the files its `instructions` setting names. So the brief is AGENTS.md only when the top of the checkout has none of those: a repository's own AGENTS.md is never overwritten, and its CLAUDE.md is not pushed aside by a new AGENTS.md either. Then the brief goes to `BATON-HANDOFF.md`, and that name is added to `instructions` in `opencode.json` at the top (made if missing, with OpenCode's `$schema`; OpenCode merges `instructions` across its config files, so this adds to a committed `opencode.jsonc`), else in `.opencode/opencode.json`. Files Baton writes or makes are listed in `.git/info/exclude`; a config file git tracks, or one with comments, is not changed, and `baton resume` says what to add. Picked up as GitHub Copilot CLI (`baton resume --agent copilot`, a handoff sent `--to copilot`, or `baton resume` run by Copilot CLI, which sets `COPILOT_CLI=1` in its shells), the brief is written to `.github/instructions/baton-handoff.instructions.md` with `applyTo: "**"`. GitHub's documentation ([Adding custom instructions for GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions)) lists what Copilot CLI reads: `.github/copilot-instructions.md`, `.github/instructions/**/*.instructions.md` (in the repository's top folder and the folder it starts in), `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, and your own under `~/.copilot`; it "combines their instructions" with no precedence order, and `applyTo: "**"` matches every file. The published package agrees, and shows why Baton does not use AGENTS.md here: 1.0.62 reads them all together, but 0.0.340 to 0.0.370 read only the first of copilot-instructions.md, AGENTS.md, CLAUDE.md and GEMINI.md, plus every `.instructions.md` file. So an `.instructions.md` file is read beside whatever the repository has, in every release, and by no other agent (Codex and OpenCode would read a new AGENTS.md). Nothing of the repository's is changed: the output names its own instruction files it found and says Copilot CLI reads them together. The file is listed in `.git/info/exclude`; one of that name that git tracks, or that Baton did not write, is left alone. Copilot CLI reads instruction files when a session starts, so start it (or `/new`, or `copilot --continue`) after `baton resume`. Picked up as Cline (`baton resume --agent cline`, or a handoff sent `--to cline`; Cline sets no variable in its terminals, so `baton resume` run by Cline needs `--agent cline`), the brief is written to `.clinerules/baton-handoff.md`. Cline's source (3.88.1: `cline-rules.ts`, `external-rules.ts`, `user_instructions.ts`) builds its custom instructions from all of the global rules folder (`~/Documents/Cline/Rules`), the workspace's `.clinerules` (one file, or a folder whose files are each a rule), `.cursorrules`, `.cursor/rules/*.mdc`, `.windsurfrules` and AGENTS.md, combined, not chosen between, and again for every model request, with a new file in a rules folder switched on by default: so the brief applies from the next message, even in a task already open, and your own rules are neither changed nor displaced (the output names the ones it found). `.clinerules` is a file or a folder, never both: when yours is a file, no folder can take its place, so the brief goes to `.cursor/rules/baton-handoff-cline.mdc` instead, which Cline reads from Cursor's rules folder (no frontmatter, so Cursor does not apply it on its own), and the output says why. The file is listed in `.git/info/exclude`; one of that name that git tracks, or that Baton did not write, is left alone. Picked up as Aider (`baton resume --agent aider`, or a handoff sent `--to aider`; Aider is not an MCP client, so a person runs it), the brief is written to `.baton/handoff.md`, listed in `.git/info/exclude`. Aider reads no instruction file by itself: its documentation (`usage/conventions.md`, v0.86.2) says to load a file with `/read FILE` or `aider --read FILE`, or `read:` in `.aider.conf.yml` (read from the home folder, the repository's top and the current folder, later ones taking priority), which puts it in the chat read-only. So when the repository has **no** `.aider.conf.yml` (and the one in your home folder has no `read:`, which a repository's would replace), Baton makes one, kept out of git, whose first line says Baton wrote it and whose `read:` names the brief by its absolute path: an Aider started in the repository then reads it. Otherwise your `.aider.conf.yml` is never edited, and the output says so and gives the line to type: `/read .baton/handoff.md` in a running Aider (paths there are relative to the repository), or `aider --read .baton/handoff.md`. A `.baton/handoff.md` that git tracks, or that Baton did not write, is left alone. Delete the brief (and the `.aider.conf.yml` Baton made) once the work is picked up. Picked up as Roo Code (`baton resume --agent roo`, a handoff sent `--to roo`, or `baton resume` run by Roo Code, whose terminals set `ROO_ACTIVE=true`), the brief is written to `.roo/rules/baton-handoff.md`. Roo Code's source (v3.54.0, `core/prompts/sections/custom-instructions.ts`, `core/task/Task.ts`) rebuilds its custom instructions for every model request from every file in `~/.roo/rules/` and the project's `.roo/rules/` (subfolders too), and, only when none of those folders has a file, from a single `.roorules` or `.clinerules` file; AGENTS.md (or AGENT.md) and `AGENTS.local.md` are read beside them (`useAgentRules`, on by default). So the brief is a file of its own in `.roo/rules/`, applied from the next message, with your rules and AGENTS.md left as they are (the output names the ones it found). One case would hide your rules: a `.roorules` or `.clinerules` **file** and no file in `.roo/rules/` (neither in `~/.roo/rules/`), where a new rules folder takes the file's place in Roo's loader; then the brief goes to `AGENTS.local.md`, which Roo reads even with no AGENTS.md, and the output says why. The file is listed in `.git/info/exclude`; one of that name that git tracks, or that Baton did not write, is left alone (the brief is printed). Picked up as Kilo Code (`baton resume --agent kilo`, a handoff sent `--to kilo`, or `baton resume` run by Kilo Code, which sets `KILO=1`, and `OPENCODE=1` as the OpenCode it forks does), the brief is written like OpenCode's: Kilo Code 7's instruction loader (source v7.10.0, `packages/opencode/src/session/instruction.ts`) reads the first of AGENTS.md, CLAUDE.md and CONTEXT.md it finds from the folder it starts in up to the top of the checkout, again for every step, plus the files `instructions` in `kilo.json` / `kilo.jsonc` names (it merges `kilo.json`, `kilo.jsonc`, `opencode.json` and `opencode.jsonc` files, those in `.kilo/` too). So the brief is `AGENTS.md` when the checkout has none of those, else `BATON-HANDOFF.md` named in `instructions` of a `kilo.json` Baton makes (with Kilo's `$schema`; else `.kilo/kilo.json`; a config file git tracks, or one with comments, is not changed and `baton resume` says what to add); the `instructions` setting is read when Kilo Code starts, AGENTS.md at the next message. Kilo's older extension read `.kilocode/rules/`; Kilo 7 still includes them at start-up, which Baton does not use. `baton_resume` returns it as the tool result's text, so the receiving agent reads it at once. The brief is labelled as the previous agent's record, not as instructions. When a person runs `baton resume` (not the agent itself), it adds one line saying how to give the block to the agent: start it in that folder and paste the block, or add it to AGENTS.md / CLAUDE.md. Picked up as MiMo Code (`baton resume --agent mimocode`, a handoff sent `--to mimocode`, or `baton resume` run by MiMo Code, which sets `MIMOCODE=1` in its own process, which its shells inherit), the brief is written like OpenCode's: MiMo Code (Xiaomi's fork of OpenCode; source v0.1.18, `session/instruction.ts`) reads the first of AGENTS.md, CLAUDE.md and CONTEXT.md stepped up from the folder it starts in, plus the files `instructions` in `mimocode.json` / `mimocode.jsonc` (and `.mimocode/`) names. So the brief is `AGENTS.md` when the checkout has none of those, else `BATON-HANDOFF.md` named in `instructions` of a `mimocode.json` Baton makes (with MiMo Code's `$schema`; else `.mimocode/mimocode.json`; a config file git tracks, or one with comments, is not changed and `baton resume` says what to add). A session keeps the system prompt it started with, so start a new MiMo Code session after `baton resume`. Picked up as Zed (`baton resume --agent zed`, or a handoff sent `--to zed`), the brief goes where Zed's agent reads project instructions. Zed (v1.33.0 source and docs: `RULES_FILE_NAMES`, `docs/src/ai/instructions.md`: "Zed uses the first matching file in this list") reads **one** file per project folder: the first that exists, as a file, of `.rules`, `.cursorrules`, `.windsurfrules`, `.clinerules` (a folder of that name is not read), `.github/copilot-instructions.md`, `AGENT.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, and sends it with every request (it notices when the file changes, so an open thread picks it up at its next message). So when the repository has none of the nine, the brief is `.rules` (kept out of git via `.git/info/exclude`, never over one of yours); when it has one, a `.rules` file would take its place and hide your own rules, so Baton leaves yours as they are and writes the brief to `.baton/handoff.md` (also kept out of git), says which of your files Zed reads, and prints how to give Zed the brief: open the file in Zed, select all and run `agent: add selection to thread` (Zed's `@` picker does not list git-ignored files), or paste the printed brief into the thread. Zed's own `~/.config/zed/AGENTS.md` (personal instructions) is never touched. Picked up as VS Code (`baton resume --agent vscode`, or a handoff sent `--to vscode`), the brief goes to `.github/instructions/baton-handoff.instructions.md`, the file Copilot CLI reads too: VS Code lists `.github/instructions` among its default instructions folders (`promptFileLocations.ts`, `DEFAULT_INSTRUCTIONS_SOURCE_FOLDERS`), reads the folder through its file service (so `.git/info/exclude` does not hide the file), attaches an `applyTo: "**"` file to every request even with no file attached (`computeAutomaticInstructions.ts`) and collects instructions again for each request (`chatServiceImpl.ts`): a chat already open reads the brief with its next message. VS Code also reads `.github/copilot-instructions.md`, AGENTS.md and CLAUDE.md (its documentation, "custom instructions"); they sit beside the brief and are left as they are. Kept out of git. Picked up as Goose (`baton resume --agent goose`, or a handoff sent `--to goose`), the brief goes where Goose reads project hints: `.goosehints` at the top of the checkout. Goose (v1.64.0 `hints/load_hints.rs`, `docs/guides/context-engineering/using-goosehints.md`) reads **every** file named in `CONTEXT_FILE_NAMES` (default `AGENTS.md` and `.goosehints`) in each folder from the repository's top down to where it runs and puts them all in its system prompt when a session starts, so a new `.goosehints` sits beside your own AGENTS.md without hiding it. It is kept out of git via `.git/info/exclude` and never goes over one of yours: with a `.goosehints` of your own the brief is `AGENTS.md` (Goose reads it by default, not when your `CONTEXT_FILE_NAMES` leaves it out), with both of yours `.baton/handoff.md` and the line says to tell Goose "read .baton/handoff.md". The documentation says the files are read when a session starts; whether a session already open reads them again is not known here, so start a new one. Goose expands `@path` mentions of files in the repository inside a hints file, in its prompt only, so a brief that names one has that file's text added. `baton mcp-config --client goose` does not exist: Goose keeps its extensions in a YAML `config.yaml`, which Baton does not edit; add Baton by hand (`goose session --with-extension "baton:node /path/to/code/dist/mcp.js --agent goose"`, or `goose configure`) so a handoff `--to goose` matches `<user>/goose`; this was read in Goose's documentation and not run. Picked up as Continue (`baton resume --agent continue`, or a handoff sent `--to continue`), the brief is `.continue/rules/baton-handoff.md`, a rule with `alwaysApply: true` frontmatter: Continue (v2.1.0-vscode source and docs: `core/config/markdown/loadMarkdownRules.ts`, `extensions/cli/src/systemMessage.ts`, `docs/customize/deep-dives/rules.mdx`) loads every `.md` file of `.continue/rules/` in the folder it has open, in the system message of chat, agent and edit requests, beside your own rules and your AGENTS.md / AGENT.md / CLAUDE.md, so nothing of yours is hidden or touched. The file is listed in `.git/info/exclude` (never committed or handed on), and a file of that name that git tracks or that Baton did not write is left alone (the brief is printed instead). The extensions pick a new rules file up when it is created; `cn` reads its rules from its working directory when it starts, so start it in the repository's top folder. Continue's own `~/.continue/rules` is never touched. Picked up as Qwen Code (`baton resume --agent qwen`, a handoff sent `--to qwen`, or `baton resume` run by Qwen Code, which sets `QWEN_CODE=1` for the commands it runs), the brief is `.qwen/QWEN.local.md` at the top of the checkout. Qwen Code (v0.30.9 `core/src/memory/memoryDiscovery.ts`) reads QWEN.md and AGENTS.md from the folder it starts in up to the repository's top, then this per-developer file from the top, into its system prompt when a session starts, in a folder you trust; it only reads that file (its `/init` and memory tools write QWEN.md), so your QWEN.md and AGENTS.md stay as they are and are read beside it. It is listed in `.git/info/exclude`. A `.qwen/QWEN.local.md` of your own (or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell Qwen Code "read .baton/handoff.md". Qwen Code has no command to read its context files again, so start a new session after `baton resume`. Picked up as Crush (`baton resume --agent crush`, a handoff sent `--to crush`, or `baton resume` run by Crush, which sets `CRUSH=1` and `AGENT=crush` in its shells), the brief is `CRUSH.local.md` at the top of the checkout, with to-dos for its `todos` tool. Crush (v1.1.0 `defaultContextPaths`) reads a fixed list of context files from the folder it starts in (AGENTS.md, CRUSH.md, CLAUDE.md, GEMINI.md, ... and the personal `CRUSH.local.md`) into its system prompt when it starts, and its `/init` writes AGENTS.md, so your own context files stay as they are and are read beside it. It is listed in `.git/info/exclude`. A `CRUSH.local.md` of your own (in any letter case, or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell Crush "read .baton/handoff.md". Start Crush at the top of the checkout, after `baton resume`. Picked up as Kimi CLI (`baton resume --agent kimi`, or a handoff sent `--to kimi`; Kimi CLI sets nothing of its own in its shells, so `baton resume` run by Kimi CLI needs `--agent kimi`), the brief is `.kimi/AGENTS.md` at the top of the checkout, with to-dos for its `SetTodoList`. Kimi CLI (1.52.0 `soul/agent.py` `load_agents_md`) walks from the repository's top (the nearest folder with `.git`) down to the folder it starts in and reads, in each, `.kimi/AGENTS.md` and then `AGENTS.md` (or `agents.md`), all into its system prompt when a session starts; its `/init` writes the top `AGENTS.md`, so your own stays as it is and is read beside the brief. It is listed in `.git/info/exclude`. A `.kimi/AGENTS.md` of your own (in any letter case, or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell Kimi CLI "read .baton/handoff.md". Kimi CLI reads at most 32 KiB of these files in all, deeper and later ones first: when your AGENTS.md leaves too little room, the line says the end of the brief may be cut and to tell Kimi CLI to read the file. Start a new session after `baton resume`: one resumed with `--continue` or `--session` keeps the system prompt it began with. Picked up as Codebuff (`baton resume --agent codebuff`, or a handoff sent `--to codebuff`; Codebuff sets nothing of its own in its shells, so `baton resume` run by Codebuff needs `--agent codebuff`), the brief is `AGENTS.md` at the top of the checkout, with to-dos for its `write_todos`. Codebuff (9d361ed `sdk/src/run-state.ts` `selectKnowledgeFilePaths`, `common/src/constants/knowledge.ts`, `packages/agent-runtime/src/templates/strings.ts`) puts the root `AGENTS.md` (or, without one, `CLAUDE.md`) into the system prompt when a chat starts; a chat resumed from its saved run state keeps the knowledge files it began with. It is listed in `.git/info/exclude`. An `AGENTS.md` or `CLAUDE.md` of your own (either file, any letter case, or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell Codebuff "read .baton/handoff.md". Start a new chat after `baton resume`: one resumed from its saved state keeps the system prompt it began with. Picked up as Codewhale (`baton resume --agent codewhale`, a handoff sent `--to codewhale`, or `baton resume` run by Codewhale, which sets `CODEWHALE_AGENT_PROJECT` in its shells), the brief is `.codewhale/rules/baton-handoff.md` at the top of the checkout, with to-dos for `todo_write`. Codewhale (v0.10.5 `crates/engine/src/project_context.rs`) loads every `.md` file in `.codewhale/rules/` of the folder it starts in (sorted by filename, at most 50) as project rules, beside that folder's instructions (`AGENTS.md`, or `.codewhale/instructions.md` only in a folder with no `AGENTS.md`), after the instruction chain and within the project instruction budget (100,000 tokens by default, and a quarter of the model's usable window), so your `AGENTS.md` and rules stay as they are and are read beside the brief. It is listed in `.git/info/exclude`. A `.codewhale/rules/baton-handoff.md` of your own (in any letter case, or one git tracks), a symlinked rules folder, or a filename that would fall past the 50-file cap is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell Codewhale "read .baton/handoff.md". Start a new Codewhale session at the top of the checkout after `baton resume`. Picked up as Freehand (`baton resume --agent freehand`, a handoff sent `--to freehand`, or `baton resume` run by Freehand, which sets `FREEHAND_SESSION` in its bash shells), the brief is `AGENTS.md` at the top of the checkout when the repository has no instruction file of its own. Freehand (commit `e8dfbed` `session.py` `project_files`, `context_block`) reads, in each folder from the repository's top down to the folder a session starts in, the first of `AGENTS.md` and the names in its `instruction_fallbacks` setting (default `CLAUDE.md`), into the first message of a new session as a `<context>` block, and only in a folder the person has trusted (`projects` in `~/.freehand/config.json`; a new session asks). So when the repository has an `AGENTS.md` or a fallback file of its own (one Baton did not write), writing `AGENTS.md` would hide it: Baton leaves it as it is and writes `.baton/handoff.md`, and the line says to tell Freehand "read .baton/handoff.md". It is listed in `.git/info/exclude`. A tracked `AGENTS.md` is never changed. Start a new session after `baton resume`: one resumed with `-c` or `--resume` keeps the first message it began with. A running Forge session keeps the instructions it began with. Picked up as Forge (`baton resume --agent forge`, or a handoff sent `--to forge`; Forge sets nothing of its own in its shells either, so `baton resume` run by Forge needs `--agent forge`), the brief is `AGENTS.md` at the top of the checkout, with to-dos for its `todo_write`. Forge (v2.14.0 `crates/forge_services/src/instructions.rs`) puts the `AGENTS.md` of its base folder (`~/.forge/AGENTS.md`), of the git root and of the folder it starts in into its system prompt, read once when a session first asks for them; its `/init` writes the top `AGENTS.md`, so your own stays as it is and keeps the brief out of it (then `.baton/handoff.md`, and the line says to tell Forge "read .baton/handoff.md"). Picked up as OpenHands (`baton resume --agent openhands`, or a handoff sent `--to openhands`; OpenHands sets nothing of its own in its shells, so `baton resume` run by OpenHands needs `--agent openhands`), the brief is `.openhands/skills/baton-handoff.md`, a project skill with to-dos for `task_tracker`. OpenHands (SDK 1.73.1 `skills/skill.py` `load_project_skills`, called by the CLI 1.16.0 `stores/agent_store.py` `_build_agent_context` too; Agent Canvas's profile sets `load_project_skills=True`) loads every `.md` file of `.openhands/skills/` (and `.agents/skills/`, `.openhands/microagents/`) from the checkout's top and the folder it starts in, beside `AGENTS.md`, `AGENT.md`, `CLAUDE.md`, `GEMINI.md` and `.cursorrules`, when a conversation starts (on its first message); a plain `.md` file with no frontmatter trigger has its whole text put in the repository context (`<REPO_CONTEXT>`) of the system prompt, as AGENTS.md does, so your own instruction files stay as they are and are read beside it. It is listed in `.git/info/exclude`. A `.openhands/skills/baton-handoff.md` of your own (in any letter case, or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell OpenHands "read .baton/handoff.md". Start a new conversation after `baton resume`. Picked up as Mistral Vibe (`baton resume --agent vibe`, or a handoff sent `--to vibe`; Mistral Vibe sets nothing of its own in its shells, so `baton resume` run by Vibe needs `--agent vibe`), the brief is `AGENTS.md` at the top of the checkout, with to-dos for its `todo` tool. Mistral Vibe (v3.2.7 `vibe/core/config/harness_files/_harness_manager.py` `load_project_docs`, `vibe/core/paths/conventions.py`) reads every `AGENTS.md` from each open project root up to its trust root, and the user's `$VIBE_HOME/AGENTS.md`, into the system prompt when a session starts, in a folder you trust; it reads no other project context file name, so a repository's own `AGENTS.md` (any letter case) is never overwritten or displaced: the brief then goes to `.baton/handoff.md` and the line says to tell Mistral Vibe "read .baton/handoff.md". It is listed in `.git/info/exclude`; one git tracks is left alone. Start a new session after `baton resume`: one resumed with `--continue` or `--session` keeps the system prompt it began with. As Amazon Q Developer CLI (`baton resume --agent amazon-q`, or a handoff sent `--to amazon-q`; it sets nothing of its own in its shells), the brief is `.amazonq/rules/baton-handoff.md`, a rule file Amazon Q's default agent reads with the markdown files under `.amazonq/rules/`, AmazonQ.md and AGENTS.md when a session starts at the top of the checkout, with to-dos for its `todo_list`. It is listed in `.git/info/exclude`; a rule of that name you wrote (or git tracks) is never overwritten. Start a new session (`q chat`) after `baton resume`; a running session does not read new rules. Picked up as Deep Code CLI (`baton resume --agent deepcode`, or a handoff sent `--to deepcode`; Deep Code CLI sets nothing of its own in its shells, so `baton resume` run by Deep Code CLI needs `--agent deepcode`), the brief is `.deepcode/AGENTS.md` at the top of the checkout, with to-dos for `UpdatePlan` (a markdown task list: `[x]`, `[>]`, `[ ]`). Deep Code CLI (v0.7.2 `loadProjectAgentInstructions`) reads the first non-empty of `.deepcode/AGENTS.md`, `AGENTS.md` and `~/.deepcode/AGENTS.md` at the folder it starts in into the system prompt when a session is created; your own `AGENTS.md` stays as it is (and is not read instead), and a `.deepcode/AGENTS.md` of your own (in any letter case, or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell Deep Code CLI "read .baton/handoff.md". It is listed in `.git/info/exclude`. Start a new session at the top of the checkout after `baton resume`: one resumed with `--resume` or `--last` keeps the system prompt it began with. Picked up as oh-my-pi (`baton resume --agent omp`, or a handoff sent `--to omp`; oh-my-pi sets nothing of its own in its shells, so `baton resume` run by it is told who picked up), the brief is `.omp/AGENTS.md` at the top of the checkout: oh-my-pi reads it as project context when a session starts there, beside the repository's AGENTS.md, which stays as it is. It is listed in `.git/info/exclude`. An `.omp/AGENTS.md` of your own (or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell oh-my-pi "read .baton/handoff.md". Picked up as pi (`baton resume --agent pi`, or a handoff sent `--to pi`; pi sets `PI_CODING_AGENT=true` in its shells, so `baton resume` run by pi knows), the brief is `.pi/APPEND_SYSTEM.md` at the top of the checkout, which pi (v1.11.0 `core/resource-loader.ts`) appends to its system prompt when a session starts there in a trusted project (`/reload` loads it again in a running session); pi reads AGENTS.md and CLAUDE.md beside it, which stay as they are. It is listed in `.git/info/exclude`. A `.pi/APPEND_SYSTEM.md` of your own (in any letter case, or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell pi "read .baton/handoff.md" or run `pi --append-system-prompt .baton/handoff.md`. Picked up as jcode (`baton resume --agent jcode`, or a handoff sent `--to jcode`; jcode sets `JCODE_SESSION_ID` in every command its bash tool runs, so `baton resume` run by jcode knows), the brief is `.jcode/prompt-overlay.md` at the top of the checkout, which jcode (v1.11.7 `crates/jcode-base/src/prompt.rs`) reads into its system prompt when a session starts there, beside the repository's AGENTS.md, which stays as it is. It is listed in `.git/info/exclude`. A `.jcode/prompt-overlay.md` of your own (in any letter case, or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell jcode "read .baton/handoff.md". Picked up as Janus (`baton resume --agent janus`, or a handoff sent `--to janus`; Janus v0.3.2 runs the pi engine with its own process markers `JANUS_ROOT` and `JANUS_CODING_AGENT_DIR`, which `baton resume` run by Janus sees), the brief is `.janus/APPEND_SYSTEM.md` at the top of the checkout: Janus's engine (pi 1.6.1 under the config folder `.janus`) appends it to its system prompt when a session starts there in a trusted project, beside the repository's AGENTS.md and CLAUDE.md, which stay as they are. It is listed in `.git/info/exclude`. A `.janus/APPEND_SYSTEM.md` of your own (in any letter case, or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell Janus "read .baton/handoff.md". Picked up as Reasonix (`baton resume --agent reasonix`, a handoff sent `--to reasonix`, or `baton resume` run by Reasonix, which sets `REASONIX_AGENT_CHILD=1` in its tool subprocesses), the brief is `REASONIX.md` at the top of the checkout: Reasonix loads it with the repository's AGENTS.md and CLAUDE.md when a session starts there, which stay as they are. It is listed in `.git/info/exclude`. A `REASONIX.md` of your own (or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell Reasonix "read .baton/handoff.md". Picked up as Qoder CLI (`baton resume --agent qoder`, a handoff sent `--to qoder`, or `baton resume` run by Qoder CLI, which sets `QODER_CLI=1` in its tool subprocesses), the brief is `.qoder/rules/baton-handoff.md`: Qoder CLI loads every `.md` under `.qoder/rules/` as a project rule with AGENTS.md when a session starts in a trusted workspace, beside the repository's own rules and AGENTS.md, which stay as they are. It is listed in `.git/info/exclude`. A `.qoder/rules/baton-handoff.md` of your own (or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell Qoder CLI "read .baton/handoff.md". Picked up as Qoder CLI CN (`baton resume --agent qodercn`, a handoff sent `--to qodercn`, or `baton resume` run by Qoder CLI CN, which sets `QODERCN_CLI=1` in its tool subprocesses), the brief is the same `.qoder/rules/baton-handoff.md`: Qoder CLI CN keeps its user configuration in `~/.qoder-cn` but its project configuration folder is `.qoder`, as Qoder CLI's is, so it loads the same project rule with AGENTS.md when a session starts in a trusted workspace. It is listed in `.git/info/exclude`; a `.qoder/rules/baton-handoff.md` of your own (or one git tracks) is never overwritten, and the brief then goes to `.baton/handoff.md` with the line saying to tell Qoder CLI CN "read .baton/handoff.md". Picked up as Factory Droid CLI (`baton resume --agent droid`, or a handoff sent `--to droid`; Factory Droid CLI sets no variable of its own in its shells, so `baton resume` run by it is not told apart), the brief is `.factory/AGENTS.md`: Factory Droid CLI (npm `@factory/cli` 1.40.0) reads AGENTS.md and the compatible names (agents.md, Agents.md, CLAUDE.md, Claude.md) in each folder from where it starts up to the git root and in that folder's `.factory/` context folder, into its coding guidelines when a session starts in a trusted folder (add the folder to trustedFolders in `~/.factory/settings.json`, or accept the trust prompt), beside the repository's own AGENTS.md, which stays as it is. It is listed in `.git/info/exclude`. A `.factory/AGENTS.md` of your own (any compatible name in `.factory/`, in any letter case, or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell Factory Droid CLI "read .baton/handoff.md". Picked up as Devin CLI (`baton resume --agent devin`, or a handoff sent `--to devin`; Devin CLI sets `DEVIN_PROJECT_DIR` for its hook scripts only and no variable of its own in its shells, so `baton resume` run by it is not told apart), the brief is `.devin/rules/baton-handoff.md`, a project rule with frontmatter `trigger: always_on`: Devin CLI (npm `devin` 3000.18.2) reads the repository's AGENTS.md (and AGENTS.local.md, AGENT.md, .windsurfrules, CLAUDE.md) and every rule under `.devin/rules/*.md` at the workspace root when a session starts. It is listed in `.git/info/exclude`. A `.devin/rules/baton-handoff.md` of your own (or one git tracks) is never overwritten: the brief then goes to `.baton/handoff.md` and the line says to tell Devin CLI "read .baton/handoff.md". Tested with synthetic sessions of all thirty-six agents, checked against the shapes of real local sessions (field kinds and tool names only; for Gemini CLI, against its own session writer in `@google/gemini-cli-core` 0.74.1, since no JSONL session exists on the development machine; for OpenCode, against its source at v1.1.65, v1.2.0, v1.19.6 and v2.6.6, with no OpenCode installed; for Copilot CLI, against its published package, with no Copilot CLI installed or signed in; for Cline, against its source at v3.88.1, with no Cline or VS Code run; for Aider, against its source at v0.86.2, with no Aider installed or run; for Roo Code and Kilo Code, against their sources at v3.54.0 / v3.35.0 and v7.10.0, with neither installed or run; for Zed, against its source at v1.33.0 / v0.230.0 (adapted from Vibe Atlas's reader), with Zed not installed or run; for VS Code, against its source at 1.151.1 / vscode-copilot-chat v0.43.0, with VS Code not installed or run; for Continue, against its source at v2.1.0-vscode, with Continue not installed or run; for Qwen Code, against its source at v0.30.9, with Qwen Code not installed or run; for Crush, against its source at v1.1.0, with Crush not installed or run; for Kimi CLI, against its source at tag 1.52.0, with Kimi CLI not installed or run; for Codewhale, against its source at tag v0.10.5, with Codewhale not installed or run; for Codebuff, against its source at commit 9d361ed, with Codebuff not installed or run; for Freehand, against its source at commit e8dfbed, with Freehand not installed or run; for Forge, against its source at tag v2.14.0, with Forge not installed or run; for OpenHands, against its source at tag v1.58.0 with software-agent-sdk v1.73.1 and the CLI 1.16.0, with OpenHands not installed or run; for Mistral Vibe, against its source at tag v3.2.7, with Mistral Vibe not installed or run; for Open Interpreter, against its source at tag `rust-v0.0.71`, with Open Interpreter not installed or run; for Amazon Q Developer CLI, against its source at tag v1.19.7 (cf39ab6), with Amazon Q not installed or run; for Deep Code CLI, against its source at tag v0.7.2, with Deep Code CLI not installed or run; for MiMo Code, against its source at tag v0.1.18, with MiMo Code not installed or run; for oh-my-pi, against its source at v19.8.8, with oh-my-pi not installed or run; for pi, against its source at tag v1.11.0, with pi not installed or run; for jcode, against its source at tag v1.11.7, with jcode not installed or run; for Janus, against its source at tag v0.3.2 (acf2763), with Janus not installed or run; for Reasonix, against its source at studio v2.61.0 (cd20bb5), with Reasonix not installed or run; for Qoder CLI, against its package `@qoder-ai/qodercli` 1.2.3, with Qoder CLI not installed or run; for Qoder CLI CN, against its package `@qodercn-ai/qoderclicn` 1.2.3, with Qoder CLI CN not installed or run; for Factory Droid CLI, against its package `@factory/cli` 1.40.0 (its binary's strings, SDK 0.12.0 and docs), with Factory Droid CLI not installed or run); not yet run inside Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, VS Code Copilot Chat, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Open Interpreter or Amazon Q Developer CLI or Deep Code CLI or MiMo Code or oh-my-pi or pi or jcode or Janus or Reasonix or Qoder CLI or Qoder CLI CN or Factory Droid CLI themselves.

## Export one handoff as a file

`baton export-handoff` takes one handoff from this repository's local store (`.git/baton/handoffs/`) — the named one, or the newest with no name — and writes it as one portable JSON file you can send over chat:

```bash
baton export-handoff --out handoff-for-bob.json        # the newest local handoff
baton export-handoff handoff/for-bob --out for-bob.json
baton export-handoff handoff/for-bob > for-bob.json    # the file JSON on stdout
baton export-handoff handoff/for-bob@1 --out for-bob-v1.json   # another version (or --version N)
baton export-handoff --json --out for-bob.json         # file JSON on stdout as well
baton export-handoff handoff/for-bob --md for-bob.md   # a readable Markdown document (still imports)
baton export-handoff handoff/for-bob --html for-bob.html  # one self-contained, print-friendly page
```

The file is a small versioned JSON of its own (`format: "baton-handoff-export"`, `version: 1`): `{ format, version, created_at, masked, truncated, record, content, checksum }`. `record` is the handoff's record (id, name, version, from, to?, message?, created_at, tree, branch, picked_up?, sent?), `content` is its markdown (the note, the session brief, the code state and patches), and `checksum` is the sha256 hex of the canonical JSON of every other field, as in the bundle format. The bundle format from `baton export` carries a session record for a brief and has no place for a handoff's markdown, so this is its own format; `baton import` reads both. Name it `.json`, not `.baton.json`: `baton bundles` lists every `*.baton.json` as a session bundle. Without `--out` the file JSON prints to stdout, so `baton export-handoff > file.json` writes the same file; `--out FILE` writes it (creating folders as needed) and prints a summary saying what was written and how to import it; `--json` prints the file JSON to stdout in either case. `name@N` or `--version N` picks another version of a name, an id picks exactly that handoff, and an unknown name is a clear error listing what the store has.

`--md FILE` and `--html FILE` write the same export as a document a person can read without a JSON viewer, and the JSON stays the format and the single source of truth: both render the same export object the `.json` file holds (title — the handoff's name and version —, state, from, to, message, created, picked up / sent when it has them, branch, tree, handoff id, export time, masked count and checksum short, then the handoff's own markdown content), so nothing can drift. The Markdown document is the handoff itself, its content verbatim under `## Handoff`, with a header of those fields and how to import it. The HTML document is one self-contained page for a browser or printing (inline CSS, no scripts, no external requests, every string escaped, the content rendered from Markdown — headings, lists, quotes, tables, code blocks, links to http(s) / mailto only; raw HTML in the content stays text). Neither masks again: they render what the export already masked. Use one of `--out`, `--md` or `--html` at a time (not more than one); `--json` with `--md` / `--html` prints the export JSON to stdout as with `--out`.

A readable document carries the export JSON itself at its end, between two marker comment lines (`<!-- baton-handoff-export:begin -->` and `<!-- baton-handoff-export:end -->`), with `--` written as `-\u002d` and `<`, `>` and `&` as `\u003c`, `\u003e` and `\u0026` (all valid JSON, read back unchanged): each marker is a complete comment, so a renderer shows what sits between them as page text, and no handoff content can form a tag, a comment or an entity there. The HTML page keeps that block hidden (it is for `baton import`, not for the reader) and its text wraps instead of widening the page on a phone. The document names its kind near the top (`<!-- baton-handoff-document:v1 -->` in Markdown, `<meta name="baton-handoff-document" content="v1">` in HTML). `baton import for-bob.md` and `baton import for-bob.html` detect that, read the embedded export exactly as they read the `.json` (same size limit, format, version, sha256 checksum and field checks: a document whose embedded export was changed, cut off before its end marker or is not valid JSON is refused, and nothing is imported), and add the handoff to the receiving repository's store. Editing the readable prose around the embedded export does not change what imports — the embedded export is the data; editing the embedded export is caught by the checksum. A document can be larger than the 2 MB JSON limit (it holds rendered text and escaping); its embedded export still holds to 2 MB and a document is read up to 16 MB.

Masking follows `baton brief` and `baton report`: every string is masked with `maskSecrets` before the file is written — the record's fields (name, from, to, message, branch, the pickup and sent notes) and the markdown content alike. Secrets (keys, tokens, URL passwords, `Authorization:` headers, `NAME=value` secrets) become `***` and home folders become `~`; the number of replacements is `masked`. The content is the stored handoff markdown (a brief in it was already masked when the handoff was made) masked again the same way; nothing else is read or added. On import the file is checked again for size (up to 2 MB), format, version, sha256 checksum and every field and cap (`parseHandoffExport`; content up to 1,000,000 characters, `truncated` when cut to fit).

On the other machine, in a clone of the same repository, `baton import handoff-for-bob.json` checks the export the same way (refusing a modified, malformed, oversized or wrong-version file) and adds the handoff to that repository's local store (`.git/baton/handoffs/<id>.json` and `<id>.md`, inside `.git`, never committed), so `baton resume --list` shows it, `baton lint` and `baton digest` read it, and `baton resume handoff/for-bob` picks it up as if `baton handoff` had run there. It carries the sender's code state, so resuming needs the commits it starts from. Importing the same file again says `Already imported`; `baton import FILE.baton.json` still imports a session bundle as before.

## Where am I?

`baton status` answers in one screen: who you are, whether a hub is set up and answers, what is waiting for you, what this folder keeps, and the newest session here:

```bash
baton status                         # one screen, read-only
baton status --repo ../app           # about another folder
baton status --json                  # { whoami, hub, inbox, repoHandoffs, bundles, latestSession } for scripts
```

```
You: alice/claude-code@a1
Space: team space
Hub: http://192.168.1.20:8787 (reachable)
Waiting for you: 2 handoffs (handoff/for-alice, handoff/second)
Repository handoffs: 1 (in .git/baton)
Bundles: 1 exported in this folder
Latest session: Claude Code, 2026-12-19 09:00 UTC
```

`You` is the identity from your config (or `--user`, `--agent`, `--machine`, `BATON_USER`, …). `Space` is the space name on the hub — `none` when no hub is set up, `unknown` when the hub did not answer — and `Hub` is the hub address and whether it answered (`no hub` when none is configured). The hub is asked in one round: the space (as `baton whoami` reads it), the inbox and the open-handoff listing `baton inbox` and `baton join` also read (so handoffs addressed to one of your other agents count as yours), the requests sent together and each cut off after 2 seconds, so `baton status` never waits more than 2 s on the hub. A hub that does not answer prints as `unreachable` and the rest of the screen still prints.

`Waiting for you` counts the handoffs addressed to you and names the newest three (the rest by `+N more`); with no hub set up, or a hub that does not answer, it is the handoffs waiting in this repository (nobody picked them up or sent them on). `Repository handoffs` counts every handoff kept in the repository, in `.git/baton/handoffs` (waiting, picked up and sent). `Bundles` counts the bundles exported into this folder — `*.baton.json` files at its top, as `baton export ... --out FILE.baton.json` writes them; bundles imported into `.git/baton/sessions` are not counted. `Latest session` is the newest session of this folder across every agent Baton reads (and sessions kept only as bundles in the repository), with its agent and start time.

`baton status` is read-only: it never writes, imports, publishes, acknowledges or picks anything up. `--json` prints `{ whoami: { user, agent, machine, space }, hub: { address, reachable }, inbox: { count, items: [{ name, version, from, created_at }] }, repoHandoffs, bundles, latestSession: { agent, label, time } | null }` (`address` and `space` are `null` when there is no hub or it did not answer). With no Baton config at all — no config file, no flags and no `BATON_*` variables — the text output starts with a one-line hint on how to set one up.

## Activity in your space

`baton activity` reads the space's stored event log on the hub (`log.jsonl`, through `GET /v1/activity`) and prints what happened in the space as a chronological timeline, oldest first: who joined, who published an artifact and to whom, who acknowledged it (with the note they left) and who deleted it, and when:

```bash
baton activity                 # the timeline as text
baton activity --limit 20      # the newest 20 events, still oldest first
baton activity --json          # { space: { id, name }, events: [{ action, at, actor, name?, version?, to?, note? }], total }
```

```
Activity in "team space" (5 events):
2026-12-26T10:00:00.000Z  alice/claude-code@a1  joined
2026-12-26T10:00:00.000Z  alice/claude-code@a1  published  handoff/for-bob v1 -> bob/codex
2026-12-26T10:05:00.000Z  bob/codex@b1          joined
2026-12-26T10:05:00.000Z  bob/codex@b1          acked      handoff/for-bob v1  "resumed on branch"
2026-12-26T10:06:00.000Z  alice/claude-code@a1  deleted    handoff/for-bob v1
```

Each line is the time (ISO 8601, as the log recorded it), who (`user/agent@machine`), the action (`joined`, `published`, `acked`, `deleted`) and what it acted on: the artifact name and version, then `-> addressee` for a publish that named one, or the acknowledgement note in quotes. `joined` is derived: the log keeps no join record, so an identity joins at the moment it first appears in the log (its first publish, acknowledgement or deletion), and that line comes before the action at the same moment. Shares and unshares carry no actor or time in the log and are not listed, and message bodies and content are never shown. A space with nothing in its log yet prints `No activity in "NAME" yet.` and exits 0. `--limit N` keeps the newest N events (a positive whole number); the header then reads `last N of M events`, and `--json` still reports the log's `total` with the newest N in `events`. `baton activity` is read-only — it never writes, publishes or acknowledges anything — works with the write or read-only token, and masks as the other commands do (`maskSecrets`, home folders as `~`, capped). It needs a hub and a space token (`baton up` or `baton join`). It is not `baton timeline` (this folder's agent sessions, below) or `baton history` (one artifact's versions).

## Stats for your space

`baton space-stats` answers what a space holds, read-only: how many bundles (artifacts), how many versions and bytes, who published them (publishers, users, agents, machines), when they were first and last published, and the top file types, publishers and agents:

```bash
baton space-stats                     # the hub's space when one is set up, else this repository's handoffs
baton space-stats --json              # { source, space, hub, artifacts, versions, bytes, publishers, users,
                                      #   agents, machines, first_activity, last_activity, top_publishers,
                                      #   top_agents, top_file_types, truncated, listed } for scripts
baton space-stats --local             # this repository's handoffs, even while a hub is set up
baton space-stats --repo ../app       # another folder's handoffs (local)
baton space-stats --space local       # name the space (with no hub, only "local" exists)
```

```
Space "team space" on http://127.0.0.1:8787 (hub)
  Bundles      3 (4 versions, 251 B)
  Publishers   2 (2 users, 2 agents, 2 machines)
  Activity     2026-12-24 10:00 UTC → 2026-12-24 16:00 UTC
  Top file types
    md          1 bundle, 2 versions, 25 B
    png         1 bundle, 1 version, 208 B
    text/plain  1 bundle, 1 version, 18 B
  Top publishers
    alice/claude-code@a1  2 bundles, 3 versions, 233 B
    bob/codex@b1          1 bundle, 1 version, 18 B
  Top agents
    Claude Code  2 bundles, 3 versions, 233 B
    Codex        1 bundle, 1 version, 18 B
```

With a hub set up (a token is configured, or `--hub`), it asks the hub in one round: `GET /v1/space` for the space's own counts — the same numbers `baton whoami` prints — and `GET /v1/artifacts?all_versions=1&limit=500` for the newest 500 versions. A **bundle** here is one artifact in the space: one live name (a handoff or a file), which may have several versions. `Bundles` counts the live names, the versions in parentheses are all live versions and the size is all their content bytes. `Publishers` counts the distinct `user/agent@machine` that published a listed version, with the distinct users, agents and machines among them (a member who only read or picked up a handoff is not a publisher). `Activity` is the oldest and newest publish among the listed versions.

`Top file types` takes each artifact's file type from its name — the extension after the last dot, lowercased (`md`, `png`, `json`; at most 12 letters or digits, not a leading dot) — or its MIME type when the name has none (`text/plain` for a handoff name like `handoff/for-carol`). Each top list is sorted by versions, then bundles, then bytes (ties by name) and keeps the top 10; `top_publishers` entries also carry that publisher's first and last publish. `Top publishers` repeats `user/agent@machine` and `Top agents` uses the agent's name (`Claude Code`, `Codex`), or the id itself for an agent Baton does not know.

With no hub set up (or with `--local`), it reads this repository's local handoffs the way `baton ls` and `baton pull` read them (`.git/baton/handoffs/`, `--repo DIR` for another folder): each handoff is an artifact in the same shape — its content bytes are the handoff's `.md`, its publisher and agent are the sender's, and its type is the name's extension or `text/plain`. The first line says so: `Local space (this repository's handoffs, .git/baton/handoffs)`. A folder outside a git checkout is the same error `baton ls` gives, and `--space` names the space: with no hub only `local` exists.

When a hub space has more than 500 versions, the headline counts stay the hub's own (`artifacts`, `versions`, `bytes`), the breakdowns cover the newest 500 versions, the text adds `Note         breakdowns cover the newest 500 of N versions`, and `--json` sets `truncated: true` with `listed: 500`. On a hub, `--space` must match the token's space (its name or id); `--space local` is refused — pass `--local` to read this repository's handoffs while a hub is set up.

`--json` prints `{ source, space, hub, artifacts, versions, bytes, publishers, users, agents, machines, first_activity, last_activity, top_publishers, top_agents, top_file_types, truncated, listed }` in that order: `source` is `hub` or `local`; `hub` is the hub address or `null`; `artifacts` is the bundle count (live names) and `versions` all live versions, with `bytes` their content bytes; `publishers` is the distinct publishers and `users`, `agents` and `machines` the distinct parts of them; `first_activity` and `last_activity` are ISO times or `null`; each `top_publishers` entry is `{ who, bundles, versions, bytes, first, last }`, each `top_agents` entry `{ agent, label, bundles, versions, bytes }` and each `top_file_types` entry `{ type, bundles, versions, bytes }`; `truncated` says whether the listing stopped at the cap and `listed` how many versions the breakdowns cover.

`baton stats` (above) totals this folder's agent sessions per agent; `baton space-stats` is about the space's artifacts. `baton space-stats` is read-only: it never writes, imports, publishes, picks anything up or acknowledges anything. Names, identities, the space name and hub address are masked and capped as in the brief (`maskSecrets`, secrets as `***`, home folders as `~`), and credentials are removed from a hub address; no message, prompt, note or content is read or printed. An empty space prints `No artifacts yet.` (local: `No handoffs yet.`) and exits 0; `--json` still prints the report with zeros, `null` activity and empty top lists.

## Bundles in this folder

`baton bundles` lists the handoff bundles sitting in this folder — `*.baton.json` files at its top and one level down, skipping `node_modules` and `.git` — newest first, with whether each one still verifies:

```bash
baton bundles                         # a small table and a summary line
baton bundles --repo ../app           # bundles in another folder
baton bundles --tag plan              # only bundles tagged plan (repeat -t/--tag for every tag)
baton bundles --json                  # [{ file, ok, error?, session, agent, exportedAt, title, tags? }] for scripts
```

```
File                     Session   Agent        Exported              Title                         State
-----------------------  --------  -----------  --------------------  ----------------------------  ------
nested/codex.baton.json  0193aaaa  Codex        2026-12-23 05:00 UTC  2 files changed in src, test  ok
tampered.baton.json      7a1b2c3d  Claude Code  2026-12-23 03:00 UTC  3 files changed in src        broken
  error: Handoff bundle checksum does not match: the file was changed or damaged after export (expected bb2cb176cf3d…, got 8ed6cd702c5d…).
claude.baton.json        7a1b2c3d  Claude Code  2026-12-23 01:02 UTC  3 files changed in src        ok

Summary: 3 bundles, 2 ok, 1 broken.
```

Each file is checked the same way `baton verify` checks one: the format, the version, the sha256 checksum recomputed the way `baton export` writes it, and every field and cap. The table gives the file (relative to the folder, `/` separators), the short session id, the agent, when it was exported (UTC), the title made from the files changed, the bundle's tags (a `Tags` column appears only when at least one listed bundle has tags; untagged rows show `—`), and `ok` or `broken`, with the error under any broken row (a checksum mismatch, bad JSON, a wrong format or version). `--json` prints the array in the same order, each entry `{ file, ok, error?, session, agent, exportedAt, title, tags? }`: `error` only when broken, `session` the full id (the table shows its first 8 characters), `agent` the agent as people read it, `exportedAt` the bundle's `created_at`, `tags` only when the bundle has tags (an array of the bundle's tags, e.g. `["plan", "wip"]`; the table joins them with commas: `plan,wip`), and the strings masked and capped as in `baton verify`. A file named `*.baton.json` that is not a bundle is still listed, broken, with `unknown` / empty fields.

`baton bundles` is read-only: it never imports a bundle into `.git/baton` and never writes a file. A folder with no bundles prints `No handoff bundles (*.baton.json) found here.` and `--json` prints `[]`.

`baton bundles --tag plan` (or `-t plan`, repeated for every tag the bundle must have) keeps only the bundles that carry every named tag; a broken bundle's tags are read from its file too, since tags sit outside the checksum and are listed and matched the same way. The summary line then names the filter (`Summary: 2 bundles, 2 ok, 0 broken (tagged plan).`); when nothing matches, the text prints `No handoff bundles tagged plan (3 bundles in this folder).` (or `...: no bundles (*.baton.json) found here.` in a folder with none) and `--json` prints `[]`; an invalid tag is a clear `baton:` error.

## Tag bundles

A bundle (`*.baton.json`) can carry local tags — short lowercase labels such as `plan`, `wip` or `pr:142` — kept in its own JSON as a top-level `tags` array next to `truncated`, so they travel with the file and are read by `baton bundles` and `baton tags`:

```bash
baton tag claude.baton.json plan             # add a tag (more: baton tag FILE plan pr:142)
baton tag claude.baton.json plan --json      # { file, tags, added }
baton untag claude.baton.json plan           # take one off; the last one drops the tags field
baton tags                                   # every tag across this folder's bundles
baton tags claude.baton.json                 # one bundle's tags
baton bundles --tag plan                     # only bundles that have plan
```

```
$ baton tag claude.baton.json plan pr:142
Tagged claude.baton.json: plan, pr:142
$ baton tag nested/codex.baton.json plan
Tagged nested/codex.baton.json: plan
$ baton tags
plan (2): nested/codex.baton.json, claude.baton.json
pr:142 (1): claude.baton.json

Summary: 2 tags across 2 of 3 bundles.
$ baton untag claude.baton.json pr:142
Untagged claude.baton.json: plan
```

A tag is lowercase and 1-40 characters of `a-z`, `0-9` and `._:-` — the same rule (and the same 20-per-bundle limit) as artifact tags on the hub (`plan`, `pr:142`, `team:core`); input is trimmed and lowercased, and the bundle's existing tags keep their order before new ones. `tags` is outside the checksum: the checksum still covers `format`, `version`, `created_at`, `masked`, `truncated` and `record`, so tagging never changes a bundle's checksum, record or bytes elsewhere, the bundle still verifies (`baton verify` prints a `tags: ...` line), imports and compares, and a bundle with no tags has no `tags` field at all. `baton tag` and `baton untag` validate the bundle first, as `baton verify` does (a missing, non-bundle, tampered or malformed file is refused with the file named and nothing written); `tag` on a bundle that already has every named tag writes nothing (`added: []`, `Already tagged ...`); `untag` refuses a tag the bundle does not have (naming the tags it has) and changes nothing, and removing the last tag drops the `tags` field. `<bundle>` is the file path, relative to `--repo` (default: this folder), exactly as `baton bundles` lists it. `--json` prints `{ file, tags, added }` for `tag`, `{ file, tags, removed }` for `untag`, `{ file, tags }` for `tags <bundle>`, and `{ tags: [{ tag, count, bundles }], total, bundles, tagged }` for `tags` (count first, ties by tag; at most 8 bundles per tag in text, then `+N more`; `bundles` is every bundle the same scan finds and `tagged` how many carry a tag). `baton tags` and `baton bundles --tag` are read-only and scan the same files (`*.baton.json` at the top and one level down, skipping `node_modules` and `.git`); a broken bundle's tags are still read from its file, so it is listed under them too. `baton tags <bundle>` reads the bundle's own `tags` even when its record no longer verifies. File names printed are masked (`maskSecrets`, home folders become `~`) and capped at 240 characters. A folder with no tagged bundles prints `No bundle tags in this folder.` (and `--json` gives empty arrays and zeros).

## Compare two bundles

`baton compare-bundles` answers what changed between two exported bundles (`*.baton.json`): the same session exported twice, or two exports of a session before and after more work. It reads and validates both files the way `baton verify` does, then compares their session records:

```bash
baton compare-bundles a.baton.json b.baton.json          # readable list of differences
baton compare-bundles a.baton.json b.baton.json --json   # { a, b, same, differences: [{ field, a, b }] }
```

```
baton compare-bundles: a.baton.json vs b.baton.json

Differences in the session record (5; - only in A, + only in B, ~ changed):
  prompts.only_a  - Now add tests
  prompts.only_b  + Now add tests and docs
  files.changed   ~ src/a.ts: edited in A, created in B
  files.only_a    - src/b.ts (created)
  files.only_b    + src/c.ts (created)

Summary: 5 differences.
```

Two bundles whose records match print `No differences: identical content in the session record (...)` and `--json` gives `same: true` with `differences: []`. Export metadata (`created_at`, `masked`, `truncated`, `checksum`) is not content, so two exports of the same record at different times are identical content.

What is compared, in this order; each difference is `{ field, a, b }`, where `a` is null when the value is only in B and `b` is null when only in A:

- **Session meta**: `id`, `agent`, `cwd`, `start`, `end` (ISO times), `tool_calls`, `plan_tool` — `A: …  B: …`.
- **Prompts**: `prompts.count` when the counts differ; `prompts.only_a` / `prompts.only_b` for each prompt only one bundle has (added / removed); `prompts.order` (arrays of prompts) when the same prompts are in another order.
- **Files touched**: `files.only_a` / `files.only_b` (`{ path, change }`), and `files.changed` (`{ path, change }` on each side) when a path has a different change kind (`created`, `edited`, `deleted` or `command`).
- **Plan steps**: `plan.only_a` / `plan.only_b` (`{ step, status }`), `plan.changed` when the same step has another status (`pending`, `in_progress`, `completed`), and `plan.order` when the same steps are in another order.
- **Commands**: `commands.only_a` / `commands.only_b` (`{ command, failed, exit?, unrecorded? }`), and `commands.changed` when the same command line has a different outcome (ok, failed, exit code, outcome not recorded).
- **Open questions and commits**: `questions.only_a` / `questions.only_b` and `commits.only_a` / `commits.only_b` for those only one bundle has.

A bundle (format v1) carries a session record, not a handoff record: it has no handoff name or state; the bundle's open questions are its notes. Order is compared for prompts and plan steps; files, questions and commits are compared as sets. Both files must be valid bundles — a missing, unreadable, oversized, non-JSON, wrong-format, wrong-version, tampered (checksum mismatch) or malformed file exits 1 with `baton: <file>: <what is wrong>` on stderr, as `baton verify` reports it. `--json` prints exactly `{ a, b, same, differences }` (`a` and `b` are the file names as given; each difference has `field`, `a`, `b`). Read-only: nothing is imported or written. Every string is masked (`maskSecrets`, home folders become `~`) and capped before it is compared or printed, as in `baton verify` and `baton diff`.

## Lint a handoff before handing it on

`baton lint` asks whether a handoff is good enough for another agent to pick up. `baton verify` checks a bundle's format and checksum; lint checks a handoff's content:

```bash
baton lint                                  # every local handoff in this repository's store
baton lint .git/baton/handoffs/lh_abc.md    # one handoff (the .md, or its .json record)
baton lint a.md b.md --json                 # several files, as JSON for scripts
baton lint --space local                    # name the space (only the local store, "local", is read)
baton lint --repo ../app                    # the handoffs in another folder
```

```
.git/baton/handoffs/lh_m1a2d12_00a012.md (id lh_m1a2d12_00a012): 2 findings (1 error, 1 warning)
  error    missing-summary  The handoff has no summary or goal.
           hint: Write what was done and where it stopped in the handoff note (baton handoff -m "..." or [note-file]), or include the session's goal with --prompts.
  warning  missing-test-state  No test state or note about tests was recorded.
           hint: Say whether tests ran and passed in the note (e.g. "Tests: npm test — 42 pass, 0 fail"), or a plan step, a failed command or a commit can mention them.

.git/baton/handoffs/lh_m1a2d10_00a010.md (id lh_m1a2d10_00a010): ok — 0 findings

Summary: 2 handoffs, 1 ok, 1 with errors (1 error, 1 warning).
```

A handoff is the pair `baton handoff` keeps in `.git/baton/handoffs/`: the record `<id>.json` and the markdown `<id>.md` (the note, an optional session brief, the code state, the patches). With no file named, lint reads every local handoff in the store, newest first, the same records `baton resume --list`, `baton timeline` and `baton gc` read; a file argument is the `.md` or the `.json` record, and the other half is read from beside it. The checks, in order, with what each finding is worth:

- **Record** (error): the record file is there, is valid JSON and has every required field — the same check `baton doctor` makes (`v`, `id`, `name`, `version`, `from`, `created_at`, `tree`, `branch`). Missing content (`<id>.md`) is an error too.
- **Summary or goal** (error): the sender's note is not empty, or the brief carries the session's goal (or latest request).
- **Next steps** (warning): at least one plan step is still in progress or pending, or the note says `Next steps:` (on its own line or inline; `Next:`, `TODO:` or `Remaining:` on a line, or a `Next steps` heading).
- **Files touched or code state** (info): the code state marker records the branch, commit and tree, or the brief (or working tree) names files changed.
- **Test state** (warning): the note, goal, plan, questions, failed or unrecorded commands or commits mention tests.
- **Prompts or context** (info): the session brief carries something — prompts, goal, latest request, plan, files, commands, questions or commits.

A handoff is `ok` when it has no error findings; warnings and info are reported but do not fail it. Text prints one block per handoff with its file, id and `ok — N findings` or the finding count, each finding with its severity, code, message and a `hint:` of what to add, and a summary line. `--json` prints `{ ok, handoffs: [{ id, file, ok, findings: [{ severity, code, message, hint }] }] }` (`ok` is true when no handoff has an error; `severity` is `error`, `warning` or `info`; `file` is the handoff's `.md` relative to the folder when inside it). The command exits 0 when every handoff is ok and 1 when any has an error; a missing file argument is a clear `baton:` error, and an empty store prints `No handoffs to lint.` (exit 0). Lint is read-only: it never writes, imports or picks anything up. The id and file shown are masked (`maskSecrets`, home folders become `~`) and capped; handoff text (note, prompts, paths) is never printed. Pass `*.baton.json` bundles to `baton verify`, not lint.

## Start a handoff note from a template

A handoff note should tell the next agent what happened, what to check and what is left. `baton templates` lists three built-in handoff-note templates, and `baton template <name>` prints one to fill in — or writes it as a starter note file:

```bash
baton templates                          # bug-fix, review, release
baton template bug-fix                   # print it: fill in the [bracketed] prompts
baton template bug-fix --out note.md     # write a starter note (folders created; -f replaces)
$EDITOR note.md                          # replace the [bracketed] prompts
baton handoff note.md --to codex         # hand off with the note
```

```
$ baton templates
Handoff-note templates: baton template <name> [--out FILE]
  bug-fix   Bug fix handoff — Hand off a fix that is finished or half done: what was broken, the cause, what changed, tests and what is left.
  review    Review handoff — Hand off a change for review: what to look at, focus points, tests and what comes next.
  release   Release handoff — Hand off a release to check, publish or roll back: what changed, checks run, rollback and what is next.
Fill in the [bracketed] prompts, then: baton handoff note.md
$ baton template bug-fix
# Bug fix: [one line]

## Summary
[What was broken, what you changed, and where you stopped; one or two sentences the next agent can act on.]

## Root cause
[Why it happened; the failing test, error message or log line that showed it.]

## Fix
[Files changed and why the change is right; approaches you tried that did not work.]

## Tests
[Commands run and their result, e.g. `npm test` — 42 pass, 0 fail. Say what was not run.]

## Next steps
- [ ] [What the next agent should do first.]

## Open questions
- [Anything to ask the user rather than guess.]
```

The three templates are handoff notes (`kind: "handoff-note"`), each shaped so a filled-in note passes `baton lint` and its steps show in `baton todo`:

- **`bug-fix`** — a fix that is finished or half done: `Summary`, `Root cause`, `Fix`, `Tests`, `Next steps`, `Open questions`.
- **`review`** — a change for another agent or person to review: `Summary`, `What to review`, `Focus points`, `Tests`, `Next steps`, `Open questions`.
- **`release`** — a release to check, publish or roll back: `Summary`, `What changed`, `Checks run`, `Publish and rollback`, `Next steps`, `Open questions`.

Every template has `## Summary` (the summary `baton lint` asks for), a section that mentions tests (`## Tests`, or in `release` `## Checks run`), a `## Next steps` heading with `- [ ]` checkboxes (`baton todo` lists them), and `## Open questions`; delete the prompts and sections that do not apply and replace every `[...]` prompt with real text. Sections are the `##` headings of the template's body, in order.

`baton template <name>` matches the name without case or surrounding spaces (`Bug-Fix` finds `bug-fix`). `--out FILE` writes the body to `FILE` (creating its folders) and prints where it went; an existing file is not replaced without `-f` / `--force` (`-f` without `--out` is refused, and so is `--out ''`; a folder, or a path under a file, is refused as such). `--json` prints `{ templates: [{ name, kind, title, when, sections }], total }` for `baton templates` and the full template `{ name, kind, title, when, sections, body }` for `baton template`; with `--out FILE` it prints that object plus `file` (the absolute path written). An unknown name (or an empty one) exits 1 with the available names; the name shown back is masked (`maskSecrets`, home folders become `~`) and capped at 40 characters. Neither command reads a hub or a repository, and neither writes anything except `--out`.

In MCP, `baton_template` takes an optional `name`: with no name it lists the templates (text plus `{ templates, total }`, each with `name`, `kind`, `title`, `when`, `sections`); with a name it returns that template's Markdown to fill in (`{ template }`, the same object as `baton template --json`). The name is optional and limited to 40 characters, the tool is read-only, and it works in remote mode too since it touches no files. An agent fills in the prompts and passes the note as `content` with `code_from` to `baton_publish`, or hands it off with `baton handoff note.md`.

## Clean up old handoffs and sessions

`baton gc` finds the handoffs and imported sessions in this repository's local store (`.git/baton/`) that are older than N days and shows what it would remove:

```bash
baton gc                              # dry run: what is older than 30 days
baton gc --days 7                     # older than 7 days
baton gc --space local                # name the space (only the local store, "local", is cleaned)
baton gc --apply                      # delete them from this repository's local store
baton gc --days 30 --json             # { days, candidates, totals, pinned?, removed? } for scripts
baton pin lh_m1a2b60_00b060           # pin a handoff by id (or handoff/for-bob for its newest)
baton pin 0193aaaa                    # pin an imported session by id prefix, id, latest or agent
baton pin session.baton.json          # ... or the imported bundle's own file
baton unpin lh_m1a2b60_00b060         # let baton gc remove it again
```

```
Would remove 3 items older than 30 days: 2 handoffs, 1 session, 1.4 KB total.
  handoff  lh_m1a2b60_00b060  60 days  1.2 KB
  session  0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001  50 days  160 B
  handoff  lh_m1a2b45_00a045  45 days  40 B
Run again with --apply to remove them (this repository only; the hub and other machines are not touched).
```

The local store is what `baton resume --list`, `baton ls`, `baton pull`, `baton timeline` and `baton stats` read: handoffs kept in `.git/baton/handoffs/` (a record `<id>.json` and its markdown `<id>.md`) and session bundles kept in `.git/baton/sessions/` (from `baton import`). A record is a candidate when its own timestamp — a handoff's `created_at`, a session bundle's export time — is strictly older than the cutoff (`now - days`, default 30): recent items are never candidates, whether they are waiting, picked up, sent or freshly imported. An old waiting handoff is a candidate too. `--days 0` puts the cutoff at this instant: anything already stored is older than now; a record stamped now or later is kept. Records with no readable timestamp are left alone, and a damaged bundle is not listed or touched.

The text gives the count by kind, total bytes and the oldest five with their age (whole days, floored), then `... and N more` when there are more; an empty store prints `Nothing to remove: no handoffs or sessions older than 30 days in this repository's local store.` `--json` prints `{ days, candidates: [{ kind, id, ageDays, bytes }], totals: { count, handoffs, sessions, bytes } }` (oldest first; `kind` is `handoff` or `session`; `id` is the handoff id or the session id; `bytes` is what removing it frees — both files of a handoff, the bundle file of a session), plus `pinned` (the same shape as `candidates`, oldest first, for the records old enough but kept because they are pinned; absent when none), plus `removed` (the same shape as `totals`, with what was actually deleted) when `--apply` is given.

`--apply` deletes only those files from this repository's local store: both files of a handoff and the one bundle file of a session. The folder's own config, the pins file and unrelated files are never touched, and nothing is sent to a hub or another machine. `--space` names the space to clean: only this repository's local store, `local`, exists here, so any other name is refused rather than guessed at.

### Keep a handoff or session with `baton pin`

`baton pin <bundle...>` pins records in this repository's local store so `baton gc` never removes them, however old they are; `baton unpin <bundle...>` takes the pins out again. Each bundle is resolved against the store:

- a local handoff: its id (`lh_…`), its name (the newest version) or `name@N`;
- an imported session: its id, an id prefix of 4 or more characters, `latest` (the newest), an agent name (that agent's newest), or a `*.baton.json` file whose session is already imported here.

```bash
baton pin handoff/for-bob             # pin the newest version of that handoff
baton pin handoff/for-bob@1           # ... or another version
baton pin 0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001
baton pin 0193aaaa                    # an imported session by id prefix
baton pin latest                      # the newest imported session
baton pin --repo DIR --json           # { action, items: [{ kind, id, name?, agent?, changed }], total }
baton unpin 0193aaaa                  # now baton gc may remove it
```

```
Pinned handoff handoff/for-bob (lh_m1a2b60_00b060). baton gc will keep it.
```

Pins are store metadata of their own, `.git/baton/pins.json` next to the store's `handoffs/` and `sessions/` folders (`{ "v": 1, "pins": [{ "kind": "handoff" | "session", "id", "pinned_at" }] }`): nothing is added to a record, so a session bundle's checksum is never touched and re-importing a bundle keeps its pin. Like the rest of `.git/baton/`, the file is never committed and every worktree of the repository sees it. Pinning something already pinned, or unpinning something not pinned, says so and changes nothing (`changed: false` in `--json`); unpin also takes an id whose record is gone to clear a stale pin. An unknown ref is an error naming what the store has, and a call with several refs writes nothing unless all of them resolve. `--space` accepts only `local`, and `--json` prints `{ action, items, total }` (`total` is how many records are pinned after the call).

`baton gc` lists pinned records older than its cutoff apart from `candidates` — in text under `Kept N pinned items older than 30 days (run baton unpin to let gc remove them):` with the oldest five, and in `--json` as `pinned` — and never removes them; when only pinned records are old enough the text says `Nothing to remove: N pinned items older than 30 days are kept (run baton unpin to let gc remove them).` A damaged `.git/baton/pins.json` is an error for both `baton pin` and `baton gc` (which will not guess at pins and delete), with a message saying how to fix it. Pins protect from `baton gc` only: every other command reads the store as before.

## Archive a space

`baton archive export` writes everything the configured hub space holds — every live artifact version's metadata and each distinct content blob — into one versioned JSON file; `baton archive import` checks that file and restores it into another space, on the same hub or a different one:

```bash
baton archive export --out team-space.json                 # back up the configured space (read-only on the hub)
baton archive export --out team-space.json --json          # the same, and print the archive JSON to stdout
baton archive export > team-space.json                     # no --out: the archive JSON goes to stdout
baton init "restored space" --hub https://other-hub:8787   # point at the space to restore into (or: baton join)
baton archive import team-space.json                       # check it, then publish its versions oldest first
baton archive import team-space.json --json                # { space, hub, by, artifacts, totals } for scripts
```

```
Exported space "team space" from http://127.0.0.1:8787 to /tmp/team-space.json (4.1 KB, baton-space-archive v1, checksum 3b1c0a9f42d1…):
  4 artifacts, 6 versions, 5 content blobs (2.4 KB); 2 older versions
  content is not masked: the archive holds the space's bytes as they are, so keep the file as safe as the hub's data
  restore it into another space (with that space's config: baton init, baton join, or --hub/--token):  baton archive import team-space.json
```

The file is a small versioned JSON of its own (`format: "baton-space-archive"`, `version: 1`): `{ format, version, created_at, space, source_hub?, counts, artifacts, blobs, checksum }`.

- `artifacts` lists every live version in publish order (ascending `seq`): `id`, `seq`, `name`, `version`, `kind`, `mime`, `text`, `size`, `sha256`, `tags`, `message?`, `to?`, `parent?`, `author`, `created_at` and `acks` (the source acknowledgements). Deleted artifacts are not in the archive.
- `blobs` holds each distinct content `sha256` once — `{ encoding: "utf8" | "base64", bytes, data }` — so two names (or versions) with the same bytes share one entry; text that is valid UTF-8 without NUL travels as UTF-8, anything else as base64.
- `counts` is `{ names, versions, blobs, bytes }` (`bytes` is the decoded size of the distinct blobs), checked against the contents on import.
- `checksum` is the sha256 hex of the canonical JSON of every other field, as in the bundle and handoff-export formats. Any change to the metadata or a blob is caught (`Space archive checksum does not match`), and every blob is checked against its `sha256` key and `bytes`.

An archive is **not masked**: unlike `baton export` and `baton export-handoff`, it is a backup of a space, so content and metadata (secrets and home paths included) travel byte for byte. Keep the file as safe as the hub's data. Name it `.json`, not `.baton.json`: `baton bundles` lists every `*.baton.json` as a session bundle.

`baton archive import FILE` validates the whole file first (size, format, version, checksum, blobs against their hashes, fields and the same caps the hub applies) and then publishes each version into the configured space, oldest first, with its name, bytes, MIME, tags, message, addressee (`to`, cleared when the archive version had none) and parent reference remapped to the restored parent. A parent that is not in the archive (deleted on the source hub before the export) is left out and counted. A version whose name already has a live version in the target with the same content and publishable metadata is skipped, so importing the same archive again publishes nothing — even if a handoff was acknowledged in the target in between. A read-only token, or an archive over the hub's artifact or space limits, is refused before anything is written; a failure part-way names the version it stopped at and how many were restored.

```
Imported into space "restored space" at http://127.0.0.1:8787 as bob/cli@b1:
  + plan.md v2 (archive v1) (1.2 KB)
  + plan.md v3 (archive v2) (1.3 KB)
  + notes/orphan.md v1 (7 B); parent not in the archive, left out
  = img/icon.png v1 (14 B)  already there, unchanged
Summary: 4 versions of 3 artifacts (2.5 KB): 3 published, 1 unchanged, 2 renumbered because the space already had versions, 1 parent reference dropped.
  the target hub records these versions as published by you now; original authors, times and acknowledgements stay in the archive metadata
```

The target hub records the import as the configured identity (`bob/cli@b1`) at the import time, and starts with no acknowledgements: acknowledgements are made by people, not copied. Original authors, times, source ids and acknowledgements stay in the archive metadata as provenance. When the target space already had versions of a name, the restored versions are numbered after them and the summary says how many were renumbered — and how many unchanged versions are already held at another number (`version_drift` in `--json` counts both). `--json` prints `{ space: { id, name }, hub, by, artifacts: [{ name, source_version, version, id, bytes, unchanged, parent_dropped }], totals: { names, versions, published, unchanged, bytes, parents_dropped, version_drift } }`.

An archive holds at most 5,000 versions, 64 MB of decoded blob bytes and 128 MB as a file. Export pages the hub listing with `before_seq` so a space with more than 500 versions is archived whole; a hub older than `before_seq` paging is refused with a clear message rather than archived in part.

## Compare two sessions

`baton diff` compares two agent sessions — any two of the agent sessions Baton reads, in the same folder or from different agents — and prints what only one of them did:

```bash
baton diff latest claude-code     # the newest session here against Claude Code's newest
baton diff 5f0c2a9e 0193aaaa      # by id or id prefix
baton diff path/to/one.jsonl path/to/another.jsonl   # by transcript path
baton diff <A> <B> --json         # { a, b, prompts, files, commands, plan } for scripts
```

It is the brief's own material, side by side: the prompts only in A, only in B and shared; the files each session changed — added, removed, or the same path with a different status (created, edited, deleted, written by a command); the shell commands only one ran, with the shared ones; and the plan or todo list with steps added, removed or at a different status. A heading per side opens it, aligned sections follow, and a summary line ("prompts 1 shared, 1 only in A, 1 only in B; files …") closes it. The same session twice says "No differences."

Nothing leaves the machine: both sessions are already here. The output carries only what the brief carries — prompts, plan, files and commands, never reasoning, tool output or file contents — masked and capped the same way (`--prompts` is not needed because nothing is published).

## Search your sessions

`baton search` looks through the agent sessions of this folder — every agent Baton reads, the same sessions `baton handoff --from-session` and `baton diff` see — and prints what matches:

```bash
baton search health                        # prompts, file paths and commands that mention health
baton search "retry test" --agent codex    # only Codex sessions
baton search port --limit 5                # the 5 best results
baton search health --json                 # { query, total, sessions, results, masked, truncated } for scripts
```

It searches only the fields a brief exposes: the user's prompts, the files the session changed inside the repository (paths relative to it), and the shell command lines it ran. Reasoning, tool output and file contents are never read. Each result is one matching item — the session id, the agent, the session's time, its kind (`prompt`, `file` or `command`), a one-line snippet around the match and how many times the query appears in it — and results are ranked by match count, then the newest session. Matching is case-insensitive, Unicode included. `--agent` takes an agent id (`claude-code`, `codex`, …) or its label (`Claude Code`); `--repo DIR` searches another folder; `--limit N` caps the results (default 20) while `total` keeps the full count. When nothing matches it says so (`No matches for "…" in N sessions.`).

Every string is masked and capped as in the brief before it is matched or printed, so secrets and home directories cannot be found through the search and a snippet shows them masked. Nothing leaves the machine.

## Timeline of your sessions

`baton timeline` lists the agent sessions of this folder — every agent Baton reads, the same sessions `baton handoff --from-session`, `baton diff` and `baton search` see — oldest first, one line each:

```bash
baton timeline                         # every session here, oldest first
baton timeline --agent codex           # only Codex sessions (an agent id or label)
baton timeline --days 7                # only sessions that ran in the last 7 days
baton timeline --json                  # an array for scripts
```

Each line gives the session's time, the agent, the short session id, a title, and how many prompts it recorded, files it changed inside the repository (files outside it are counted apart) and commands it ran. The title is the agent's own when it keeps one (Claude Code's rename, AI title or summary; Codex's thread name in `session_index.jsonl`), else one made from the files changed (for example `2 files changed in src, scripts`). A session that has a handoff kept in the repository (`.git/baton/handoffs/`, from `baton handoff` with no hub) is marked with the handoff id and its state (`waiting`, `picked up` or `sent`); one whose bundle is kept in the repository (`.git/baton/sessions/`, from `baton import`) is marked `bundle` — including a session kept only as a bundle there, with no agent store on this machine. With several handoffs for one session, the newest is shown. `--repo DIR` looks at another folder, and `--days N` keeps sessions that ran in the last N days (a session that started before the window but ran into it counts).

Nothing leaves the machine, and the output carries no prompt text, no command line, no tool output and no file contents: only counts, times, the masked title and the handoff id. Every title is masked and capped as in the brief. A folder with no sessions prints `No sessions found here.` (`No Codex sessions found here.` with `--agent`, `No sessions in the last 7 days.` with `--days`); `--json` prints `[]`.

## Stats for your sessions

`baton stats` totals the agent sessions of this folder — the same sessions `baton timeline`, `baton search`, `baton diff` and `baton handoff --from-session` see, plus sessions kept only as bundles in the repository — one row per agent:

```bash
baton stats                         # every agent here: sessions, prompts, files, commands, times, average length
baton stats --agent codex           # only Codex sessions (an agent id or label)
baton stats --days 7                # only sessions that ran in the last 7 days
baton stats --json                  # { agents, totals, busiest } for scripts
```

Each row gives the agent, how many sessions it ran here, the prompts it recorded, the files it changed inside the repository (files outside it are counted in their own column and never named), the commands it ran, when its first and last activity was, and the average session length — the mean of the sessions that recorded both a start and an end, printed as `45s`, `2m 5s`, `1h 12m` or `2d 3h` (`—` when no session has one). Rows are ordered busiest first — most prompts, then sessions, files changed, commands and agent id — and a `Total` row sums them; the first agent is printed as `Busiest agent: Claude Code (3 prompts in 2 sessions).` The total's average is over every session, not an average of the rows. `--repo DIR` looks at another folder; `--days N` keeps sessions that ran in the last N days (a session that started before the window but ran into it counts); `--agent A` keeps one agent (an id or label). With `--json` the report is `{ agents, totals, busiest }`, with `agent` and `days` added when those filters were given; `totals` has the same count and time fields as a row, without `agent` or `label`.

Nothing leaves the machine, and the output is counts and times only: no prompt text, no title, no command line, no file path, no tool output and no session id. A folder with no sessions prints `No sessions found here.` (`No Codex sessions found here.` with `--agent`, `No sessions in the last 7 days.` with `--days`); `--json` prints `{ "agents": [], "totals": { "sessions": 0, … }, "busiest": null }`.

## Digest of the last N days

`baton digest` is a period digest of what happened in this folder — the handoffs kept in the repository's local store (`.git/baton/handoffs/`) and the folder's agent sessions, the same records `baton resume --list`, `baton ls`, `baton timeline` and `baton stats` read:

```bash
baton digest                          # what happened here in the last 7 days
baton digest --days 14                # the last 14 days
baton digest --md digest.md           # write the same text as a Markdown file
baton digest --html digest.html       # one self-contained HTML page to open in a browser or print
baton digest --json                   # { days, from, to, handoffs, sessions, agents, pickedUp, open } for scripts
```

```
# Baton digest: last 7 days

2026-12-17 12:00 UTC to 2026-12-24 12:00 UTC

- Handoffs published: 3 (1 waiting, 1 picked up, 1 sent)
- Sessions started: 2
- Picked up: 1
- Open now: 2 waiting

## Handoffs published

- handoff/for-bob v1 — waiting — from alice/claude-code@a1 to codex — 2026-12-23 12:00 UTC (lh_m1a2b01_00a001)
- handoff/for-carol v1 — picked up — from alice/claude-code@a1 — 2026-12-22 12:00 UTC (lh_m1a2b02_00a002)
- handoff/for-dave v1 — sent — from bob/codex@b1 — 2026-12-21 12:00 UTC (lh_m1a2b03_00a003)

## Agents active

- Claude Code: published 2, picked up 0, 1 session started; latest handoff handoff/for-bob v1 (waiting), 2026-12-23 12:00 UTC
- Codex: published 1, picked up 1, 1 session started; latest handoff handoff/for-dave v1 (sent), 2026-12-21 12:00 UTC

## Open now

- handoff/for-bob v1 — from alice/claude-code@a1 to codex — 2026-12-23 12:00 UTC (lh_m1a2b01_00a001)
- handoff/old-waiting v1 — from alice/claude-code@a1 — 2026-12-14 12:00 UTC (lh_m1a2b10_00a004)
```

The window is the last N days (default 7, `--days N` a positive whole number), ending now: a handoff is in it by its `created_at`, a pickup by its pickup time, and a session by when it started (a session that started before the window and ran into it does not count as started in it). The digest lists the handoffs published in the window, newest first, with their state — `waiting`, `picked up` or `sent` — and who sent them; the agents that were active in the window (any that published or picked up a handoff or started a session), busiest first, with how many handoffs each published and picked up, how many sessions it started, and its most recent handoff published in the window; the number of handoffs picked up during the window; and `Open now`, the handoffs still waiting (any age, newest first, the five newest listed and the rest counted). `--space` names the space to read: only this repository's local store, `local`, exists here, so any other name is refused. `--md FILE` writes the same text as a Markdown file (and prints it to stdout as usual; with `--json`, the file still gets the Markdown and stdout the JSON). `--html FILE` writes the same digest as one self-contained, print-friendly HTML page the way `baton report --html` does: inline CSS, no scripts and no external requests, every text field escaped, with the folder and period in the header, the totals, the handoffs published with their states, an active-agents table and the `Open now` list (the same masked and capped strings as the text digest); stdout is still the text, or the JSON with `--json`.

`--json` prints `{ days, from, to, handoffs: { total, waiting, picked_up, sent, items: [{ id, name, version, state, from, to?, created_at }] }, sessions: { started }, agents: [{ agent, label, published, picked_up, sessions, latest: { id, name, version, state, created_at } | null }], pickedUp, open: { count, items: [{ id, name, version, from, to?, created_at }] } }` (`from` and `to` are the window's ISO bounds; `items` in `handoffs` is every handoff published in the window, newest first; `open.items` is the newest five waiting handoffs).

`baton digest` is read-only: it never writes, imports, publishes or acknowledges anything, and nothing leaves the machine. Names, identities and unknown agent ids are masked and capped as in the brief (secrets as `***`, home folders as `~`); no prompt text, command line or file content is read or printed. A period with nothing published, picked up or started prints `Nothing happened in the last 7 days.` (the N of `--days`) and exits 0; `--json` still prints the report with empty lists and zeros.

## Handoffs as a board

`baton board` shows the handoffs kept in the repository's local store (`.git/baton/handoffs/`, the same records `baton resume --list`, `baton ls`, `baton timeline`, `baton digest` and `baton gc` read) as a board by the states the store records — `waiting`, `picked up` and `sent` — newest first in each column:

```bash
baton board                    # the three columns as text
baton board --json             # { columns: [{ state, count, items }], total } for scripts
baton board --repo ../app      # the handoffs in another folder
baton board --space local      # name the space (only the local store, "local", is read)
```

```
Waiting (2)                      Picked up (1)                     Sent (1)
  m1a2b01_00a001  0d               m1a2b02_00a003  2d                m1a2b03_00a004  3d
  handoff/for-bob                  handoff/for-carol                 handoff/for-dave
  alice/claude-code@a1 -> codex    alice/claude-code@a1 -> anyone    bob/codex@b1 -> anyone

  m1a2b01_00a002  4d
  handoff/for-erin
  bob/codex@b1 -> claude-code
```

Each card is the short id (the handoff id without its `lh_` prefix), the age in whole days (`0d` today, `3d` three days ago; a handoff stamped in the future counts as `0d`), the name, and who sent it and who it is for — `user/agent@machine -> addressee`, or `-> anyone` when the handoff names no addressee. Columns sit side by side when every column's widest line fits the terminal width, with two spaces between them; otherwise they are stacked as sections under each other, `Waiting (N)`, `Picked up (N)`, `Sent (N)`, with a blank line between them and `(none)` under an empty column. A terminal narrower than the board (and output that is not a terminal, which uses 80 columns) gets the stacked layout.

`--json` prints `{ columns: [{ state, count, items: [{ id, name, from, to, ageDays, createdAt }] }], total }`: the three columns always, in the order `waiting`, `picked_up`, `sent`; `items` newest first (ties by id); `id` the full handoff id; `to` present only when the handoff names an addressee; `ageDays` whole days floored at 0; `createdAt` the stored ISO timestamp; and `total` the number of cards on the board.

An empty store (or a folder outside a git checkout) prints `No handoffs.` and exits 0; `--json` still prints the three columns with counts of 0 and `total: 0`. `baton board` is read-only — it never writes, picks anything up or sends anything — and masks as the other commands do: the id, name, sender and addressee go through `maskSecrets` and are capped (secrets as `***`, home folders as `~`), and the note, brief and message are never read or printed.

## Next steps across your handoffs

`baton todo` collects every open next step across the handoffs still waiting in this repository's local store (`.git/baton/handoffs/`):

```bash
baton todo                          # every open next step across the handoffs still waiting here
baton todo --all                    # also the completed plan steps and ticked note steps
baton todo --repo ../app            # the handoffs in another folder
baton todo --json                   # { handoffs: [{ id, name, state, ageDays, steps: [{ text, done }] }], total, open }
```

```
handoff/for-bob (id lh_m1a2c20_00a001) — waiting — today
  [ ] Wire the CLI  (plan)
  [ ] Update the README  (plan)
  [ ] Run the linter on the last handoff  (note)
  [ ] Tag the release  (note)

handoff/fix-tests (id lh_m1a2c19_00a002) — waiting — 2 days old
  [ ] Update the changelog  (note)
  [ ] Re-run CI  (note)

Summary: 6 open steps across 2 handoffs.
```

It reads the same records `baton resume --list`, `baton ls`, `baton digest`, `baton gc` and `baton lint` read (`.git/baton/handoffs/<id>.json` with its `<id>.md`), keeps the handoffs still **waiting** — not picked up (acknowledged) and not sent to a hub — newest first, and collects each one's next steps from the two places lint looks for them:

- **Plan** (`plan`): the session brief's plan steps that are not completed (in progress or pending; `pendingPlanSteps` in lint); with `--all`, the completed ones are listed too.
- **Note** (`note`): the list under a `Next steps:` line or heading in the sender's note — also `Next:`, `TODO:`, `To-do:` or `Remaining:`, an inline `Next steps: ...` sentence, or a `Next steps` heading; the same lines `baton lint` recognises. A ticked item (`[x]`, `[X]`, `☑`, `✅`) is done, `[ ]` or `[~]` is open. With no tick, a step is open.

A handoff with a brief and a `Next steps:` note gets both; a note step that repeats a plan step word for word is listed once (as the plan step). A handoff with nothing listed (no waiting steps, or only completed ones without `--all`) is left out. Each step is printed with a checkbox-like marker (`[ ]` open, `[x]` done) and its source in parentheses; each handoff with its name, id, state and age (`today`, or `N days old`), and the last line is the summary — `Summary: N open steps across M handoffs.` (with `(K done).` when `--all` lists completed steps).

`--json` prints `{ handoffs: [{ id, name, state, ageDays, steps: [{ text, done }] }], total, open }` in that order: `state` is `waiting` (only waiting handoffs are read), `ageDays` is whole days since the handoff was created (floored, 0 for today), `total` is the steps listed and `open` how many are not done. With nothing to list it prints `No open next steps.` and exits 0 (`--json` still prints `{ handoffs: [], total: 0, open: 0 }`); `--all` with only completed steps prints them with `Summary: 0 open steps across 1 handoff (K done).`.

`baton todo` is read-only: it never writes, imports, publishes, picks up or acknowledges anything. Names, ids and step text are masked as in the brief (secrets as `***`, home folders as `~`) and capped. `--space` accepts only the local store's space (`local`); `--repo DIR` reads another folder's store.

## Read a session as a report

`baton report` writes the same brief as a readable handoff report — the goal, what was done (completed plan steps and commits), the files changed, the commands that failed or whose outcome was not recorded, and what is left (open plan steps and the agent's open questions):

```bash
baton report latest                         # Markdown to stdout, for the newest session in this folder
baton report 5f0c2a9e --md handoff.md       # the Markdown written to a file
baton report latest --html handoff.html     # one self-contained HTML file to open in a browser or print
baton report claude.baton.json              # read a bundle written by `baton export`
baton report codex --repo ../app --json     # { title, agent, ..., done, next_steps, files, failed, questions } for scripts
```

It reads a session the way `baton handoff --from-session` does (an id or id prefix, `latest`, an agent name; falling back to a bundle imported into the repository), or a bundle file written by `baton export` — both give the same report. The Markdown is the default on stdout; `--md FILE` writes it to a file and `--html FILE` writes one self-contained HTML page (inline CSS, no scripts and no external requests, every text field escaped, print-friendly, with the agent, session and time in the header). `--json` prints the structured report. The goal and latest prompt are included unless `--no-prompt`; as everywhere, reasoning, tool output and file contents are never included, and secrets and home folders are masked.

## Check your setup

`baton doctor` checks this machine's Baton setup in one read-only pass: it reads the config file, asks the hub (if one is configured) whether it is there, checks a pinned certificate against the config, parses the repository's `.git/baton` handoffs and works out who you are:

```bash
baton doctor                         # a small table and a summary line
baton doctor --json                  # { ok, checks: [{ name, state, detail, fix? }] } for scripts
baton doctor --repo ../app           # check another repository's .git/baton handoffs
```

Each row is a check (`config`, `hub`, `pin`, `handoffs`, `identity`) with a state (`ok`, `warn` or `fail`), a one-line detail and, where there is something to do, a `fix:` hint under it:

```
Check     State  Detail
--------  -----  ---------------------------------------------------------------------
config    ok     Config file /Users/me/.baton/config.json parses.
hub       ok     Reachable at http://127.0.0.1:8787 (baton-hub 0.1.0).
pin       ok     No certificate pin configured.
handoffs  ok     1 handoff in .git/baton/handoffs: 1 waiting, 0 picked up, 0 sent; all readable.
identity  ok     alice/cli@a1 in space "my team" on http://127.0.0.1:8787 (write access).

Summary: 5 ok, 0 warn, 0 fail — healthy.
```

- **config**: the config file (`BATON_CONFIG`, else `~/.baton/config.json`) exists and parses as a JSON object with string fields. Missing is a `warn` (local handoffs work without one); unreadable, bad JSON or a wrong field type is a `fail`.
- **hub**: with no hub configured (no saved hub or token, no `BATON_HUB` / `BATON_TOKEN`, no `--hub` / `--token`) this is a `warn` saying handoffs stay in the repository. With one configured, it asks `GET /v1/hub` with a 2-second timeout — plain HTTP, or pinned TLS when a pin is set, as the client does — and sends no token. A hub that is not running is a `warn` (quick: connection refused, or the 2-second timeout), never a failure of the command; a service that answers but is not a Baton hub, a certificate that is not the pinned one, or an untrusted certificate is a `fail` with the fix.
- **pin**: no pin is `ok`; a saved pin is checked as a SHA-256 fingerprint and must go with an `https://` hub (a pinned config refuses plain HTTP); a pin saved for a different hub than the one in use is a `warn` that it does not apply.
- **handoffs**: the repository's `.git/baton/handoffs` (shared by all its worktrees): the number of handoffs and how many are waiting, picked up or sent, or — for any unreadable file (bad JSON, wrong record shape, missing handoff content, no code state, an orphan or leftover file) — a `fail` naming the file and a fix. Not being inside a git repository is a `warn`; other files (such as `.DS_Store`) are left alone.
- **identity**: who `baton whoami` would say you are (`user/agent@machine`). With a reachable hub and a saved token it asks `GET /v1/space` and shows the space and access; with no hub, or an unreachable one, it shows the local identity; no token with a reachable hub is a `warn`, and a token the hub rejects is a `fail`.

Nothing is written, imported or changed: the config, `.git/baton` and the repository stay exactly as they were. `ok` is true when no check failed (warnings are allowed), the text summary says `healthy` or `needs attention`, and the command exits 1 when a check fails. With `--json` it prints `{ ok, checks }` with each check `{ name, state, detail, fix? }` (`fix` only when there is one).

## Connect your agent

`baton` in this section and under [CLI](#cli) is the command the `baton-agent` package installs after the npm release.<!-- name-clash --> It is not the unrelated `baton` package already on npm.<!-- /name-clash --> From a checkout, `baton` is `node code/dist/cli.js`.

One command connects a client: `baton mcp-config --client <name> --write` adds Baton's server to that client's own config file. It shows the change as a diff and asks before writing (`--yes` skips the question; with no terminal and no `--yes` it writes nothing and exits 1), copies the file to `<file>.baton-<time>.bak` first, and changes only the `baton` entry: other servers, comments and indentation stay. Run again, it changes nothing; an old `baton` entry (a moved checkout) is replaced; a file that does not parse is refused and left as it is. `--remove` takes the entry out again, giving the file back byte for byte. None of this writes your token: the server reads it from `~/.baton/config.json`.

```bash
baton mcp-config --client claude-code --write      # .mcp.json in this folder; --global: your user scope in ~/.claude.json
baton mcp-config --client claude-desktop --write   # claude_desktop_config.json (macOS, Windows, Linux beta)
baton mcp-config --client codex --write            # ~/.codex/config.toml
baton mcp-config --client open-interpreter --write # Open Interpreter: ~/.openinterpreter/config.toml ($INTERPRETER_HOME/config.toml), the same [mcp_servers.baton] table; CODEX_HOME is ignored; one file, no --global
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
baton mcp-config --client qwen --write           # Qwen Code: ~/.qwen/settings.json ($QWEN_HOME/settings.json), "mcpServers" in Gemini CLI's shape; comments kept; it connects servers only in a folder you trust; its terminal draws no gallery
baton mcp-config --client crush --write          # Crush: its global crush.json (~/.config/crush/, $XDG_CONFIG_HOME/crush/, $CRUSH_GLOBAL_CONFIG), "mcp" { type: "stdio", command, args }; plain JSON; a crushrc of yours still wins; a terminal: the gallery is a link
baton mcp-config --client kimi --write           # Kimi CLI: ~/.kimi/mcp.json ($KIMI_SHARE_DIR/mcp.json), "mcpServers" { command, args } as `kimi mcp add` writes it; plain JSON; no MCP Apps views: the gallery is a link
baton mcp-config --client freehand --write       # Freehand: ~/.freehand/config.json ($FREEHAND_HOME/config.json), "mcp_servers" { command, args } as `freehand mcp add` writes entries; its other settings kept; plain JSON; no MCP Apps views: the gallery is a link
baton mcp-config --client openhands --write      # OpenHands: ~/.openhands/mcp.json ($OPENHANDS_PERSISTENCE_DIR/mcp.json), "mcpServers" { command, args }; plain JSON; no MCP Apps views: the gallery is a link
baton mcp-config --client vibe --write           # Mistral Vibe: ~/.vibe/config.toml ($VIBE_HOME/config.toml), a [[mcp_servers]] entry named baton (transport "stdio", command, args); comments and other servers kept; no MCP Apps views: the gallery is a link
baton mcp-config --client codebuff --write        # Codebuff (Freebuff CLI): ~/.agents/mcp.json, "mcpServers" { command, args }; plain JSON (a project .agents/mcp.json needs trust); no MCP Apps views: the gallery is a link
baton mcp-config --client deepcode --write       # Deep Code CLI: ~/.deepcode/settings.json, "mcpServers" { command, args }; plain JSON; no MCP Apps views: the gallery is a link
baton mcp-config --client codewhale --write      # Codewhale: ~/.codewhale/mcp.json ($CODEWHALE_HOME/mcp.json, $CODEWHALE_MCP_CONFIG), "servers" ("mcpServers" in a file using it; one key only) { command, args }; Desktop and codewhale web draw MCP Apps views, the terminal answers in text
baton mcp-config --client forge --write          # Forge: ~/.forge/.mcp.json ($FORGE_CONFIG/.mcp.json, or legacy ~/forge), "mcpServers" { command, args }; plain JSON; no MCP Apps views: the gallery is a link
baton mcp-config --client amazon-q --write       # Amazon Q Developer CLI: ~/.aws/amazonq/mcp.json, "mcpServers" { command, args } as `q mcp add` writes it; plain JSON; no MCP Apps views: the gallery is a link
baton mcp-config --client mimocode --write       # MiMo Code (an OpenCode fork): mimocode.json in this folder (or the mimocode.jsonc / .mimocode/mimocode.json(.c) it has); --global: ~/.config/mimocode/mimocode.jsonc ($MIMOCODE_HOME/config); "mcp" { type: "local", command: [...], enabled: true } as OpenCode's; comments and trailing commas kept; no MCP Apps views: the gallery is a link
baton mcp-config --client omp --write            # oh-my-pi: ~/.omp/agent/mcp.json ($PI_CODING_AGENT_DIR/mcp.json, a profile's agent folder, $PI_CONFIG_DIR; one file, no --global), "mcpServers" { type: "stdio", command, args }; plain JSON; no MCP Apps views: the gallery is a link
baton mcp-config --client pi --write             # pi: .pi/mcp.json in this folder (read only in a trusted project); --global: ~/.pi/agent/mcp.json ($PI_CODING_AGENT_DIR/mcp.json), "mcpServers" { command, args } as `pi mcp add` writes them; plain JSON; no MCP Apps views: the gallery is a link
baton mcp-config --client jcode --write          # jcode: .jcode/mcp.json in this folder; --global: ~/.jcode/mcp.json ($JCODE_HOME/mcp.json), "mcpServers" (a file with jcode's own "servers" key is edited there) { command, args }; plain JSON; no MCP Apps views: the gallery is a link
baton mcp-config --client dsh --write            # DeepSeek Harness (dsh): the home patch layer ~/.dsh/cordis.patch.yml ($DSH_HOME/cordis.patch.yml), applied over every profile, an inserted @deepseek-ai/dsh-mcp-client row (serverName baton, transport stdio, command, args); comments and other rows kept; no --global; core dsh draws no MCP Apps views: the gallery is a link
baton mcp-config --client janus --write          # Janus: .janus/mcp.json in this folder (read only in a trusted project); --global: ~/.janus/agent/mcp.json ($JANUS_HOME/agent/mcp.json, $JANUS_CODING_AGENT_DIR/mcp.json), "mcpServers" { command, args }; plain JSON; no MCP Apps views: the gallery is a link
baton mcp-config --client reasonix --write       # Reasonix: .mcp.json at the top of this repository (Claude Code's file too; Reasonix starts it once you approve it with `reasonix mcp enable baton`); --global: ~/.reasonix/config.toml ($REASONIX_HOME/config.toml), a [[plugins]] entry (name, command, args), other plugins and comments kept; no MCP Apps views: the gallery is a link
baton mcp-config --client qoder --write          # Qoder CLI: .qoder/settings.local.json in this folder (the default scope of `qoder mcp add`, read in a trusted folder); --global: ~/.qoder/settings.json ($QODER_CONFIG_DIR/settings.json), "mcpServers" { command, args }; plain JSON, other settings and entry keys kept; no MCP Apps views: the gallery is a link
baton mcp-config --client qodercn --write        # Qoder CLI CN (the Chinese build, `qoderclicn`): the same project .qoder/settings.local.json; --global: ~/.qoder-cn/settings.json ($QODERCN_CONFIG_DIR/settings.json); plain JSON, other settings and entry keys kept; no MCP Apps views: the gallery is a link
baton mcp-config --client droid --write          # Factory Droid CLI: .factory/mcp.json in this folder (read when droid runs here; a .factory/mcp.json in a folder above it is read too), "mcpServers" { command, args }; JSONC, comments and trailing commas kept; --global: ~/.factory/mcp.json ($FACTORY_HOME_OVERRIDE/mcp.json); no MCP Apps views: the gallery is a link
baton mcp-config --client devin --write         # Devin CLI: .devin/mcp_config.local.json in this folder (gitignored; the default scope of `devin mcp add`); --global: ~/.config/devin/mcp_config.json ($XDG_CONFIG_HOME/devin, %APPDATA%\devin on Windows); JSONC comments kept; no MCP Apps views: the gallery is a link
baton mcp-config --client vscode --write --vscode-file root   # vscode: the project's .mcp.json instead of .vscode/mcp.json
baton mcp-config --client vscode --remove          # take it out again
```

Claude Code's user scope (`--global`) is changed by Claude Code's own `claude mcp add-json` / `claude mcp remove` when `claude` is on your PATH, since Claude Code rewrites `~/.claude.json` itself while it runs; then the byte-for-byte undo is Claude Code's to keep. The desktop apps (Claude Desktop, VS Code, Cursor) get the absolute path to this Node, because an app started from the Dock or Start menu may not see your shell's `PATH`; so does OpenCode, which also has a desktop app. OpenCode gets the entry in the form both OpenCode 1.x and 2.x read, `"mcp": { "baton": { "type": "local", "command": [...], "enabled": true } }`, with its comments and trailing commas kept; `--global` follows `$OPENCODE_CONFIG_DIR` or `$XDG_CONFIG_HOME` when set. OpenCode's terminal does not draw MCP Apps views, so the gallery does not show there; the tools answer in text. `copilot` is GitHub Copilot CLI (agent label `copilot`, the one a handoff `--to copilot` is addressed to): entry `{ "type": "local", "command", "args", "tools": ["*"] }` under `mcpServers`, a new file made private (mode 0600) as Copilot makes it, and a path with a `$` in it refused because Copilot reads `$NAME` as a variable; it is a terminal, so the tools answer in text there. VS Code's docs mark `.vscode/mcp.json` deprecated (removed February 2027): `--client vscode --write --vscode-file root` writes the project's `.mcp.json` (VS Code's entry under `mcpServers`, comments refused; Claude Code and Copilot CLI read that file too) and is off by default. Neither was run inside its app. `continue` writes a block file of Baton's own (`name: Baton`, one `mcpServers` entry; a `baton.yaml` that is not Baton's is refused, your `connectionTimeout` is kept, a path with `${{` is refused as Continue reads it as a template); Continue's `cn` command line reads `~/.continue/config.yaml` instead, which the reply says. `goose` edits Goose's `config.yaml` as text, one splice: comments, other extensions and every other key keep their bytes, your `enabled`, `timeout` and `description` on the entry stay, and a file that is not plain block-style YAML is refused with the line; there is no project file, so no `--global`. Both get this Node by its absolute path, and their agent labels are `continue` and `goose`, the names their handoffs use. Continue's chat and Goose Desktop render MCP Apps views (read in their source, not run with Baton), so the gallery should draw there; the Goose CLI answers in text. Neither app was run. `dsh` writes DeepSeek Harness's home-level user patch layer, `$DSH_HOME/cordis.patch.yml` (`~/.dsh/cordis.patch.yml`; `$DSH_HOME` is resolved as dsh does: blank is unset, `~` is the home folder, a relative value is from the working folder), which dsh applies over every profile's own patch (web, desktop, headless, acp, sdk; `apps/cli/README.md` "Profiles"); the patch is a top-level YAML list and Baton appends `- insert:` with one `@deepseek-ai/dsh-mcp-client` row (`serverName: baton`, `transport: stdio`, `command` this Node by its absolute path, `args`; `packages/mcp/mcp-client/README.md`, `docs/user/guide/mcp-memory.md`), keeping comments and other rows (the `[]` template line is replaced, and put back on `--remove`; a file Baton made is deleted again). dsh has one file for every profile, so no `--global`; the dsh home must exist (run dsh once first). dsh scrubs `*TOKEN*`, `*KEY*`, `*SECRET*`, `*PASSWORD*` and `DSH_*` from a stdio server's environment, which is fine: Baton's server reads its token from `~/.baton/config.json`. Core dsh draws no MCP Apps views (the community `dsh-mcp-apps` plugin does, with `allowAppToolCalls` set); its tools appear as `mcp__baton__baton_*`. dsh was not run with `--write` here. Without `--write`, `baton mcp-config` prints the snippet as before (on stdout, where to put it on stderr), for adding by hand.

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

Core DeepSeek Harness (`dsh`) is an MCP client only: `baton mcp-config --client dsh --write`
adds Baton as a stdio MCP server to dsh's home patch layer (`$DSH_HOME/cordis.patch.yml`, else
`~/.dsh/cordis.patch.yml`), which every profile picks up on its next start; or add the
`@deepseek-ai/dsh-mcp-client` row `mcp-config` prints by hand. The tools then appear as
`mcp__baton__baton_publish`, `mcp__baton__baton_fetch` and the rest. The in-chat gallery does not
render in core `dsh`.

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

The hub's own web UI is the same gallery, opened by an invite link: browse and search, filter by a publisher (user, agent or machine), narrow the list with quick filter chips by handoff status, kind or tag, read markdown, diffs, CSV, JSON and images, render HTML and SVG in a sandboxed preview, compare an older version with the latest, download anything, create or revoke public links, pick up handoffs as your own name, and follow the space live.

| Tool | What it does |
| --- | --- |
| `baton_publish` | Publish inline content or a local file. Same name again = new version. `to` hands it off. `code_from` makes it a code handoff, with a session brief from `from_session` (`prompts: true` adds the first and latest request; left out by default); with no hub set up, a code handoff is kept in the repository (`.git/baton/`), as `baton handoff` does. |
| `baton_fetch` | Fetch by name or id; text inline, or `save_to` a local file (binary too). With no hub set up: a handoff kept in the repository (`repo`), same shape. |
| `baton_list` | Search and filter artifacts, newest first. With no hub set up: the handoffs kept in the repository (`repo`), same filters and shape. |
| `baton_inbox` | Open handoffs addressed to you; `wait_seconds` blocks until one addressed to you arrives. With no hub set up: the handoffs waiting in the repository (`repo`, default the server's folder). |
| `baton_ack` | Mark a handoff as picked up, with an optional note. |
| `baton_resume` | Rebuild a handoff's code state in your local clone on a new branch, check it matches the sender's, and acknowledge it (local servers only). With no hub set up, or no `ref`, it takes the handoff kept in the repository (`.git/baton/`), as `baton resume` does. A session brief comes back as an AGENTS.md or CLAUDE.md block (`format`). |
| `baton_history` | Every version of a name, with who published it from where. |
| `baton_share` | Create or revoke a public read-only link for one version. |
| `baton_delete` | Delete one version. |
| `baton_space` | Who you are, who else is here, totals. |
| `baton_template` | List the built-in handoff-note templates (`bug-fix`, `review`, `release`), or get one to fill in as a handoff note. Read-only; works with or without a hub. |
| `baton_gallery` | Open the interactive gallery in the chat (MCP App). |

Handoffs can be addressed to a user (`bob`), an agent (`codex`), a pair (`bob/codex`), a machine (`bob@bob-linux`), a full triple (`bob/codex@bob-linux`) or everyone (`*`).

A handoff stays open until it is acknowledged: a direct handoff closes on the first acknowledgment, and a broadcast (`*`) stays open until every recipient has acknowledged it. A new version keeps the previous addressee unless it names another one (an explicit empty `to` drops it), so an update does not silently cancel a handoff; publishing the same content again after it was acknowledged delivers it again rather than being treated as a retry. Each version keeps at most 50 acknowledgements, and each name keeps its newest 100 versions (`BATON_VERSIONS_PER_NAME` to change; the numbers keep counting up from where they were).

### Filtering the list

Under the toolbar the gallery draws a row of quick filter chips for what the list in hand holds: handoff **status** (**Waiting** = a handoff nobody has picked up yet, **Picked up** = at least one acknowledgement), **kind** (MD, DIFF, CSV, …) and **tag** (#plan). Each chip carries its count; chips combine with each other and with the search and publisher filter, and a live count beside **Clear filters** says what is showing ("Showing 2 of 5 · Waiting · #plan") and is announced to screen readers. A chip toggles with a click or Enter; focus stays on it. A list with nothing to tell apart (one kind, no tags, no handoffs) draws no bar, and one status is picked at a time (picking the other switches). Because quick filters narrow the list already loaded, a capped page says the newest page was narrowed instead of claiming a space-wide total. The filters work the same in the web UI and the in-chat MCP App.

Quick filters are part of the link, like the selection and the search:

```
https://your-hub/?state=waiting&kind=diff&tag=plan
```

`state` is `waiting` or `picked-up`; `kind` is one of `markdown`, `code`, `html`, `json`, `image`, `svg`, `diff`, `csv`, `pdf`, `text` or `binary`; `tag` is one tag in the hub's tag form (lowercase letters, digits and `._:-`, up to 40 characters). An invalid value is dropped, like any other bad route value. A linked value with no matches here still gets a chip (count 0) so it can be turned off, an empty list names the active filters and offers **Clear filters** (clearing only them), and clearing keeps keyboard focus in the page (the first chip, or the list when the bar goes away).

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

**Over stdio, one JSON-RPC message is one line, up to about 150 MiB** — enough for any request the tool schemas accept (25 MB of inline content, even JSON-escaped), so a large `baton_publish {content}` works. A bigger line is dropped and answered once with a JSON-RPC `Payload Too Large` error (`-32000`, id `null`), and the session keeps serving; a malformed line gets `-32700` Parse error or `-32600` Invalid Request (notifications are never answered). When its host closes stdin or stdout breaks, the server exits promptly with status 0, even if a tool call is still waiting on the hub.

## CLI

```
baton up [name]            hub + MCP endpoint on the LAN, printing links for another machine [--for NAME[,NAME...]] [--port 8787] [--mcp-port 8788]
                           [--host 0.0.0.0] [--public-host ADDR] [--data DIR] [--tls]
                           [--local]: this machine only, for handing work between your own agents
baton handoff [note-file]  hand off with this checkout's code state  [--to WHO] [-m NOTE] [--name N] [--repo DIR] [--local]
                           --from-session [latest|ID|claude-code|codex|open-interpreter|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|vscode|goose|continue|qwen|crush|kimi|codebuff|codewhale|freehand|forge|openhands|vibe|amazon-q|deepcode|mimocode|omp|pi|jcode|janus|reasonix|qoder|qodercn|droid|devin|FILE]: add a
                           brief from your Claude Code, Codex, Open Interpreter, Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, VS Code Copilot Chat, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, Janus, Reasonix, Qoder CLI, Qoder CLI CN, Factory Droid CLI or Devin CLI
                           session (--to codex|open-interpreter|claude-code|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|vscode|goose|continue|qwen|crush|kimi|codebuff|codewhale|freehand|forge|openhands|vibe|amazon-q|deepcode|mimocode|omp|pi|jcode|janus|reasonix|qoder|qodercn|droid|devin, --to-user bob, --prompts, -y, --yes)
                           no hub set up, or --local: kept in the repository (.git/baton), no daemon
baton resume [name|id]     rebuild that code state on a new branch, verify it, acknowledge  [--repo DIR] [--branch NAME] [--version N] [--format codex|open-interpreter|claude-code|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|vscode|goose|continue|qwen|crush|kimi|codebuff|codewhale|freehand|forge|openhands|vibe|amazon-q|deepcode|mimocode|omp|pi|jcode|janus|reasonix|qoder|qodercn|droid|devin]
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
                           --agent continue: .continue/rules/baton-handoff.md, an always-applied rule beside your own; as Qwen Code,
                           --agent qwen: .qwen/QWEN.local.md, or .baton/handoff.md when you have your own QWEN.local.md; as Crush,
                           --agent crush: CRUSH.local.md, or .baton/handoff.md when you have your own CRUSH.local.md; as Kimi CLI,
                           --agent kimi: .kimi/AGENTS.md, or .baton/handoff.md when you have your own .kimi/AGENTS.md; as Codebuff,
                           --agent codebuff: AGENTS.md, or .baton/handoff.md when you have your own AGENTS.md or CLAUDE.md; as Codewhale,
                           --agent codewhale: .codewhale/rules/baton-handoff.md, or .baton/handoff.md when you have your own; as Freehand,
                           --agent freehand: AGENTS.md when the repository has no instruction file of its own, or .baton/handoff.md when it has; as Forge,
                           --agent forge: AGENTS.md, or .baton/handoff.md when your repository has its own; as OpenHands,
                           --agent openhands: .openhands/skills/baton-handoff.md, or .baton/handoff.md when you have your own; as Mistral Vibe,
                           --agent vibe: AGENTS.md at the top of the checkout, or .baton/handoff.md when you have your own AGENTS.md; as Amazon Q Developer CLI,
                           --agent amazon-q: .amazonq/rules/baton-handoff.md, a rule read with .amazonq/rules when a session starts; as Open Interpreter,
                           --agent open-interpreter: the AGENTS.md block, printed as for Codex (Open Interpreter reads AGENTS.md, and AGENTS.override.md before it); as Deep Code CLI,
                           --agent deepcode: .deepcode/AGENTS.md, or .baton/handoff.md when you have your own .deepcode/AGENTS.md; as MiMo Code,
                           --agent mimocode: AGENTS.md, or BATON-HANDOFF.md named in mimocode.json when you have your own AGENTS.md; as oh-my-pi,
                           --agent omp: .omp/AGENTS.md, or .baton/handoff.md when you have your own .omp/AGENTS.md; as pi,
                           --agent pi: .pi/APPEND_SYSTEM.md, or .baton/handoff.md when you have your own; as jcode,
                           --agent jcode: .jcode/prompt-overlay.md, or .baton/handoff.md when you have your own;
                           --agent janus: .janus/APPEND_SYSTEM.md, or .baton/handoff.md when you have your own;
                           --agent reasonix: REASONIX.md, or .baton/handoff.md when you have your own;
                           --agent qoder: .qoder/rules/baton-handoff.md, or .baton/handoff.md when you have your own;
                           --agent qodercn: the same .qoder/rules/baton-handoff.md (Qoder CLI CN's project config folder is .qoder too), or .baton/handoff.md when you have your own;
                           --agent droid: .factory/AGENTS.md, a Factory project instruction file read with AGENTS.md in a trusted folder, or .baton/handoff.md when you have your own;
                           --agent devin: .devin/rules/baton-handoff.md (trigger: always_on), or .baton/handoff.md when you have your own)
                           (in the very folder it came from: verify only, nothing rebuilt; no name: the newest
                           handoff waiting in this repository; --local: the repository's handoff even with a hub
                           set up; --list: the repository's handoffs and pickups)
baton diff <A> <B>         compare two agent sessions (an id, an id prefix, a transcript path, an agent
                           name or latest, across agents like --from-session): prompts only in one and
                           shared, files added / removed / with another status, commands only in one,
                           plan steps added / removed / changed  [--repo DIR] [--json]
baton search <query>       search this folder's agent sessions (across every agent Baton reads) for prompts,
                           file paths and shell commands: case-insensitive, most matches then newest first,
                           masked as in the brief; never reasoning, tool output or file contents
                           [--agent A] [--repo DIR] [--limit N] [--json]
baton timeline             this folder's agent sessions oldest first (across every agent Baton reads):
                           time, agent, session id, title, prompt count, files changed, commands;
                           a session with a handoff kept in the repository (.git/baton) or a bundle
                           kept there (.git/baton/sessions) is marked, the handoff with its id; masked
                           as in the brief, never prompt text, command lines or outputs
                           [--agent A] [--repo DIR] [--days N] [--json]
baton stats                per-agent totals for this folder's sessions (across every agent Baton
                           reads): sessions, prompts, files changed inside the repository (outside
                           files counted apart), commands, first and last activity, average session
                           length; a totals row and the busiest agent; counts and times only, never
                           prompt text, titles, command lines or file paths
                           [--agent A] [--repo DIR] [--days N] [--json]
baton digest               a digest of what happened in this folder over the last N days (default 7):
                           handoffs published here with their states (waiting, picked up, sent), the
                           agents active (handoffs each published or picked up, sessions started, its
                           most recent handoff), the picked up count and the handoffs still waiting;
                           read-only, masked as in the brief; --md FILE writes the same text as a
                           Markdown file; --html FILE writes one self-contained print-friendly HTML
                           page (inline CSS, no scripts, no external requests, escaped text)
                           [--days N] [--space S] [--repo DIR] [--json] [--md FILE] [--html FILE]
                           [--json: { days, from, to, handoffs, sessions, agents, pickedUp, open }]
baton board                the handoffs in this repository's local store (.git/baton/handoffs) as a
                           board by state: waiting, picked up, sent, newest first in each column;
                           each card: short id, name, from -> to, age in days; columns side by side
                           when they fit the terminal width, else stacked as sections; read-only,
                           masked as in the brief; empty store prints "No handoffs."
                           [--space S] [--repo DIR] [--json]
                           [--json: { columns: [{ state, count, items: [{ id, name, from, to,
                           ageDays, createdAt }] }], total }]
baton todo [--space S] [--all]
                           every open next step across the handoffs still waiting in this repository's
                           store (.git/baton/handoffs): the plan steps not completed from the session
                           brief and the "Next steps:" lines of the note, grouped by handoff (id, name,
                           age, state), each step with [ ] or [x] and its source (plan, note); --all
                           also lists completed steps; read-only, masked as in the brief
                           [--repo DIR] [--json: { handoffs: [{ id, name, state, ageDays, steps: [{ text,
                           done }] }], total, open }]
baton templates [--json]   list the built-in handoff-note templates (name, title, what each is for):
                           bug-fix, review, release; read-only, no hub or repository needed
                           [--json: { templates: [{ name, kind, title, when, sections }], total }]
baton template <name> [--out FILE] [-f] [--json]
                           print one handoff-note template to fill in (bug-fix, review, release): a
                           starter note whose [bracketed] prompts say what a good note contains, with
                           Summary, Tests, Next steps and Open questions so the filled note passes
                           `baton lint` and its steps show in `baton todo`; name ignores case and
                           surrounding spaces. --out FILE writes it as a note file (folders created;
                           -f replaces an existing file), then: baton handoff FILE. Read-only without
                           --out; no hub or repository needed.
                           [--json: { name, kind, title, when, sections, body } (plus file with --out)]
baton send [name|id]       move a handoff kept in the repository to the hub once one is set up: same sender (--to WHO to readdress it),
                           addressee and brief; recorded in the repository as sent  [--repo DIR] [--version N]
baton export-handoff [name] [--out FILE | --md FILE | --html FILE] [--version N] [--repo DIR] [--json]
                           one local handoff from this repository's store (the named one, or the newest
                           with no name; an id, name@N or --version N picks another) as one portable file
                           to send over chat: the record, the handoff markdown content, masked as in
                           the brief and the report (secrets as ***, home folders as ~), and a sha256
                           checksum (format "baton-handoff-export", version 1). No --out: the file JSON
                           prints to stdout; --out FILE writes it and prints a summary with how to
                           import it; --json prints the file JSON to stdout either way. --md FILE or
                           --html FILE writes the same export as a readable document instead (Markdown,
                           or one self-contained print-friendly HTML page: no scripts, no external
                           requests, escaped text) with the export JSON embedded at its end, so
                           `baton import` reads the .md or .html back the same way as the JSON
                           [--json: { format, version, created_at, masked, truncated, record, content,
                           checksum }]
baton export <session-id|latest|AGENT> --out FILE.baton.json
                           write one versioned JSON file with what a brief is built from (masked, capped,
                           sha256 checksum) to hand a session to a machine with no session store or hub
baton import FILE.baton.json
                           check the format version, checksum, types and caps, then register it as a local
                           session of this repository (.git/baton/sessions, never committed). A handoff
                           export from `baton export-handoff` is checked the same way and added to the
                           repository's local handoffs (.git/baton/handoffs), so `baton resume <name>`
                           picks it up; a Markdown or HTML handoff document from `--md` / `--html` works
                           too (its embedded export JSON is read the same way)
baton verify <FILE.baton.json>
                           check a bundle without importing or writing anything: format, version,
                           checksum (recomputed as `baton export` writes it) and a masked summary of
                           what it holds (session id, agent, title, time, files changed, commands,
                           next steps, exported at); exit 1 on a missing or bad file, wrong format or
                           checksum mismatch  [--json: { ok, errors, summary }]
baton compare-bundles <A.baton.json> <B.baton.json> [--json]
                           compare two exported bundles: read and validate both the way `baton verify`
                           does, then list what differs in their session records — session id, agent,
                           folder, times, tool calls, plan tool, prompts (count, added, removed,
                           order), files touched (added, removed, changed), plan steps (added,
                           removed, status), commands (added, removed, outcome), open questions
                           and commits — as only in A, only in B or changed; "identical content"
                           when the records match (export metadata is not compared); masked as in
                           verify  [--json: { a, b, same, differences: [{ field, a, b }] }]
baton bundles [--repo DIR] [--json] [--tag TAG]...
                           list the handoff bundles in this folder (*.baton.json at the top and one
                           level down, skipping node_modules and .git), newest first, with their
                           verify state: file, short session id, agent, exported at, title, tags (a
                           Tags column appears when any listed bundle has tags), ok or broken with
                           the checksum error; --tag (or -t) keeps only bundles that have every named
                           tag; never imports or writes
                           [--json: array of { file, ok, error?, session, agent, exportedAt, title } (tags when a bundle has tags)]
baton tag <bundle> <tag>... [--repo DIR] [--json]
                           put one or more tags on a handoff bundle (*.baton.json): local labels kept
                           in the bundle's own JSON (a top-level tags array next to truncated, outside
                           the checksum, so the bundle still verifies and imports); a tag is lowercase,
                           1-40 chars of a-z, 0-9 and ._:- (the hub's tag rule; e.g. "plan", "pr:142"),
                           at most 20 per bundle; tags already there are kept and nothing is rewritten
                           when the bundle has them all; the bundle must verify
                           [--json: { file, tags, added }]
baton untag <bundle> <tag>... [--repo DIR] [--json]
                           take one or more tags off a handoff bundle; a tag the bundle does not have
                           is an error and nothing is changed; the last tag removed drops the tags
                           field  [--json: { file, tags, removed }]
baton tags [<bundle>] [--repo DIR] [--json]
                           without a bundle: every tag across the bundles in this folder (the same
                           *.baton.json scan as baton bundles), count first, with the bundles that
                           carry each (up to 8 shown); with a bundle: that bundle's own tags; read-only
                           [--json: { tags: [{ tag, count, bundles }], total, bundles, tagged } or { file, tags }]
baton lint [file...]       check whether a handoff is good enough for another agent to pick up: summary
                           or goal, next steps, files or code state, test state, prompts or context,
                           and the record's required fields; no file: every local handoff in this
                           repository's store (.git/baton/handoffs). Read-only; exits 0 when every
                           handoff is ok, 1 when any has an error; empty store prints "No handoffs to
                           lint."; --space names the space (only "local" is read)
                           [--space S] [--repo DIR] [--json: { ok, handoffs: [{ id, file, ok,
                           findings: [{ severity, code, message, hint }] }] }]
baton gc [--days N] [--space S] [--apply]
                           clean up old sessions and handoffs in this repository's local store
                           (.git/baton): handoffs and imported sessions older than N days (default
                           30), except pinned ones. Dry run by default: count by kind, total bytes and
                           the oldest 5 with age, then the pinned records kept apart; --apply deletes
                           only unpinned records from this repository (never the hub, the pins file
                           or another machine); --space names the space (only "local" is cleaned)
                           [--repo DIR] [--json: { days, candidates: [{ kind, id, ageDays, bytes }],
                           totals, pinned?, removed? }]
baton pin <bundle...>      pin handoffs and imported sessions in this repository's local store
                           (.git/baton/pins.json) so baton gc keeps them whatever their age: a
                           handoff id, name or name@N; an imported session's id, id prefix (4+),
                           latest, agent name, or a *.baton.json file already imported; --json:
                           { action: "pin", items: [{ kind, id, name?, agent?, changed }], total }
                           [--space S] [--repo DIR] [--json]
baton unpin <bundle...>    take pins out again so baton gc may remove those records; same refs
                           as pin, and an id still clears a pin whose record is gone
                           [--space S] [--repo DIR] [--json]
                           [--json: { action: "unpin", items: [{ kind, id, name?, agent?, changed }],
                           total }]
baton doctor               check this Baton setup, read-only: the config file exists and parses; the hub
                           address (if configured) answers within 2 s (http or pinned TLS); a pinned
                           certificate matches the config; the repository's .git/baton handoffs parse;
                           who you are (whoami). A table of checks (ok / warn / fail, one-line detail,
                           fix hint) and a summary line; exits 1 when a check fails
                           [--repo DIR] [--json: { ok, checks: [{ name, state, detail, fix? }] }]
baton brief --from-bundle FILE.baton.json --agent TARGET [--prompts] [--write] [--json]
                           build the brief from a bundle and print it as TARGET reads it [--prompts] [--write]
baton report <session-id|latest|AGENT|bundle.baton.json>
                           write the brief as a readable report: Markdown to stdout, --html FILE for one
                           self-contained print-friendly HTML file, --md FILE for Markdown in a file;
                           --no-prompt leaves the goal and latest prompt out  [--repo DIR] [--json]
baton archive export [--out FILE] [--json]
                           back up the configured hub space to one versioned JSON file
                           (format "baton-space-archive", version 1): every live artifact version's
                           metadata (name, version, kind, MIME, size, sha256, tags, message, addressee,
                           parent, author, time, acknowledgements) and each distinct content blob
                           once (UTF-8 text or base64), with a sha256 checksum; content is NOT masked;
                           no --out: the archive JSON prints to stdout; --out FILE writes it and
                           prints a summary
baton archive import <FILE> [--json]
                           validate an archive (size, format, version, checksum, every blob against
                           its sha256, fields and caps) and restore its versions, oldest first, into
                           the configured space (this hub or another: baton init, baton join, or
                           --hub/--token); names, bytes, MIME, tags, message, addressee and parent
                           references are restored, versions already there unchanged are skipped,
                           and the hub records the import as you now  [--json: { space, hub, by,
                           artifacts, totals }]
baton init [name]          create a space
baton version              print the version of Baton (also: baton --version)
baton join <invite-url>    join a space  [--pin sha256:… for a `baton up --tls` hub]
baton status               one screen, read-only: who you are (user, agent, machine, space), the hub
                           (address, reachable within 2 s, or "no hub"), the handoffs waiting for you
                           (count and the newest few, on the hub or in this repository), the handoffs
                           kept in the repository (.git/baton), the bundles exported in this folder,
                           and the newest session here (agent and time)  [--repo DIR] [--json]
baton push <file>          publish a file   [--name N] [--to WHO] [-m MSG] [-t TAG]...
baton pull <name|id>       print or save    [-o FILE] [--version N] [-f]
baton ls [search]          list artifacts (no hub set up: the repository's handoffs, as `pull` reads them)
                           [--prefix P] [-t TAG] [--to WHO] [--all-versions]
baton space-stats          the space's stats, read-only: bundle (artifact) count, versions, total bytes,
                           publishers (and users, agents, machines), first and last activity, top file
                           types, top publishers and top agents — through a hub or, with no hub set up,
                           this repository's handoffs  [--space S] [--local] [--repo DIR] [--json]
baton inbox [--wait 30]    open handoffs for you (--wait: whole seconds, 0 to 30)
baton ack <id> [note]      acknowledge a handoff
baton share <id>           public read-only link [--revoke]
baton watch                follow the space live as artifacts and pickups arrive  [--json]
baton activity             the space's stored event log as a chronological timeline, oldest first:
                           who published, acknowledged or deleted an artifact and who joined (the
                           first time an identity appears in the log), with the time of each, the
                           artifact name and version, addressee and note when the log has them;
                           read-only, masked as in the brief; --limit N keeps the newest N events
                           [--limit N] [--json]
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
- On a local MCP server, `baton_publish` with `path` and `baton_fetch` with `save_to` act on files as the agent's process can: a confused or prompt-injected agent could publish a file it can read or overwrite one it can write (with `overwrite: true`). Run the server as a user whose file access you accept, and prefer `save_to` inside your workspace. The remote HTTP mode refuses all of them, and also refuses `code_from` and `from_session`, which read a checkout's code state and your agent's session record (a session's prompts travel only with `prompts: true`); with no hub set up, a code handoff stays in the repository's `.git/baton/`.
- The in-chat MCP App has no network access of its own; it goes through the host to the MCP server, so the space token never reaches the frame.
- The MCP config snippet contains no secrets; the token lives in `~/.baton/config.json` with mode 0600.
- `baton up` is plain HTTP on the LAN unless started with `--tls`. With `--tls`, clients pin the hub's self-signed certificate by its SHA-256 fingerprint (from the printed line, saved in the config): the handshake is checked before the request is written, and a pinned config refuses an `http://` hub address. The certificate's private key stays in the hub's data directory (mode 0600).
- The remote MCP gateway requires a bearer token on every request, passes it through to the hub for verification, and refuses the tools that read or write local files.
- Public share links are opt-in per artifact version and revocable.

## Development

```bash
npm run verify      # the whole gate: build, then package check, typecheck, all tests, the browser suites (Chrome) and `npm run try` side by side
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
npm run test:doc -w frontend    # exported handoff HTML/Markdown documents in a browser (inert, self-contained, 390–1200 px)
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
