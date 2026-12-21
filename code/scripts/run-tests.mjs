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
// No test reads the real OpenCode, Copilot CLI, Cline or Aider store: one that names no folder of its own gets a
// folder that does not exist (OpenCode's is $XDG_DATA_HOME/opencode, else ~/.local/share/opencode;
// Copilot CLI's $COPILOT_HOME, else ~/.copilot; Cline's are VS Code's globalStorage and ~/.cline/data (4.x's db/ and sessions/ under it, or $CLINE_DATA_DIR,
// $CLINE_DB_DATA_DIR, $CLINE_SESSION_DATA_DIR), all replaced by $BATON_CLINE_DIR).
const env = { ...process.env, XDG_DATA_HOME: path.join(os.tmpdir(), 'baton-test-no-data-home'), COPILOT_HOME: path.join(os.tmpdir(), 'baton-test-no-copilot-home'), BATON_CLINE_DIR: path.join(os.tmpdir(), 'baton-test-no-cline-dir'), BATON_AIDER_HOME: path.join(os.tmpdir(), 'baton-test-no-aider-home') };
for (const name of ['OPENCODE', 'OPENCODE_DB', 'BATON_OPENCODE_DIR', 'BATON_SQLITE', 'BATON_SQLITE3', 'COPILOT_CLI', 'XDG_STATE_HOME', 'CLINE_DIR', 'CLINE_DATA_DIR', 'CLINE_DB_DATA_DIR', 'CLINE_SESSION_DATA_DIR', 'AIDER_CHAT_HISTORY_FILE']) delete env[name];
const res = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...process.argv.slice(2), ...files], { cwd: pkg, stdio: 'inherit', env });
if (res.error) throw res.error;
process.exit(res.status ?? 1);
