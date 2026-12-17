#!/usr/bin/env node
// Cost of a resumable handoff (`baton handoff` / `baton resume`) on a repository of a
// given size: capture the code state, render it, parse it back and rebuild it in a
// fresh clone, with the working-tree hash check. Git does the work; this measures it.
//   npm run build && node infra/bench-handoff.mjs [files] [changed] [commits] [new-files]
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { captureCodeState, parseHandoff, renderHandoff, resumeHandoff } from '../code/dist/handoff.js';

const FILES = Number(process.argv[2] ?? 2000);
const CHANGED = Number(process.argv[3] ?? 50);
const COMMITS = Number(process.argv[4] ?? 3);
const NEW = Number(process.argv[5] ?? 1);
const env = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'bench',
  GIT_AUTHOR_EMAIL: 'bench@example.invalid',
  GIT_COMMITTER_NAME: 'bench',
  GIT_COMMITTER_EMAIL: 'bench@example.invalid',
};
Object.assign(process.env, env);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();

const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-handoff-bench-'));
try {
  const origin = path.join(dir, 'origin.git');
  git(dir, 'init', '--quiet', '--bare', '-b', 'main', origin);
  const a = path.join(dir, 'a');
  git(dir, 'clone', '--quiet', origin, a);
  const line = 'export function f(x) { return x * 2; } // padding padding padding padding\n';
  for (let i = 0; i < FILES; i++) {
    const sub = path.join(a, `src/m${i % 40}`);
    await mkdir(sub, { recursive: true });
    await writeFile(path.join(sub, `f${i}.js`), line.repeat(40));
  }
  git(a, 'add', '-A');
  git(a, 'commit', '--quiet', '-m', 'base');
  git(a, 'push', '--quiet', '-u', 'origin', 'main');
  for (let c = 0; c < COMMITS; c++) {
    for (let i = 0; i < CHANGED; i++) await writeFile(path.join(a, `src/m${i % 40}`, `f${i}.js`), line.repeat(40) + `// commit ${c}\n`);
    git(a, 'commit', '--quiet', '-am', `step ${c}`);
  }
  for (let i = 0; i < CHANGED; i++) await writeFile(path.join(a, `src/m${i % 40}`, `f${i}.js`), line.repeat(40) + '// uncommitted\n');
  await mkdir(path.join(a, 'new'), { recursive: true });
  for (let i = 0; i < NEW; i++) await writeFile(path.join(a, 'new', `n${i}.md`), `new file ${i}\n`);
  const b = path.join(dir, 'b');
  git(dir, 'clone', '--quiet', origin, b);

  let t = performance.now();
  const captured = await captureCodeState(a);
  const capture = performance.now() - t;
  t = performance.now();
  const md = renderHandoff({ name: 'handoff/main', note: 'bench', captured });
  const parsed = parseHandoff(md);
  const roundTrip = performance.now() - t;
  t = performance.now();
  const res = await resumeHandoff(b, parsed, 'baton/main');
  const resume = performance.now() - t;
  console.log(`repo: ${FILES} files, ${COMMITS} unpushed commit(s) of ${CHANGED} files, ${CHANGED} changed and ${NEW} new uncommitted file(s)`);
  console.log(`artifact: ${(Buffer.byteLength(md) / 1024).toFixed(1)} KB markdown`);
  console.log(`capture ${capture.toFixed(0)} ms, render + parse ${roundTrip.toFixed(1)} ms, resume ${resume.toFixed(0)} ms; tree matches: ${res.matches}`);
  if (!res.matches) process.exitCode = 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
