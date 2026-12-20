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
// recorded from the real CLI on one machine with no hub: the brief the sender reviews (plan, files
// changed, a failing command, an open question; nothing kept), the handoff kept in the
// repository's .git/baton/ for codex, and Codex's `baton resume` in the same folder (in place,
// its AGENTS.md brief, the pickup recorded in the repository). Then the teammate story through a
// hub: the same handoff in the space from <user>/claude-code to a teammate's codex, and the
// teammate's `baton resume handoff/main` on another machine, picked up by codex in the space.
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
 * What is missing from the replay's story, as sentences (empty when it tells the handoff).
 * Checks the recorded data, not the page: the first three steps are the brief, the handoff and
 * the resume with no hub, each with the real command, its output and what the repository keeps
 * after it; the next two are the handoff to a teammate through a hub and the teammate's resume.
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
  const [brief, kept, resumed, toTeammate, teammate] = replay.steps ?? [];
  const out = (step) => String(step?.terminal?.output ?? '');
  const cmd = (step) => String(step?.terminal?.command ?? '');
  const store = (step) => String(step?.store?.output ?? '');
  // Story 1, no hub: each step has the repository's list and no gallery (nothing went to a space).
  [brief, kept, resumed].forEach((step, i) => {
    need(Boolean(step?.store) && /^baton resume --list$/.test(String(step?.store?.command ?? '')), `step ${i + 1} does not show what the repository keeps (baton resume --list)`);
    need(!step?.snapshot && !step?.records, `step ${i + 1} shows a space: the first story runs with no hub`);
  });
  // 1. The brief as the sender reviews it, before anything is kept.
  need(/^baton handoff --from-session\b/.test(cmd(brief)) && !/--yes/.test(cmd(brief)), 'step 1 is not `baton handoff --from-session` without --yes (the sender reviewing the brief)');
  for (const [what, re] of [
    ['the brief', /## Session brief/],
    ['a plan', /\*\*Plan\*\* \(from TodoWrite\)/],
    ['the files changed', /\*\*Files the session changed:\*\*/],
    ['a failing command', /\*\*Commands whose last run failed:\*\*\s*\n\s*- `[^`]+` \(exit [1-9]/],
    ['an open question', /\*\*Open questions the agent asked:\*\*\s*\n\s*- \S/],
    ['that nothing was kept', /Nothing handed off/],
  ]) need(re.test(out(brief)), `step 1's output has no ${what}`);
  need(/^No handoff in this repository yet/.test(store(brief)), 'step 1: the repository already keeps a handoff (the brief is reviewed first)');
  // 2. Kept in the repository, from <user>/claude-code to codex, with no hub.
  need(/^baton handoff --from-session\b.*--yes/.test(cmd(kept)), 'step 2 is not `baton handoff --from-session --yes`');
  need(/Handed off, in this repository \(no hub\): handoff\/main v1 .* by \S+\/claude-code@\S+ .*\| to: codex\b/.test(out(kept)), "step 2's output is not a handoff kept in the repository (no hub) from <user>/claude-code to codex");
  need(/\.git\/baton\//.test(out(kept)), "step 2's output does not say it is kept in .git/baton/");
  need(/^handoff\/main v1 .*\| to: codex \| waiting$/m.test(store(kept)), 'step 2: the repository does not list handoff/main v1 waiting for codex');
  // 3. Codex resumes it in the same folder: in place, the AGENTS.md brief, the pickup recorded.
  need(/^baton resume$/.test(cmd(resumed)), 'step 3 is not a bare `baton resume` (the README\'s second command)');
  need(/ in place\b/.test(out(resumed)) && /byte for byte/.test(out(resumed)), "step 3's output does not check the files in place, byte for byte");
  need(/# AGENTS\.md: handoff from a Claude Code session/.test(out(resumed)), "step 3's output has no AGENTS.md brief");
  need(/Pickup recorded as \S+\/codex@\S+ in this repository \(no hub\)/.test(out(resumed)), "step 3's output records no pickup as <user>/codex in the repository");
  need(/^handoff\/main v1 .*\| to: codex \| picked up by \S+\/codex@/m.test(store(resumed)), 'step 3: the repository does not list the pickup by codex');
  // Story 2: through a hub, to a teammate's codex on another machine.
  need(/^baton handoff --from-session\b.*--yes/.test(cmd(toTeammate)), 'step 4 is not `baton handoff --from-session --yes` (to a teammate, through a hub)');
  const id = toTeammate?.route?.artifact;
  const record = id ? toTeammate?.records?.[id] : undefined;
  need(record?.name === 'handoff/main', 'step 4 does not open handoff/main in the space');
  need(record?.author?.agent === 'claude-code' && Boolean(record?.author?.user), 'the hub handoff is not from <user>/claude-code');
  const [toUser, toAgent] = String(record?.to ?? '').split('/');
  need(toAgent === 'codex' && Boolean(toUser) && toUser !== record?.author?.user, "the hub handoff is not addressed to a teammate's codex (<user>/codex)");
  need(Boolean(record?.tags?.includes('handoff') && record?.tags?.includes('session')), 'the hub handoff is not tagged handoff and session');
  need(/## Session brief/.test(String(replay.bodies?.[id] ?? '')), 'the hub handoff carries no session brief');
  need(/^baton resume handoff\/main$/.test(cmd(teammate)), 'step 5 is not `baton resume handoff/main` (the teammate)');
  need(Boolean(teammate?.terminal?.machine) && teammate?.terminal?.machine !== record?.author?.machine, 'step 5 does not run on another machine label');
  need(/matches the sender's byte for byte/.test(out(teammate)), "step 5's output does not check the rebuilt files byte for byte");
  need(out(teammate).includes(`Acknowledged as ${toUser || '-'}/codex@`), "step 5's output has no acknowledgement as the teammate's codex");
  const acks = (id ? teammate?.records?.[id]?.acks : undefined) ?? [];
  need(acks.some((a) => a.by?.agent === 'codex' && a.by?.user === toUser), "step 5 shows no pickup by the teammate's codex in the space");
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
  if (existsSync(path.join(dir, 'replay.json'))) console.log('story check: ok (opens on the no-hub handoff: brief, kept in .git/baton for codex, resumed in place with AGENTS.md and the pickup; then to a teammate through a hub)');
}
