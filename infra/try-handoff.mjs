#!/usr/bin/env node
// Try the main job before pointing it at your own work: hand a Claude Code session to Codex on this
// machine and back again, with the real `baton` commands, in a sandbox that is removed afterwards.
//
// It makes a scratch git project with an origin, puts a short Claude Code session transcript for it
// where Claude Code keeps them (in the sandbox, not in your ~/.claude), and then runs what you would
// run. On one machine no hub and no daemon: the handoff stays in the project's .git/baton/.
//   1. baton handoff --from-session --yes -m   in the project (the brief is printed before it is kept)
//   2. baton resume                            Codex, in the same folder: picked up in place
//   3. baton resume handoff/main               in a worktree of the project: rebuilt on a branch
// and back: Codex works on (its rollout goes where Codex keeps them, in the sandbox's CODEX_HOME), then
//   4. baton handoff --from-session --yes -m   the newest session is now Codex's: sent as <you>/codex
//   5. baton resume                            Claude Code, in the same folder: a CLAUDE.md brief for TodoWrite
// and Cursor: its agent works on (its transcript goes where Cursor keeps them, in the sandbox's BATON_CURSOR_DIR), then
//   6. baton handoff --from-session cursor ... the Cursor chat, named explicitly: sent as <you>/cursor, for Codex
//   7. baton resume                            Codex, in the same folder: commands marked "outcome not recorded by Cursor"
//   8. baton handoff --from-session codex --to cursor, then baton resume: the brief written as a Cursor project rule
// and Gemini CLI, in both of its session shapes (under the sandbox's GEMINI_CLI_HOME):
//   9. baton handoff --from-session gemini --to claude-code   an older release's one-object .json session: <you>/gemini
//  10. baton resume                            Claude Code: Gemini CLI's commands with their exit codes
//  11. baton handoff --from-session codex --to gemini, then baton resume: the brief written as GEMINI.md, kept out of git
//  12. baton handoff --from-session, then baton resume   a current release's JSONL session, the newest: to Codex
// and OpenCode (its opencode.db under the sandbox's XDG_DATA_HOME; JSON files when no SQLite writer is here):
//  13. baton handoff --from-session opencode --to claude-code, then baton resume: OpenCode's exit codes, for Claude Code
//  14. baton handoff --from-session codex --to opencode, then baton resume: the brief written as AGENTS.md, kept out of git
// and GitHub Copilot CLI (its session-state/<id>/events.jsonl under the sandbox's COPILOT_HOME):
//  15. baton handoff --from-session copilot, then baton resume: Copilot CLI's exit codes, for Codex
//  16. baton handoff --from-session claude-code --to copilot, then baton resume: the brief written as
//      .github/instructions/baton-handoff.instructions.md, beside the project's AGENTS.md, kept out of git
// Then a teammate's machine, which needs a hub: `baton up --local` on a free port stands in for it,
// and Cline (a task folder, tasks/<id>/, under the sandbox's BATON_CLINE_DIR):
//  17. baton handoff --from-session cline, then baton resume: Cline's exit codes, for Codex
//  18. baton handoff --from-session claude-code --to cline, then baton resume: the brief written as
//      .clinerules/baton-handoff.md, beside the project's AGENTS.md, kept out of git
// and Aider (.aider.chat.history.md at the top of the project; Aider records no exit codes):
//  19. baton handoff --from-session aider, then baton resume: its last session, for Codex
//  20. baton handoff --from-session claude-code --to aider, then baton resume: the brief written as
//      .baton/handoff.md with a .aider.conf.yml that reads it, both kept out of git
// and Roo Code (tasks/<id>/ under the sandbox's BATON_ROO_DIR) and Kilo Code 7 (kilo.db under BATON_KILO_DIR):
//  21. baton handoff --from-session roo, then baton resume: Roo Code's to-do list and exit codes, for Codex
//  22. baton handoff --from-session claude-code --to roo, then baton resume: the brief written as
//      .roo/rules/baton-handoff.md, beside the project's AGENTS.md, kept out of git
//  23. baton handoff --from-session kilo, then baton resume: Kilo Code's exit codes, for Codex
//  24. baton handoff --from-session claude-code --to kilo, then baton resume: the brief written as
//      BATON-HANDOFF.md named in kilo.json "instructions", beside the project's AGENTS.md, kept out of git
// and Zed (threads/threads.db under the sandbox's BATON_ZED_DIR; its threads are zstd-compressed, so this leg runs only on
// Node 22.15 or later, which can read them: on Node 20 it is skipped, with the reason printed):
//  25. baton handoff --from-session zed, then baton resume: Zed's exit codes, for Codex (Zed keeps no plan)
//  26. baton handoff --from-session claude-code --to zed, then baton resume: the project has an AGENTS.md, which Zed
//      reads as its only instructions file, so the brief is .baton/handoff.md and the line says how to give it to Zed
// and Copilot Chat in VS Code (the chat log under workspaceStorage in the sandbox's BATON_VSCODE_DIR; readable on any Node):
//  VS Code (a). baton handoff --from-session vscode, then baton resume: its to-do list and exit codes, for Codex
//  VS Code (b). baton handoff --from-session claude-code --to vscode, then baton resume: the brief written as
//      .github/instructions/baton-handoff.instructions.md (applyTo "**"), beside the project's AGENTS.md, kept out of git
// and Goose (sessions/sessions.db under the sandbox's BATON_GOOSE_DIR; SQLite read through Node's sqlite or the sqlite3 command):
//  Goose (a). baton handoff --from-session goose, then baton resume: Goose's plan (its todo note) and exit codes, for Codex
//  Goose (b). baton handoff --from-session claude-code --to goose, then baton resume: the brief written as .goosehints,
//      beside the project's AGENTS.md, kept out of git
//  Continue (a). baton handoff --from-session continue, then baton resume: its exit codes where it records them, for Codex (the extensions keep no plan)
//  Continue (b). baton handoff --from-session claude-code --to continue, then baton resume: the brief written as
//      .continue/rules/baton-handoff.md (an always-applied rule), beside the project's AGENTS.md, kept out of git
// and Qwen Code (projects/<folder>/chats/<id>.jsonl under the sandbox's BATON_QWEN_DIR, standing in for ~/.qwen):
//  Qwen Code (a). baton handoff --from-session qwen, then baton resume: its to-do list and exit codes, for Codex
//  Qwen Code (b). baton handoff --from-session claude-code --to qwen, then baton resume: the brief written as
//      .qwen/QWEN.local.md (Qwen Code's personal context file), beside the project's AGENTS.md, kept out of git
// and Crush (crush.db under the sandbox's BATON_CRUSH_DIR, standing in for the project's .crush folder):
//  Crush (a). baton handoff --from-session crush, then baton resume: its to-do list and exit codes, for Codex
//  Crush (b). baton handoff --from-session claude-code --to crush, then baton resume: the brief written as
//      CRUSH.local.md (a context file Crush reads when it starts), beside the project's AGENTS.md, kept out of git
// Codebuff (projects/<basename>/chats/<id>/chat-messages.json under the sandbox's BATON_CODEBUFF_DIR, standing in for ~/.config/manicode):
//  Codebuff (a). baton handoff --from-session codebuff, then baton resume: its write_todos list, files and exit codes, for Codex
//  Codebuff (b). baton handoff --from-session claude-code --to codebuff, then baton resume: the brief written to .baton/handoff.md
//      (the project has its own AGENTS.md), kept out of git
// and Kimi CLI (sessions/<MD5 of the folder>/<id>/wire.jsonl under the sandbox's BATON_KIMI_DIR, standing in for ~/.kimi):
//  Kimi CLI (a). baton handoff --from-session kimi, then baton resume: its to-do list and exit codes, for Codex
//  Kimi CLI (b). baton handoff --from-session claude-code --to kimi, then baton resume: the brief written as
//      .kimi/AGENTS.md (read with the AGENTS.md files when a Kimi CLI session starts), beside the project's AGENTS.md, kept out of git
// and oh-my-pi (sessions/<encoded folder>/<timestamp>_<id>.jsonl under the sandbox's BATON_OMP_DIR, standing in for ~/.omp/agent):
//  oh-my-pi (a). baton handoff --from-session omp, then baton resume: its todo list and exit codes, for Codex
//  oh-my-pi (b). baton handoff --from-session claude-code --to omp, then baton resume: the brief written as
//      .omp/AGENTS.md (read as project context when an oh-my-pi session starts at the top of the repo), beside the project's AGENTS.md, kept out of git
// and Codewhale (sessions/<id>.json under the sandbox's BATON_CODEWHALE_DIR, standing in for ~/.codewhale) and Forge (.forge.db under the sandbox's BATON_FORGE_DIR, standing in for ~/.forge; SQLite, so only where a SQLite writer is):
//  Codewhale (a). baton handoff --from-session codewhale, then baton resume: its to-do list and exit codes, for Codex
//  Codewhale (b). baton handoff --from-session claude-code --to codewhale, then baton resume: the brief written as
//      .codewhale/rules/baton-handoff.md (a project rule read beside AGENTS.md when Codewhale starts), beside the project's AGENTS.md, kept out of git
// and Freehand (sessions/<id>/transcript.json under the sandbox's BATON_FREEHAND_DIR, standing in for ~/.freehand):
//  Freehand (a). baton handoff --from-session freehand, then baton resume: its bash commands and exit codes, for Codex
//  Freehand (b). baton handoff --from-session claude-code --to freehand, then baton resume: the brief written as
//      .baton/handoff.md (the project has its own AGENTS.md, so that stays as it is), kept out of git
//  Forge (a). baton handoff --from-session forge, then baton resume: its todo_write list and exit codes, for Codex
//  Forge (b). baton handoff --from-session claude-code --to forge, then baton resume: the project has an AGENTS.md of its own,
//      which Forge reads with the git root's, so the brief is .baton/handoff.md (else AGENTS.md), kept out of git
// and OpenHands (a conversation folder under the sandbox's BATON_OPENHANDS_DIR, standing in for ~/.openhands/conversations):
//  OpenHands (a). baton handoff --from-session openhands, then baton resume: its task_tracker plan and exit codes, for Codex
//  OpenHands (b). baton handoff --from-session claude-code --to openhands, then baton resume: the brief written as
//      .openhands/skills/baton-handoff.md (a project skill OpenHands loads with AGENTS.md when a conversation starts), beside the project's AGENTS.md, kept out of git
// and Mistral Vibe (logs/session/unified/<id>/ under the sandbox's BATON_VIBE_DIR, standing in for ~/.vibe):
//  Vibe (a). baton handoff --from-session vibe, then baton resume: its to-do list and exit codes, for Codex
//  Vibe (b). baton handoff --from-session claude-code --to vibe, then baton resume: the project has an AGENTS.md, so
//      the brief goes to .baton/handoff.md (read when Mistral Vibe is told to), beside the project's AGENTS.md, kept out of git
// and Open Interpreter (Codex's rollouts under the sandbox's INTERPRETER_HOME, standing in for ~/.openinterpreter):
//  Open Interpreter (a). baton handoff --from-session open-interpreter, then baton resume: its plan and exit codes, for Claude Code
//  Open Interpreter (b). baton handoff --from-session claude-code --to open-interpreter, then baton resume --agent open-interpreter:
//      the AGENTS.md block printed (plan for update_plan), as for Codex
// and Amazon Q Developer CLI (the conversations table of data.sqlite3 under the sandbox's BATON_AMAZONQ_DIR, standing in for the amazon-q folder):
//  Amazon Q (a). baton handoff --from-session amazon-q, then baton resume: its todo_list plan and exit codes, for Codex
//  Amazon Q (b). baton handoff --from-session claude-code --to amazon-q, then baton resume: the brief written as
//      .amazonq/rules/baton-handoff.md (read with the rules when an Amazon Q session starts), kept out of git
// and Deep Code CLI (projects/<project code>/<id>.jsonl under the sandbox's BATON_DEEPCODE_DIR, standing in for ~/.deepcode):
//  Deep Code CLI (a). baton handoff --from-session deepcode, then baton resume: its UpdatePlan plan and exit codes, for Codex
//  Deep Code CLI (b). baton handoff --from-session claude-code --to deepcode, then baton resume: the brief written as
//      .deepcode/AGENTS.md (its project instructions, read instead of AGENTS.md when a session starts), kept out of git
// and MiMo Code (Xiaomi's OpenCode fork; its session is rows of mimocode.db under the sandbox's BATON_MIMOCODE_DIR):
//  MiMo Code (a). baton handoff --from-session mimocode, then baton resume: its task list and exit codes, for Codex
//  MiMo Code (b). baton handoff --from-session claude-code --to mimocode, then baton resume: the brief written as
//      BATON-HANDOFF.md named in mimocode.json "instructions", beside the project's AGENTS.md, kept out of git
// and pi (sessions/--<encoded cwd>--/<timestamp>_<id>.jsonl under the sandbox's BATON_PI_DIR, standing in for ~/.pi/agent):
//  pi (a). baton handoff --from-session pi, then baton resume: its exit codes and open question, for Codex
//  pi (b). baton handoff --from-session claude-code --to pi, then baton resume: the brief written as
//      .pi/APPEND_SYSTEM.md (appended to pi's system prompt when a session starts at the top of the repo, in a trusted project), kept out of git
// and jcode (sessions/<id>.json, the JSON snapshot of its Session, under the sandbox's BATON_JCODE_DIR, standing in for ~/.jcode):
//  jcode (a). baton handoff --from-session jcode, then baton resume: its exit codes and open question, for Codex
//  jcode (b). baton handoff --from-session claude-code --to jcode, then baton resume: the brief written as
//      .jcode/prompt-overlay.md (read into jcode's system prompt when a session starts at the top of the repo), kept out of git
// and janus (the pi engine's sessions/<--cwd-->/*.jsonl under BATON_JANUS_DIR, ~/.janus/agent):
//  janus (a). baton handoff --from-session janus, then baton resume: its exit codes and open question, for Codex
//  janus (b). baton handoff --from-session claude-code --to janus, then baton resume: the brief written as
//      .janus/APPEND_SYSTEM.md (appended to the pi engine's system prompt in a trusted project), kept out of git
// and droid (sessions/<project-dir>/<uuid>.jsonl under BATON_DROID_DIR, ~/.factory/sessions):
//  droid (a). baton handoff --from-session droid, then baton resume: its exit code and open question, for Codex
//  droid (b). baton handoff --from-session claude-code --to droid, then baton resume: the brief written as
//      .factory/AGENTS.md (a Factory project instruction file read with AGENTS.md in a trusted folder), kept out of git
// and reasonix (projects/<slug>/sessions/<timestamp>-<model>.jsonl under BATON_REASONIX_DIR, ~/.reasonix):
//  reasonix (a). baton handoff --from-session reasonix, then baton resume: its exit codes and open question, for Codex
//  reasonix (b). baton handoff --from-session claude-code --to reasonix, then baton resume: the brief written as
//      REASONIX.md at the top of the repo, kept out of git
// and devin (the folder store's cli/sessions/<id>/meta.json + log.jsonl under BATON_DEVIN_DIR, ~/.local/share/devin):
//  devin (a). baton handoff --from-session devin, then baton resume: its exit codes and open question, for Codex
//  devin (b). baton handoff --from-session claude-code --to devin, then baton resume: the brief written as
//      .devin/rules/baton-handoff.md (a project rule, trigger: always_on), kept out of git
// and qoder (projects/<folder>/<session id>.jsonl under BATON_QODER_DIR, ~/.qoder):
//  qoder (a). baton handoff --from-session qoder, then baton resume: its exit codes and open question, for Codex
//  qoder (b). baton handoff --from-session claude-code --to qoder, then baton resume: the brief written as
//      .qoder/rules/baton-handoff.md (a project rule in a trusted workspace), kept out of git
//  27. baton handoff --from-session codex ...  now published to the hub's space
//  28. baton resume handoff/main               in a separate clone (another machine): rebuilt
// Nothing touches your ~/.baton, ~/.claude, ~/.codex, ~/.cursor, ~/.gemini, ~/.local/share/opencode, ~/.copilot, Cline's
// VS Code or ~/.cline folders, Roo Code's, Kilo Code's, Zed's, Goose's, Continue's, Qwen Code's, Crush's, Kimi CLI's, Codebuff's, Codewhale's, Freehand's, Forge's, OpenHands's, Mistral Vibe's, Open Interpreter's, Amazon Q Developer CLI's, pi's, jcode's, Janus's, Reasonix's, Qoder CLI's or Devin CLI's folders (~/.config/manicode, VS Code globalStorage, ~/.vscode-mock, ~/.local/share/kilo, Zed's data folder, ~/.local/share/goose, ~/.forge), ~/.aider.conf.yml or git config, and nothing listens beyond 127.0.0.1.
//
//   npm run build && npm run try          (add -- --keep to keep the sandbox and print its path)
//   node infra/try-handoff.mjs --cli <cli.js>   the same with another build of `baton`, such as the one
//                                         an npx install from git put in npm's cache (infra/git-install-check.mjs)
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeAiderHistory, writeClaudeSession, writeCodexRollout, writeClineTask, writeCopilotSession, writeCursorSession, writeGeminiSession, writeGooseSession, writeKiloSession, writeOpenCodeSession, writeRooTask, writeVscodeChat, writeZedThread, writeContinueSession, writeQwenSession, writeCrushSession, writePiSession, writeKimiSession, writeAmazonQSession, writeCodebuffSession, writeCodewhaleSession, writeFreehandSession, writeForgeSession, writeVibeSession, writeOpenInterpreterRollout, writeDeepCodeSession, writeMimoCodeSession, writeOmpSession, writeOpenHandsSession, writeJcodeSession, writeJanusSession, writeReasonixSession, writeQoderSession, writeQodercnSession, writeDroidSession, writeDevinSession, canZstd } from './synthetic-sessions.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliAt = process.argv.indexOf('--cli');
const cli = cliAt > 0 ? path.resolve(process.argv[cliAt + 1]) : path.join(root, 'code', 'dist', 'cli.js');
const keep = process.argv.includes('--keep');
const started = performance.now();

