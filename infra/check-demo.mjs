#!/usr/bin/env node
// Leak check for the static demo (and any folder about to go on a public host).
//
//   node infra/check-demo.mjs <dir> [--secret <text>]...
//
// Fails when any file under <dir> contains a space or read token (bt_/br_), a bearer
// header, an invite link, a loopback hub address, a local absolute path, this machine's
// user name, or any --secret value given. Run by infra/export-demo.mjs after it writes.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function leakPatterns(secrets = []) {
  const user = (() => {
    try {
      return os.userInfo().username;
    } catch {
      return '';
    }
  })();
  const patterns = [
    ['space token', /\bb[tr]_[A-Za-z0-9]+_[0-9a-f]{16,}/],
    ['bearer header', /Bearer\s+[A-Za-z0-9_.-]{8,}/],
    ['invite link', /\/#t=[A-Za-z0-9_]/],
    ['loopback address', /\b(127\.0\.0\.1|localhost|0\.0\.0\.0)(:\d+)?\b/],
    ['local path (macOS)', /\/Users\/[A-Za-z0-9._-]+/],
    ['local path (Linux)', /\/home\/[A-Za-z0-9._-]+/],
    ['local path (Windows)', /[A-Za-z]:\\\\?Users\\\\?/],
    ['temporary directory', /\/(private\/)?(var\/folders|tmp)\/[A-Za-z0-9._-]+/],
  ];
  if (user && user.length >= 3 && !['root', 'runner', 'node'].includes(user)) {
    patterns.push(['local user name', new RegExp(`\\b${user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')]);
  }
  for (const s of secrets) if (s) patterns.push(['given secret', new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))]);
  return patterns;
}

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

/** Every leak found under `dir`, as "file: what (excerpt)". */
export function findLeaks(dir, secrets = []) {
  const patterns = leakPatterns(secrets);
  const found = [];
  for (const file of files(dir)) {
    const text = readFileSync(file, 'latin1');
    for (const [what, re] of patterns) {
      const m = re.exec(text);
      if (m) found.push(`${path.relative(dir, file)}: ${what} (${JSON.stringify(text.slice(Math.max(0, m.index - 20), m.index + 40))})`);
    }
  }
  return found;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('check-demo.mjs')) {
  const args = process.argv.slice(2);
  const dir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--secret');
  const secrets = args.flatMap((a, i) => (args[i - 1] === '--secret' ? [a] : []));
  if (!dir) {
    console.error('usage: node infra/check-demo.mjs <dir> [--secret <text>]...');
    process.exit(2);
  }
  const leaks = findLeaks(dir, secrets);
  if (leaks.length) {
    console.error(`Leak check failed for ${path.basename(path.resolve(dir))}:\n  ${leaks.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`leak check: ok (${files(dir).length} files)`);
}
