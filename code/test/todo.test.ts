import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { renderBriefSection } from '../src/brief.js';
import type { SessionBrief } from '../src/brief.js';
import { handoffNote, renderHandoff } from '../src/handoff.js';
import type { CapturedState, CodeState } from '../src/handoff.js';
import { localDir } from '../src/local.js';
import type { LocalHandoff } from '../src/local.js';
import { TODO_LIMITS, buildTodo, noteNextSteps, renderTodo, runTodo } from '../src/todo.js';
import type { TodoReport, TodoResult } from '../src/todo.js';
import { LEAKS } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton todo`: every open next step across the handoffs still waiting in this repository's local
 * store — the brief's plan steps not completed and the note's "Next steps:" lines, grouped by
 * handoff. Unit cases build handoffs with `renderHandoff` / `renderBriefSection`; the CLI cases
 * drive the real binary with a scratch HOME and git repository.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-24T12:00:00.000Z');

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

function codeState(extra: Partial<CodeState> = {}): CodeState {
  return {
    v: 1,
    remote: '',
    branch: 'baton/for-bob',
    head: 'a'.repeat(40),
    base: 'a'.repeat(40),
    base_ref: '',
    commits: 0,
    tree: 'b'.repeat(40),
    files: ['src/app.ts'],
    skipped: [],
    ...extra,
  };
}

function captured(extra: Partial<CodeState> = {}): CapturedState {
  return { state: codeState(extra), commitsPatch: '', workPatch: '' };
}

function brief(extra: Partial<SessionBrief> = {}): SessionBrief {
  return {
    v: 1,
    agent: 'claude-code',
    session: '7a1b2c3d',
    prompts: 2,
    prompts_omitted: true,
    plan: [
      { step: 'Write the parser', status: 'completed' },
      { step: 'Wire the CLI', status: 'in_progress' },
      { step: 'Update the README', status: 'pending' },
    ],
    files: [{ path: 'src/app.ts', change: 'edited' }],
    files_outside: 0,
    failed: [],
    questions: [],
    commands: 3,
    tool_calls: 5,
    masked: 0,
    truncated: false,
    ...extra,
  };
}

function record(id: string, extra: Partial<LocalHandoff> = {}): LocalHandoff {
  return {
    v: 1,
    id,
    name: 'handoff/for-bob',
    version: 1,
    from: { user: 'alice', agent: 'claude-code', machine: 'a1' },
    created_at: '2026-12-24T10:00:00.000Z',
    tree: 'b'.repeat(40),
    branch: 'baton/for-bob',
    ...extra,
  };
}

/** A handoff markdown from renderHandoff. */
function handoffMd(opts: { note?: string; state?: CapturedState; brief?: SessionBrief | null } = {}): string {
  return renderHandoff({
    name: 'handoff/for-bob',
    note: opts.note ?? 'Implemented the parser and wired the CLI. Tests: 12 pass, 0 fail.',
    captured: opts.state ?? captured(),
    ...(opts.brief === null ? {} : { brief: opts.brief ?? brief() }),
  });
}

const H_NEW = 'lh_m1a2d20_00b001';
const H_OLD = 'lh_m1a2d19_00b002';

const NOTE_H1 = [
  'Implemented the parser and wired the CLI. Tests: 12 pass, 0 fail.',
  '',
  'Next steps:',
  '- Run the linter on the last handoff',
  '- [x] Push the branch',
  '- [ ] Tag the release',
].join('\n');

const NOTE_H2 = ['Fixed the flaky test. Tests: 40 pass.', '', '## Next steps', '1. Update the changelog', '2. Re-run CI'].join('\n');

// ---------------------------------------------------------------------------------------------
// Unit

test('noteNextSteps: bullets under Next steps:, ticked ones, headings, labels, inline and plain lines', () => {
  // Bullets under "Next steps:", with [x]/[ ] boxes.
  assert.deepEqual(noteNextSteps(NOTE_H1), [
    { text: 'Run the linter on the last handoff', done: false },
    { text: 'Push the branch', done: true },
    { text: 'Tag the release', done: false },
  ]);
  // A heading, a blank line, then a numbered list.
  assert.deepEqual(noteNextSteps(NOTE_H2), [
    { text: 'Update the changelog', done: false },
    { text: 'Re-run CI', done: false },
  ]);
  // Inline in a sentence: the one sentence after the colon.
  assert.deepEqual(noteNextSteps('Implemented the parser. Next steps: run the linter. Tests: 12 pass.'), [{ text: 'run the linter', done: false }]);
  assert.deepEqual(noteNextSteps('Next steps: run the linter.'), [{ text: 'run the linter', done: false }]);
  // Other labels lint counts: Next:, TODO:, To-do:, Remaining:, bold.
  assert.deepEqual(noteNextSteps('Next: review the diff\n- detail line'), [
    { text: 'review the diff', done: false },
  ]);
  assert.deepEqual(noteNextSteps('TODO:\n- fix the typo'), [{ text: 'fix the typo', done: false }]);
  assert.deepEqual(noteNextSteps('**To-do:** ship it'), [{ text: 'ship it', done: false }]);
  assert.deepEqual(noteNextSteps('Remaining:\n* write the docs'), [{ text: 'write the docs', done: false }]);
  assert.deepEqual(noteNextSteps('**TODO:**\n- [x] done thing\n- [X] other done thing\n- [~] in progress'), [
    { text: 'done thing', done: true },
    { text: 'other done thing', done: true },
    { text: 'in progress', done: false },
  ]);
  // Checkbox-only lines and unicode ticks.
  assert.deepEqual(noteNextSteps('Next steps:\n[x] bare ticked\n☑ unicode ticked\n☐ unicode open'), [
    { text: 'bare ticked', done: true },
    { text: 'unicode ticked', done: true },
    { text: 'unicode open', done: false },
  ]);
  // A blank line between list items keeps the list going; a plain paragraph after the label is one step.
  assert.deepEqual(noteNextSteps('Next steps:\n\n- first\n\n- second\n\nThat is all.'), [
    { text: 'first', done: false },
    { text: 'second', done: false },
  ]);
  assert.deepEqual(noteNextSteps('Next steps:\nrun the linter\nThen stop.'), [{ text: 'run the linter', done: false }]);
  // Prose that is not a next-steps list.
  assert.deepEqual(noteNextSteps('Implemented it. Tests: 12 pass.'), []);
  assert.deepEqual(noteNextSteps('Next week we ship the release.'), []);
  assert.deepEqual(noteNextSteps('Next steps are in the README.'), []);
  assert.deepEqual(noteNextSteps(''), []);
});

test('noteNextSteps: the brief section is not the note; the title and other sections are left out', () => {
  // A "Next steps:" line inside the session brief's goal is not read as a note line.
  const md = handoffMd({
    note: 'Implemented the parser. Tests: 12 pass.\n\nNext steps:\n- from the note',
    brief: brief({ goal: 'Do it\nNext steps:\n- not a note line' }),
  });
  assert.deepEqual(noteNextSteps(handoffNote(md)), [{ text: 'from the note', done: false }]);
  // The heading ends at the next heading or paragraph.
  assert.deepEqual(noteNextSteps('Next steps:\n- one\n- two\n\n## Notes\n- not a step'), [
    { text: 'one', done: false },
    { text: 'two', done: false },
  ]);
});

test('buildTodo: pending plan steps and note next steps, done excluded unless --all', () => {
  const inputs = [{ handoff: record(H_NEW), content: handoffMd({ note: NOTE_H1 }) }];

  const open = buildTodo(inputs, { now: NOW });
  assert.equal(open.handoffs.length, 1);
  assert.deepEqual(open.handoffs[0], {
    id: H_NEW,
    name: 'handoff/for-bob',
    state: 'waiting',
    ageDays: 0,
    steps: [
      { text: 'Wire the CLI', done: false, source: 'plan' },
      { text: 'Update the README', done: false, source: 'plan' },
      { text: 'Run the linter on the last handoff', done: false, source: 'note' },
      { text: 'Tag the release', done: false, source: 'note' },
    ],
  });
  assert.deepEqual(open.report, {
    handoffs: [
      {
        id: H_NEW,
        name: 'handoff/for-bob',
        state: 'waiting',
        ageDays: 0,
        steps: [
          { text: 'Wire the CLI', done: false },
          { text: 'Update the README', done: false },
          { text: 'Run the linter on the last handoff', done: false },
          { text: 'Tag the release', done: false },
        ],
      },
    ],
    total: 4,
    open: 4,
  });
  assert.deepEqual(Object.keys(open.report), ['handoffs', 'total', 'open']);
  assert.deepEqual(Object.keys(open.report.handoffs[0]!), ['id', 'name', 'state', 'ageDays', 'steps']);
  assert.deepEqual(Object.keys(open.report.handoffs[0]!.steps[0]!), ['text', 'done']);

  // The completed plan step and the ticked note step are excluded by default.
  const all = buildTodo(inputs, { now: NOW, all: true });
  assert.deepEqual(
    all.handoffs[0]!.steps.map((s) => [s.text, s.done, s.source]),
    [
      ['Write the parser', true, 'plan'],
      ['Wire the CLI', false, 'plan'],
      ['Update the README', false, 'plan'],
      ['Run the linter on the last handoff', false, 'note'],
      ['Push the branch', true, 'note'],
      ['Tag the release', false, 'note'],
    ],
  );
  assert.equal(all.report.total, 6);
  assert.equal(all.report.open, 4);
  assert.equal(all.report.handoffs[0]!.steps.length, 6);
  assert.equal(all.report.handoffs[0]!.steps[3]!.done, false);

  // renderTodo: one block per handoff, marker and source on each step, summary line.
  assert.equal(
    renderTodo(open),
    [
      'handoff/for-bob (id lh_m1a2d20_00b001) — waiting — today',
      '  [ ] Wire the CLI  (plan)',
      '  [ ] Update the README  (plan)',
      '  [ ] Run the linter on the last handoff  (note)',
      '  [ ] Tag the release  (note)',
      '',
      'Summary: 4 open steps across 1 handoff.',
    ].join('\n'),
  );
  assert.ok(renderTodo(all).includes('  [x] Write the parser  (plan)\n'));
  assert.ok(renderTodo(all).includes('  [x] Push the branch  (note)\n'));
  assert.ok(renderTodo(all).endsWith('Summary: 4 open steps across 1 handoff (2 done).'));
  noLeaks(renderTodo(all));
});

test('buildTodo: two handoffs newest first, notes without a brief, plan-only, picked-up and sent left out', () => {
  const newer = {
    handoff: record(H_NEW, { name: 'handoff/for-bob', created_at: '2026-12-24T10:00:00.000Z' }),
    content: handoffMd({ note: NOTE_H1 }),
  };
  const older = {
    handoff: record(H_OLD, { name: 'handoff/fix-tests', created_at: '2026-12-22T11:00:00.000Z' }),
    content: handoffMd({ note: NOTE_H2, brief: null }),
  };
  // Picked up (acked) and sent handoffs are not open: their steps are not listed.
  const picked = {
    handoff: record('lh_m1a2d18_00b003', {
      name: 'handoff/done',
      created_at: '2026-12-24T11:00:00.000Z',
      picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: '2026-12-24T11:30:00.000Z', note: 'on it' },
    }),
    content: handoffMd({ note: 'Next steps:\n- never shown' }),
  };
  const sent = {
    handoff: record('lh_m1a2d17_00b004', {
      name: 'handoff/sent',
      created_at: '2026-12-24T11:45:00.000Z',
      sent: { hub: 'https://hub.example', id: 'a1', name: 'handoff/sent', version: 1, at: '2026-12-24T11:50:00.000Z', by: { user: 'a', agent: 'c', machine: 'm' } },
    }),
    content: handoffMd({ note: 'Next steps:\n- never shown either' }),
  };
  // A waiting handoff with no steps at all is left out.
  const empty = {
    handoff: record('lh_m1a2d16_00b005', { name: 'handoff/empty', created_at: '2026-12-24T11:55:00.000Z' }),
    content: handoffMd({ note: 'Implemented it. Tests: 3 pass.', brief: brief({ plan: [{ step: 'Only step', status: 'completed' }] }) }),
  };

  const result = buildTodo([older, picked, newer, sent, empty], { now: NOW });
  assert.deepEqual(result.handoffs.map((h) => [h.id, h.name, h.state, h.ageDays]), [
    [H_NEW, 'handoff/for-bob', 'waiting', 0],
    [H_OLD, 'handoff/fix-tests', 'waiting', 2],
  ]);
  assert.deepEqual(result.handoffs[1]!.steps, [
    { text: 'Update the changelog', done: false, source: 'note' },
    { text: 'Re-run CI', done: false, source: 'note' },
  ]);
  assert.equal(result.report.total, 6);
  assert.equal(result.report.open, 6);
  assert.equal(
    renderTodo(result),
    [
      'handoff/for-bob (id lh_m1a2d20_00b001) — waiting — today',
      '  [ ] Wire the CLI  (plan)',
      '  [ ] Update the README  (plan)',
      '  [ ] Run the linter on the last handoff  (note)',
      '  [ ] Tag the release  (note)',
      '',
      'handoff/fix-tests (id lh_m1a2d19_00b002) — waiting — 2 days old',
      '  [ ] Update the changelog  (note)',
      '  [ ] Re-run CI  (note)',
      '',
      'Summary: 6 open steps across 2 handoffs.',
    ].join('\n'),
  );

  // The all-completed handoff shows up only with --all, with a 0 open summary.
  const allDone = buildTodo([empty], { now: NOW, all: true });
  assert.equal(allDone.report.total, 1);
  assert.equal(allDone.report.open, 0);
  assert.equal(allDone.handoffs[0]!.steps[0]!.done, true);
  assert.match(renderTodo(allDone), /^Summary: 0 open steps across 1 handoff \(1 done\)\.$/m);
});

test('buildTodo: a note step that repeats a plan step is listed once; all-completed plans still show note steps', () => {
  const repeated = handoffMd({
    note: 'Implemented it. Tests: 2 pass.\n\nNext steps:\n- Wire the CLI\n- Ship it',
    brief: brief({ plan: [{ step: 'Wire the CLI', status: 'pending' }, { step: 'Write the parser', status: 'completed' }] }),
  });
  const r = buildTodo([{ handoff: record(H_NEW), content: repeated }], { now: NOW });
  assert.deepEqual(r.handoffs[0]!.steps.map((s) => [s.text, s.source]), [
    ['Wire the CLI', 'plan'],
    ['Ship it', 'note'],
  ]);

  // Every plan step completed, nothing ticked in the note: the note's "Next steps:" are the list.
  const donePlan = handoffMd({
    note: 'All done. Tests: 5 pass.\n\nNext steps:\n- [ ] Hand off to Bob',
    brief: brief({ plan: [{ step: 'Only step', status: 'completed' }] }),
  });
  const r2 = buildTodo([{ handoff: record(H_NEW), content: donePlan }], { now: NOW });
  assert.deepEqual(r2.handoffs[0]!.steps.map((s) => [s.text, s.done, s.source]), [['Hand off to Bob', false, 'note']]);
  const r3 = buildTodo([{ handoff: record(H_NEW), content: donePlan }], { now: NOW, all: true });
  assert.deepEqual(r3.handoffs[0]!.steps.map((s) => [s.text, s.done, s.source]), [
    ['Only step', true, 'plan'],
    ['Hand off to Bob', false, 'note'],
  ]);
});

test('renderTodo: empty list prints No open next steps.; nothing to list in the default or --all', () => {
  const empty: TodoResult = { report: { handoffs: [], total: 0, open: 0 }, handoffs: [] };
  assert.equal(renderTodo(empty), 'No open next steps.');
  // A handoff with only ticked note steps: nothing by default, shown with --all.
  const content = handoffMd({ note: 'Done. Tests: 1 pass.\n\nNext steps:\n- [x] Ticked only', brief: null });
  const open = buildTodo([{ handoff: record(H_NEW), content }], { now: NOW });
  assert.deepEqual(open.report, { handoffs: [], total: 0, open: 0 });
  assert.equal(renderTodo(open), 'No open next steps.');
  const all = buildTodo([{ handoff: record(H_NEW), content }], { now: NOW, all: true });
  assert.equal(all.report.total, 1);
  assert.equal(all.report.open, 0);
  assert.equal(renderTodo(all).includes('  [x] Ticked only  (note)'), true);
  assert.ok(TODO_LIMITS.step > 0 && TODO_LIMITS.name > 0 && TODO_LIMITS.id > 0);
});

test('masking: secrets and home folders in ids, names and steps never reach the output', async () => {
  const secret = LEAKS[7]!; // ghp_LEAK...
  const note = `Implemented it with ${secret}. Tests: 2 pass.\n\nNext steps:\n- Deploy with password=hunter2 from /Users/me/app with ${secret}\n- [x] Rotate token=${secret}`;
  const content = handoffMd({
    note,
    brief: brief({
      plan: [
        { step: `Fix ${secret} in /Users/me/app`, status: 'pending' },
        { step: 'Done', status: 'completed' },
      ],
    }),
  });
  const inputs = [{ handoff: record(secret, { name: `handoff/${secret}` }), content }];
  const r = buildTodo(inputs, { now: NOW, all: true });
  assert.equal(r.handoffs[0]!.id, 'gh_***');
  assert.equal(r.handoffs[0]!.name, 'handoff/gh_***');
  assert.equal(r.handoffs[0]!.steps[0]!.text, 'Fix gh_*** in ~/app');
  assert.equal(r.handoffs[0]!.steps[1]!.text, 'Done');
  assert.equal(r.handoffs[0]!.steps[2]!.text, 'Deploy with password=*** from ~/app with gh_***');
  const text = renderTodo(r);
  noLeaks(text);
  noLeaks(JSON.stringify(r.report));
  assert.ok(!text.includes('/Users/me'));
  assert.ok(!text.includes('hunter2'));
  assert.ok(!JSON.stringify(r.report).includes('/Users/me'));
  assert.ok(!JSON.stringify(r.report).includes('hunter2'));

  // Through runTodo: a waiting handoff in the store with the secret in its name, note and plan.
  const repo = await gitRepo('baton-todo-mask-');
  try {
    await writePair(repo, record('lh_m1a2d10_00b009', { name: `handoff/${secret}` }), content);
    const res = await runTodo(repo, { now: NOW });
    assert.equal(res.handoffs[0]!.id, 'lh_m1a2d10_00b009');
    assert.equal(res.handoffs[0]!.name, 'handoff/gh_***');
    noLeaks(renderTodo(res));
    noLeaks(JSON.stringify(res.report));
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('runTodo over the store: waiting handoffs only, missing content skipped, empty folders and --space', async () => {
  const repo = await gitRepo('baton-todo-unit-');
  const plain = await scratch('baton-todo-plain-');
  try {
    // Not a handoff yet: an empty store.
    const none = await runTodo(repo, { now: NOW });
    assert.deepEqual(none.report, { handoffs: [], total: 0, open: 0 });
    assert.equal(renderTodo(none), 'No open next steps.');

    await writePair(repo, record(H_NEW, { created_at: '2026-12-24T10:00:00.000Z' }), handoffMd({ note: NOTE_H1 }));
    await writePair(repo, record(H_OLD, { name: 'handoff/fix-tests', created_at: '2026-12-22T11:00:00.000Z' }), handoffMd({ note: NOTE_H2, brief: null }));
    // A waiting record with no content file: no steps, left out.
    const dir = await localDir(repo);
    await writeFile(
      path.join(dir, 'lh_m1a2d15_00b006.json'),
      JSON.stringify(record('lh_m1a2d15_00b006', { name: 'handoff/no-md', created_at: '2026-12-24T11:00:00.000Z' }), null, 2) + '\n',
    );
    // Unrelated files and a picked-up handoff the store may hold: never listed.
    await writeFile(path.join(dir, 'notes.json'), '{"v":1}\n');
    await writeFile(path.join(dir, 'lh_not_an_id.md'), 'Next steps:\n- nope\n');
    await writePair(
      repo,
      record('lh_m1a2d14_00b007', { name: 'handoff/acked', created_at: '2026-12-24T11:30:00.000Z', picked_up: { by: { user: 'b', agent: 'codex', machine: 'm' }, at: '2026-12-24T11:31:00.000Z', note: '' } }),
      handoffMd({ note: 'Next steps:\n- already taken' }),
    );

    const res = await runTodo(repo, { now: NOW });
    assert.deepEqual(res.handoffs.map((h) => h.id), [H_NEW, H_OLD]);
    assert.equal(res.report.total, 6);
    assert.equal(res.report.open, 6);
    assert.equal(res.report.handoffs[0]!.state, 'waiting');

    // --all includes the completed plan step and the ticked note step.
    const all = await runTodo(repo, { now: NOW, all: true });
    assert.equal(all.report.total, 8);
    assert.equal(all.report.open, 6);
    assert.equal(renderTodo(all).includes('Summary: 6 open steps across 2 handoffs (2 done).'), true);

    // --space: only "local" is accepted.
    assert.equal((await runTodo(repo, { space: 'local' })).report.total, 6);
    await assert.rejects(
      () => runTodo(repo, { space: 'team' }),
      /^Error: Unknown space "team": baton todo only reads this repository's local store \(space "local"\); it never touches a hub, another space or another machine\.$/,
    );

    // Empty store: not a git folder, a git folder with no handoffs, a missing folder.
    assert.deepEqual((await runTodo(plain)).report, { handoffs: [], total: 0, open: 0 });
    assert.deepEqual((await runTodo(path.join(plain, 'does-not-exist'))).report, { handoffs: [], total: 0, open: 0 });
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(plain, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// Real CLI

let dir = '';
let home = '';
let repo = '';
let other = '';
let empty = '';
const H1 = 'lh_m1a2e20_00c001';
const H2 = 'lh_m1a2e19_00c002';
const H_ACKED = 'lh_m1a2e18_00c003';

function env(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CODEX_') || k.startsWith('CLAUDE') || k.startsWith('GIT_') || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME: home,
    USERPROFILE: home,
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'alice',
    GIT_AUTHOR_EMAIL: 'alice@example.invalid',
    GIT_COMMITTER_NAME: 'alice',
    GIT_COMMITTER_EMAIL: 'alice@example.invalid',
    ...extra,
  };
}

function baton(args: string[], cwd = repo, extra: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(extra), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-todo-cli-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  other = path.join(dir, 'elsewhere');
  empty = path.join(dir, 'empty');
  for (const d of [home, repo, other, empty]) await mkdir(d, { recursive: true });
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'commit', '--allow-empty', '--quiet', '-m', 'init');
  // Created relative to the real clock: the newest handoff today, the older one two days ago.
  await writePair(
    repo,
    record(H1, { name: 'handoff/for-bob', created_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() }),
    handoffMd({ note: NOTE_H1 }),
  );
  await writePair(
    repo,
    record(H2, { name: 'handoff/fix-tests', created_at: new Date(Date.now() - (2 * DAY + 60 * 60 * 1000)).toISOString() }),
    handoffMd({ note: NOTE_H2, brief: null }),
  );
  await writePair(
    repo,
    record(H_ACKED, { name: 'handoff/acked', created_at: new Date(Date.now() - 30 * 60 * 1000).toISOString(), picked_up: { by: { user: 'bob', agent: 'codex', machine: 'b1' }, at: new Date().toISOString(), note: 'taking it' } }),
    handoffMd({ note: 'Next steps:\n- already picked up' }),
  );
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: todo prints open steps grouped by handoff; --all adds done ones; --json has the documented shape', async () => {
  const beforeBytes = await readFile(path.join(await localDir(repo), `${H1}.json`));
  const beforeMd = await readFile(path.join(await localDir(repo), `${H1}.md`));
  const beforeStatus = git(repo, 'status', '--porcelain');

  const text = await baton(['todo']);
  assert.equal(text.code, 0, text.stderr);
  assert.equal(text.stderr, '');
  const lines = text.stdout.trimEnd().split('\n');
  assert.match(lines[0]!, new RegExp(`^handoff/for-bob \\(id ${H1}\\) — waiting — today$`));
  assert.equal(lines[1], '  [ ] Wire the CLI  (plan)');
  assert.equal(lines[2], '  [ ] Update the README  (plan)');
  assert.equal(lines[3], '  [ ] Run the linter on the last handoff  (note)');
  assert.equal(lines[4], '  [ ] Tag the release  (note)');
  assert.equal(lines[5], '');
  assert.equal(lines[6], `handoff/fix-tests (id ${H2}) — waiting — 2 days old`);
  assert.equal(lines[7], '  [ ] Update the changelog  (note)');
  assert.equal(lines[8], '  [ ] Re-run CI  (note)');
  assert.equal(lines[9], '');
  assert.equal(lines[10], 'Summary: 6 open steps across 2 handoffs.');
  assert.equal(lines.length, 11);
  noLeaks(text.stdout);

  // --all also lists the completed plan step and the ticked note step.
  const all = await baton(['todo', '--all']);
  assert.equal(all.code, 0, all.stderr);
  assert.ok(all.stdout.includes('  [x] Write the parser  (plan)\n'));
  assert.ok(all.stdout.includes('  [x] Push the branch  (note)\n'));
  assert.ok(all.stdout.includes('Summary: 6 open steps across 2 handoffs (2 done).\n'), all.stdout);
  assert.ok(!all.stdout.includes('already picked up'), all.stdout);

  const json = await baton(['todo', '--json']);
  assert.equal(json.code, 0, json.stderr);
  assert.equal(json.stderr, '');
  const parsed = JSON.parse(json.stdout) as TodoReport;
  assert.deepEqual(Object.keys(parsed), ['handoffs', 'total', 'open']);
  assert.equal(parsed.total, 6);
  assert.equal(parsed.open, 6);
  assert.deepEqual(parsed.handoffs.map((h) => h.id), [H1, H2]);
  assert.deepEqual(Object.keys(parsed.handoffs[0]!), ['id', 'name', 'state', 'ageDays', 'steps']);
  assert.equal(parsed.handoffs[0]!.name, 'handoff/for-bob');
  assert.equal(parsed.handoffs[0]!.state, 'waiting');
  assert.equal(parsed.handoffs[0]!.ageDays, 0);
  assert.equal(parsed.handoffs[1]!.ageDays, 2);
  assert.deepEqual(parsed.handoffs[0]!.steps, [
    { text: 'Wire the CLI', done: false },
    { text: 'Update the README', done: false },
    { text: 'Run the linter on the last handoff', done: false },
    { text: 'Tag the release', done: false },
  ]);
  for (const s of parsed.handoffs[0]!.steps) assert.deepEqual(Object.keys(s), ['text', 'done']);
  noLeaks(json.stdout);

  const jsonAll = await baton(['todo', '--all', '--json']);
  assert.equal(jsonAll.code, 0, jsonAll.stderr);
  const parsedAll = JSON.parse(jsonAll.stdout) as TodoReport;
  assert.equal(parsedAll.total, 8);
  assert.equal(parsedAll.open, 6);
  assert.deepEqual(parsedAll.handoffs[0]!.steps.map((s) => s.done), [true, false, false, false, true, false]);

  // Read-only: the store and the working tree are untouched.
  assert.equal(git(repo, 'status', '--porcelain'), beforeStatus);
  assert.deepEqual(await readFile(path.join(await localDir(repo), `${H1}.json`)), beforeBytes);
  assert.deepEqual(await readFile(path.join(await localDir(repo), `${H1}.md`)), beforeMd);
});

test('CLI: empty store prints No open next steps. and exits 0; --repo, --space and errors', async () => {
  const emptyText = await baton(['todo'], empty);
  assert.equal(emptyText.code, 0, emptyText.stderr);
  assert.equal(emptyText.stderr, '');
  assert.equal(emptyText.stdout, 'No open next steps.\n');

  const emptyJson = await baton(['todo', '--json'], empty);
  assert.equal(emptyJson.code, 0, emptyJson.stderr);
  assert.deepEqual(JSON.parse(emptyJson.stdout), { handoffs: [], total: 0, open: 0 });

  // A missing --repo folder is empty too.
  const noDir = await baton(['todo', '--repo', path.join(empty, 'missing')], other);
  assert.equal(noDir.code, 0, noDir.stderr);
  assert.equal(noDir.stdout, 'No open next steps.\n');

  // --repo from another folder reads that repository's store.
  const viaRepo = await baton(['todo', '--repo', repo], other);
  assert.equal(viaRepo.code, 0, viaRepo.stderr);
  assert.ok(viaRepo.stdout.includes('Summary: 6 open steps across 2 handoffs.'), viaRepo.stdout);
  const viaRepoJson = await baton(['todo', '--repo', repo, '--json'], other);
  assert.equal(viaRepoJson.code, 0, viaRepoJson.stderr);
  assert.deepEqual((JSON.parse(viaRepoJson.stdout) as TodoReport).handoffs.map((h) => h.id), [H1, H2]);

  // --space: only "local" is accepted.
  const local = await baton(['todo', '--space', 'local'], empty);
  assert.equal(local.code, 0, local.stderr);
  const badSpace = await baton(['todo', '--space', 'team'], empty);
  assert.equal(badSpace.code, 1);
  assert.equal(badSpace.stdout, '');
  assert.equal(
    badSpace.stderr.trimEnd(),
    'baton: Unknown space "team": baton todo only reads this repository\'s local store (space "local"); it never touches a hub, another space or another machine.',
  );

  // --help lists the command, its flags and the JSON shape.
  const help = await baton(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /^  todo\s+every open next step across the handoffs/m);
  assert.ok(help.stdout.includes('[--space S] [--repo DIR] [--json] [--all]'), help.stdout);
  assert.ok(help.stdout.includes('[--json: { handoffs: [{ id, name, state, ageDays, steps: [{ text, done }] }], total, open }]'), help.stdout);
});

test('CLI: todo masks secrets in ids, names and steps', async () => {
  const secret = LEAKS[7]!;
  const repo2 = await scratch('baton-todo-cli-mask-');
  try {
    git(repo2, 'init', '--quiet', '-b', 'main');
    await writePair(
      repo2,
      record('lh_m1a2e10_00c010', { name: `handoff/${secret}`, created_at: new Date().toISOString() }),
      handoffMd({ note: `Done with ${secret}. Tests: 1 pass.\n\nNext steps:\n- Deploy with password=hunter2 from /Users/me/app with ${secret}` }),
    );
    for (const args of [['todo'], ['todo', '--json'], ['todo', '--all']]) {
      const r = await baton(args, repo2);
      assert.equal(r.code, 0, r.stderr);
      noLeaks(r.stdout);
      assert.ok(!r.stdout.includes('/Users/me'), r.stdout);
      assert.ok(!r.stdout.includes('hunter2'), r.stdout);
    }
    const text = await baton(['todo'], repo2);
    assert.ok(text.stdout.includes('handoff/gh_*** (id lh_m1a2e10_00c010)'), text.stdout);
    assert.ok(text.stdout.includes('[ ] Deploy with password=*** from ~/app with gh_***  (note)'), text.stdout);
    const json = await baton(['todo', '--json'], repo2);
    assert.equal((JSON.parse(json.stdout) as TodoReport).handoffs[0]!.name, 'handoff/gh_***');
  } finally {
    await rm(repo2, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// Helpers

async function scratch(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
}

async function gitRepo(prefix: string): Promise<string> {
  const root = await scratch(prefix);
  execFileSync('git', ['init', '--quiet', '-b', 'main', root], { cwd: root, stdio: 'ignore' });
  return root;
}

async function writePair(repoDir: string, h: LocalHandoff, content: string): Promise<{ json: string; md: string }> {
  const d = await localDir(repoDir);
  await mkdir(d, { recursive: true });
  const json = path.join(d, `${h.id}.json`);
  const md = path.join(d, `${h.id}.md`);
  await writeFile(json, JSON.stringify(h, null, 2) + '\n');
  await writeFile(md, content);
  return { json, md };
}