const sandbox = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-try-')));
const env = {
  ...process.env,
  BATON_CONFIG: path.join(sandbox, 'baton', 'config.json'),
  CLAUDE_CONFIG_DIR: path.join(sandbox, 'claude'),
  CODEX_HOME: path.join(sandbox, 'codex'),
  // Where Baton looks for Cursor's transcripts instead of ~/.cursor.
  BATON_CURSOR_DIR: path.join(sandbox, 'cursor'),
  // Gemini CLI's own setting: its sessions are under $GEMINI_CLI_HOME/.gemini instead of ~/.gemini.
  GEMINI_CLI_HOME: path.join(sandbox, 'gemini'),
  // OpenCode's data folder is $XDG_DATA_HOME/opencode: here the sandbox's, not ~/.local/share/opencode.
  XDG_DATA_HOME: path.join(sandbox, 'data'),
  // Copilot CLI's own setting: its sessions are under $COPILOT_HOME/session-state instead of ~/.copilot.
  COPILOT_HOME: path.join(sandbox, 'copilot'),
  // Cline's tasks (VS Code's globalStorage/saoudrizwan.claude-dev, ~/.cline/data): here the sandbox's, via our own override.
  BATON_CLINE_DIR: path.join(sandbox, 'cline'),
  // Roo Code's tasks (VS Code's globalStorage/rooveterinaryinc.roo-cline, ~/.vscode-mock) and Kilo Code 7's data folder ($XDG_DATA_HOME/kilo): the sandbox's, via our own overrides.
  BATON_ROO_DIR: path.join(sandbox, 'roo'),
  BATON_KILO_DIR: path.join(sandbox, 'kilo'),
  // Zed's data folder (macOS ~/Library/Application Support/Zed, Linux $XDG_DATA_HOME/zed, Windows %LOCALAPPDATA%\\Zed): the sandbox's.
  BATON_ZED_DIR: path.join(sandbox, 'zed'),
  // VS Code's user data folders (Code, Insiders, VSCodium; macOS ~/Library/Application Support/Code ...): the sandbox's.
  BATON_VSCODE_DIR: path.join(sandbox, 'vscode'),
  // Goose's data folder (~/.local/share/goose, %APPDATA%\\Block\\goose\\data on Windows, or $GOOSE_PATH_ROOT/data): the sandbox's.
  BATON_GOOSE_DIR: path.join(sandbox, 'goose'),
  // Continue's folder (~/.continue; its own setting is CONTINUE_GLOBAL_DIR): the sandbox's.
  CONTINUE_GLOBAL_DIR: path.join(sandbox, 'continue'),
  // Qwen Code's folders (~/.qwen, $QWEN_HOME, $QWEN_RUNTIME_DIR): the sandbox's, via our own override.
  BATON_QWEN_DIR: path.join(sandbox, 'qwen'),
  // Crush's data folder (the project's .crush, or the one projects.json, $CRUSH_DATA_DIR or data_directory names): the sandbox's, via our own override.
  BATON_CRUSH_DIR: path.join(sandbox, 'crush'),
  // Kimi CLI's share folder (~/.kimi, $KIMI_SHARE_DIR): the sandbox's, via our own override.
  BATON_KIMI_DIR: path.join(sandbox, 'kimi'),
  // Codebuff's config folder (~/.config/manicode, $FREEBUFF_CONFIG_DIR): the sandbox's, via our own override.
  BATON_CODEBUFF_DIR: path.join(sandbox, 'codebuff'),
  // Codewhale's home (~/.codewhale, $CODEWHALE_HOME): the sandbox's, via our own override.
  BATON_CODEWHALE_DIR: path.join(sandbox, 'codewhale'),
  // Freehand's home (~/.freehand, $FREEHAND_HOME): the sandbox's, via our own override.
  BATON_FREEHAND_DIR: path.join(sandbox, 'freehand'),
  // Forge's base folder (~/.forge, legacy ~/forge, $FORGE_CONFIG): the sandbox's, via our own override.
  BATON_FORGE_DIR: path.join(sandbox, 'forge'),
  // OpenHands's conversation folders (~/.openhands/conversations, Agent Canvas's): the sandbox's, via our own override.
  BATON_OPENHANDS_DIR: path.join(sandbox, 'openhands'),
  // Mistral Vibe's home (~/.vibe, $VIBE_HOME): the sandbox's, via our own override.
  BATON_VIBE_DIR: path.join(sandbox, 'vibe'),
  // Open Interpreter's home (~/.openinterpreter, or its own setting $INTERPRETER_HOME): the sandbox's, via its setting.
  INTERPRETER_HOME: path.join(sandbox, 'openinterpreter'),
  // Amazon Q Developer CLI's data folder (<data dir>/amazon-q, holding data.sqlite3): the sandbox's, via our own override.
  BATON_AMAZONQ_DIR: path.join(sandbox, 'amazonq'),
  // Deep Code CLI's folder (~/.deepcode): the sandbox's, via our own override.
  BATON_DEEPCODE_DIR: path.join(sandbox, 'deepcode'),
  // MiMo Code's data folder (~/.local/share/mimocode, macOS ~/Library/Application Support/mimocode, $MIMOCODE_HOME/data): the sandbox's, via our own override.
  BATON_MIMOCODE_DIR: path.join(sandbox, 'mimocode'),
  // oh-my-pi's agent folder (~/.omp/agent, PI_CONFIG_DIR / PI_CODING_AGENT_DIR / a profile): the sandbox's, via our own override.
  BATON_OMP_DIR: path.join(sandbox, 'omp'),
  // pi's agent dir (~/.pi/agent, $PI_CODING_AGENT_DIR): the sandbox's, via our own override.
  BATON_PI_DIR: path.join(sandbox, 'pi'),
  // jcode's home (~/.jcode, $JCODE_HOME): the sandbox's, via our own override.
  BATON_JCODE_DIR: path.join(sandbox, 'jcode'),
  // Janus's agent dir (~/.janus/agent, $JANUS_HOME/agent, $JANUS_CODING_AGENT_DIR): the sandbox's, via our own override.
  BATON_JANUS_DIR: path.join(sandbox, 'janus'),
  // Reasonix's home (~/.reasonix, $REASONIX_HOME, %APPDATA%\reasonix): the sandbox's, via our own override.
  BATON_REASONIX_DIR: path.join(sandbox, 'reasonix'),
  // Qoder CLI's home (~/.qoder, $QODER_CONFIG_DIR): the sandbox's, via our own override.
  BATON_QODER_DIR: path.join(sandbox, 'qoder'),
  // Qoder CLI CN's home (~/.qoder-cn, $QODERCN_CONFIG_DIR): the sandbox's, via our own override.
  BATON_QODERCN_DIR: path.join(sandbox, 'qodercn'),
  // Factory Droid CLI's home (~/.factory, $FACTORY_HOME_OVERRIDE, $FACTORY_SESSIONS_HOME): the sandbox's, via our own override.
  BATON_DROID_DIR: path.join(sandbox, 'droid'),
  // Devin CLI's data dir (~/.local/share/devin, $DEVIN_SESSIONS_DIR) and config dir (~/.config/devin): the sandbox's.
  BATON_DEVIN_DIR: path.join(sandbox, 'devin'),
  BATON_DEVIN_CONFIG_DIR: path.join(sandbox, 'devin-config'),
  // Aider's home folder (its ~/.aider.conf.yml is looked at before Baton makes a config in the project): the sandbox's.
  BATON_AIDER_HOME: path.join(sandbox, 'aider-home'),
  // A scratch identity for the scratch project's commits; your own git config is not read or changed.
  GIT_CONFIG_GLOBAL: path.join(sandbox, 'gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'You',
  GIT_AUTHOR_EMAIL: 'you@example.invalid',
  GIT_COMMITTER_NAME: 'You',
  GIT_COMMITTER_EMAIL: 'you@example.invalid',
};
// BATON_* would point at your own hub; CLAUDECODE / CODEX_* / GEMINI_CLI / OPENCODE / COPILOT_CLI say which agent runs the command
// (when you run this inside one), and the try plays every agent itself.
for (const name of ['BATON_HUB', 'BATON_TOKEN', 'BATON_PIN', 'BATON_AGENT', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_SANDBOX_NETWORK_DISABLED', 'GEMINI_CLI', 'OPENCODE', 'OPENCODE_DB', 'COPILOT_CLI', 'XDG_STATE_HOME', 'CLINE_DIR', 'AIDER_CHAT_HISTORY_FILE', 'ROO_ACTIVE', 'KILO', 'KILO_DB', 'GOOSE_PATH_ROOT', 'QWEN_HOME', 'QWEN_RUNTIME_DIR', 'QWEN_CODE', 'CRUSH_DATA_DIR', 'CRUSH_GLOBAL_DATA', 'CRUSH_GLOBAL_CONFIG', 'CRUSH', 'AGENT', 'AI_AGENT', 'KIMI_SHARE_DIR', 'FORGE_CONFIG', 'BATON_OI_DIR', 'CODEWHALE_HOME', 'CODEWHALE_MCP_CONFIG', 'DEEPSEEK_MCP_CONFIG', 'CODEWHALE_AGENT_PROJECT', 'CODEWHALE_AGENT_THREAD_ID', 'CODEWHALE_AGENT_POSTURE', 'CODEWHALE_AGENT_TURN_ID', 'CODEWHALE_AGENT_TOOL_CALL_ID', 'FREEHAND_HOME', 'FREEHAND_SESSION', 'OPENHANDS_CONVERSATIONS_DIR', 'OPENHANDS_PERSISTENCE_DIR', 'OH_CONVERSATIONS_PATH', 'OH_CANVAS_SAFE_STATE_DIR', 'VIBE_HOME', 'FREEBUFF_CONFIG_DIR', 'NEXT_PUBLIC_CB_ENVIRONMENT', 'MIMOCODE_HOME', 'MIMOCODE_DB', 'MIMOCODE', 'PI_CONFIG_DIR', 'PI_CODING_AGENT_DIR', 'OMP_PROFILE', 'PI_PROFILE', 'PI_CODING_AGENT', 'PI_CODING_AGENT_SESSION_DIR', 'JCODE_HOME', 'JCODE_SESSION_ID']) delete env[name];

let hub;
async function cleanup() {
  if (hub && hub.exitCode === null) {
    hub.kill('SIGINT');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        hub.kill('SIGKILL');
        resolve();
      }, 5000);
      hub.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  if (!keep) await rm(sandbox, { recursive: true, force: true });
}
process.on('SIGINT', () => void cleanup().then(() => process.exit(130)));

function run(file, args, cwd) {
  return new Promise((resolve) => {
    execFile(file, args, { cwd, env, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
    });
  });
}

async function git(cwd, ...args) {
  const r = await run('git', args, cwd);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

const indent = (text) => text.trimEnd().split('\n').map((l) => `    ${l}`).join('\n');

/** Run `baton <args>` in `cwd`, print it the way a terminal would, and fail unless `expect` matches. */
async function baton(step, args, cwd, expect, { headOnly = 0, then = 'the same brief as in step 2', stdoutOnly = false } = {}) {
  console.log(`\n${step}\n  $ baton ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
  const r = await run(process.execPath, [cli, ...args], cwd);
  const out = stdoutOnly && r.code === 0 ? r.stdout : [r.stderr, r.stdout].filter((s) => s.trim()).join('\n');
  const shown = headOnly ? out.split('\n').slice(0, headOnly).join('\n') + `\n(then ${then})` : out;
  console.log(indent(shown));
  if (r.code !== 0 || !expect.test(r.stdout)) throw new Error(`\`baton ${args.join(' ')}\` did not do what it should (exit ${r.code}).${r.code !== 0 ? ` ${r.stderr.trim().split('\n').slice(0, 4).join(' | ')}` : ''}`);
  return r.stdout;
}

let ok = false;
try {
  console.log(`Sandbox: ${sandbox}${keep ? ' (kept)' : ' (removed at the end)'}`);

  // A project Claude Code has been working in: pushed once, then edited and not committed.
  const origin = path.join(sandbox, 'origin.git');
  const project = path.join(sandbox, 'greeter');
  await git(sandbox, 'init', '--quiet', '--bare', '-b', 'main', origin);
  await git(sandbox, 'clone', '--quiet', origin, project);
  await writeFile(path.join(project, 'greet.js'), "export const greeting = () => 'hello';\n");
  await writeFile(path.join(project, 'test.js'), "import { greeting } from './greet.js';\nif (greeting() !== 'hello') process.exit(1);\n");
  await git(project, 'add', '-A');
  await git(project, 'commit', '--quiet', '-m', 'greeter');
  await git(project, 'push', '--quiet', 'origin', 'HEAD:main');
  await writeFile(path.join(project, 'greet.js'), "export const greeting = () => process.env.GREETING ?? 'hello';\n");
  await writeFile(path.join(project, 'NOTES.md'), 'GREETING overrides the default greeting.\n');
  await writeClaudeSession(env.CLAUDE_CONFIG_DIR, project);
  console.log(`\nA project Claude Code worked in, with uncommitted edits: ${path.basename(project)}/ (greet.js changed, NOTES.md new), and its session transcript.`);
  console.log('No hub, no daemon: on one machine the handoff stays in the project, in .git/baton/ (never committed).');

  const handed = await baton(
    '1. Claude Code stops (out of quota, or you want a second opinion). In its folder:',
    ['handoff', '--from-session', '--yes', '-m', 'GREETING should override the default greeting; test.js is still red.'],
    project,
    /Handed off, in this repository \(no hub\): handoff\/main v1 .* by \S+\/claude-code@\S+ .*\| to: codex/,
  );
  const name = /: (handoff\/\S+) v1/.exec(handed)[1];
  await baton('2. Codex, in the same folder:', ['resume'], project, /in place.*\n.*byte for byte[\s\S]*Pickup recorded as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Claude Code session/);
  const worktree = path.join(sandbox, 'greeter-codex');
  await git(project, 'worktree', 'add', '--quiet', '--detach', worktree, 'HEAD');
  console.log(`\n   (A worktree of the project finds it too, with no hub: ${path.basename(worktree)}/ gets the code rebuilt on a branch.)`);
  await baton('3. In that worktree:', ['resume', name], worktree, /matches the sender's byte for byte/, { headOnly: 4 });

  // And back: Codex works on in the first folder, then hands its session to Claude Code.
  await writeFile(path.join(project, 'test.js'), "import { greeting } from './greet.js';\nif (greeting() !== (process.env.GREETING ?? 'hello')) process.exit(1);\n");
  await writeCodexRollout(env.CODEX_HOME, project);
  console.log(`\n   (Codex works on in ${path.basename(project)}/: it fixes test.js and leaves its own session record.)`);
  await baton('4. Codex stops. In the same folder, the newest session is now Codex\'s:', ['handoff', '--from-session', '--yes', '-m', 'Back to Claude Code: decide the empty GREETING case.'], project, /handoff\/main v2 .* by \S+\/codex@\S+ .*\| to: claude-code/);
  await baton('5. Claude Code, in the same folder:', ['resume'], project, /in place[\s\S]*as \S+\/claude-code@[\s\S]*# CLAUDE\.md: handoff from a Codex session[\s\S]*TodoWrite[\s\S]*\[ \] Decide what an empty GREETING means \(in progress\)[\s\S]*`test\.js` \(edited\)[\s\S]*`GREETING= node test\.js` \(exit 1\)[\s\S]*Should an empty GREETING fall back to hello\?/);
  await baton('   Both handoffs, as the project keeps them:', ['resume', '--list'], project, /handoff\/main v2 .*picked up by \S+\/claude-code@[\s\S]*handoff\/main v1 .*picked up by \S+\/codex@/);

  // Cursor too: its agent works on in the same folder, and its chat goes to Codex.
  await writeFile(path.join(project, 'README.md'), '# greeter\n\nSet GREETING to change the greeting.\n');
  await writeCursorSession(env.BATON_CURSOR_DIR, project);
  console.log(`\n   (Cursor's agent works on in ${path.basename(project)}/: it documents GREETING in README.md and runs the test; its chat transcript holds the commands, not their results.)`);
  await baton(
    '6. Cursor stops. `--from-session cursor` names the source (plain --from-session takes the newest of Claude Code, Codex and Cursor):',
    ['handoff', '--from-session', 'cursor', '--yes', '-m', 'Over to Codex: does test.js pass, and what should an empty GREETING do?'],
    project,
    /handoff\/main v3 .* by \S+\/cursor@\S+ .*\| to: codex/,
  );
  await baton(
    '7. Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Cursor session[\s\S]*1\. \[completed\] Mention GREETING in README\.md\n2\. \[in_progress\] Decide what an empty GREETING means[\s\S]*`README\.md` \(edited\)[\s\S]*- `node test\.js` \(outcome not recorded by Cursor\)\n- `GREETING= node test\.js` \(outcome not recorded by Cursor\)[\s\S]*Should an empty GREETING fall back to hello\?/,
  );
  await baton('8. And to Cursor: hand the Codex session over by name, to Cursor:', ['handoff', '--from-session', 'codex', '--to', 'cursor', '--yes', '-m', 'Over to Cursor.'], project, /handoff\/main v4 .* by \S+\/codex@\S+ .*\| to: cursor/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton('   Cursor, in the same folder (or `baton resume --agent cursor`): the brief goes where Cursor reads project rules', ['resume'], project, /as \S+\/cursor@[\s\S]*Brief written to \.cursor\/rules\/baton-handoff\.mdc for Cursor[\s\S]*alwaysApply: true/, { headOnly: 6, then: 'the rule itself, as written to the file' });
  const rule = await readFile(path.join(project, '.cursor', 'rules', 'baton-handoff.mdc'), 'utf8');
  if (!/^---\ndescription: [^\n]+\nalwaysApply: true\n---\n/.test(rule) || (await git(project, 'status', '--porcelain')).includes('.cursor')) {
    throw new Error('The Cursor rule is not where Cursor reads it, or git sees it.');
  }

  // Gemini CLI: first a session as releases before 2026 kept it (one JSON object, in a folder named by the path's hash).
  await writeFile(path.join(project, 'NOTES.md'), 'GREETING overrides the default greeting; an empty one prints nothing.\n');
  await writeGeminiSession(env.GEMINI_CLI_HOME, project, 'json');
  console.log(`\n   (Gemini CLI works on in ${path.basename(project)}/: it notes the empty GREETING case in NOTES.md and runs the test; an older release, so its session is one .json file.)`);
  await baton(
    '9. Gemini CLI stops. `--from-session gemini` names it; Gemini CLI kept each command\'s output, so the exit codes are known:',
    ['handoff', '--from-session', 'gemini', '--to', 'claude-code', '--yes', '-m', 'Over to Claude Code: decide the empty GREETING case.'],
    project,
    /handoff\/main v5 .* by \S+\/gemini@\S+ .*\| to: claude-code/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '10. Claude Code, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/claude-code@[\s\S]*# CLAUDE\.md: handoff from a Gemini CLI session[\s\S]*\[x\] Note the empty GREETING case in NOTES\.md\n- \[ \] Make an empty GREETING fall back to hello \(in progress\)[\s\S]*`NOTES\.md` \(edited\)[\s\S]*- `GREETING= node test\.js` \(exit 1\)[\s\S]*Should it fall back to hello, or print an empty line\?/,
  );
  await baton('11. And to Gemini CLI: hand the Codex session over by name, to Gemini CLI:', ['handoff', '--from-session', 'codex', '--to', 'gemini', '--yes', '-m', 'Over to Gemini CLI.'], project, /handoff\/main v6 .* by \S+\/codex@\S+ .*\| to: gemini/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton('    Gemini CLI, in the same folder (or `baton resume --agent gemini`): the brief goes where Gemini CLI reads project context', ['resume'], project, /as \S+\/gemini@[\s\S]*Brief written to GEMINI\.md for Gemini CLI[\s\S]*# GEMINI\.md: handoff from a Codex session/, { headOnly: 6, then: 'the brief itself, as written to GEMINI.md' });
  const geminiMd = await readFile(path.join(project, 'GEMINI.md'), 'utf8');
  if (!geminiMd.startsWith('<!-- baton-handoff:') || (await git(project, 'status', '--porcelain')).includes('GEMINI.md')) {
    throw new Error('GEMINI.md is not where Gemini CLI reads it, or git sees it.');
  }
  // Then a current release's session: a JSONL log, in a folder named in ~/.gemini/projects.json.
  await writeFile(path.join(project, 'greet.js'), "export const greeting = () => process.env.GREETING || 'hello';\n");
  await writeGeminiSession(env.GEMINI_CLI_HOME, project, 'jsonl');
  console.log(`\n   (Gemini CLI, a current release, works on with that brief: greet.js falls back to hello; its session is a JSONL log now.)`);
  await baton('12. Gemini CLI stops; the newest session is its own, so plain --from-session takes it (to Codex by default):', ['handoff', '--from-session', '--yes', '-m', 'Over to Codex: test.js still expects the empty string.'], project, /handoff\/main v7 .* by \S+\/gemini@\S+ .*\| to: codex/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Gemini CLI session[\s\S]*1\. \[in_progress\] Make an empty GREETING fall back to hello[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING= node test\.js` \(exit 1\)[\s\S]*- `npm run e2e` \(outcome not recorded by Gemini CLI\)[\s\S]*Should test\.js change too\?/,
  );

  // OpenCode: a session as OpenCode 2.x keeps it, in opencode.db (read with node:sqlite or the sqlite3 command).
  await writeFile(path.join(project, 'test.js'), "import { greeting } from './greet.js';\nif (greeting() !== (process.env.GREETING || 'hello')) process.exit(1);\n");
  const opencode = await writeOpenCodeSession(path.join(env.XDG_DATA_HOME, 'opencode'), project);
  console.log(
    `\n   (OpenCode works on in ${path.basename(project)}/: it makes test.js expect hello for an empty GREETING and runs it both ways; its session is in ${opencode.layout === 'opencode.db' ? 'opencode.db, as OpenCode 1.2 and later keep it' : 'storage/ JSON files, as OpenCode 1.0-1.1 kept it (no SQLite writer here for an opencode.db)'}.)`,
  );
  await baton(
    '13. OpenCode stops. `--from-session opencode` names it; OpenCode keeps each command\'s exit code:',
    ['handoff', '--from-session', 'opencode', '--to', 'claude-code', '--yes', '-m', 'Over to Claude Code: GREETING=hi still fails.'],
    project,
    /handoff\/main v8 .* by \S+\/opencode@\S+ .*\| to: claude-code/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Claude Code, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/claude-code@[\s\S]*# CLAUDE\.md: handoff from an OpenCode session[\s\S]*\[x\] Make test\.js expect hello for an empty GREETING\n- \[ \] Cover GREETING=hi in test\.js \(in progress\)[\s\S]*`test\.js` \(edited\)[\s\S]*- `GREETING=hi node test\.js` \(exit 1\)[\s\S]*Should the test set GREETING itself\?/,
  );
  await baton('14. And to OpenCode: hand the Codex session over by name, to OpenCode:', ['handoff', '--from-session', 'codex', '--to', 'opencode', '--yes', '-m', 'Over to OpenCode.'], project, /handoff\/main v9 .* by \S+\/codex@\S+ .*\| to: opencode/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton('    OpenCode, in the same folder (or `baton resume --agent opencode`): the brief goes where OpenCode reads instructions', ['resume'], project, /as \S+\/opencode@[\s\S]*Brief written to AGENTS\.md for OpenCode[\s\S]*# Handoff from a Codex session, for OpenCode/, { headOnly: 6, then: 'the brief itself, as written to AGENTS.md' });
  const agentsMd = await readFile(path.join(project, 'AGENTS.md'), 'utf8');
  if (!agentsMd.startsWith('<!-- baton-handoff:') || (await git(project, 'status', '--porcelain')).includes('AGENTS.md')) {
    throw new Error('AGENTS.md is not where OpenCode reads it, or git sees it.');
  }

  // GitHub Copilot CLI: its event log under the sandbox's COPILOT_HOME, as Copilot CLI 1.0 keeps it.
  await writeFile(path.join(project, 'greet.js'), "export const greeting = () => process.env.GREETING?.trim() || 'hello';\n");
  await writeCopilotSession(env.COPILOT_HOME, project);
  console.log(`\n   (Copilot CLI works on in ${path.basename(project)}/: greet.js trims GREETING; its session is session-state/<id>/events.jsonl under COPILOT_HOME.)`);
  await baton(
    '15. Copilot CLI stops. `--from-session copilot` names it (to Codex by default); Copilot CLI records each exit code:',
    ['handoff', '--from-session', 'copilot', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v10 .* by \S+\/copilot@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Copilot CLI session[\s\S]*1\. \[completed\] Trim GREETING in greet\.js\n2\. \[in_progress\] Cover GREETING=" hi " in test\.js[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*- `npm run e2e` \(outcome not recorded by Copilot CLI\)[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('16. And to Copilot CLI: hand the Claude Code session over by name, to Copilot CLI:', ['handoff', '--from-session', 'claude-code', '--to', 'copilot', '--yes', '-m', 'Over to Copilot CLI.'], project, /handoff\/main v11 .* by \S+\/claude-code@\S+ .*\| to: copilot/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await writeFile(path.join(project, 'AGENTS.md'), '# How we work here\n\nRun node test.js before you push.\n');
  console.log('\n   (The project now has an AGENTS.md of its own, as many do.)');
  await baton(
    '    Copilot CLI, in the same folder (or `baton resume --agent copilot`): the brief goes where Copilot CLI reads custom instructions, beside AGENTS.md',
    ['resume'],
    project,
    /as \S+\/copilot@[\s\S]*Brief written to \.github\/instructions\/baton-handoff\.instructions\.md for Copilot CLI[\s\S]*own AGENTS\.md is left as it is[\s\S]*applyTo: "\*\*"[\s\S]*# Handoff from a Claude Code session, for Copilot CLI/,
    { headOnly: 14, then: 'the brief itself, as written to .github/instructions/baton-handoff.instructions.md' },
  );
  const copilotMd = await readFile(path.join(project, '.github', 'instructions', 'baton-handoff.instructions.md'), 'utf8');
  const seen = await git(project, 'status', '--porcelain');
  if (!copilotMd.startsWith('---\napplyTo: "**"\n---') || seen.includes('baton-handoff') || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Copilot CLI brief is not where Copilot CLI reads it, git sees it, or AGENTS.md changed.');
  }

  // Cline: its task folder under the sandbox's BATON_CLINE_DIR, as Cline 3.x keeps it.
  await writeClineTask(env.BATON_CLINE_DIR, project);
  console.log(`\n   (Cline works on in ${path.basename(project)}/: its task is tasks/<id>/api_conversation_history.json and ui_messages.json under BATON_CLINE_DIR.)`);
  await baton(
    '17. Cline stops. `--from-session cline` names it (to Codex by default); Cline writes each exit code at the head of a result:',
    ['handoff', '--from-session', 'cline', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v12 .* by \S+\/cline@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Cline session[\s\S]*1\. \[completed\] Trim GREETING in greet\.js\n2\. \[pending\] Cover GREETING=" hi " in test\.js[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*- `npm run e2e` \(outcome not recorded by Cline\)[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('18. And to Cline: hand the Claude Code session over by name, to Cline:', ['handoff', '--from-session', 'claude-code', '--to', 'cline', '--yes', '-m', 'Over to Cline.'], project, /handoff\/main v13 .* by \S+\/claude-code@\S+ .*\| to: cline/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Cline, in the same folder (or `baton resume --agent cline`): the brief goes where Cline reads its rules, beside AGENTS.md',
    ['resume'],
    project,
    /as \S+\/cline@[\s\S]*Brief written to \.clinerules\/baton-handoff\.md for Cline[\s\S]*own AGENTS\.md is left as it is[\s\S]*# Handoff from a Claude Code session, for Cline/,
    { headOnly: 14, then: 'the brief itself, as written to .clinerules/baton-handoff.md' },
  );
  const clineMd = await readFile(path.join(project, '.clinerules', 'baton-handoff.md'), 'utf8');
  const seenByGit = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!clineMd.startsWith('<!-- baton-handoff:') || seenByGit.includes('baton-handoff') || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Cline brief is not where Cline reads it, git sees it, or AGENTS.md changed.');
  }

  // Aider: its chat history at the top of the project.
  await writeAiderHistory(project);
  console.log(`\n   (Aider works on in ${path.basename(project)}/: its history is ${path.basename(project)}/.aider.chat.history.md, which Aider writes in the repository; it is never handed on as code: its name is on Baton's list of files that may hold secrets.)`);
  await baton(
    '19. Aider stops. `--from-session aider` names it (to Codex by default); Aider records no exit code, so only a failed /test shows, and the rest is "not recorded":',
    ['handoff', '--from-session', 'aider', '--yes', '-m', 'Over to Codex: the GREETING=" hi " case still fails.'],
    project,
    /handoff\/main v14 .* by \S+\/aider@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from an Aider session[\s\S]*`greet\.js` \(edited\)[\s\S]*Commits the session made[^\n]*`1a2b3c4 fix: trim GREETING in greet\(\)`[\s\S]*- `GREETING=" hi " node test\.js`\n[\s\S]*- `npm run e2e` \(outcome not recorded by Aider\)[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('20. And to Aider: hand the Claude Code session over by name, to Aider:', ['handoff', '--from-session', 'claude-code', '--to', 'aider', '--yes', '-m', 'Over to Aider.'], project, /handoff\/main v15 .* by \S+\/claude-code@\S+ .*\| to: aider/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Aider, in the same folder (or `baton resume --agent aider`): Aider reads no file by itself, so the brief is a file it is told to read: .baton/handoff.md, with a .aider.conf.yml (made only because the project has none) that names it',
    ['resume'],
    project,
    /as \S+\/aider@[\s\S]*Brief written to \.baton\/handoff\.md for Aider[\s\S]*Baton made \.aider\.conf\.yml here with "read:" naming it[\s\S]*type:  \/read \.baton\/handoff\.md[\s\S]*# Handoff from a Claude Code session, for Aider/,
    { headOnly: 14, then: 'the brief itself, as written to .baton/handoff.md' },
  );
  const aiderMd = await readFile(path.join(project, '.baton', 'handoff.md'), 'utf8');
  const aiderConf = await readFile(path.join(project, '.aider.conf.yml'), 'utf8');
  const aiderSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!aiderMd.startsWith('<!-- baton-handoff:') || !aiderConf.startsWith('# baton-handoff:') || !/^read: \['.*handoff\.md'\]$/m.test(aiderConf) || /\.baton|\.aider\.conf/.test(aiderSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Aider brief is not where Aider is told to read it, git sees it, or AGENTS.md changed.');
  }

  // Roo Code: a task folder under BATON_ROO_DIR.
  await writeRooTask(path.join(sandbox, 'roo'), project);
  console.log(`\n   (Roo Code works on in ${path.basename(project)}/: its task is tasks/<id>/api_conversation_history.json and ui_messages.json under BATON_ROO_DIR.)`);
  await baton(
    '21. Roo Code stops. `--from-session roo` names it (to Codex by default); Roo Code writes each exit code in a result, and its to-do list is the plan:',
    ['handoff', '--from-session', 'roo', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v16 .* by \S+\/roo@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Roo Code session[\s\S]*1\. \[completed\] Trim GREETING in greet\.js\n2\. \[in_progress\] Cover GREETING=" hi " in test\.js[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*- `npm run e2e` \(outcome not recorded by Roo Code\)[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('22. And to Roo Code: hand the Claude Code session over by name, to Roo Code:', ['handoff', '--from-session', 'claude-code', '--to', 'roo', '--yes', '-m', 'Over to Roo Code.'], project, /handoff\/main v17 .* by \S+\/claude-code@\S+ .*\| to: roo/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Roo Code, in the same folder (or `baton resume --agent roo`): the brief goes where Roo Code reads its rules, beside AGENTS.md',
    ['resume'],
    project,
    /as \S+\/roo@[\s\S]*Brief written to \.roo\/rules\/baton-handoff\.md for Roo Code[\s\S]*own AGENTS\.md is left as it is[\s\S]*# Handoff from a Claude Code session, for Roo Code/,
    { headOnly: 14, then: 'the brief itself, as written to .roo/rules/baton-handoff.md' },
  );
  const rooMd = await readFile(path.join(project, '.roo', 'rules', 'baton-handoff.md'), 'utf8');
  const rooSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!rooMd.startsWith('<!-- baton-handoff:') || rooSeen.includes('.roo') || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Roo Code brief is not where Roo Code reads it, git sees it, or AGENTS.md changed.');
  }

  // Kilo Code 7: kilo.db under BATON_KILO_DIR (OpenCode 1.x shapes).
  const kilo = await writeKiloSession(path.join(sandbox, 'kilo'), project);
  console.log(`\n   (Kilo Code works on in ${path.basename(project)}/: its session is in ${path.basename(kilo.file)} under BATON_KILO_DIR${kilo.layout === 'kilo.db' ? '' : ' (JSON files: no SQLite writer here)'}.)`);
  await baton(
    '23. Kilo Code stops. `--from-session kilo` names it (to Codex by default); Kilo Code keeps each exit code, as OpenCode does:',
    ['handoff', '--from-session', 'kilo', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v18 .* by \S+\/kilo@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Kilo Code session[\s\S]*1\. \[completed\] Trim GREETING in greet\.js\n2\. \[in_progress\] Cover GREETING=" hi " in test\.js[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('24. And to Kilo Code: hand the Claude Code session over by name, to Kilo Code:', ['handoff', '--from-session', 'claude-code', '--to', 'kilo', '--yes', '-m', 'Over to Kilo Code.'], project, /handoff\/main v19 .* by \S+\/claude-code@\S+ .*\| to: kilo/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Kilo Code, in the same folder (or `baton resume --agent kilo`): beside the project\'s own AGENTS.md the brief is BATON-HANDOFF.md, named in kilo.json "instructions"',
    ['resume'],
    project,
    /as \S+\/kilo@[\s\S]*Brief written to BATON-HANDOFF\.md for Kilo Code[\s\S]*own AGENTS\.md is left as it is[\s\S]*kilo\.json[\s\S]*# Handoff from a Claude Code session, for Kilo Code/,
    { headOnly: 14, then: 'the brief itself, as written to BATON-HANDOFF.md' },
  );
  const kiloMd = await readFile(path.join(project, 'BATON-HANDOFF.md'), 'utf8');
  const kiloConf = JSON.parse(await readFile(path.join(project, 'kilo.json'), 'utf8'));
  const kiloSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!kiloMd.startsWith('<!-- baton-handoff:') || !kiloConf.instructions?.includes('BATON-HANDOFF.md') || /BATON-HANDOFF|kilo\.json/.test(kiloSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Kilo Code brief is not where Kilo Code reads it, git sees it, or AGENTS.md changed.');
  }

  // Zed: threads/threads.db under BATON_ZED_DIR; its threads are zstd-compressed, which Node reads from 22.15.
  const zed = await writeZedThread(path.join(sandbox, 'zed'), project);
  if (!zed) {
    console.log(`\n25. and 26. Zed: skipped. Zed keeps its agent threads zstd-compressed, which Node ${process.versions.node} cannot ${canZstd ? 'write here (no SQLite writer)' : 'read'}: reading them needs Node 22.15 or later (run \`npm run try\` with one to see Zed).`);
  } else {
    console.log(`\n   (Zed works on in ${path.basename(project)}/: its thread is a zstd-compressed row of threads/threads.db under BATON_ZED_DIR.)`);
    await baton(
      '25. Zed stops. `--from-session zed` names it (to Codex by default); Zed writes each exit code in a command\'s result, and has no plan to carry:',
      ['handoff', '--from-session', 'zed', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
      project,
      /handoff\/main v20 .* by \S+\/zed@\S+ .*\| to: codex/,
      { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
    );
    await baton(
      '    Codex, in the same folder:',
      ['resume'],
      project,
      /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Zed session[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by Zed[\s\S]*`npm run e2e`[\s\S]*Should test\.js trim GREETING too\?/,
    );
    await baton('26. And to Zed: hand the Claude Code session over by name, to Zed:', ['handoff', '--from-session', 'claude-code', '--to', 'zed', '--yes', '-m', 'Over to Zed.'], project, /handoff\/main v21 .* by \S+\/claude-code@\S+ .*\| to: zed/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
    await baton(
      '    Zed, in the same folder (or `baton resume --agent zed`): Zed reads only the first instructions file it finds and here that is the project\'s own AGENTS.md, so the brief is .baton/handoff.md and the line says how to give it to Zed',
      ['resume'],
      project,
      /as \S+\/zed@[\s\S]*Brief written to \.baton\/handoff\.md for Zed[\s\S]*here AGENTS\.md, so a \.rules file would have hidden it[\s\S]*agent: add selection to thread[\s\S]*# Handoff from a Claude Code session, for Zed/,
      { headOnly: 14, then: 'the brief itself, as written to .baton/handoff.md' },
    );
    const zedMd = await readFile(path.join(project, '.baton', 'handoff.md'), 'utf8');
    const zedSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
    let rules = true;
    try {
      await readFile(path.join(project, '.rules'), 'utf8');
    } catch {
      rules = false;
    }
    if (!zedMd.includes('# Handoff from a Claude Code session, for Zed') || rules || /\.baton|\.rules/.test(zedSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
      throw new Error('The Zed brief is not in .baton/handoff.md, a .rules file hides AGENTS.md, git sees the brief, or AGENTS.md changed.');
    }
  }

  // Copilot Chat in VS Code: the chat log under workspaceStorage in BATON_VSCODE_DIR (plain JSON lines: any Node reads it).
  await writeVscodeChat(path.join(sandbox, 'vscode'), project);
  console.log(`\n   (VS Code's Copilot Chat works on in ${path.basename(project)}/: its chat is a .jsonl log under User/workspaceStorage/<hash>/chatSessions/ in BATON_VSCODE_DIR.)`);
  await baton(
    'VS Code (a). VS Code stops. `--from-session vscode` names it (to Codex by default); the log has the to-do list and each exit code the terminal tool recorded:',
    ['handoff', '--from-session', 'vscode', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/vscode@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Copilot Chat in VS Code session[\s\S]*\[in_progress\] Run test\.js[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by Copilot Chat in VS Code[\s\S]*`npm run e2e`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('VS Code (b). And to VS Code: hand the Claude Code session over by name, to VS Code:', ['handoff', '--from-session', 'claude-code', '--to', 'vscode', '--yes', '-m', 'Over to VS Code.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: vscode/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    VS Code, in the same folder (or `baton resume --agent vscode`): Copilot Chat reads .github/instructions/*.instructions.md beside the project\'s own AGENTS.md; applyTo "**" puts the brief in every request',
    ['resume'],
    project,
    /as \S+\/vscode@[\s\S]*Brief written to \.github\/instructions\/baton-handoff\.instructions\.md for Copilot Chat in VS Code[\s\S]*AGENTS\.md[\s\S]*Next: open this folder in VS Code[\s\S]*# Handoff from a Claude Code session, for Copilot Chat in VS Code/,
    { headOnly: 14, then: 'the brief itself, as written to the instructions file' },
  );
  const vscodeMd = await readFile(path.join(project, '.github', 'instructions', 'baton-handoff.instructions.md'), 'utf8');
  const vscodeSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!vscodeMd.startsWith('---\napplyTo: "**"\n---\n') || !vscodeMd.includes('for Copilot Chat in VS Code') || /baton-handoff/.test(vscodeSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The VS Code brief is not in .github/instructions/baton-handoff.instructions.md with applyTo "**", git sees it, or AGENTS.md changed.');
  }

  // Goose: sessions/sessions.db under BATON_GOOSE_DIR.
  const goose = await writeGooseSession(path.join(sandbox, 'goose'), project);
  if (!goose) {
    console.log('\nGoose (a) and (b): skipped. Goose keeps its sessions in SQLite, and neither Node\'s sqlite (22.13 or later) nor the sqlite3 command is here to write or read one.');
  } else {
    console.log(`\n   (Goose works on in ${path.basename(project)}/: its session is a row of sessions/sessions.db under BATON_GOOSE_DIR.)`);
    await baton(
      'Goose (a). Goose stops. `--from-session goose` names it (to Codex by default); Goose writes each exit code in a command\'s result, and its todo note is the plan:',
      ['handoff', '--from-session', 'goose', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
      project,
      /handoff\/main v\d+ .* by \S+\/goose@\S+ .*\| to: codex/,
      { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
    );
    await baton(
      '    Codex, in the same folder:',
      ['resume'],
      project,
      /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Goose session[\s\S]*1\. \[completed\] Trim GREETING in greet\.js\n2\. \[in_progress\] Cover GREETING=" hi " in test\.js[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by Goose[\s\S]*`npm run e2e`[\s\S]*Should test\.js trim GREETING too\?/,
    );
    await baton('Goose (b). And to Goose: hand the Claude Code session over by name, to Goose:', ['handoff', '--from-session', 'claude-code', '--to', 'goose', '--yes', '-m', 'Over to Goose.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: goose/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
    await baton(
      '    Goose, in the same folder (or `baton resume --agent goose`): Goose reads .goosehints and AGENTS.md both, so the brief is .goosehints beside the project\'s own AGENTS.md',
      ['resume'],
      project,
      /as \S+\/goose@[\s\S]*Brief written to \.goosehints for Goose[\s\S]*never committed[\s\S]*# Handoff from a Claude Code session, for Goose/,
      { headOnly: 14, then: 'the brief itself, as written to .goosehints' },
    );
    const gooseMd = await readFile(path.join(project, '.goosehints'), 'utf8');
    const gooseSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
    if (!gooseMd.includes('# Handoff from a Claude Code session, for Goose') || /goosehints/.test(gooseSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
      throw new Error('The Goose brief is not in .goosehints, git sees it, or AGENTS.md changed.');
    }
  }

  // Continue: sessions/<id>.json under CONTINUE_GLOBAL_DIR (plain JSON: any Node reads it).
  await writeContinueSession(path.join(sandbox, 'continue'), project);
  console.log(`\n   (Continue works on in ${path.basename(project)}/: its session is sessions/<id>.json, listed in sessions.json, under CONTINUE_GLOBAL_DIR.)`);
  await baton(
    'Continue (a). Continue stops. `--from-session continue` names it (to Codex by default); the extension writes each exit code in the terminal tool\'s status, and has no plan to carry:',
    ['handoff', '--from-session', 'continue', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/continue@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Continue session[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by Continue[\s\S]*`npm run e2e`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('Continue (b). And to Continue: hand the Claude Code session over by name, to Continue:', ['handoff', '--from-session', 'claude-code', '--to', 'continue', '--yes', '-m', 'Over to Continue.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: continue/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Continue, in the same folder (or `baton resume --agent continue`): the brief is a rule of its own in .continue/rules/, read beside the project\'s AGENTS.md, which stays as it is',
    ['resume'],
    project,
    /as \S+\/continue@[\s\S]*Brief written to \.continue\/rules\/baton-handoff\.md for Continue[\s\S]*own AGENTS\.md is left as it is[\s\S]*alwaysApply: true[\s\S]*# Handoff from a Claude Code session, for Continue/,
    { headOnly: 16, then: 'the rule itself, as written to .continue/rules/baton-handoff.md' },
  );
  const continueMd = await readFile(path.join(project, '.continue', 'rules', 'baton-handoff.md'), 'utf8');
  const continueSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!continueMd.startsWith('---\nname: Baton handoff\n') || !continueMd.includes('alwaysApply: true') || !continueMd.includes('# Handoff from a Claude Code session, for Continue') || /\.continue/.test(continueSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Continue brief is not in .continue/rules/baton-handoff.md with alwaysApply, git sees it, or AGENTS.md changed.');
  }

  // Qwen Code: projects/<folder>/chats/<id>.jsonl under BATON_QWEN_DIR (plain JSONL: any Node reads it).
  await writeQwenSession(path.join(sandbox, 'qwen'), project);
  console.log(`\n   (Qwen Code works on in ${path.basename(project)}/: its session is projects/<folder>/chats/<id>.jsonl in ~/.qwen, here under BATON_QWEN_DIR.)`);
  await baton(
    'Qwen Code (a). Qwen Code stops. `--from-session qwen` names it (to Codex by default); its to-do list and each command\'s exit code travel:',
    ['handoff', '--from-session', 'qwen', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/qwen@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Qwen Code session[\s\S]*\[in_progress\] make test\.js pass with spaces[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by Qwen Code[\s\S]*`npm run e2e`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('Qwen Code (b). And to Qwen Code: hand the Claude Code session over by name, to Qwen Code:', ['handoff', '--from-session', 'claude-code', '--to', 'qwen', '--yes', '-m', 'Over to Qwen Code.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: qwen/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Qwen Code, in the same folder (or `baton resume --agent qwen`): the brief is its personal context file .qwen/QWEN.local.md, read beside the project\'s AGENTS.md, which stays as it is',
    ['resume'],
    project,
    /as \S+\/qwen@[\s\S]*Brief written to \.qwen\/QWEN\.local\.md for Qwen Code[\s\S]*own AGENTS\.md is left as it is[\s\S]*# Handoff from a Claude Code session, for Qwen Code/,
    { headOnly: 12, then: 'the brief itself, as written to .qwen/QWEN.local.md' },
  );
  const qwenMd = await readFile(path.join(project, '.qwen', 'QWEN.local.md'), 'utf8');
  const qwenSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!qwenMd.startsWith('<!-- baton-handoff:') || !qwenMd.includes('# Handoff from a Claude Code session, for Qwen Code') || /\.qwen/.test(qwenSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Qwen Code brief is not in .qwen/QWEN.local.md, git sees it, or AGENTS.md changed.');
  }

  // Crush: crush.db under BATON_CRUSH_DIR.
  const crush = await writeCrushSession(path.join(sandbox, 'crush'), project);
  if (!crush) {
    console.log('\nCrush (a) and (b): skipped. Crush keeps its sessions in SQLite, and neither Node\'s sqlite (22.13 or later) nor the sqlite3 command is here to write or read one.');
  } else {
    console.log(`\n   (Crush works on in ${path.basename(project)}/: its session is rows of .crush/crush.db, here under BATON_CRUSH_DIR.)`);
    await baton(
      'Crush (a). Crush stops. `--from-session crush` names it (to Codex by default); Crush ends each command\'s output with its exit code, and its todos are the plan:',
      ['handoff', '--from-session', 'crush', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
      project,
      /handoff\/main v\d+ .* by \S+\/crush@\S+ .*\| to: codex/,
      { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
    );
    await baton(
      '    Codex, in the same folder:',
      ['resume'],
      project,
      /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Crush session[\s\S]*\[in_progress\] make test\.js pass with spaces[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by Crush[\s\S]*`npm run e2e`[\s\S]*Should test\.js trim GREETING too\?/,
    );
    await baton('Crush (b). And to Crush: hand the Claude Code session over by name, to Crush:', ['handoff', '--from-session', 'claude-code', '--to', 'crush', '--yes', '-m', 'Over to Crush.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: crush/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
    await baton(
      '    Crush, in the same folder (or `baton resume --agent crush`): the brief is CRUSH.local.md, a context file Crush reads when it starts, beside the project\'s AGENTS.md, which stays as it is',
      ['resume'],
      project,
      /as \S+\/crush@[\s\S]*Brief written to CRUSH\.local\.md for Crush[\s\S]*own AGENTS\.md is left as it is[\s\S]*# Handoff from a Claude Code session, for Crush/,
      { headOnly: 12, then: 'the brief itself, as written to CRUSH.local.md' },
    );
    const crushMd = await readFile(path.join(project, 'CRUSH.local.md'), 'utf8');
    const crushSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
    if (!crushMd.startsWith('<!-- baton-handoff:') || !crushMd.includes('# Handoff from a Claude Code session, for Crush') || /CRUSH/.test(crushSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
      throw new Error('The Crush brief is not in CRUSH.local.md, git sees it, or AGENTS.md changed.');
    }
  }

  // Kimi CLI: sessions/<MD5 of the folder>/<id>/wire.jsonl under BATON_KIMI_DIR (plain JSONL: any Node reads it).
  await writeKimiSession(path.join(sandbox, 'kimi'), project);
  console.log(`\n   (Kimi CLI works on in ${path.basename(project)}/: its session is sessions/<MD5 of the folder>/<id>/wire.jsonl in ~/.kimi, here under BATON_KIMI_DIR.)`);
  await baton(
    'Kimi CLI (a). Kimi CLI stops. `--from-session kimi` names it (to Codex by default); its SetTodoList list and each command\'s exit code travel:',
    ['handoff', '--from-session', 'kimi', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/kimi@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Kimi CLI session[\s\S]*\[in_progress\] make test\.js pass with spaces[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by Kimi CLI[\s\S]*`npm run e2e`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('Kimi CLI (b). And to Kimi CLI: hand the Claude Code session over by name, to Kimi CLI:', ['handoff', '--from-session', 'claude-code', '--to', 'kimi', '--yes', '-m', 'Over to Kimi CLI.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: kimi/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Kimi CLI, in the same folder (or `baton resume --agent kimi`): the brief is .kimi/AGENTS.md, read with the AGENTS.md files when a Kimi CLI session starts, beside the project\'s AGENTS.md, which stays as it is',
    ['resume'],
    project,
    /as \S+\/kimi@[\s\S]*Brief written to \.kimi\/AGENTS\.md for Kimi CLI[\s\S]*own AGENTS\.md is left as it is[\s\S]*# Handoff from a Claude Code session, for Kimi CLI/,
    { headOnly: 12, then: 'the brief itself, as written to .kimi/AGENTS.md' },
  );
  const kimiMd = await readFile(path.join(project, '.kimi', 'AGENTS.md'), 'utf8');
  const kimiSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!kimiMd.startsWith('<!-- baton-handoff:') || !kimiMd.includes('# Handoff from a Claude Code session, for Kimi CLI') || /\.kimi/.test(kimiSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Kimi CLI brief is not in .kimi/AGENTS.md, git sees it, or AGENTS.md changed.');
  }

  // Open Interpreter: Codex's rollout format under its own home (INTERPRETER_HOME, standing in for ~/.openinterpreter).
  await writeOpenInterpreterRollout(env.INTERPRETER_HOME, project);
  console.log(`\n   (Open Interpreter works on in ${path.basename(project)}/: a Codex fork, its session is Codex's rollout, sessions/YYYY/MM/DD/rollout-*.jsonl under ~/.openinterpreter, here under INTERPRETER_HOME.)`);
  await baton(
    'Open Interpreter (a). Open Interpreter stops. `--from-session open-interpreter` names it (to Claude Code by default, the other of Claude Code and Codex, as for Codex): its update_plan list and each command\'s exit code travel:',
    ['handoff', '--from-session', 'open-interpreter', '--yes', '-m', 'Over to Claude Code: decide the empty GREETING case.'],
    project,
    /handoff\/main v\d+ .* by \S+\/open-interpreter@\S+ .*\| to: claude-code/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Claude Code, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/claude-code@[\s\S]*# CLAUDE\.md: handoff from an Open Interpreter session[\s\S]*TodoWrite[\s\S]*\[ \] Decide what an empty GREETING means \(in progress\)[\s\S]*`test\.js` \(edited\)[\s\S]*`GREETING= node test\.js` \(exit 1\)/,
    { headOnly: 2, then: 'the brief itself, as written for Claude Code' },
  );
  await baton('Open Interpreter (b). And to Open Interpreter: hand the Claude Code session over by name, to Open Interpreter:', ['handoff', '--from-session', 'claude-code', '--to', 'open-interpreter', '--yes', '-m', 'Over to Open Interpreter.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: open-interpreter/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Open Interpreter, in the same folder (or `baton resume --agent open-interpreter`): the AGENTS.md block is printed (Open Interpreter reads AGENTS.md, and AGENTS.override.md before it, when a session starts; the plan is for update_plan), as for Codex',
    ['resume', '--agent', 'open-interpreter'],
    project,
    /as \S+\/open-interpreter@[\s\S]*# Handoff from a Claude Code session, for Open Interpreter[\s\S]*Load it with `update_plan` \(same statuses\)/,
    { headOnly: 6, then: 'the brief itself, as printed' },
  );

  // Codebuff: projects/<basename of the folder>/chats/<id>/chat-messages.json under BATON_CODEBUFF_DIR (plain JSON).
  await writeCodebuffSession(path.join(sandbox, 'codebuff'), project);
  console.log(`\n   (Codebuff works on in ${path.basename(project)}/: its chat is projects/${path.basename(project)}/chats/<id>/chat-messages.json in ~/.config/manicode, here under BATON_CODEBUFF_DIR.)`);
  await baton(
    'Codebuff (a). Codebuff stops. `--from-session codebuff` names it (to Codex by default); its write_todos list and command outcomes travel:',
    ['handoff', '--from-session', 'codebuff', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/codebuff@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Codebuff session[\s\S]*\[completed\] trim GREETING in greet\.js[\s\S]*\[pending\] make test\.js pass with spaces[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by Codebuff[\s\S]*`npm run e2e`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('Codebuff (b). And to Codebuff: hand the Claude Code session over by name, to Codebuff:', ['handoff', '--from-session', 'claude-code', '--to', 'codebuff', '--yes', '-m', 'Over to Codebuff.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: codebuff/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Codebuff, in the same folder (or `baton resume --agent codebuff`): the brief is .baton/handoff.md (the project has its own AGENTS.md, which Codebuff reads first), kept out of git',
    ['resume'],
    project,
    /as \S+\/codebuff@[\s\S]*Brief written to \.baton\/handoff\.md for Codebuff[\s\S]*own AGENTS\.md(?: and CLAUDE\.md)?, which Baton left as it is[\s\S]*# Handoff from a Claude Code session, for Codebuff/,
    { headOnly: 12, then: 'the brief itself, as written to .baton/handoff.md' },
  );
  const codebuffMd = await readFile(path.join(project, '.baton', 'handoff.md'), 'utf8');
  const codebuffSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!codebuffMd.startsWith('<!-- baton-handoff:') || !codebuffMd.includes('# Handoff from a Claude Code session, for Codebuff') || /\.baton/.test(codebuffSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Codebuff brief is not in .baton/handoff.md, git sees it, or AGENTS.md changed.');
  }

  // Codewhale: sessions/<id>.json under BATON_CODEWHALE_DIR (one JSON document: any Node reads it).
  await writeCodewhaleSession(path.join(sandbox, 'codewhale'), project);
  console.log(`\n   (Codewhale works on in ${path.basename(project)}/: its session is sessions/<id>.json in ~/.codewhale, here under BATON_CODEWHALE_DIR.)`);
  await baton(
    'Codewhale (a). Codewhale stops. `--from-session codewhale` names it (to Codex by default); its todo_write list and each command\'s exit code travel:',
    ['handoff', '--from-session', 'codewhale', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/codewhale@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Codewhale session[\s\S]*\[in_progress\] make test\.js pass with spaces[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by Codewhale[\s\S]*`npm run e2e`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('Codewhale (b). And to Codewhale: hand the Claude Code session over by name, to Codewhale:', ['handoff', '--from-session', 'claude-code', '--to', 'codewhale', '--yes', '-m', 'Over to Codewhale.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: codewhale/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Codewhale, in the same folder (or `baton resume --agent codewhale`): the brief is .codewhale/rules/baton-handoff.md, a project rule read beside the project\'s AGENTS.md when Codewhale starts at the top of the repository',
    ['resume'],
    project,
    /as \S+\/codewhale@[\s\S]*Brief written to \.codewhale\/rules\/baton-handoff\.md for Codewhale[\s\S]*own AGENTS\.md is left as it is[\s\S]*# Handoff from a Claude Code session, for Codewhale/,
    { headOnly: 12, then: 'the brief itself, as written to .codewhale/rules/baton-handoff.md' },
  );
  const cwMd = await readFile(path.join(project, '.codewhale', 'rules', 'baton-handoff.md'), 'utf8');
  const cwSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!cwMd.startsWith('<!-- baton-handoff:') || !cwMd.includes('# Handoff from a Claude Code session, for Codewhale') || /\.codewhale/.test(cwSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Codewhale brief is not in .codewhale/rules/baton-handoff.md, git sees it, or AGENTS.md changed.');
  }
  // Forge: .forge.db under BATON_FORGE_DIR (SQLite: needs a writer to make the session).
  const forge = await writeForgeSession(path.join(sandbox, 'forge'), project, path.dirname(cli));
  if (!forge) {
    console.log('\nForge (a) and (b): skipped. Forge keeps its sessions in SQLite, and neither Node\'s sqlite (22.13 or later) nor the sqlite3 command is here to write or read one.');
  } else {
    console.log(`\n   (Forge works on in ${path.basename(project)}/: its session is a row of .forge.db in ~/.forge, here under BATON_FORGE_DIR.)`);
    await baton(
      'Forge (a). Forge stops. `--from-session forge` names it (to Codex by default); its todo_write list and each command\'s exit code travel:',
      ['handoff', '--from-session', 'forge', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
      project,
      /handoff\/main v\d+ .* by \S+\/forge@\S+ .*\| to: codex/,
      { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
    );
    await baton(
      '    Codex, in the same folder:',
      ['resume'],
      project,
      /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Forge session[\s\S]*\[in_progress\] make test\.js pass with spaces[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*Should test\.js trim GREETING too\?/,
    );
    await baton('Forge (b). And to Forge: hand the Claude Code session over by name, to Forge:', ['handoff', '--from-session', 'claude-code', '--to', 'forge', '--yes', '-m', 'Over to Forge.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: forge/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
    await baton(
      '    Forge, in the same folder (or `baton resume --agent forge`): the project has an AGENTS.md of its own, which Forge reads with the git root\'s, so the brief is .baton/handoff.md',
      ['resume'],
      project,
      /as \S+\/forge@[\s\S]*Brief written to \.baton\/handoff\.md for Forge[\s\S]*has an AGENTS\.md of its own, which Baton left as it is[\s\S]*# Handoff from a Claude Code session, for Forge/,
      { headOnly: 12, then: 'the brief itself, as written to .baton/handoff.md' },
    );
    const forgeMd = await readFile(path.join(project, '.baton', 'handoff.md'), 'utf8');
    const forgeSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
    if (!forgeMd.startsWith('<!-- baton-handoff:') || !forgeMd.includes('# Handoff from a Claude Code session, for Forge') || forgeSeen.includes('AGENTS.md') || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
      throw new Error('The Forge brief is not in .baton/handoff.md, git sees something, or AGENTS.md changed.');
    }
  }

  // Freehand: sessions/<id>/transcript.json under BATON_FREEHAND_DIR (plain JSON: any Node reads it).
  await writeFreehandSession(path.join(sandbox, 'freehand'), project);
  console.log(`\n   (Freehand works on in ${path.basename(project)}/: its session is sessions/<id>/transcript.json in ~/.freehand, here under BATON_FREEHAND_DIR.)`);
  await baton(
    'Freehand (a). Freehand stops. `--from-session freehand` names it (to Codex by default); its bash commands and each exit code travel:',
    ['handoff', '--from-session', 'freehand', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/freehand@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Freehand session[\s\S]*`greet\.js` \(changed by a command\)[\s\S]*`GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*`sleep 999`[\s\S]*outcome not recorded by Freehand[\s\S]*`node slow\.js`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('Freehand (b). And to Freehand: hand the Claude Code session over by name, to Freehand:', ['handoff', '--from-session', 'claude-code', '--to', 'freehand', '--yes', '-m', 'Over to Freehand.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: freehand/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Freehand, in the same folder (or `baton resume --agent freehand`): the repository has its own AGENTS.md, so the brief is .baton/handoff.md, which Freehand is told to read; the project\'s AGENTS.md stays as it is',
    ['resume'],
    project,
    /as \S+\/freehand@[\s\S]*Brief written to \.baton\/handoff\.md for Freehand[\s\S]*To give Freehand the brief, tell it "read \.baton\/handoff\.md"[\s\S]*# Handoff from a Claude Code session, for Freehand/,
    { headOnly: 12, then: 'the brief itself, as written to .baton/handoff.md' },
  );
  const freehandMd = await readFile(path.join(project, '.baton', 'handoff.md'), 'utf8');
  const freehandSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!freehandMd.startsWith('<!-- baton-handoff:') || !freehandMd.includes('# Handoff from a Claude Code session, for Freehand') || /\.baton/.test(freehandSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Freehand brief is not in .baton/handoff.md, git sees it, or AGENTS.md changed.');
  }

  // OpenHands: <conversations>/<id hex>/ with base_state.json and events/event-*.json under BATON_OPENHANDS_DIR.
  await writeOpenHandsSession(path.join(sandbox, 'openhands'), project);
  console.log(`\n   (OpenHands works on in ${path.basename(project)}/: its conversation is <id hex>/events/event-*.json in ~/.openhands/conversations, here under BATON_OPENHANDS_DIR.)`);
  await baton(
    'OpenHands (a). OpenHands stops. `--from-session openhands` names it (to Codex by default); its task_tracker list and each command\'s exit code travel:',
    ['handoff', '--from-session', 'openhands', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/openhands@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from an OpenHands session[\s\S]*\[in_progress\] make test\.js pass with spaces[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by OpenHands[\s\S]*`npm run serve`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('OpenHands (b). And to OpenHands: hand the Claude Code session over by name, to OpenHands:', ['handoff', '--from-session', 'claude-code', '--to', 'openhands', '--yes', '-m', 'Over to OpenHands.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: openhands/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    OpenHands, in the same folder (or `baton resume --agent openhands`): the brief is .openhands/skills/baton-handoff.md, a project skill OpenHands loads with AGENTS.md when a conversation starts, beside the project\'s AGENTS.md, which stays as it is',
    ['resume'],
    project,
    /as \S+\/openhands@[\s\S]*Brief written to \.openhands\/skills\/baton-handoff\.md for OpenHands[\s\S]*own AGENTS\.md is left as it is[\s\S]*# Handoff from a Claude Code session, for OpenHands/,
    { headOnly: 12, then: 'the brief itself, as written to .openhands/skills/baton-handoff.md' },
  );
  const ohMd = await readFile(path.join(project, '.openhands', 'skills', 'baton-handoff.md'), 'utf8');
  const ohSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!ohMd.startsWith('<!-- baton-handoff:') || !ohMd.includes('# Handoff from a Claude Code session, for OpenHands') || /\.openhands/.test(ohSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The OpenHands brief is not in .openhands/skills/baton-handoff.md, git sees it, or AGENTS.md changed.');
  }

  // Mistral Vibe: logs/session/unified/<id>/ under BATON_VIBE_DIR (plain JSON: any Node reads it).
  await writeVibeSession(path.join(sandbox, 'vibe'), project);
  console.log(`\n   (Mistral Vibe works on in ${path.basename(project)}/: its session is logs/session/unified/<id>/ in ~/.vibe, here under BATON_VIBE_DIR.)`);
  await baton(
    'Vibe (a). Mistral Vibe stops. `--from-session vibe` names it (to Codex by default); its todo list and each command\'s exit code travel:',
    ['handoff', '--from-session', 'vibe', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/vibe@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Mistral Vibe session[\s\S]*\[in_progress\] make test\.js pass with spaces[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('Vibe (b). And to Mistral Vibe: hand the Claude Code session over by name, to Mistral Vibe:', ['handoff', '--from-session', 'claude-code', '--to', 'vibe', '--yes', '-m', 'Over to Mistral Vibe.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: vibe/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Mistral Vibe, in the same folder (or `baton resume --agent vibe`): the project has an AGENTS.md of its own, so the brief goes to .baton/handoff.md, which Mistral Vibe is told to read',
    ['resume'],
    project,
    /as \S+\/vibe@[\s\S]*Brief written to \.baton\/handoff\.md for Mistral Vibe[\s\S]*# Handoff from a Claude Code session, for Mistral Vibe/,
    { headOnly: 12, then: 'the brief itself, as written to .baton/handoff.md' },
  );
  const vibeMd = await readFile(path.join(project, '.baton', 'handoff.md'), 'utf8');
  const vibeSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!vibeMd.startsWith('<!-- baton-handoff:') || !vibeMd.includes('# Handoff from a Claude Code session, for Mistral Vibe') || /\.baton/.test(vibeSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Mistral Vibe brief is not in .baton/handoff.md, git sees it, or AGENTS.md changed.');
  }

  // Amazon Q Developer CLI: the conversations table of data.sqlite3 under BATON_AMAZONQ_DIR (SQLite: needs a SQLite writer).
  const amazonq = await writeAmazonQSession(path.join(sandbox, 'amazonq'), project);
  if (amazonq) {
    console.log(`\n   (Amazon Q works on in ${path.basename(project)}/: its conversation is a row of data.sqlite3 in the amazon-q folder, here under BATON_AMAZONQ_DIR.)`);
    await baton(
      'Amazon Q (a). Amazon Q stops. `--from-session amazon-q` names it (to Codex by default); its todo_list plan and each command\'s exit code travel:',
      ['handoff', '--from-session', 'amazon-q', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
      project,
      /handoff\/main v\d+ .* by \S+\/amazon-q@\S+ .*\| to: codex/,
      { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
    );
    await baton(
      '    Codex, in the same folder:',
      ['resume'],
      project,
      /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from an Amazon Q Developer CLI session[\s\S]*\[completed\] make test\.js pass with spaces[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*Should test\.js trim GREETING too\?/,
    );
    await baton('Amazon Q (b). And to Amazon Q Developer CLI: hand the Claude Code session over by name, to amazon-q:', ['handoff', '--from-session', 'claude-code', '--to', 'amazon-q', '--yes', '-m', 'Over to Amazon Q.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: amazon-q/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
    await baton(
      '    Amazon Q, in the same folder (or `baton resume --agent amazon-q`): the brief is .amazonq/rules/baton-handoff.md, read with the rules when an Amazon Q session starts, beside the project\'s own rules, which stay as they are',
      ['resume'],
      project,
      /as \S+\/amazon-q@[\s\S]*Brief written to \.amazonq\/rules\/baton-handoff\.md for Amazon Q Developer CLI[\s\S]*# Handoff from a Claude Code session, for Amazon Q Developer CLI/,
      { headOnly: 12, then: 'the brief itself, as written to .amazonq/rules/baton-handoff.md' },
    );
    const aqMd = await readFile(path.join(project, '.amazonq', 'rules', 'baton-handoff.md'), 'utf8');
    const aqSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
    if (!aqMd.startsWith('<!-- baton-handoff:') || !aqMd.includes('# Handoff from a Claude Code session, for Amazon Q Developer CLI') || /\.amazonq/.test(aqSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
      throw new Error('The Amazon Q brief is not in .amazonq/rules/baton-handoff.md, git sees it, or AGENTS.md changed.');
    }
  }

  // Deep Code CLI: projects/<project code>/<id>.jsonl under BATON_DEEPCODE_DIR (plain JSONL: any Node reads it).
  await writeDeepCodeSession(path.join(sandbox, 'deepcode'), project);
  console.log(`\n   (Deep Code CLI works on in ${path.basename(project)}/: its session is projects/<project code>/<id>.jsonl in ~/.deepcode, here under BATON_DEEPCODE_DIR.)`);
  await baton(
    'Deep Code CLI (a). Deep Code CLI stops. `--from-session deepcode` names it (to Codex by default); its UpdatePlan list and each command\'s exit code travel:',
    ['handoff', '--from-session', 'deepcode', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/deepcode@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Deep Code CLI session[\s\S]*\[in_progress\] make test\.js pass with spaces[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by Deep Code CLI[\s\S]*`npm run e2e`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('Deep Code CLI (b). And to Deep Code CLI: hand the Claude Code session over by name, to Deep Code CLI:', ['handoff', '--from-session', 'claude-code', '--to', 'deepcode', '--yes', '-m', 'Over to Deep Code CLI.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: deepcode/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    Deep Code CLI, in the same folder (or `baton resume --agent deepcode`): the brief is .deepcode/AGENTS.md, its project instructions read instead of the project\'s AGENTS.md when a session starts, which stays as it is',
    ['resume'],
    project,
    /as \S+\/deepcode@[\s\S]*Brief written to \.deepcode\/AGENTS\.md for Deep Code CLI[\s\S]*own AGENTS\.md is left as it is[\s\S]*# Handoff from a Claude Code session, for Deep Code CLI/,
    { headOnly: 12, then: 'the brief itself, as written to .deepcode/AGENTS.md' },
  );
  const deepcodeMd = await readFile(path.join(project, '.deepcode', 'AGENTS.md'), 'utf8');
  const deepcodeSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!deepcodeMd.startsWith('<!-- baton-handoff:') || !deepcodeMd.includes('# Handoff from a Claude Code session, for Deep Code CLI') || /\.deepcode/.test(deepcodeSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Deep Code CLI brief is not in .deepcode/AGENTS.md, git sees it, or AGENTS.md changed.');
  }

  // MiMo Code: mimocode.db under BATON_MIMOCODE_DIR (SQLite: the task table and OpenCode 1.x's tables).
  const mimo = await writeMimoCodeSession(path.join(sandbox, 'mimocode'), project);
  if (!mimo) {
    console.log('\nMiMo Code (a) and (b): skipped. MiMo Code keeps its sessions in SQLite, and neither Node\'s sqlite (22.13 or later) nor the sqlite3 command is here to write or read one.');
  } else {
    console.log(`\n   (MiMo Code works on in ${path.basename(project)}/: its session is rows of mimocode.db in its data folder, here under BATON_MIMOCODE_DIR.)`);
    await baton(
      'MiMo Code (a). MiMo Code stops. `--from-session mimocode` names it (to Codex by default); its task list and each command\'s exit code travel:',
      ['handoff', '--from-session', 'mimocode', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
      project,
      /handoff\/main v\d+ .* by \S+\/mimocode@\S+ .*\| to: codex/,
      { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
    );
    await baton(
      '    Codex, in the same folder:',
      ['resume'],
      project,
      /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a MiMo Code session[\s\S]*\[in_progress\] make test\.js pass with spaces[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by MiMo Code[\s\S]*`npm run e2e`[\s\S]*Should test\.js trim GREETING too\?/,
    );
    await baton('MiMo Code (b). And to MiMo Code: hand the Claude Code session over by name, to MiMo Code:', ['handoff', '--from-session', 'claude-code', '--to', 'mimocode', '--yes', '-m', 'Over to MiMo Code.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: mimocode/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
    await baton(
      '    MiMo Code, in the same folder (or `baton resume --agent mimocode`): beside the project\'s own AGENTS.md the brief is BATON-HANDOFF.md, named in mimocode.json "instructions"',
      ['resume'],
      project,
      /as \S+\/mimocode@[\s\S]*Brief written to BATON-HANDOFF\.md for MiMo Code[\s\S]*own AGENTS\.md is left as it is[\s\S]*mimocode\.json[\s\S]*# Handoff from a Claude Code session, for MiMo Code/,
      { headOnly: 14, then: 'the brief itself, as written to BATON-HANDOFF.md' },
    );
    const mimoMd = await readFile(path.join(project, 'BATON-HANDOFF.md'), 'utf8');
    const mimoConf = JSON.parse(await readFile(path.join(project, 'mimocode.json'), 'utf8'));
    const mimoSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
    if (!mimoMd.startsWith('<!-- baton-handoff:') || mimoConf.$schema !== 'https://mimo.xiaomi.com/mimocode/config.json' || !mimoConf.instructions?.includes('BATON-HANDOFF.md') || /BATON-HANDOFF|mimocode\.json/.test(mimoSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
      throw new Error('The MiMo Code brief is not where MiMo Code reads it, git sees it, or AGENTS.md changed.');
    }
  }

  // oh-my-pi: sessions/<encoded folder>/<timestamp>_<id>.jsonl under BATON_OMP_DIR (a temp agent folder standing in for ~/.omp/agent; plain JSONL).
  await writeOmpSession(path.join(sandbox, 'omp'), project);
  console.log(`\n   (oh-my-pi works on in ${path.basename(project)}/: its session is sessions/<encoded folder>/<timestamp>_<id>.jsonl in ~/.omp/agent, here under BATON_OMP_DIR.)`);
  await baton(
    'oh-my-pi (a). oh-my-pi stops. `--from-session omp` names it (to Codex by default); its todo list and each command\'s exit code travel:',
    ['handoff', '--from-session', 'omp', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/omp@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a oh-my-pi session[\s\S]*\[in_progress\] make test\.js pass with spaces[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*outcome not recorded by oh-my-pi[\s\S]*`npm run e2e`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('oh-my-pi (b). And to oh-my-pi: hand the Claude Code session over by name, to oh-my-pi:', ['handoff', '--from-session', 'claude-code', '--to', 'omp', '--yes', '-m', 'Over to oh-my-pi.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: omp/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    "    oh-my-pi, in the same folder (or `baton resume --agent omp`): the brief is .omp/AGENTS.md, read as project context when an oh-my-pi session starts, beside the project's AGENTS.md, which stays as it is",
    ['resume'],
    project,
    /as \S+\/omp@[\s\S]*Brief written to \.omp\/AGENTS\.md for oh-my-pi[\s\S]*own AGENTS\.md is left as it is[\s\S]*# Handoff from a Claude Code session, for oh-my-pi/,
    { headOnly: 12, then: 'the brief itself, as written to .omp/AGENTS.md' },
  );
  const ompMd = await readFile(path.join(project, '.omp', 'AGENTS.md'), 'utf8');
  const ompSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!ompMd.startsWith('<!-- baton-handoff:') || !ompMd.includes('# Handoff from a Claude Code session, for oh-my-pi') || /\.omp/.test(ompSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The oh-my-pi brief is not in .omp/AGENTS.md, git sees it, or AGENTS.md changed.');
  }

  // pi: sessions/--<encoded cwd>--/<timestamp>_<id>.jsonl under BATON_PI_DIR (plain JSONL: any Node reads it).
  await writePiSession(path.join(sandbox, 'pi'), project);
  console.log(`\n   (pi works on in ${path.basename(project)}/: its session is sessions/--<encoded folder>--/<timestamp>_<id>.jsonl in ~/.pi/agent, here under BATON_PI_DIR.)`);
  await baton(
    'pi (a). pi stops. `--from-session pi` names it (to Codex by default); each command\'s exit code and its open question travel:',
    ['handoff', '--from-session', 'pi', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/pi@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a pi session[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*- `npm run build`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('pi (b). And to pi: hand the Claude Code session over by name, to pi:', ['handoff', '--from-session', 'claude-code', '--to', 'pi', '--yes', '-m', 'Over to pi.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: pi/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    pi, in the same folder (or `baton resume --agent pi`): the brief is .pi/APPEND_SYSTEM.md, appended to pi\'s system prompt when a session starts at the top of the repository in a trusted project, kept out of git',
    ['resume'],
    project,
    /as \S+\/pi@[\s\S]*Brief written to \.pi\/APPEND_SYSTEM\.md for pi[\s\S]*# Handoff from a Claude Code session, for pi/,
    { headOnly: 12, then: 'the brief itself, as written to .pi/APPEND_SYSTEM.md' },
  );
  const piMd = await readFile(path.join(project, '.pi', 'APPEND_SYSTEM.md'), 'utf8');
  const piSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!piMd.startsWith('<!-- baton-handoff:') || !piMd.includes('# Handoff from a Claude Code session, for pi') || /\.pi/.test(piSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The pi brief is not in .pi/APPEND_SYSTEM.md, git sees it, or AGENTS.md changed.');
  }

  // jcode: sessions/<id>.json under BATON_JCODE_DIR (plain JSON: any Node reads it).
  await writeJcodeSession(path.join(sandbox, 'jcode'), project);
  console.log(`\n   (jcode works on in ${path.basename(project)}/: its session is sessions/<id>.json in ~/.jcode, here under BATON_JCODE_DIR.)`);
  await baton(
    'jcode (a). jcode stops. `--from-session jcode` names it (to Codex by default); each command\'s exit code and its open question travel:',
    ['handoff', '--from-session', 'jcode', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/jcode@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a jcode session[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*- `npm run build`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('jcode (b). And to jcode: hand the Claude Code session over by name, to jcode:', ['handoff', '--from-session', 'claude-code', '--to', 'jcode', '--yes', '-m', 'Over to jcode.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: jcode/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    jcode, in the same folder (or `baton resume --agent jcode`): the brief is .jcode/prompt-overlay.md, read into jcode\'s system prompt when a session starts at the top of the repository, kept out of git',
    ['resume'],
    project,
    /as \S+\/jcode@[\s\S]*Brief written to \.jcode\/prompt-overlay\.md for jcode[\s\S]*# Handoff from a Claude Code session, for jcode/,
    { headOnly: 12, then: 'the brief itself, as written to .jcode/prompt-overlay.md' },
  );
  const jcodeMd = await readFile(path.join(project, '.jcode', 'prompt-overlay.md'), 'utf8');
  const jcodeSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!jcodeMd.startsWith('<!-- baton-handoff:') || !jcodeMd.includes('# Handoff from a Claude Code session, for jcode') || /\.jcode/.test(jcodeSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The jcode brief is not in .jcode/prompt-overlay.md, git sees it, or AGENTS.md changed.');
  }

  // janus: sessions/--<encoded cwd>--/<timestamp>_<id>.jsonl under BATON_JANUS_DIR (the pi engine's JSONL under Janus's agent dir).
  await writeJanusSession(path.join(sandbox, 'janus'), project);
  console.log(`\n   (janus works on in ${path.basename(project)}/: its session is the pi engine's sessions/--<encoded folder>--/<timestamp>_<id>.jsonl in ~/.janus/agent, here under BATON_JANUS_DIR.)`);
  await baton(
    'janus (a). janus stops. `--from-session janus` names it (to Codex by default); each command\'s exit code and its open question travel:',
    ['handoff', '--from-session', 'janus', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/janus@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Janus session[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*- `npm run build`[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('janus (b). And to janus: hand the Claude Code session over by name, to janus:', ['handoff', '--from-session', 'claude-code', '--to', 'janus', '--yes', '-m', 'Over to janus.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: janus/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    janus, in the same folder (or `baton resume --agent janus`): the brief is .janus/APPEND_SYSTEM.md, appended to the pi engine\'s system prompt when a session starts at the top of the repository in a trusted project, kept out of git',
    ['resume'],
    project,
    /as \S+\/janus@[\s\S]*Brief written to \.janus\/APPEND_SYSTEM\.md for Janus[\s\S]*# Handoff from a Claude Code session, for Janus/,
    { headOnly: 12, then: 'the brief itself, as written to .janus/APPEND_SYSTEM.md' },
  );
  const janusMd = await readFile(path.join(project, '.janus', 'APPEND_SYSTEM.md'), 'utf8');
  const janusSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!janusMd.startsWith('<!-- baton-handoff:') || !janusMd.includes('# Handoff from a Claude Code session, for Janus') || /\.janus/.test(janusSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Janus brief is not in .janus/APPEND_SYSTEM.md, git sees it, or AGENTS.md changed.');
  }

  // reasonix: projects/<workspace slug>/sessions/<timestamp>-<model>.jsonl under BATON_REASONIX_DIR (Reasonix's home).
  await writeReasonixSession(path.join(sandbox, 'reasonix'), project);
  console.log(`\n   (reasonix works on in ${path.basename(project)}/: its session is projects/<workspace slug>/sessions/<timestamp>-<model>.jsonl in ~/.reasonix, here under BATON_REASONIX_DIR.)`);
  await baton(
    'reasonix (a). reasonix stops. `--from-session reasonix` names it (to Codex by default); each command\'s exit code and its open question travel:',
    ['handoff', '--from-session', 'reasonix', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/reasonix@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Reasonix session[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('reasonix (b). And to reasonix: hand the Claude Code session over by name, to reasonix:', ['handoff', '--from-session', 'claude-code', '--to', 'reasonix', '--yes', '-m', 'Over to reasonix.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: reasonix/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    reasonix, in the same folder (or `baton resume --agent reasonix`): the brief is REASONIX.md, loaded with AGENTS.md and CLAUDE.md when a session starts at the top of the repository, kept out of git',
    ['resume'],
    project,
    /as \S+\/reasonix@[\s\S]*Brief written to REASONIX\.md for Reasonix[\s\S]*# Handoff from a Claude Code session, for Reasonix/,
    { headOnly: 12, then: 'the brief itself, as written to REASONIX.md' },
  );
  const reasonixMd = await readFile(path.join(project, 'REASONIX.md'), 'utf8');
  const reasonixSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!reasonixMd.startsWith('<!-- baton-handoff:') || !reasonixMd.includes('# Handoff from a Claude Code session, for Reasonix') || /REASONIX\.md/.test(reasonixSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Reasonix brief is not in REASONIX.md, git sees it, or AGENTS.md changed.');
  }

  // qoder: projects/<folder>/<session id>.jsonl under BATON_QODER_DIR (Qoder CLI's home, ~/.qoder).
  await writeQoderSession(path.join(sandbox, 'qoder'), project);
  console.log(`\n   (qoder works on in ${path.basename(project)}/: its session is projects/<folder>/<session id>.jsonl in ~/.qoder, here under BATON_QODER_DIR.)`);
  await baton(
    'qoder (a). qoder stops. `--from-session qoder` names it (to Codex by default); each command\'s exit code and its open question travel:',
    ['handoff', '--from-session', 'qoder', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/qoder@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Qoder CLI session[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('qoder (b). And to qoder: hand the Claude Code session over by name, to qoder:', ['handoff', '--from-session', 'claude-code', '--to', 'qoder', '--yes', '-m', 'Over to qoder.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: qoder/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    qoder, in the same folder (or `baton resume --agent qoder`): the brief is .qoder/rules/baton-handoff.md, a project rule read with AGENTS.md when a session starts in a trusted workspace, kept out of git',
    ['resume'],
    project,
    /as \S+\/qoder@[\s\S]*Brief written to \.qoder\/rules\/baton-handoff\.md for Qoder CLI[\s\S]*# Handoff from a Claude Code session, for Qoder CLI/,
    { headOnly: 12, then: 'the brief itself, as written to .qoder/rules/baton-handoff.md' },
  );
  const qoderMd = await readFile(path.join(project, '.qoder', 'rules', 'baton-handoff.md'), 'utf8');
  const qoderSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!qoderMd.startsWith('<!-- baton-handoff:') || !qoderMd.includes('# Handoff from a Claude Code session, for Qoder CLI') || /\.qoder/.test(qoderSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Qoder CLI brief is not in .qoder/rules/baton-handoff.md, git sees it, or AGENTS.md changed.');
  }

  // qodercn: projects/<folder>/<session id>.jsonl under BATON_QODERCN_DIR (Qoder CLI CN's home, ~/.qoder-cn).
  await writeQodercnSession(path.join(sandbox, 'qodercn'), project);
  console.log(`\n   (qodercn works on in ${path.basename(project)}/: its session is projects/<folder>/<session id>.jsonl in ~/.qoder-cn, here under BATON_QODERCN_DIR.)`);
  await baton(
    'qodercn (c). qodercn stops. `--from-session qodercn` names it (to Codex by default); each command\'s exit code and its open question travel:',
    ['handoff', '--from-session', 'qodercn', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/qodercn@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Qoder CLI CN session[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('qodercn (d). And to qodercn: hand the Claude Code session over by name, to qodercn:', ['handoff', '--from-session', 'claude-code', '--to', 'qodercn', '--yes', '-m', 'Over to qodercn.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: qodercn/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    qodercn, in the same folder (or `baton resume --agent qodercn`): the brief is the same .qoder/rules/baton-handoff.md (the CN build\'s project config folder is .qoder), read with AGENTS.md when a session starts in a trusted workspace, kept out of git',
    ['resume', '--agent', 'qodercn'],
    project,
    /as \S+\/qodercn@[\s\S]*Brief written to \.qoder\/rules\/baton-handoff\.md for Qoder CLI CN[\s\S]*# Handoff from a Claude Code session, for Qoder CLI CN/,
    { headOnly: 12, then: 'the brief itself, as written to .qoder/rules/baton-handoff.md' },
  );
  const qodercnMd = await readFile(path.join(project, '.qoder', 'rules', 'baton-handoff.md'), 'utf8');
  const qodercnSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!qodercnMd.startsWith('<!-- baton-handoff:') || !qodercnMd.includes('# Handoff from a Claude Code session, for Qoder CLI CN') || /\.qoder/.test(qodercnSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Qoder CLI CN brief is not in .qoder/rules/baton-handoff.md, git sees it, or AGENTS.md changed.');
  }

  // droid: sessions/<project-dir>/<uuid>.jsonl under BATON_DROID_DIR (Factory Droid CLI's home, ~/.factory).
  await writeDroidSession(path.join(sandbox, 'droid'), project);
  console.log(`\n   (droid works on in ${path.basename(project)}/: its session is sessions/<project-dir>/<uuid>.jsonl in ~/.factory, here under BATON_DROID_DIR.)`);
  await baton(
    'droid (e). droid stops. `--from-session droid` names it (to Codex by default); each command\'s exit code and its open question travel:',
    ['handoff', '--from-session', 'droid', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/droid@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Factory Droid CLI session[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('droid (f). And to droid: hand the Claude Code session over by name, to droid:', ['handoff', '--from-session', 'claude-code', '--to', 'droid', '--yes', '-m', 'Over to droid.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: droid/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    droid, in the same folder (or `baton resume --agent droid`): the brief is .factory/AGENTS.md, a Factory project instruction file read with AGENTS.md when a session starts at the top of the repository in a trusted folder, kept out of git',
    ['resume', '--agent', 'droid'],
    project,
    /as \S+\/droid@[\s\S]*Brief written to \.factory\/AGENTS\.md for Factory Droid CLI[\s\S]*# Handoff from a Claude Code session, for Factory Droid CLI/,
    { headOnly: 12, then: 'the brief itself, as written to .factory/AGENTS.md' },
  );
  const droidMd = await readFile(path.join(project, '.factory', 'AGENTS.md'), 'utf8');
  const droidSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!droidMd.startsWith('<!-- baton-handoff:') || !droidMd.includes('# Handoff from a Claude Code session, for Factory Droid CLI') || /\.factory/.test(droidSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Factory Droid CLI brief is not in .factory/AGENTS.md, git sees it, or AGENTS.md changed.');
  }


  // devin: cli/sessions/<id>/meta.json + log.jsonl under BATON_DEVIN_DIR (Devin CLI's data dir, ~/.local/share/devin).
  await writeDevinSession(path.join(sandbox, 'devin'), project);
  console.log(`\n   (devin works on in ${path.basename(project)}/: its session is cli/sessions/<id>/meta.json + log.jsonl under ~/.local/share/devin, here under BATON_DEVIN_DIR.)`);
  await baton(
    'devin (e). devin stops. `--from-session devin` names it (to Codex by default); each command\'s exit code and its open question travel:',
    ['handoff', '--from-session', 'devin', '--yes', '-m', 'Over to Codex: GREETING=" hi " still fails.'],
    project,
    /handoff\/main v\d+ .* by \S+\/devin@\S+ .*\| to: codex/,
    { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' },
  );
  await baton(
    '    Codex, in the same folder:',
    ['resume'],
    project,
    /in place[\s\S]*as \S+\/codex@[\s\S]*# AGENTS\.md: handoff from a Devin CLI session[\s\S]*`greet\.js` \(edited\)[\s\S]*- `GREETING=' hi ' node test\.js` \(exit 1\)[\s\S]*Should test\.js trim GREETING too\?/,
  );
  await baton('devin (f). And to devin: hand the Claude Code session over by name, to devin:', ['handoff', '--from-session', 'claude-code', '--to', 'devin', '--yes', '-m', 'Over to devin.'], project, /handoff\/main v\d+ .* by \S+\/claude-code@\S+ .*\| to: devin/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4' });
  await baton(
    '    devin, in the same folder (or `baton resume --agent devin`): the brief is written to .devin/rules/baton-handoff.md (a project rule with trigger: always_on, read with AGENTS.md when a session starts at the top of the repo), kept out of git',
    ['resume', '--agent', 'devin'],
    project,
    /as \S+\/devin@[\s\S]*Brief written to \.devin\/rules\/baton-handoff\.md for Devin CLI[\s\S]*# Handoff from a Claude Code session, for Devin CLI/,
    { headOnly: 12, then: 'the brief itself, as written to .devin/rules/baton-handoff.md' },
  );
  const devinMd = await readFile(path.join(project, '.devin', 'rules', 'baton-handoff.md'), 'utf8');
  const devinSeen = await git(project, 'status', '--porcelain', '--untracked-files=all');
  if (!devinMd.startsWith('---\ntrigger: always_on\n---\n') || !devinMd.includes('<!-- baton-handoff:') || !devinMd.includes('# Handoff from a Claude Code session, for Devin CLI') || /\.devin/.test(devinSeen) || !(await readFile(path.join(project, 'AGENTS.md'), 'utf8')).startsWith('# How we work here')) {
    throw new Error('The Devin CLI brief is not in .devin/rules/baton-handoff.md, git sees it, or AGENTS.md changed.');
  }

  // A teammate's machine needs a hub. `baton up --local` (this machine only) stands in for `baton up`.
  console.log('\nFor a teammate or another machine you need a hub; you would leave this running in another terminal\n(`baton up` for the LAN; here `--local`, so nothing listens beyond 127.0.0.1):\n  $ baton up --local');
  hub = spawn(process.execPath, [cli, 'up', '--local', '--port', '0', '--mcp-port', '0', '--data', path.join(sandbox, 'hub'), '--json'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const info = await new Promise((resolve, reject) => {
    let buf = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error(`baton up --local did not start in 30 s: ${err.trim()}`)), 30_000);
    hub.stderr.on('data', (d) => (err += d));
    hub.stdout.on('data', (d) => {
      buf += d;
      const line = buf.split('\n').find((l) => l.startsWith('{'));
      if (line && buf.includes('\n')) {
        clearTimeout(timer);
        resolve(JSON.parse(line));
      }
    });
    hub.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`baton up --local exited (${code}): ${err.trim()}`));
    });
  });
  console.log(indent(`Baton is up: space "${info.space.name}", hub ${info.localHub}, saved as the default, so handoffs now go there.`));
  await baton('27. With a hub set up, the same command publishes to the space:', ['handoff', '--from-session', 'codex', '--yes', '-m', 'For a teammate: the empty GREETING case is still open.'], project, /Handed off: handoff\/main v1 .* by \S+\/codex@/, { headOnly: 1, stdoutOnly: true, then: 'the code and brief lines, as in step 4; the brief preview printed first is left out here' });
  const clone = path.join(sandbox, 'greeter-teammate');
  await git(sandbox, 'clone', '--quiet', origin, clone);
  await baton(`28. In a separate clone (as on a teammate's machine), ${path.basename(clone)}/:`, ['resume', name], clone, /Resumed [\s\S]*matches the sender's byte for byte[\s\S]*Acknowledged as/, { headOnly: 5, then: 'the CLAUDE.md brief, as in step 5' });

  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(
    [
      '',
      `Done in ${seconds} s: Claude Code to Codex (in place and in a worktree) and back to Claude Code, Cursor to Codex and Codex to Cursor, Gemini CLI to Claude Code, Codex to Gemini CLI and Gemini CLI to Codex, OpenCode to Claude Code and Codex to OpenCode, Copilot CLI to Codex and Claude Code to Copilot CLI, Cline to Codex and Claude Code to Cline, Aider to Codex and Claude Code to Aider, Roo Code to Codex and Claude Code to Roo Code, Kilo Code to Codex and Claude Code to Kilo Code, VS Code Copilot Chat to Codex and Claude Code to VS Code${zed ? ', Zed to Codex and Claude Code to Zed' : ' (Zed skipped: its threads need Node 22.15 or later to read)'}${goose ? ', Goose to Codex and Claude Code to Goose' : ' (Goose skipped: no SQLite reader here)'}, Continue to Codex and Claude Code to Continue, Qwen Code to Codex and Claude Code to Qwen Code${crush ? ', Crush to Codex and Claude Code to Crush' : ' (Crush skipped: no SQLite reader here)'}, Kimi CLI to Codex and Claude Code to Kimi CLI${amazonq ? ', Amazon Q to Codex and Claude Code to Amazon Q' : ' (Amazon Q skipped: no SQLite reader here)'}, Open Interpreter to Claude Code and Claude Code to Open Interpreter, Codebuff to Codex and Claude Code to Codebuff, Codewhale to Codex and Claude Code to Codewhale${mimo ? ', MiMo Code to Codex and Claude Code to MiMo Code' : ' (MiMo Code skipped: no SQLite reader here)'}, Freehand to Codex and Claude Code to Freehand, Forge to Codex and Claude Code to Forge, OpenHands to Codex and Claude Code to OpenHands, Mistral Vibe to Codex and Claude Code to Mistral Vibe, Deep Code CLI to Codex and Claude Code to Deep Code CLI, oh-my-pi to Codex and Claude Code to oh-my-pi, pi to Codex and Claude Code to pi, jcode to Codex and Claude Code to jcode, janus to Codex and Claude Code to janus, reasonix to Codex and Claude Code to reasonix, qoder to Codex and Claude Code to qoder, qodercn to Codex and Claude Code to qodercn, devin to Codex and Claude Code to devin with no hub, then to a teammate's clone through a hub; each pickup checked byte for byte.`,
      '',
      'Your turn, with your own project (after `npm link -w code` puts baton and baton-mcp on your PATH;',
      `without it, run alias baton="node '${cli}'" in each terminal, or type that path;`,
      "with no checkout at all: alias baton='npx -y github:baytechgenai-max/baton#main'):",
      '  in the folder Claude Code worked in:       baton handoff --from-session',
      '  Codex, in the same folder or a worktree:   baton resume',
      '  and back: the same two commands; the newest session (Claude Code, Codex, Open Interpreter, Cursor, Gemini CLI, OpenCode, Copilot CLI,',
      '  Cline, Aider, Roo Code, Kilo Code, Zed, Copilot Chat in VS Code, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Open Interpreter, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, janus, reasonix, qoder, qodercn, droid or devin) is the one handed off, or name it: --from-session cursor (or claude-code, codex, open-interpreter, gemini, opencode,',
      '  copilot, cline, aider, roo, kilo, zed, vscode, goose, continue, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, amazon-q, deepcode, mimocode, omp, pi, jcode, janus, reasonix, qoder, qodercn, droid, devin; Open Interpreter with --from-session open-interpreter; Amazon Q with --from-session amazon-q). Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, Copilot Chat in VS Code, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Open Interpreter, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, janus, reasonix, qoder, qodercn, droid and devin pick up with: baton resume --agent cursor',
      '  (or --agent gemini, opencode, copilot, cline, aider, roo, kilo, zed, vscode, goose, continue, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, deepcode, mimocode, omp, pi, jcode, janus, reasonix, qoder, qodercn, droid, devin; Open Interpreter with --agent open-interpreter; Amazon Q with --agent amazon-q)',
      '  For a teammate\'s machine: `baton up --for <name>` once, then the same two commands.',
    ].join('\n'),
  );
  ok = true;
} catch (err) {
  console.error(`\ntry-handoff: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await cleanup();
  if (!ok) process.exitCode = 1;
}
