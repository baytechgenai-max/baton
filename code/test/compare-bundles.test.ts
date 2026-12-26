import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { BUNDLE_FORMAT, BUNDLE_LIMITS, BUNDLE_VERSION, bundleChecksum, makeBundle, serializeBundle } from '../src/bundle.js';
import type { BundleRecord, HandoffBundle } from '../src/bundle.js';
import { COMPARE_BUNDLES_LIMITS, compareBundles, readCompareFile, renderCompareBundles } from '../src/compare-bundles.js';
import type { SessionRecord } from '../src/session.js';
import { LEAKS } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton compare-bundles`: read and validate two exported bundles, then list what differs between
 * their session records (session meta, prompts, files touched, plan steps, commands, open
 * questions, commits); identical records are "identical content" whatever the export metadata.
 * Unit cases build bundles directly; the CLI cases drive the real binary in a scratch folder.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const ROOT = '/Users/me/app';
const SESSION = '7a1b2c3d-0000-4000-8000-00000000abcd';
const NOW = new Date('2026-12-23T01:02:03.000Z');
const LATER = new Date('2026-12-24T05:06:07.000Z');

function record(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    agent: 'claude-code',
    id: SESSION,
    cwd: ROOT,
    start: Date.parse('2026-12-19T09:00:00.000Z'),
    end: Date.parse('2026-12-19T09:05:00.000Z'),
    prompts: ['Add the compare command', 'Now add tests'],
    plan: [
      { step: 'Read the bundle code', status: 'completed' },
      { step: 'Add the CLI command', status: 'in_progress' },
      { step: 'Write tests', status: 'pending' },
    ],
    planTool: 'TodoWrite',
    files: new Map([
      ['src/a.ts', 'edited'],
      ['src/b.ts', 'created'],
    ]),
    commands: [{ command: 'npm test', failed: false, exit: 0 }],
    questions: ['Should compare-bundles live under bundles?'],
    toolCalls: 7,
    commits: ['abc1234 add compare-bundles'],
    ...overrides,
  };
}

const bundleOf = (rec: SessionRecord = record(), now: Date = NOW): HandoffBundle => makeBundle(rec, { cwd: ROOT, now });

/** Recompute the checksum after editing a bundle, so validation passes and the raw fields get compared. */
const resign = (b: Omit<HandoffBundle, 'checksum'>): HandoffBundle => ({ ...b, checksum: bundleChecksum(b) });

function rawBundle(rec: BundleRecord, extra: Partial<Pick<HandoffBundle, 'created_at'>> = {}): HandoffBundle {
  const body: Omit<HandoffBundle, 'checksum'> = {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    created_at: '2026-12-23T01:00:00.000Z',
    masked: 0,
    truncated: false,
    record: rec,
    ...extra,
  };
  return resign(body);
}

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

test('two exports of the same record are identical content whatever the export metadata', () => {
  const a = bundleOf(record(), NOW);
  const b = bundleOf(record(), LATER);
  assert.notEqual(a.created_at, b.created_at);
  assert.notEqual(a.checksum, b.checksum);
  const cmp = compareBundles(a, b, { a: 'a.baton.json', b: 'b.baton.json' });
  assert.deepEqual(Object.keys(cmp), ['a', 'b', 'same', 'differences']);
  assert.equal(cmp.a, 'a.baton.json');
  assert.equal(cmp.b, 'b.baton.json');
  assert.equal(cmp.same, true);
  assert.deepEqual(cmp.differences, []);

  const text = renderCompareBundles(cmp);
  assert.match(text, /^baton compare-bundles: a\.baton\.json vs b\.baton\.json$/m);
  assert.ok(text.includes('identical content'), text);
  assert.ok(text.includes('export metadata'), text);

  // The same bundle twice, and two makeBundle outputs with different masked/truncated counts
  // (metadata only): still identical.
  assert.equal(compareBundles(a, a).same, true);
  const body = { ...a, masked: 99, truncated: true } as Omit<HandoffBundle, 'checksum'>;
  assert.equal(compareBundles(a, resign(body)).same, true);

  // Names in the result are masked and capped.
  const named = compareBundles(a, b, { a: `/Users/me/${'x'.repeat(COMPARE_BUNDLES_LIMITS.file * 2)}`, b: '' });
  assert.ok(named.a.startsWith('~/xx'), named.a);
  assert.ok(named.a.length <= COMPARE_BUNDLES_LIMITS.file, String(named.a.length));
  assert.equal(named.b, '');
});

test('one prompt and one file changed: the differences list them', () => {
  const a = bundleOf(
    record({
      files: new Map([
        ['src/a.ts', 'edited'],
        ['src/b.ts', 'created'],
      ]),
    }),
  );
  const b = bundleOf(
    record({
      prompts: ['Add the compare command', 'Now add tests and docs'],
      files: new Map([
        ['src/a.ts', 'edited'],
        ['src/b.ts', 'deleted'],
      ]),
    }),
  );
  const cmp = compareBundles(a, b, { a: 'a.baton.json', b: 'b.baton.json' });
  assert.equal(cmp.same, false);
  assert.deepEqual(cmp.differences, [
    { field: 'prompts.only_a', a: 'Now add tests', b: null },
    { field: 'prompts.only_b', a: null, b: 'Now add tests and docs' },
    { field: 'files.changed', a: { path: 'src/b.ts', change: 'created' }, b: { path: 'src/b.ts', change: 'deleted' } },
  ]);
  assert.deepEqual(Object.keys(cmp.differences[0]!), ['field', 'a', 'b']);

  const text = renderCompareBundles(cmp);
  assert.match(text, /^Differences in the session record \(3; - only in A, \+ only in B, ~ changed\):$/m);
  assert.match(text, /^  prompts\.only_a\s+- Now add tests$/m);
  assert.match(text, /^  prompts\.only_b\s+\+ Now add tests and docs$/m);
  assert.match(text, /^  files\.changed\s+~ src\/b\.ts: created in A, deleted in B$/m);
  assert.match(text, /^Summary: 3 differences\.$/m);
});

test('every kind of difference is reported in a fixed order with A/B values', () => {
  const a = bundleOf(record());
  const b = bundleOf(
    record({
      agent: 'codex',
      id: '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001',
      cwd: '/Users/a/other',
      start: Date.parse('2026-12-20T10:00:00.000Z'),
      end: Date.parse('2026-12-20T10:30:00.000Z'),
      prompts: ['Add the compare command', 'A prompt only B has'],
      plan: [
        { step: 'Read the bundle code', status: 'completed' },
        { step: 'Add the CLI command', status: 'completed' },
        { step: 'A step only B has', status: 'pending' },
      ],
      planTool: 'update_plan',
      files: new Map([
        ['src/a.ts', 'deleted'],
        ['src/c.ts', 'created'],
      ]),
      commands: [
        { command: 'npm test', failed: true, exit: 1 },
        { command: 'git status', failed: false, exit: 0 },
      ],
      questions: ['A question only B has'],
      toolCalls: 9,
      commits: ['def5678 another commit'],
    }),
  );
  const cmp = compareBundles(a, b, { a: 'a.baton.json', b: 'b.baton.json' });
  assert.equal(cmp.same, false);
  assert.deepEqual(
    cmp.differences.map((d) => d.field),
    [
      'id',
      'agent',
      'cwd',
      'start',
      'end',
      'tool_calls',
      'plan_tool',
      'prompts.only_a',
      'prompts.only_b',
      'files.changed',
      'files.only_a',
      'files.only_b',
      'plan.changed',
      'plan.only_a',
      'plan.only_b',
      'commands.changed',
      'commands.only_b',
      'questions.only_a',
      'questions.only_b',
      'commits.only_a',
      'commits.only_b',
    ],
  );
  const diff = (field: string): { a: unknown; b: unknown } => cmp.differences.find((d) => d.field === field)!;
  assert.equal(diff('id').a, SESSION);
  assert.equal(diff('id').b, '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001');
  assert.deepEqual(diff('agent'), { field: 'agent', a: 'claude-code', b: 'codex' });
  assert.deepEqual(diff('cwd'), { field: 'cwd', a: '~/app', b: '~/other' });
  assert.equal(diff('start').a, '2026-12-19T09:00:00.000Z');
  assert.equal(diff('end').b, '2026-12-20T10:30:00.000Z');
  assert.deepEqual(diff('tool_calls'), { field: 'tool_calls', a: 7, b: 9 });
  assert.deepEqual(diff('plan_tool'), { field: 'plan_tool', a: 'TodoWrite', b: 'update_plan' });
  assert.deepEqual(diff('files.changed'), { field: 'files.changed', a: { path: 'src/a.ts', change: 'edited' }, b: { path: 'src/a.ts', change: 'deleted' } });
  assert.deepEqual(diff('files.only_a'), { field: 'files.only_a', a: { path: 'src/b.ts', change: 'created' }, b: null });
  assert.deepEqual(diff('files.only_b'), { field: 'files.only_b', a: null, b: { path: 'src/c.ts', change: 'created' } });
  assert.deepEqual(diff('plan.changed'), {
    field: 'plan.changed',
    a: { step: 'Add the CLI command', status: 'in_progress' },
    b: { step: 'Add the CLI command', status: 'completed' },
  });
  assert.deepEqual(diff('plan.only_a'), { field: 'plan.only_a', a: { step: 'Write tests', status: 'pending' }, b: null });
  assert.deepEqual(diff('plan.only_b'), { field: 'plan.only_b', a: null, b: { step: 'A step only B has', status: 'pending' } });
  assert.deepEqual(diff('commands.changed'), {
    field: 'commands.changed',
    a: { command: 'npm test', failed: false, exit: 0 },
    b: { command: 'npm test', failed: true, exit: 1 },
  });
  assert.deepEqual(diff('commands.only_b'), { field: 'commands.only_b', a: null, b: { command: 'git status', failed: false, exit: 0 } });
  assert.deepEqual(diff('questions.only_a'), { field: 'questions.only_a', a: 'Should compare-bundles live under bundles?', b: null });
  assert.deepEqual(diff('questions.only_b'), { field: 'questions.only_b', a: null, b: 'A question only B has' });
  assert.deepEqual(diff('commits.only_a'), { field: 'commits.only_a', a: 'abc1234 add compare-bundles', b: null });
  assert.deepEqual(diff('commits.only_b'), { field: 'commits.only_b', a: null, b: 'def5678 another commit' });

  const text = renderCompareBundles(cmp);
  assert.match(text, /^  agent\s+A: Claude Code \(claude-code\)  B: Codex \(codex\)$/m);
  assert.match(text, /^  cwd\s+A: ~\/app  B: ~\/other$/m);
  assert.match(text, /^  start\s+A: 2026-12-19T09:00:00\.000Z  B: 2026-12-20T10:00:00\.000Z$/m);
  assert.match(text, /^  files\.only_a\s+- src\/b\.ts \(created\)$/m);
  assert.match(text, /^  files\.only_b\s+\+ src\/c\.ts \(created\)$/m);
  assert.match(text, /^  plan\.only_a\s+- \[ \] Write tests$/m);
  assert.match(text, /^  plan\.only_b\s+\+ \[ \] A step only B has$/m);
  assert.match(text, /^  plan\.changed\s+~ Add the CLI command: in progress in A, completed in B$/m);
  assert.match(text, /^  commands\.changed\s+~ npm test: ok, exit 0 in A, failed, exit 1 in B$/m);
  assert.match(text, /^  commands\.only_b\s+\+ git status \(ok, exit 0\)$/m);
  assert.match(text, /^Summary: 21 differences\.$/m);
});

test('prompts added or removed report the count, and the same prompts in another order report order', () => {
  const a = bundleOf(record());
  const added = compareBundles(a, bundleOf(record({ prompts: ['Add the compare command', 'Now add tests', 'Extra prompt'] })));
  assert.deepEqual(added.differences, [
    { field: 'prompts.count', a: 2, b: 3 },
    { field: 'prompts.only_b', a: null, b: 'Extra prompt' },
  ]);
  const removed = compareBundles(a, bundleOf(record({ prompts: ['Add the compare command'] })));
  assert.deepEqual(removed.differences, [
    { field: 'prompts.count', a: 2, b: 1 },
    { field: 'prompts.only_a', a: 'Now add tests', b: null },
  ]);
  const reordered = compareBundles(a, bundleOf(record({ prompts: ['Now add tests', 'Add the compare command'] })));
  assert.deepEqual(reordered.differences, [
    { field: 'prompts.order', a: ['Add the compare command', 'Now add tests'], b: ['Now add tests', 'Add the compare command'] },
  ]);
  assert.match(renderCompareBundles(reordered), /^  prompts\.order\s+same prompts in a different order$/m);
});

test('plan order, duplicate-free sets and command outcomes', () => {
  const a = bundleOf(
    record({
      plan: [
        { step: 'One', status: 'pending' },
        { step: 'Two', status: 'completed' },
      ],
      commands: [{ command: 'sleep 5', failed: false, unrecorded: true }],
      questions: ['q1', 'q1', 'q2'],
      commits: ['c1', 'c2'],
    }),
  );
  const reordered = compareBundles(
    a,
    bundleOf(
      record({
        plan: [
          { step: 'Two', status: 'completed' },
          { step: 'One', status: 'pending' },
        ],
        commands: [{ command: 'sleep 5', failed: false, unrecorded: true }],
        questions: ['q2', 'q1'],
        commits: ['c2', 'c1'],
      }),
    ),
  );
  assert.deepEqual(reordered.differences, [
    {
      field: 'plan.order',
      a: [
        { step: 'One', status: 'pending' },
        { step: 'Two', status: 'completed' },
      ],
      b: [
        { step: 'Two', status: 'completed' },
        { step: 'One', status: 'pending' },
      ],
    },
  ]);
  assert.match(renderCompareBundles(reordered), /^  plan\.order\s+same steps in a different order$/m);

  const outcomes = compareBundles(
    a,
    bundleOf(record({ plan: a.record.plan, commands: [{ command: 'sleep 5', failed: false, exit: 0 }], questions: ['q1', 'q2'], commits: ['c1', 'c2'] })),
  );
  assert.deepEqual(outcomes.differences, [
    {
      field: 'commands.changed',
      a: { command: 'sleep 5', failed: false, unrecorded: true },
      b: { command: 'sleep 5', failed: false, exit: 0 },
    },
  ]);
  assert.match(renderCompareBundles(outcomes), /^  commands\.changed\s+~ sleep 5: outcome not recorded in A, ok, exit 0 in B$/m);
});

test('a record whose optional fields are missing shows (none) and an added command/commit is only in B', () => {
  const bare: BundleRecord = {
    id: 'bare',
    agent: 'codex',
    prompts: [],
    plan: [],
    files: [],
    commands: [],
    questions: [],
    tool_calls: 0,
  };
  const filled: BundleRecord = {
    ...bare,
    cwd: '/Users/me/app',
    start: Date.parse('2026-12-19T09:00:00.000Z'),
    plan_tool: 'update_plan',
    commands: [{ command: 'npm run build', failed: false, exit: 0 }],
    commits: ['abc1234 commit'],
  };
  const cmp = compareBundles(rawBundle(bare), rawBundle(filled), { a: 'bare.baton.json', b: 'filled.baton.json' });
  assert.deepEqual(
    cmp.differences.map((d) => d.field),
    ['cwd', 'start', 'plan_tool', 'commands.only_b', 'commits.only_b'],
  );
  assert.deepEqual(cmp.differences[0], { field: 'cwd', a: null, b: '~/app' });
  assert.deepEqual(cmp.differences[1], { field: 'start', a: null, b: '2026-12-19T09:00:00.000Z' });
  assert.deepEqual(cmp.differences[2], { field: 'plan_tool', a: null, b: 'update_plan' });
  const text = renderCompareBundles(cmp);
  assert.match(text, /^  cwd\s+A: \(none\)  B: ~\/app$/m);
  assert.match(text, /^  plan_tool\s+A: \(none\)  B: update_plan$/m);
  assert.match(text, /^  commands\.only_b\s+\+ npm run build \(ok, exit 0\)$/m);
  assert.match(text, /^  commits\.only_b\s+\+ abc1234 commit$/m);
});

test('masking: secrets and home folders never reach the comparison, text or JSON', () => {
  const secretA: BundleRecord = {
    id: 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234',
    agent: 'claude-code',
    cwd: '/Users/ana/work',
    start: 1,
    end: 2,
    prompts: ['deploy with sk-ant-LEAKLEAKLEAKLEAKLEAKLEAK and ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234'],
    plan: [{ step: 'log in to postgres://alice:hunter2@db.example/app', status: 'pending' }],
    plan_tool: 'TodoWrite',
    files: [{ path: '/Users/me/app/secret.ts', change: 'edited' }],
    commands: [{ command: 'curl --token abc123secretvalue https://x.test', failed: true, exit: 1 }],
    questions: ['send Authorization: Bearer abc123secretvalue?'],
    tool_calls: 1,
    commits: ['fixed sk-ant-LEAKLEAKLEAKLEAKLEAKLEAK'],
  };
  const secretB: BundleRecord = {
    ...secretA,
    id: 'plain-b-session',
    cwd: '/Users/a/elsewhere',
    prompts: ['a harmless prompt'],
    plan: [{ step: 'log in to postgres://bob:hunter2@other.example/app', status: 'pending' }],
    files: [{ path: '/Users/a/other.ts', change: 'created' }],
    commands: [{ command: 'curl --token abc123secretvalue https://y.test', failed: false, exit: 0 }],
    questions: ['different question'],
    commits: ['another commit'],
  };
  const cmp = compareBundles(rawBundle(secretA), rawBundle(secretB), { a: '/Users/me/secret-a.baton.json', b: 'b.baton.json' });
  assert.equal(cmp.same, false);
  const text = renderCompareBundles(cmp);
  const json = JSON.stringify(cmp);
  for (const out of [text, json]) {
    for (const raw of ['LEAKLEAK', 'hunter2', 'abc123secretvalue', '/Users/me', '/Users/ana', '/Users/a/']) {
      assert.ok(!out.includes(raw), `"${raw}" leaked into:\n${out}`);
    }
    noLeaks(out);
  }
  // The masked forms are what is shown.
  assert.equal(cmp.a, '~/secret-a.baton.json');
  assert.deepEqual(cmp.differences[0], { field: 'id', a: 'gh_***', b: 'plain-b-session' });
  assert.ok(text.includes('sk-***'), text);
  assert.ok(text.includes('postgres://***@db.example/app'), text);
  assert.ok(text.includes('postgres://***@other.example/app'), text);
  assert.ok(text.includes('~/app/secret.ts'), text);
  assert.ok(text.includes('~/other.ts'), text);
  assert.ok(text.includes('--token ***'), text);
  assert.ok(text.includes('Authorization: Bearer ***'), text);
  assert.ok(text.includes('~/work'), text);
  assert.ok(text.includes('~/elsewhere'), text);
  assert.ok(text.includes('fixed sk-***'), text);
});

test('readCompareFile validates like verify and names the file in every error', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-compare-unit-'));
  try {
    const good = path.join(dir, 'good.baton.json');
    const bundle = bundleOf();
    await writeFile(good, serializeBundle(bundle));
    assert.equal((await readCompareFile(good)).checksum, bundle.checksum);

    const missing = path.join(dir, 'nope.baton.json');
    await assert.rejects(readCompareFile(missing), (err: Error) => {
      assert.equal(err.message, `Handoff bundle not found: ${missing}`);
      return true;
    });

    const badJson = path.join(dir, 'bad.baton.json');
    await writeFile(badJson, '{"format": "baton-handoff-bundle",');
    await assert.rejects(readCompareFile(badJson), (err: Error) => {
      assert.equal(err.message, `${badJson}: Not a handoff bundle: the file is not valid JSON.`);
      return true;
    });

    const tampered = path.join(dir, 'tampered.baton.json');
    const edited = JSON.parse(await readFile(good, 'utf8')) as HandoffBundle;
    edited.record.prompts[0] = 'changed after export';
    await writeFile(tampered, serializeBundle(edited));
    await assert.rejects(readCompareFile(tampered), (err: Error) => {
      assert.ok(err.message.startsWith(`${tampered}: Handoff bundle checksum does not match:`), err.message);
      return true;
    });

    const wrongFormat = path.join(dir, 'wrong.baton.json');
    await writeFile(wrongFormat, JSON.stringify({ ...edited, format: 'not-a-bundle' }));
    await assert.rejects(readCompareFile(wrongFormat), (err: Error) => {
      assert.ok(err.message.startsWith(`${wrongFormat}: Invalid handoff bundle: format must be "baton-handoff-bundle"`), err.message);
      return true;
    });

    const wrongVersion = path.join(dir, 'newer.baton.json');
    await writeFile(wrongVersion, JSON.stringify({ ...bundle, version: 2 }));
    await assert.rejects(readCompareFile(wrongVersion), (err: Error) => {
      assert.equal(err.message, `${wrongVersion}: Unsupported handoff bundle version 2: this Baton reads version 1 (the bundle was made by a newer Baton).`);
      return true;
    });

    const huge = path.join(dir, 'huge.baton.json');
    await writeFile(huge, ' '.repeat(BUNDLE_LIMITS.bytes + 1));
    await assert.rejects(readCompareFile(huge), (err: Error) => {
      assert.ok(err.message.startsWith(`The handoff bundle is too large (`), err.message);
      assert.ok(err.message.endsWith(`: ${huge}`), err.message);
      return true;
    });

    const folder = path.join(dir, 'folder.baton.json');
    await mkdir(folder);
    await assert.rejects(readCompareFile(folder), (err: Error) => {
      assert.equal(err.message, `Handoff bundle not found: ${folder}`);
      return true;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

let home = '';
let repo = '';
let dir = '';
let sameFile = '';
let sameLaterFile = '';
let changedFile = '';
let missingFile = '';
let badJsonFile = '';
let tamperedFile = '';

/** A scratch file path as the CLI writes it: the home folder masked as ~ (on Windows the temp dir sits under the profile). */
const shown = (p: string): string => {
  const home = os.homedir().replace(/[\\/]+$/, '');
  return p === home ? '~' : p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p;
};

function env(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('CODEX_') || k.startsWith('CLAUDE') || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  return { ...out, HOME: home, USERPROFILE: home, XDG_DATA_HOME: path.join(home, '.local', 'share'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), BATON_USER: 'alice', BATON_MACHINE: 'a1', ...extra };
}

function baton(args: string[], extra: Record<string, string> = {}, cwd = repo): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { env: env(extra), cwd }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-compare-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  await mkdir(home, { recursive: true });
  await mkdir(repo, { recursive: true });
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo], { cwd: dir, env: env(), stdio: 'ignore' });
  sameFile = path.join(dir, 'a.baton.json');
  sameLaterFile = path.join(dir, 'a-later.baton.json');
  changedFile = path.join(dir, 'b.baton.json');
  missingFile = path.join(dir, 'nope.baton.json');
  badJsonFile = path.join(dir, 'bad.baton.json');
  tamperedFile = path.join(dir, 'tampered.baton.json');
  await writeFile(sameFile, serializeBundle(bundleOf(record(), NOW)));
  await writeFile(sameLaterFile, serializeBundle(bundleOf(record(), LATER)));
  await writeFile(
    changedFile,
    serializeBundle(
      bundleOf(
        record({
          prompts: ['Add the compare command', 'Now add tests and docs'],
          files: new Map([
            ['src/a.ts', 'created'],
            ['src/c.ts', 'created'],
          ]),
        }),
      ),
    ),
  );
  await writeFile(badJsonFile, '{"format": "baton-handoff-bundle",');
  const tampered = bundleOf(record());
  tampered.record.prompts[0] = 'changed after export';
  await writeFile(tamperedFile, serializeBundle(tampered));
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: compare-bundles prints the differences, identical content, and --json { a, b, same, differences }', async () => {
  const beforeA = await readFile(sameFile, 'utf8');
  const beforeB = await readFile(changedFile, 'utf8');

  const same = await baton(['compare-bundles', sameFile, sameLaterFile]);
  assert.equal(same.code, 0, same.stderr);
  assert.equal(same.stderr, '');
  assert.match(same.stdout, /^baton compare-bundles: .*a\.baton\.json vs .*a-later\.baton\.json$/m);
  assert.ok(same.stdout.includes('identical content'), same.stdout);
  noLeaks(same.stdout);

  const sameJson = await baton(['compare-bundles', sameFile, sameLaterFile, '--json']);
  assert.equal(sameJson.code, 0, sameJson.stderr);
  const sj = JSON.parse(sameJson.stdout);
  assert.deepEqual(Object.keys(sj), ['a', 'b', 'same', 'differences']);
  assert.equal(sj.a, shown(sameFile));
  assert.equal(sj.b, shown(sameLaterFile));
  assert.equal(sj.same, true);
  assert.deepEqual(sj.differences, []);

  const diff = await baton(['compare-bundles', sameFile, changedFile]);
  assert.equal(diff.code, 0, diff.stderr);
  assert.equal(diff.stderr, '');
  assert.match(diff.stdout, /^baton compare-bundles: .*a\.baton\.json vs .*b\.baton\.json$/m);
  assert.match(diff.stdout, /^Differences in the session record \(5; - only in A, \+ only in B, ~ changed\):$/m);
  assert.match(diff.stdout, /^  prompts\.only_a\s+- Now add tests$/m);
  assert.match(diff.stdout, /^  prompts\.only_b\s+\+ Now add tests and docs$/m);
  assert.match(diff.stdout, /^  files\.changed\s+~ src\/a\.ts: edited in A, created in B$/m);
  assert.match(diff.stdout, /^  files\.only_b\s+\+ src\/c\.ts \(created\)$/m);
  assert.match(diff.stdout, /^Summary: 5 differences\.$/m);
  noLeaks(diff.stdout);

  const diffJson = await baton(['compare-bundles', sameFile, changedFile, '--json']);
  assert.equal(diffJson.code, 0, diffJson.stderr);
  const dj = JSON.parse(diffJson.stdout);
  assert.deepEqual(Object.keys(dj), ['a', 'b', 'same', 'differences']);
  assert.equal(dj.a, shown(sameFile));
  assert.equal(dj.b, shown(changedFile));
  assert.equal(dj.same, false);
  assert.deepEqual(dj.differences, [
    { field: 'prompts.only_a', a: 'Now add tests', b: null },
    { field: 'prompts.only_b', a: null, b: 'Now add tests and docs' },
    { field: 'files.changed', a: { path: 'src/a.ts', change: 'edited' }, b: { path: 'src/a.ts', change: 'created' } },
    { field: 'files.only_a', a: { path: 'src/b.ts', change: 'created' }, b: null },
    { field: 'files.only_b', a: null, b: { path: 'src/c.ts', change: 'created' } },
  ]);

  // Relative paths in the folder work too, and the names shown are the ones given.
  const rel = await baton(['compare-bundles', 'a.baton.json', 'b.baton.json', '--json'], {}, dir);
  assert.equal(rel.code, 0, rel.stderr);
  const rj = JSON.parse(rel.stdout);
  assert.equal(rj.a, 'a.baton.json');
  assert.equal(rj.b, 'b.baton.json');

  // Read-only: no repository store, clean status, both bundles unchanged.
  assert.equal(existsSync(path.join(repo, '.git', 'baton')), false, 'compare-bundles must not import or write anything');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).trim(), '');
  assert.equal(await readFile(sameFile, 'utf8'), beforeA);
  assert.equal(await readFile(changedFile, 'utf8'), beforeB);

  const help = await baton(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.ok(help.stdout.includes('compare-bundles <A.baton.json> <B.baton.json> [--json]'), help.stdout);
  assert.ok(help.stdout.includes('{ a, b, same, differences: [{ field, a, b }] }'), help.stdout);
});

test('CLI: a broken bundle, missing file or missing argument exits 1 with the file named', async () => {
  const bad = await baton(['compare-bundles', sameFile, badJsonFile]);
  assert.equal(bad.code, 1);
  assert.equal(bad.stdout, '');
  assert.equal(bad.stderr, `baton: ${badJsonFile}: Not a handoff bundle: the file is not valid JSON.\n`);

  const badJson = await baton(['compare-bundles', sameFile, badJsonFile, '--json']);
  assert.equal(badJson.code, 1);
  assert.equal(badJson.stdout, '');
  assert.equal(badJson.stderr, `baton: ${badJsonFile}: Not a handoff bundle: the file is not valid JSON.\n`);

  const tampered = await baton(['compare-bundles', tamperedFile, sameFile]);
  assert.equal(tampered.code, 1);
  assert.equal(tampered.stdout, '');
  assert.ok(tampered.stderr.startsWith(`baton: ${tamperedFile}: Handoff bundle checksum does not match:`), tampered.stderr);
  assert.ok(tampered.stderr.includes('changed or damaged after export'), tampered.stderr);
  assert.ok(!tampered.stderr.includes('changed after export'), 'the tampered prompt text must not be printed');

  const missing = await baton(['compare-bundles', sameFile, missingFile]);
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, '');
  assert.equal(missing.stderr, `baton: Handoff bundle not found: ${missingFile}\n`);

  const noArgs = await baton(['compare-bundles']);
  assert.equal(noArgs.code, 1);
  assert.equal(noArgs.stdout, '');
  assert.match(noArgs.stderr, /^baton: Compare two bundles: baton compare-bundles <a\.baton\.json> <b\.baton\.json> \[--json\]\n$/);

  const oneArg = await baton(['compare-bundles', sameFile]);
  assert.equal(oneArg.code, 1);
  assert.match(oneArg.stderr, /^baton: Compare two bundles:/);

  assert.equal(existsSync(path.join(repo, '.git', 'baton')), false);
});

test('CLI: masking — secret bundle text is shown masked in text and JSON, never raw', async () => {
  const secretRecord = (prompt: string, cwd: string): BundleRecord => ({
    id: 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234',
    agent: 'claude-code',
    cwd,
    prompts: [prompt],
    plan: [{ step: 'log in to postgres://alice:hunter2@db.example/app', status: 'pending' }],
    files: [{ path: '/Users/me/app/secret.ts', change: 'edited' }],
    commands: [{ command: 'curl --token abc123secretvalue https://x.test', failed: false, exit: 0 }],
    questions: ['use Authorization: Bearer abc123secretvalue?'],
    tool_calls: 3,
  });
  const aFile = path.join(dir, 'secret-a.baton.json');
  const bFile = path.join(dir, 'secret-b.baton.json');
  await writeFile(aFile, serializeBundle(rawBundle(secretRecord('deploy with sk-ant-LEAKLEAKLEAKLEAKLEAKLEAK', '/Users/ana/work'))));
  const bRec = secretRecord('a harmless prompt', '/Users/a/elsewhere');
  bRec.plan = [{ step: 'log in to postgres://bob:hunter2@other.example/app', status: 'pending' }];
  bRec.files = [{ path: '/Users/me/app/other.ts', change: 'created' }];
  bRec.commands = [{ command: 'curl --token abc123secretvalue https://y.test', failed: false, exit: 0 }];
  bRec.questions = ['different question'];
  await writeFile(bFile, serializeBundle(rawBundle(bRec)));

  for (const args of [['compare-bundles', aFile, bFile], ['compare-bundles', aFile, bFile, '--json']]) {
    const res = await baton(args);
    assert.equal(res.code, 0, res.stderr);
    assert.equal(res.stderr, '');
    for (const raw of ['LEAKLEAK', 'hunter2', 'abc123secretvalue', '/Users/me', '/Users/ana', '/Users/a/']) {
      assert.ok(!res.stdout.includes(raw), `"${raw}" leaked into:\n${res.stdout}`);
    }
    noLeaks(res.stdout);
    assert.ok(res.stdout.includes('sk-***'), res.stdout);
    assert.ok(res.stdout.includes('~/work'), res.stdout);
    assert.ok(res.stdout.includes('~/elsewhere'), res.stdout);
    assert.ok(res.stdout.includes('~/app/secret.ts'), res.stdout);
    assert.ok(res.stdout.includes('postgres://***@db.example/app'), res.stdout);
  }
});
