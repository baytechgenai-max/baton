#!/usr/bin/env node
// Release guard, run by the publish workflow before `npm publish`:
//
//   node infra/check-version.mjs [v0.1.0]
//
// Checks that the root and the four workspace package.json files carry one version, that
// baton-hub and baton-agent pin baton-protocol at exactly that version, that CHANGELOG.md
// has a section for it, and, when a tag is given (a release tag, as in GITHUB_REF_NAME),
// that the tag names the same version. Exit code 0 means the release metadata agrees.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
const problems = [];

const version = read('package.json').version;
// Read, not hard-coded, so a rename or an npm scope (scripts/rename.mjs) keeps this check meaningful.
const protocolName = read('protocol/package.json').name;
for (const ws of ['protocol', 'backend', 'frontend', 'code']) {
  const pkg = read(`${ws}/package.json`);
  if (pkg.version !== version) problems.push(`${ws}/package.json is ${pkg.version}, the root is ${version}`);
  const pinned = pkg.dependencies?.[protocolName];
  if (pinned !== undefined && pinned !== version) problems.push(`${ws}/package.json pins ${protocolName} ${pinned}, not ${version}`);
}

let changelog = '';
try {
  changelog = readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
} catch {
  problems.push('CHANGELOG.md is missing');
}
const escaped = version.replace(/\./g, '\\.');
if (changelog && !new RegExp(`^## \\[?${escaped}\\]?`, 'm').test(changelog)) problems.push(`CHANGELOG.md has no "## ${version}" section`);

const tag = process.argv[2];
if (tag !== undefined && tag !== `v${version}`) problems.push(`the tag ${tag} does not match the package version v${version}`);

if (problems.length) {
  console.error(`check-version: ${problems.length} problem(s):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`check-version: ok (${version}${tag ? `, tag ${tag}` : ''})`);
