#!/usr/bin/env node
// Run the code unit tests: every test/*.test.ts through tsx and node:test.
//
// The file list is built here instead of by a shell glob, because cmd.exe and
// PowerShell do not expand `test/*.test.ts` and Node 20's `--test` does not
// expand globs itself. Extra arguments are passed through to node.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(pkg, 'test');
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.test.ts'))
  .sort()
  .map((f) => path.join('test', f));
if (files.length === 0) {
  console.error('No test/*.test.ts files found.');
  process.exit(1);
}
// No test reads the real OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, VS Code Copilot Chat or Goose store (Goose's: $BATON_GOOSE_DIR replaces its data folder, ~/.local/share/goose, %APPDATA%\\Block\\goose\\data on Windows, $GOOSE_PATH_ROOT is cleared; Roo's and Kilo's: $BATON_ROO_DIR and $BATON_KILO_DIR replace VS Code's globalStorage folders and Kilo 7's data folder; $KILO_DB is cleared; Zed's: $BATON_ZED_DIR replaces its data folder, macOS ~/Library/Application Support/Zed, Linux $XDG_DATA_HOME/zed, Windows %LOCALAPPDATA%\\Zed; VS Code's: $BATON_VSCODE_DIR replaces the user data folders of Code, Insiders, VSCodium and Code - OSS): one that names no folder of its own gets a
// folder that does not exist (OpenCode's is $XDG_DATA_HOME/opencode, else ~/.local/share/opencode;
// Copilot CLI's $COPILOT_HOME, else ~/.copilot; Cline's are VS Code's globalStorage and ~/.cline/data (4.x's db/ and sessions/ under it, or $CLINE_DATA_DIR,
// $CLINE_DB_DATA_DIR, $CLINE_SESSION_DATA_DIR), all replaced by $BATON_CLINE_DIR).
// Continue's is $CONTINUE_GLOBAL_DIR, else ~/.continue (the tests' HOME is a scratch folder besides). Qwen Code's: $BATON_QWEN_DIR replaces
// ~/.qwen, $QWEN_HOME and $QWEN_RUNTIME_DIR (cleared, with QWEN_CODE, which Qwen Code sets for the commands it runs). Crush's:
// $BATON_CRUSH_DIR replaces the data dirs it would look in (<checkout>/.crush, projects.json's, $CRUSH_DATA_DIR, data_directory);
// $CRUSH_DATA_DIR, $CRUSH_GLOBAL_DATA, $CRUSH_GLOBAL_CONFIG are cleared, with CRUSH / AGENT / AI_AGENT, which Crush sets in its shells.
// Kimi CLI's: $BATON_KIMI_DIR replaces its share folder (~/.kimi, $KIMI_SHARE_DIR, which is cleared). Codewhale's:
// $BATON_CODEWHALE_DIR replaces its home (~/.codewhale; CODEWHALE_HOME, CODEWHALE_MCP_CONFIG and the legacy DEEPSEEK_MCP_CONFIG
// and CODEWHALE_AGENT_* marks are cleared).
// pi's: $BATON_PI_DIR replaces its agent dir (~/.pi/agent, $PI_CODING_AGENT_DIR); PI_CODING_AGENT_SESSION_DIR and PI_CODING_AGENT (which pi sets in its shells) are cleared.
// Freehand's: $BATON_FREEHAND_DIR replaces its home (~/.freehand, $FREEHAND_HOME, which is cleared, with FREEHAND_SESSION). Codebuff's
// (the Freebuff CLI): $BATON_CODEBUFF_DIR replaces its config folder (~/.config/manicode; $FREEBUFF_CONFIG_DIR and
// NEXT_PUBLIC_CB_ENVIRONMENT are cleared). Deep Code CLI's: $BATON_DEEPCODE_DIR replaces ~/.deepcode (it has no variable of its own).
// Forge's: $BATON_FORGE_DIR replaces its base folder (~/.forge, legacy ~/forge, $FORGE_CONFIG, which is cleared).
// OpenHands's: $BATON_OPENHANDS_DIR replaces its conversation folders (~/.openhands/conversations and Agent Canvas's;
// OPENHANDS_CONVERSATIONS_DIR, OPENHANDS_PERSISTENCE_DIR, OH_CONVERSATIONS_PATH and OH_CANVAS_SAFE_STATE_DIR are cleared).
// Mistral Vibe's: $BATON_VIBE_DIR replaces its home (~/.vibe, $VIBE_HOME, which is cleared).
// Open Interpreter's: $BATON_OI_DIR replaces its home (~/.openinterpreter,
// $INTERPRETER_HOME, which is cleared).
// Amazon Q Developer CLI's: $BATON_AMAZONQ_DIR replaces its data folder
// (<data dir>/amazon-q, holding data.sqlite3), else $XDG_DATA_HOME.
// MiMo Code's: $BATON_MIMOCODE_DIR replaces its data folder (~/.local/share/mimocode, macOS ~/Library/Application Support/mimocode, %LOCALAPPDATA%\mimocode, $MIMOCODE_HOME/data); MIMOCODE_HOME, MIMOCODE_DB and MIMOCODE (which it sets in its own process) are cleared.
// oh-my-pi's: $BATON_OMP_DIR replaces its agent folder (~/.omp/agent, $PI_CONFIG_DIR / $PI_CODING_AGENT_DIR / a profile); PI_CONFIG_DIR, PI_CODING_AGENT_DIR, OMP_PROFILE and PI_PROFILE are cleared.
// jcode's: $BATON_JCODE_DIR replaces its home (~/.jcode, $JCODE_HOME); JCODE_HOME and JCODE_SESSION_ID (which jcode sets in its bash shells) are cleared.
// Janus's: $BATON_JANUS_DIR replaces its agent folder (~/.janus/agent, $JANUS_HOME/agent, $ANUS_HOME/agent, $JANUS_CODING_AGENT_DIR); JANUS_HOME, ANUS_HOME, JANUS_CODING_AGENT_DIR, JANUS_CODING_AGENT_SESSION_DIR, JANUS_ROOT (which Janus sets in its own process) and PI_CODING_AGENT_DIR are cleared.
// Reasonix's: $BATON_REASONIX_DIR replaces its home (~/.reasonix, $REASONIX_HOME, %APPDATA%\reasonix); REASONIX_HOME, REASONIX_STATE_HOME, REASONIX_CACHE_HOME and REASONIX_AGENT_CHILD (which Reasonix sets in its tool subprocesses) are cleared.
// Qoder CLI's: $BATON_QODER_DIR replaces its configuration folder (~/.qoder, $QODER_CONFIG_DIR, $QODER_CLI_HOME, $QODER_CONFIG_DIR_NAME); those and QODER_CLI (which Qoder CLI sets in its tool subprocesses) are cleared.
// Qoder CLI CN's: $BATON_QODERCN_DIR replaces its configuration folder (~/.qoder-cn, $QODERCN_CONFIG_DIR, $QODERCN_CLI_HOME, $QODERCN_CONFIG_DIR_NAME); those and QODERCN_CLI (which Qoder CLI CN sets in its tool subprocesses) are cleared.
// Factory Droid CLI's: $BATON_DROID_DIR replaces its home (~/.factory, $FACTORY_HOME_OVERRIDE, $FACTORY_SESSIONS_HOME); FACTORY_HOME_OVERRIDE and FACTORY_SESSIONS_HOME are cleared.
// Devin CLI's: $BATON_DEVIN_DIR replaces its data folder (~/.local/share/devin, $DEVIN_SESSIONS_DIR, %LOCALAPPDATA%\devin) and $BATON_DEVIN_CONFIG_DIR its config folder (~/.config/devin, $XDG_CONFIG_HOME, %APPDATA%\devin); DEVIN_SESSIONS_DIR, DEVIN_SESSION_STORE, DEVIN_PROJECT_DIR (set for its hook scripts) and DEVIN_MODEL are cleared.
const env = { ...process.env, XDG_DATA_HOME: path.join(os.tmpdir(), 'baton-test-no-data-home'), COPILOT_HOME: path.join(os.tmpdir(), 'baton-test-no-copilot-home'), BATON_CLINE_DIR: path.join(os.tmpdir(), 'baton-test-no-cline-dir'), BATON_AIDER_HOME: path.join(os.tmpdir(), 'baton-test-no-aider-home'), BATON_JANUS_DIR: path.join(os.tmpdir(), 'baton-test-no-janus-dir'), BATON_ROO_DIR: path.join(os.tmpdir(), 'baton-test-no-roo-dir'), BATON_KILO_DIR: path.join(os.tmpdir(), 'baton-test-no-kilo-dir'), BATON_ZED_DIR: path.join(os.tmpdir(), 'baton-test-no-zed-dir'), BATON_VSCODE_DIR: path.join(os.tmpdir(), 'baton-test-no-vscode-dir'), BATON_GOOSE_DIR: path.join(os.tmpdir(), 'baton-test-no-goose-dir'), CONTINUE_GLOBAL_DIR: path.join(os.tmpdir(), 'baton-test-no-continue-dir'), BATON_QWEN_DIR: path.join(os.tmpdir(), 'baton-test-no-qwen-dir'), BATON_CRUSH_DIR: path.join(os.tmpdir(), 'baton-test-no-crush-dir'), BATON_KIMI_DIR: path.join(os.tmpdir(), 'baton-test-no-kimi-dir'), BATON_CODEWHALE_DIR: path.join(os.tmpdir(), 'baton-test-no-codewhale-dir'), BATON_FREEHAND_DIR: path.join(os.tmpdir(), 'baton-test-no-freehand-dir'), BATON_CODEBUFF_DIR: path.join(os.tmpdir(), 'baton-test-no-codebuff-dir'), BATON_FORGE_DIR: path.join(os.tmpdir(), 'baton-test-no-forge-dir'), BATON_OPENHANDS_DIR: path.join(os.tmpdir(), 'baton-test-no-openhands-dir'), BATON_VIBE_DIR: path.join(os.tmpdir(), 'baton-test-no-vibe-dir'), BATON_OI_DIR: path.join(os.tmpdir(), 'baton-test-no-oi-dir'), BATON_AMAZONQ_DIR: path.join(os.tmpdir(), 'baton-test-no-amazonq-dir'), BATON_DEEPCODE_DIR: path.join(os.tmpdir(), 'baton-test-no-deepcode-dir'), BATON_MIMOCODE_DIR: path.join(os.tmpdir(), 'baton-test-no-mimocode-dir'), BATON_OMP_DIR: path.join(os.tmpdir(), 'baton-test-no-omp-dir'), BATON_PI_DIR: path.join(os.tmpdir(), 'baton-test-no-pi-dir'), BATON_JCODE_DIR: path.join(os.tmpdir(), 'baton-test-no-jcode-dir'), BATON_REASONIX_DIR: path.join(os.tmpdir(), 'baton-test-no-reasonix-dir'), BATON_QODER_DIR: path.join(os.tmpdir(), 'baton-test-no-qoder-dir'), BATON_QODERCN_DIR: path.join(os.tmpdir(), 'baton-test-no-qodercn-dir'), BATON_DROID_DIR: path.join(os.tmpdir(), 'baton-test-no-droid-dir'), BATON_DEVIN_DIR: path.join(os.tmpdir(), 'baton-test-no-devin-dir'), BATON_DEVIN_CONFIG_DIR: path.join(os.tmpdir(), 'baton-test-no-devin-config') };
for (const name of ['OPENCODE', 'OPENCODE_DB', 'BATON_OPENCODE_DIR', 'BATON_SQLITE', 'BATON_SQLITE3', 'COPILOT_CLI', 'XDG_STATE_HOME', 'CLINE_DIR', 'CLINE_DATA_DIR', 'CLINE_DB_DATA_DIR', 'CLINE_SESSION_DATA_DIR', 'AIDER_CHAT_HISTORY_FILE', 'KILO_DB', 'GOOSE_PATH_ROOT', 'QWEN_HOME', 'QWEN_RUNTIME_DIR', 'QWEN_CODE', 'CRUSH_DATA_DIR', 'CRUSH_GLOBAL_DATA', 'CRUSH_GLOBAL_CONFIG', 'CRUSH', 'AGENT', 'AI_AGENT', 'KIMI_SHARE_DIR', 'INTERPRETER_HOME', 'CODEWHALE_HOME', 'CODEWHALE_MCP_CONFIG', 'DEEPSEEK_MCP_CONFIG', 'CODEWHALE_AGENT_PROJECT', 'CODEWHALE_AGENT_THREAD_ID', 'CODEWHALE_AGENT_POSTURE', 'CODEWHALE_AGENT_TURN_ID', 'CODEWHALE_AGENT_TOOL_CALL_ID', 'FREEHAND_HOME', 'FREEHAND_SESSION', 'FREEBUFF_CONFIG_DIR', 'NEXT_PUBLIC_CB_ENVIRONMENT', 'FORGE_CONFIG', 'OPENHANDS_CONVERSATIONS_DIR', 'OPENHANDS_PERSISTENCE_DIR', 'OH_CONVERSATIONS_PATH', 'OH_CANVAS_SAFE_STATE_DIR', 'VIBE_HOME', 'MIMOCODE_HOME', 'DEVIN_SESSIONS_DIR', 'DEVIN_SESSION_STORE', 'DEVIN_PROJECT_DIR', 'DEVIN_MODEL', 'MIMOCODE_DB', 'MIMOCODE', 'PI_CONFIG_DIR', 'PI_CODING_AGENT_DIR', 'OMP_PROFILE', 'PI_PROFILE', 'PI_CODING_AGENT', 'PI_CODING_AGENT_SESSION_DIR', 'JCODE_HOME', 'JCODE_SESSION_ID', 'JANUS_HOME', 'ANUS_HOME', 'JANUS_CODING_AGENT_DIR', 'JANUS_CODING_AGENT_SESSION_DIR', 'JANUS_ROOT', 'PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR', 'REASONIX_HOME', 'REASONIX_STATE_HOME', 'REASONIX_CACHE_HOME', 'REASONIX_AGENT_CHILD', 'QODER_CONFIG_DIR', 'QODER_CLI_HOME', 'QODER_CONFIG_DIR_NAME', 'QODER_CLI', 'QODERCN_CONFIG_DIR', 'QODERCN_CLI_HOME', 'QODERCN_CONFIG_DIR_NAME', 'QODERCN_CLI', 'QODERCN_HOME', 'FACTORY_HOME_OVERRIDE', 'FACTORY_SESSIONS_HOME']) delete env[name];
const res = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...process.argv.slice(2), ...files], { cwd: pkg, stdio: 'inherit', env });

if (res.error) throw res.error;
process.exit(res.status ?? 1);
