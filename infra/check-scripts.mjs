#!/usr/bin/env node
// Parse every plain JavaScript script in the repository that no test imports (infra/,
// data/, the e2e drivers and the workspace scripts) with `node --check`. A script that only
// runs by hand, such as infra/smoke.mjs, can otherwise break without anyone noticing:
// loop 5 found smoke.mjs failing to parse since loop 2. Part of `npm run typecheck`.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['infra', 'infra/two-machine', 'data', 'frontend/e2e', 'frontend/scripts', 'backend/scripts', 'code/scripts', 'scripts'];

const files = DIRS.flatMap((dir) =>
  readdirSync(path.join(root, dir))
    .filter((f) => /\.(mjs|js)$/.test(f))
    .map((f) => path.join(dir, f)),
);
const broken = [];
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (err) {
    broken.push(`${file}\n${String(err.stderr).trim()}`);
  }
}
if (broken.length > 0) {
  console.error(`${broken.length} script(s) do not parse:\n\n${broken.join('\n\n')}`);
  process.exit(1);
}
console.log(`check-scripts: ${files.length} scripts parse`);
