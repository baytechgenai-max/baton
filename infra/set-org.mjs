#!/usr/bin/env node
// Put the GitHub organization into the release metadata once the owner names it.
//
//   node infra/set-org.mjs <org>            show what would change
//   node infra/set-org.mjs <org> --write    change it
//   ... --root <dir>                         work on another checkout (for a dry run on a copy)
//
// Replaces the placeholder ORG-NAME-TBD in `repository`, `homepage` and `bugs` of the three
// publishable package.json files and in the README's clone line, and nothing else. After
// --write, `node infra/check-pack.mjs --release` no longer fails on the placeholder.
// The package names stay as they are; a scope change is a separate decision.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLACEHOLDER = 'ORG-NAME-TBD';
const FILES = ['protocol/package.json', 'backend/package.json', 'code/package.json', 'README.md'];
// GitHub: 1-39 characters, letters, digits and single hyphens, not at either end.
const ORG = /^(?!-)(?!.*--)[A-Za-z0-9-]{1,39}(?<!-)$/;

const args = process.argv.slice(2);
const rootArg = args.indexOf('--root');
const root = rootArg >= 0 ? path.resolve(args[rootArg + 1] ?? '') : path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const org = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--root');
const write = args.includes('--write');

if (!org || !ORG.test(org)) {
  console.error('usage: node infra/set-org.mjs <github-org> [--write] [--root <dir>]  (1-39 letters, digits or single hyphens)');
  process.exit(2);
}

let total = 0;
for (const rel of FILES) {
  const file = path.join(root, rel);
  const before = readFileSync(file, 'utf8');
  const count = before.split(PLACEHOLDER).length - 1;
  if (count === 0) {
    console.log(`${rel}: no placeholder`);
    continue;
  }
  let after = before.split(PLACEHOLDER).join(org);
  // The README's clone line carries a note about the placeholder; it goes too.
  if (rel === 'README.md') after = after.replace(/[ \t]+# placeholder: GitHub org not named yet/, '');
  if (rel.endsWith('.json')) JSON.parse(after);
  total += count;
  console.log(`${rel}: ${count} replacement(s)${write ? '' : ' (dry run)'}`);
  if (write) writeFileSync(file, after);
}
console.log(total === 0 ? 'Nothing to change.' : write ? `Done: ${total} replacement(s). Next: node infra/check-pack.mjs --release` : 'Dry run; add --write to change the files.');
