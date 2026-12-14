#!/usr/bin/env node
// Run the frontend unit tests: every test/*.test.ts through tsx and node:test.
//
// The file list is built here instead of by a shell glob, because cmd.exe and
// PowerShell do not expand `test/*.test.ts` and Node 20's `--test` does not
// expand globs itself. Extra arguments are passed through to node.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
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
const res = spawnSync(process.execPath, ['--import', 'tsx', '--test', ...process.argv.slice(2), ...files], { cwd: pkg, stdio: 'inherit' });
if (res.error) throw res.error;
process.exit(res.status ?? 1);
