#!/usr/bin/env node
// Leak check for the static demo (and any folder about to go on a public host), and a story
// check for the demo's replay.
//
//   node infra/check-demo.mjs <dir> [--secret <text>]...
//
// Leaks: fails when any file under <dir> contains a space or read token (bt_/br_), a bearer
// header, an invite link, a loopback hub address, a local absolute path, this machine's
// user name or host name, or any --secret value given.
// Story: when <dir> holds a replay.json, it must open on the handoff the README leads with,
// recorded from the real CLI: the brief the sender reviews (plan, files changed, a failing
// command, an open question; nothing sent), the handoff in the space from <user>/claude-code to
// codex, and Codex's `baton resume` with its AGENTS.md brief and the pickup.
// Run by infra/export-demo.mjs after it writes.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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
  const host = (() => {
    try {
      return os.hostname().replace(/\.(local|lan|home|localdomain)$/i, '');
    } catch {
      return '';
    }
  })();
  if (host && host.length >= 4 && !['localhost', 'runner'].includes(host.toLowerCase())) {
    patterns.push(['local host name', new RegExp(`\\b${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')]);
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

/**
 * What is missing from the replay's opening story, as sentences (empty when it tells the handoff).
 * Checks the recorded data, not the page: the first three steps are the brief, the handoff and
 * the resume, each with the real command and its output.
 */
export function findStoryProblems(dir) {
  const file = path.join(dir, 'replay.json');
  if (!existsSync(file)) return [];
  let replay;
  try {
    replay = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    return [`replay.json does not parse: ${err.message}`];
  }
  const problems = [];
  const need = (ok, what) => {
    if (!ok) problems.push(what);
  };
  const [brief, sent, resumed] = replay.steps ?? [];
  const out = (step) => String(step?.terminal?.output ?? '');
  // 1. The brief as the sender reviews it, before anything is sent.
  need(/^baton handoff --from-session\b/.test(brief?.terminal?.command ?? '') && !/--yes/.test(brief?.terminal?.command ?? ''), 'step 1 is not `baton handoff --from-session` without --yes (the sender reviewing the brief)');
  for (const [what, re] of [
    ['the brief', /## Session brief/],
    ['a plan', /\*\*Plan\*\* \(from TodoWrite\)/],
    ['the files changed', /\*\*Files the session changed:\*\*/],
    ['a failing command', /\*\*Commands whose last run failed:\*\*\s*\n\s*- `[^`]+` \(exit [1-9]/],
    ['an open question', /\*\*Open questions the agent asked:\*\*\s*\n\s*- \S/],
    ['that nothing was sent', /Nothing published/],
  ]) need(re.test(out(brief)), `step 1's output has no ${what}`);
  need((brief?.snapshot?.artifacts ?? []).length === 0, 'step 1 already shows artifacts in the space (the brief is reviewed before anything is sent)');
  // 2. In the space as a handoff from <user>/claude-code to codex.
  need(/^baton handoff --from-session\b.*--yes/.test(sent?.terminal?.command ?? ''), 'step 2 is not `baton handoff --from-session --yes`');
  const id = sent?.route?.artifact;
  const record = id ? sent?.records?.[id] : undefined;
  need(record?.name === 'handoff/main', 'step 2 does not open handoff/main');
  need(record?.author?.agent === 'claude-code' && Boolean(record?.author?.user), 'the handoff is not from <user>/claude-code');
  need(record?.to === 'codex', 'the handoff is not addressed to codex');
  need(Boolean(record?.tags?.includes('handoff') && record?.tags?.includes('session')), 'the handoff is not tagged handoff and session');
  need(/## Session brief/.test(String(replay.bodies?.[id] ?? '')), 'the handoff in the space carries no session brief');
  // 3. Codex resumes it: the AGENTS.md brief and the pickup.
  need(/^baton resume handoff\/main$/.test(resumed?.terminal?.command ?? ''), 'step 3 is not `baton resume handoff/main`');
  need(/# AGENTS\.md: handoff from a Claude Code session/.test(out(resumed)), "step 3's output has no AGENTS.md brief");
  need(/Acknowledged as \S+\/codex@/.test(out(resumed)), "step 3's output has no acknowledgement as <user>/codex");
  const acks = (id ? resumed?.records?.[id]?.acks : undefined) ?? [];
  need(acks.some((a) => a.by?.agent === 'codex'), 'step 3 shows no pickup by codex in the space');
  return problems;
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
  const story = findStoryProblems(dir);
  if (story.length) {
    console.error(`Story check failed for ${path.basename(path.resolve(dir))}:\n  ${story.join('\n  ')}`);
    process.exit(1);
  }
  if (existsSync(path.join(dir, 'replay.json'))) console.log('story check: ok (opens on the handoff: brief, sent to codex, resumed with AGENTS.md and the pickup)');
}
