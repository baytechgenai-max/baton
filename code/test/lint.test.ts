import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { renderBriefSection } from '../src/brief.js';
import type { SessionBrief } from '../src/brief.js';
import { renderHandoff } from '../src/handoff.js';
import type { CapturedState, CodeState } from '../src/handoff.js';
import { LINT_LIMITS, lintHandoff, renderLint, runLint } from '../src/lint.js';
import type { LintHandoff, LintReport } from '../src/lint.js';
import { localDir } from '../src/local.js';
import type { LocalHandoff } from '../src/local.js';
import { LEAKS } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton lint`: is this handoff good enough for another agent to pick up? Unit cases build
 * handoffs with `renderHandoff` / `renderBriefSection` and run `lintHandoff` / `runLint`; the
 * CLI cases drive the real binary with a scratch HOME and git repository.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

const NOTE_CLEAN = 'Implemented the parser and wired the CLI. Tests: npm test — 12 pass, 0 fail.';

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
      { step: 'Wire the CLI', status: 'pending' },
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
    note: opts.note ?? NOTE_CLEAN,
    captured: opts.state ?? captured(),
    ...(opts.brief === null ? {} : { brief: opts.brief ?? brief() }),
  });
}

/** A handoff markdown with only a note and a session brief: no code state marker. */
function noteAndBrief(note: string, b: SessionBrief): string {
  return `${note}\n\n${renderBriefSection(b)}\n`;
}

function cleanHandoff(id = 'lh_m1a2c24_00a001'): LintHandoff {
  return lintHandoff({ id, file: `${id}.md`, content: handoffMd(), record: record(id) });
}

const codes = (h: LintHandoff): string[] => h.findings.map((f) => f.code);
const finding = (h: LintHandoff, code: string) => h.findings.find((f) => f.code === code);

// ---------------------------------------------------------------------------------------------
// Unit

test('a complete handoff lints clean, and each acceptable way to cover a piece stays quiet', () => {
  const clean = cleanHandoff();
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.findings, []);
  assert.deepEqual(Object.keys(clean), ['id', 'file', 'ok', 'findings']);
  assert.equal(clean.id, 'lh_m1a2c24_00a001');
  assert.equal(clean.file, 'lh_m1a2c24_00a001.md');
  assert.equal(LINT_LIMITS.id > 0 && LINT_LIMITS.file > 0, true);

  const report: LintReport = { ok: true, handoffs: [clean] };
  const text = renderLint(report);
  assert.equal(text, 'lh_m1a2c24_00a001.md (id lh_m1a2c24_00a001): ok — 0 findings\n\nSummary: 1 handoff, 1 ok, 0 with errors.');
  noLeaks(text);

  // Code state alone (no files in the brief or the working tree) satisfies files / code state.
  const stateOnly = lintHandoff({
    id: 'lh_m1a2c24_00a002',
    file: 'lh_m1a2c24_00a002.md',
    content: handoffMd({ state: captured({ files: [] }), brief: brief({ files: [], files_outside: 0 }) }),
    record: record('lh_m1a2c24_00a002'),
  });
  assert.deepEqual(stateOnly.findings, []);

  // Files touched alone (no code state marker) satisfies it too.
  const filesOnly = lintHandoff({
    id: 'lh_m1a2c24_00a003',
    file: 'lh_m1a2c24_00a003.md',
    content: noteAndBrief(NOTE_CLEAN, brief()),
    record: record('lh_m1a2c24_00a003'),
  });
  assert.equal(filesOnly.ok, true);
  assert.equal(finding(filesOnly, 'missing-files'), undefined);

  // Next steps written in the note count when every plan step is completed.
  const noteNext = lintHandoff({
    id: 'lh_m1a2c24_00a004',
    file: 'lh_m1a2c24_00a004.md',
    content: handoffMd({
      note: `${NOTE_CLEAN}\n\nNext steps:\n- run the linter on the last handoff`,
      brief: brief({ plan: [{ step: 'Write the parser', status: 'completed' }] }),
    }),
    record: record('lh_m1a2c24_00a004'),
  });
  assert.equal(noteNext.ok, true);
  assert.equal(finding(noteNext, 'missing-next-steps'), undefined);

  // "Next steps:" in a one-line note counts too.
  const inlineNext = lintHandoff({
    id: 'lh_m1a2c24_00a007',
    file: 'lh_m1a2c24_00a007.md',
    content: handoffMd({
      note: 'Implemented the parser. Next steps: run the linter. Tests: 12 pass.',
      brief: brief({ plan: [{ step: 'Write the parser', status: 'completed' }] }),
    }),
    record: record('lh_m1a2c24_00a007'),
  });
  assert.equal(inlineNext.ok, true);
  assert.deepEqual(inlineNext.findings, []);

  // A failed test command in the brief is a test state when the note does not mention tests.
  const failedTest = lintHandoff({
    id: 'lh_m1a2c24_00a005',
    file: 'lh_m1a2c24_00a005.md',
    content: handoffMd({
      note: 'Implemented the parser and wired the CLI.',
      brief: brief({ failed: [{ command: 'npm test', exit: 1 }] }),
    }),
    record: record('lh_m1a2c24_00a005'),
  });
  assert.equal(finding(failedTest, 'missing-test-state'), undefined);

  // A goal from the brief counts as the summary when the note is empty.
  const goalOnly = lintHandoff({
    id: 'lh_m1a2c24_00a006',
    file: 'lh_m1a2c24_00a006.md',
    content: handoffMd({ note: '', brief: brief({ goal: 'Add the lint command', prompts_omitted: undefined }) }),
    record: record('lh_m1a2c24_00a006'),
  });
  assert.equal(finding(goalOnly, 'missing-summary'), undefined);
});

test('a handoff saved with a UTF-8 BOM or CRLF line endings lints the same as its LF original (round 41)', () => {
  // A BOM used to leave the header comment in the extracted note; a handoff with no note then
  // looked like it had a summary (the header itself) and passed the missing-summary check.
  const clean = handoffMd();
  for (const content of [`\uFEFF${clean}`, clean.replace(/\n/g, '\r\n'), `\uFEFF${clean.replace(/\n/g, '\r\n')}`]) {
    const h = lintHandoff({ id: 'lh_m1a2c24_00a011', file: 'lh_m1a2c24_00a011.md', content, record: record('lh_m1a2c24_00a011') });
    assert.deepEqual(h.findings, []);
  }
  const bare = renderHandoff({ name: 'handoff/bare', note: '', captured: captured() });
  const plain = lintHandoff({ id: 'lh_m1a2c24_00a012', file: 'lh_m1a2c24_00a012.md', content: bare, record: record('lh_m1a2c24_00a012') });
  assert.ok(codes(plain).includes('missing-summary'), 'the placeholder note is no summary');
  for (const content of [`\uFEFF${bare}`, bare.replace(/\n/g, '\r\n'), `\uFEFF${bare.replace(/\n/g, '\r\n')}`]) {
    const h = lintHandoff({ id: 'lh_m1a2c24_00a012', file: 'lh_m1a2c24_00a012.md', content, record: record('lh_m1a2c24_00a012') });
    assert.deepEqual(codes(h), codes(plain));
  }
});

test('each finding fires on a handoff missing that piece and stays quiet on the clean one', () => {
  const clean = cleanHandoff();
  const checks: Array<{ code: string; severity: string; missing: LintHandoff }> = [];

  // Summary / goal empty: no note and no goal or latest request.
  checks.push({
    code: 'missing-summary',
    severity: 'error',
    missing: lintHandoff({
      id: 'lh_m1a2c24_00b001',
      file: 'lh_m1a2c24_00b001.md',
      content: handoffMd({ note: '' }),
      record: record('lh_m1a2c24_00b001'),
    }),
  });

  // Next steps missing: every plan step completed and the note says nothing about what is next.
  checks.push({
    code: 'missing-next-steps',
    severity: 'warning',
    missing: lintHandoff({
      id: 'lh_m1a2c24_00b002',
      file: 'lh_m1a2c24_00b002.md',
      content: handoffMd({ brief: brief({ plan: [{ step: 'Write the parser', status: 'completed' }] }) }),
      record: record('lh_m1a2c24_00b002'),
    }),
  });

  // Files / code state missing: no code state marker and no files recorded anywhere.
  checks.push({
    code: 'missing-files',
    severity: 'info',
    missing: lintHandoff({
      id: 'lh_m1a2c24_00b003',
      file: 'lh_m1a2c24_00b003.md',
      content: noteAndBrief(NOTE_CLEAN, brief({ files: [], files_outside: 0 })),
      record: record('lh_m1a2c24_00b003'),
    }),
  });

  // Test state missing: the note, plan, commands, questions and commits never mention tests.
  checks.push({
    code: 'missing-test-state',
    severity: 'warning',
    missing: lintHandoff({
      id: 'lh_m1a2c24_00b004',
      file: 'lh_m1a2c24_00b004.md',
      content: handoffMd({ note: 'Implemented the parser and wired the CLI.' }),
      record: record('lh_m1a2c24_00b004'),
    }),
  });

  // Prompts / context missing: a note and code state with no session brief.
  checks.push({
    code: 'missing-context',
    severity: 'info',
    missing: lintHandoff({
      id: 'lh_m1a2c24_00b005',
      file: 'lh_m1a2c24_00b005.md',
      content: handoffMd({ note: `${NOTE_CLEAN}\n\nNext steps: run the linter.`, brief: null }),
      record: record('lh_m1a2c24_00b005'),
    }),
  });

  for (const { code, severity, missing } of checks) {
    const f = finding(missing, code);
    assert.ok(f, `${code} fires when missing`);
    assert.equal(f!.severity, severity, `${code} severity`);
    assert.deepEqual(Object.keys(f!), ['severity', 'code', 'message', 'hint']);
    assert.ok(f!.message.length > 0, `${code} message`);
    assert.ok(f!.hint.length > 0, `${code} hint`);
    assert.equal(finding(clean, code), undefined, `${code} is quiet on the clean handoff`);
    assert.equal(missing.ok, severity !== 'error', `${code}: ok reflects error severity only`);
    noLeaks(f!.message);
    noLeaks(f!.hint);
  }

  // The isolated missing-context fixture has only that finding.
  assert.deepEqual(codes(checks[4]!.missing), ['missing-context']);
  // The isolated missing-files fixture keeps the summary, next steps, tests and context it has.
  assert.deepEqual(codes(checks[2]!.missing), ['missing-files']);
  // Warnings and info do not fail a handoff; an error does.
  assert.equal(checks[1]!.missing.ok, true);
  assert.equal(checks[3]!.missing.ok, true);
  assert.equal(checks[0]!.missing.ok, false);
});

test('record and content checks: missing record, invalid JSON, missing fields, missing content', () => {
  const id = 'lh_m1a2c24_00c001';
  const content = handoffMd();

  // No record file beside the content.
  const noRecord = lintHandoff({ id, file: `${id}.md`, content, record: null, recordError: 'missing' });
  assert.equal(noRecord.ok, false);
  assert.deepEqual(codes(noRecord), ['missing-record']);
  assert.equal(finding(noRecord, 'missing-record')!.severity, 'error');

  // Record that is not JSON, or unreadable.
  const badJson = lintHandoff({ id, file: `${id}.md`, content, record: null, recordError: 'invalid-json' });
  assert.deepEqual(codes(badJson), ['invalid-record']);
  assert.equal(badJson.findings[0]!.severity, 'error');
  assert.match(badJson.findings[0]!.message, /not valid JSON/);
  const unreadable = lintHandoff({ id, file: `${id}.md`, content, record: null, recordError: 'unreadable' });
  assert.deepEqual(codes(unreadable), ['invalid-record']);
  assert.match(unreadable.findings[0]!.message, /could not be read/);

  // Each required record field: removing it is an error naming the field.
  for (const [field, pattern] of [
    ['v', /field "v"/],
    ['id', /id does not match/],
    ['name', /field "name"/],
    ['version', /field "version"/],
    ['from', /field "from"/],
    ['created_at', /field "created_at"/],
    ['tree', /field "tree"/],
    ['branch', /field "branch"/],
  ] as const) {
    const rec: Record<string, unknown> = { ...record(id) };
    if (field === 'id') rec.id = 'lh_other_000000';
    else if (field === 'branch') rec.branch = 7;
    else delete rec[field];
    const h = lintHandoff({ id, file: `${id}.md`, content, record: rec });
    assert.equal(h.ok, false, `${field} missing fails`);
    assert.deepEqual(codes(h), ['invalid-record'], `${field} missing`);
    assert.match(finding(h, 'invalid-record')!.message, pattern, `${field} message`);
  }

  // Not a JSON object at all.
  const notObj = lintHandoff({ id, file: `${id}.md`, content, record: 'nope' });
  assert.match(finding(notObj, 'invalid-record')!.message, /not a JSON object/);

  // A valid record and no content file: missing content, and the content checks are skipped.
  const noContent = lintHandoff({ id, file: `${id}.md`, content: null, record: record(id) });
  assert.equal(noContent.ok, false);
  assert.deepEqual(codes(noContent), ['missing-content']);
  assert.equal(finding(noContent, 'missing-content')!.severity, 'error');

  // Both missing: both errors, still one finding each.
  const both = lintHandoff({ id, file: `${id}.md`, content: null, record: null, recordError: 'missing' });
  assert.deepEqual(codes(both), ['missing-record', 'missing-content']);
  assert.equal(both.ok, false);
});

test('renderLint: one block per handoff, ok or the finding count, counts in the summary', () => {
  const id = 'lh_m1a2c24_00d001';
  // No summary, all plan steps completed, no files and no code state: one error, one warning, one info.
  const h = lintHandoff({
    id,
    file: '.git/baton/handoffs/lh_m1a2c24_00d001.md',
    content: noteAndBrief(
      '',
      brief({ plan: [{ step: 'Write the parser', status: 'completed' }], files: [], files_outside: 0, failed: [{ command: 'npm test', exit: 1 }] }),
    ),
    record: record(id),
  });
  assert.deepEqual(codes(h), ['missing-summary', 'missing-next-steps', 'missing-files']);
  const report: LintReport = { ok: h.ok, handoffs: [h] };
  const text = renderLint(report);
  const lines = text.split('\n');
  assert.equal(lines[0], `.git/baton/handoffs/${id}.md (id ${id}): 3 findings (1 error, 1 warning, 1 info)`);
  assert.equal(lines[1], '  error    missing-summary  The handoff has no summary or goal.');
  assert.equal(lines[2], `           hint: ${finding(h, 'missing-summary')!.hint}`);
  assert.equal(lines[3], '  warning  missing-next-steps  No next steps were recorded.');
  assert.equal(lines[4], `           hint: ${finding(h, 'missing-next-steps')!.hint}`);
  assert.equal(lines[5], '  info     missing-files  No files touched or code state (branch, commit, dirty state) were recorded.');
  assert.equal(lines[6], `           hint: ${finding(h, 'missing-files')!.hint}`);
  assert.equal(lines[7], '');
  assert.equal(lines[8], 'Summary: 1 handoff, 0 ok, 1 with errors (1 error, 1 warning, 1 info).');

  // Warnings only: still ok, with the counts in parentheses.
  const warned = lintHandoff({
    id: 'lh_m1a2c24_00d002',
    file: 'warn.md',
    content: handoffMd({ note: 'Implemented the parser and wired the CLI.' }),
    record: record('lh_m1a2c24_00d002'),
  });
  const warnText = renderLint({ ok: true, handoffs: [warned] });
  assert.equal(warnText.split('\n')[0], 'warn.md (id lh_m1a2c24_00d002): ok — 1 finding (1 warning)');
  assert.match(warnText, /^Summary: 1 handoff, 1 ok, 0 with errors \(1 warning\)\.$/m);

  // No handoffs at all.
  assert.equal(renderLint({ ok: true, handoffs: [] }), 'No handoffs to lint.');
  assert.equal(renderLint({ ok: true, handoffs: [cleanHandoff()] }), 'lh_m1a2c24_00a001.md (id lh_m1a2c24_00a001): ok — 0 findings\n\nSummary: 1 handoff, 1 ok, 0 with errors.');
});

async function scratch(prefix: string): Promise<string> {
  return realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
}

async function gitRepo(prefix: string): Promise<string> {
  const root = await scratch(prefix);
  execFileSync('git', ['init', '--quiet', '-b', 'main', root], { cwd: root, stdio: 'ignore' });
  return root;
}

async function writePair(repo: string, h: LocalHandoff, content: string): Promise<{ json: string; md: string }> {
  const dir = await localDir(repo);
  await mkdir(dir, { recursive: true });
  const json = path.join(dir, `${h.id}.json`);
  const md = path.join(dir, `${h.id}.md`);
  await writeFile(json, JSON.stringify(h, null, 2) + '\n');
  await writeFile(md, content);
  return { json, md };
}

const H_CLEAN = 'lh_m1a2d10_00a010';
const H_WARN = 'lh_m1a2d11_00a011';
const H_ERR = 'lh_m1a2d12_00a012';
const H_ORPHAN_MD = 'lh_m1a2d13_00a013';
const H_ORPHAN_JSON = 'lh_m1a2d14_00a014';

test('runLint over the store: every local handoff newest first, orphans flagged, unrelated files ignored', async () => {
  const repo = await gitRepo('baton-lint-unit-');
  try {
    // Not a handoff yet: an empty store.
    assert.deepEqual(await runLint(repo), { ok: true, handoffs: [] });

    await writePair(repo, record(H_CLEAN, { created_at: '2026-12-24T10:00:00.000Z' }), handoffMd());
    await writePair(repo, record(H_WARN, { created_at: '2026-12-24T11:00:00.000Z' }), handoffMd({ note: 'Implemented the parser and wired the CLI.' }));
    await writePair(repo, record(H_ERR, { created_at: '2026-12-24T12:00:00.000Z' }), handoffMd({ note: '' }));
    // An orphan content file (no record) and an orphan record (no content).
    const dir = await localDir(repo);
    await writeFile(path.join(dir, `${H_ORPHAN_MD}.md`), handoffMd());
    await writeFile(path.join(dir, `${H_ORPHAN_JSON}.json`), JSON.stringify(record(H_ORPHAN_JSON, { created_at: '2026-12-24T09:00:00.000Z' })) + '\n');
    // Unrelated files the store may hold: never listed.
    await writeFile(path.join(dir, 'notes.json'), '{"v":1}\n');
    await writeFile(path.join(dir, 'readme.md'), 'hello\n');
    await writeFile(path.join(dir, 'lh_not_an_id.json'), '{"v":1}\n');

    const report = await runLint(repo);
    assert.equal(report.ok, false);
    assert.deepEqual(report.handoffs.map((h) => h.id), [H_ERR, H_WARN, H_CLEAN, H_ORPHAN_JSON, H_ORPHAN_MD]);
    for (const h of report.handoffs) {
      assert.equal(h.file, `.git/baton/handoffs/${h.id}.md`);
      assert.deepEqual(Object.keys(h), ['id', 'file', 'ok', 'findings']);
    }
    const byId = new Map(report.handoffs.map((h) => [h.id, h]));
    assert.equal(byId.get(H_CLEAN)!.ok, true);
    assert.deepEqual(byId.get(H_CLEAN)!.findings, []);
    assert.equal(byId.get(H_WARN)!.ok, true);
    assert.deepEqual(codes(byId.get(H_WARN)!), ['missing-test-state']);
    assert.equal(byId.get(H_ERR)!.ok, false);
    assert.deepEqual(codes(byId.get(H_ERR)!), ['missing-summary', 'missing-test-state']);
    assert.deepEqual(codes(byId.get(H_ORPHAN_MD)!), ['missing-record']);
    assert.equal(byId.get(H_ORPHAN_MD)!.ok, false);
    assert.deepEqual(codes(byId.get(H_ORPHAN_JSON)!), ['missing-content']);
    assert.equal(byId.get(H_ORPHAN_JSON)!.ok, false);

    // A record with a missing field is still linted in the store, as an error.
    await writePair(repo, { ...record('lh_m1a2d15_00a015', { created_at: '2026-12-24T13:00:00.000Z' }), from: undefined as never }, handoffMd());
    const again = await runLint(repo);
    assert.equal(again.handoffs[0]!.id, 'lh_m1a2d15_00a015');
    assert.equal(again.handoffs[0]!.ok, false);
    assert.deepEqual(codes(again.handoffs[0]!), ['invalid-record']);
    assert.match(again.handoffs[0]!.findings[0]!.message, /field "from"/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('runLint: named files, missing file, bundles refused, empty folders, --space', async () => {
  const repo = await gitRepo('baton-lint-files-');
  const plain = await scratch('baton-lint-plain-');
  try {
    // Named files: the .md and its .json record give the same report.
    const dir = path.join(repo, 'handoffs');
    await mkdir(dir, { recursive: true });
    const md = path.join(dir, 'one.md');
    const json = path.join(dir, 'one.json');
    await writeFile(md, handoffMd());
    await writeFile(json, JSON.stringify(record('lh_m1a2d20_00a020'), null, 2) + '\n');
    const fromMd = await runLint(repo, { files: ['handoffs/one.md'] });
    const fromJson = await runLint(repo, { files: ['handoffs/one.json'] });
    assert.equal(fromMd.ok, true);
    assert.deepEqual(fromMd, fromJson);
    assert.equal(fromMd.handoffs[0]!.id, 'lh_m1a2d20_00a020');
    assert.equal(fromMd.handoffs[0]!.file, 'handoffs/one.md');
    assert.deepEqual(fromMd.handoffs[0]!.findings, []);

    // Several files at once, in the order given; a missing sibling record is an error.
    const lone = path.join(dir, 'lone.md');
    await writeFile(lone, handoffMd({ note: '' }));
    const two = await runLint(repo, { files: ['handoffs/lone.md', 'handoffs/one.md'] });
    assert.deepEqual(two.handoffs.map((h) => h.id), ['lone', 'lh_m1a2d20_00a020']);
    assert.equal(two.handoffs[0]!.file, 'handoffs/lone.md');
    assert.equal(two.handoffs[0]!.ok, false);
    assert.deepEqual(codes(two.handoffs[0]!), ['missing-record', 'missing-summary', 'missing-test-state']);
    assert.equal(two.ok, false);

    // An explicit file outside the folder keeps its absolute path (home masked as ~, with the platform's separators).
    const home = os.homedir().replace(/[\\/]+$/, '');
    const shown = (p: string) => (p === home ? '~' : p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p);
    const outside = await runLint(plain, { files: [md] });
    assert.equal(outside.handoffs[0]!.file, shown(md));

    // Missing file: a clear error, not a finding.
    await assert.rejects(() => runLint(repo, { files: ['handoffs/nope.md'] }), /^Error: Handoff file not found: handoffs\/nope\.md$/);
    await assert.rejects(() => runLint(repo, { files: ['handoffs'] }), /Handoff file not found: handoffs/);

    // A bundle is not a handoff: say so and point at verify.
    const bundle = path.join(repo, 'session.baton.json');
    await writeFile(bundle, '{"format":"baton-handoff-bundle","version":1}\n');
    await assert.rejects(() => runLint(repo, { files: ['session.baton.json'] }), /is a handoff bundle, not a handoff: check it with `baton verify session\.baton\.json`/);

    // Empty store: not a git folder, a folder with no handoffs, a missing folder.
    assert.deepEqual(await runLint(plain), { ok: true, handoffs: [] });
    assert.deepEqual(await runLint(path.join(plain, 'does-not-exist')), { ok: true, handoffs: [] });

    // --space: only the local store ("local") exists here.
    const spaced = await runLint(repo, { space: 'local' });
    assert.equal(spaced.ok, true);
    await assert.rejects(
      () => runLint(repo, { space: 'team' }),
      /^Error: Unknown space "team": baton lint only reads this repository's local store \(space "local"\); it never touches a hub, another space or another machine\.$/,
    );
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(plain, { recursive: true, force: true });
  }
});

test('masking: secrets and home folders in the id, file and handoff text never reach the output', async () => {
  const secret = LEAKS[7]!; // ghp_LEAK...
  const note = `Implemented it with ${secret} and abc123secretvalue. Tests: 2 pass.`;
  const h = lintHandoff({
    id: secret,
    file: '/Users/me/app/.git/baton/handoffs/handoff.md',
    content: handoffMd({ note }),
    record: record(secret),
  });
  assert.equal(h.id, 'gh_***');
  assert.equal(h.file, '~/app/.git/baton/handoffs/handoff.md');
  const report: LintReport = { ok: h.ok, handoffs: [h] };
  const text = renderLint(report);
  noLeaks(text);
  noLeaks(JSON.stringify(report));
  assert.ok(!text.includes('/Users/me'));
  assert.ok(!text.includes('abc123secretvalue'));
  assert.ok(!JSON.stringify(report).includes('abc123secretvalue'));

  // Through runLint: a record id with a secret is masked in the report; the note's secret is never printed.
  const repo = await gitRepo('baton-lint-mask-');
  try {
    const dir = path.join(repo, 'h');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'leaky.md'), handoffMd({ note }));
    await writeFile(path.join(dir, 'leaky.json'), JSON.stringify(record(secret), null, 2) + '\n');
    const r = await runLint(repo, { files: ['h/leaky.md'] });
    assert.equal(r.handoffs[0]!.id, 'gh_***');
    assert.equal(r.handoffs[0]!.file, 'h/leaky.md');
    noLeaks(JSON.stringify(r));
    noLeaks(renderLint(r));
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// Real CLI

let dir = '';
let home = '';
let repo = '';
let other = '';
let empty = '';
let filesDir = '';
const files: string[] = [H_CLEAN, H_WARN, H_ERR];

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
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-lint-cli-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  other = path.join(dir, 'elsewhere');
  empty = path.join(dir, 'empty');
  filesDir = path.join(dir, 'files');
  for (const d of [home, repo, other, empty, filesDir]) await mkdir(d, { recursive: true });
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'commit', '--allow-empty', '--quiet', '-m', 'init');
  await writePair(repo, record(H_CLEAN, { created_at: '2026-12-24T10:00:00.000Z' }), handoffMd());
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: lint prints one block per handoff with ok or the finding count; warnings still exit 0', async () => {
  const beforeFiles = await Promise.all(files.slice(0, 1).map(async (id) => [id, await readFile(path.join(await localDir(repo), `${id}.json`))] as const));
  const beforeStatus = git(repo, 'status', '--porcelain');

  const clean = await baton(['lint']);
  assert.equal(clean.code, 0, clean.stderr);
  assert.equal(clean.stderr, '');
  assert.equal(
    clean.stdout,
    `.git/baton/handoffs/${H_CLEAN}.md (id ${H_CLEAN}): ok — 0 findings\n\nSummary: 1 handoff, 1 ok, 0 with errors.\n`,
  );
  const cleanJson = await baton(['lint', '--json']);
  assert.equal(cleanJson.code, 0, cleanJson.stderr);
  const parsed = JSON.parse(cleanJson.stdout) as LintReport;
  assert.deepEqual(Object.keys(parsed), ['ok', 'handoffs']);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.handoffs.length, 1);
  assert.deepEqual(Object.keys(parsed.handoffs[0]!), ['id', 'file', 'ok', 'findings']);
  assert.equal(parsed.handoffs[0]!.id, H_CLEAN);
  assert.equal(parsed.handoffs[0]!.file, `.git/baton/handoffs/${H_CLEAN}.md`);
  assert.equal(parsed.handoffs[0]!.ok, true);
  assert.deepEqual(parsed.handoffs[0]!.findings, []);

  // Add a handoff with a warning only: still ok, exit 0, the warning is shown with its hint.
  await writePair(repo, record(H_WARN, { created_at: '2026-12-24T11:00:00.000Z' }), handoffMd({ note: 'Implemented the parser and wired the CLI.' }));
  const warned = await baton(['lint']);
  assert.equal(warned.code, 0, warned.stderr);
  assert.equal(warned.stderr, '');
  assert.match(warned.stdout, new RegExp(`^\\.git/baton/handoffs/${H_WARN}\\.md \\(id ${H_WARN}\\): ok — 1 finding \\(1 warning\\)$`, 'm'));
  assert.match(warned.stdout, /^  warning  missing-test-state  No test state or note about tests was recorded\.$/m);
  assert.match(warned.stdout, /^           hint: /m);
  assert.match(warned.stdout, new RegExp(`^\\.git/baton/handoffs/${H_CLEAN}\\.md \\(id ${H_CLEAN}\\): ok — 0 findings$`, 'm'));
  assert.match(warned.stdout, /^Summary: 2 handoffs, 2 ok, 0 with errors \(1 warning\)\.$/m);
  noLeaks(warned.stdout);

  // Read-only: the store is untouched and the working tree is clean.
  assert.equal(git(repo, 'status', '--porcelain'), beforeStatus);
  for (const [id, bytes] of beforeFiles) assert.deepEqual(await readFile(path.join(await localDir(repo), `${id}.json`)), bytes);
});

test('CLI: lint exits 1 when a handoff has an error; --json has the documented shape', async () => {
  await writePair(repo, record(H_ERR, { created_at: '2026-12-24T12:00:00.000Z' }), handoffMd({ note: '' }));

  const text = await baton(['lint']);
  assert.equal(text.code, 1);
  assert.equal(text.stderr, '');
  const lines = text.stdout.trimEnd().split('\n');
  // Newest first: the error handoff, the warning one, the clean one.
  assert.equal(lines[0], `.git/baton/handoffs/${H_ERR}.md (id ${H_ERR}): 2 findings (1 error, 1 warning)`);
  assert.equal(lines[1], '  error    missing-summary  The handoff has no summary or goal.');
  assert.match(lines[2]!, /^           hint: /);
  assert.equal(lines[3], '  warning  missing-test-state  No test state or note about tests was recorded.');
  assert.match(lines[4]!, /^           hint: /);
  assert.equal(lines[5], '');
  assert.ok(text.stdout.includes('Summary: 3 handoffs, 2 ok, 1 with errors (1 error, 2 warnings).'), text.stdout);
  noLeaks(text.stdout);

  const json = await baton(['lint', '--json']);
  assert.equal(json.code, 1);
  assert.equal(json.stderr, '');
  const parsed = JSON.parse(json.stdout) as LintReport;
  assert.deepEqual(Object.keys(parsed), ['ok', 'handoffs']);
  assert.equal(parsed.ok, false);
  assert.deepEqual(parsed.handoffs.map((h) => h.id), [H_ERR, H_WARN, H_CLEAN]);
  const err = parsed.handoffs[0]!;
  assert.deepEqual(Object.keys(err), ['id', 'file', 'ok', 'findings']);
  assert.equal(err.id, H_ERR);
  assert.equal(err.file, `.git/baton/handoffs/${H_ERR}.md`);
  assert.equal(err.ok, false);
  assert.deepEqual(err.findings.map((f) => [f.severity, f.code]), [
    ['error', 'missing-summary'],
    ['warning', 'missing-test-state'],
  ]);
  for (const f of err.findings) {
    assert.deepEqual(Object.keys(f), ['severity', 'code', 'message', 'hint']);
    assert.ok(['error', 'warning', 'info'].includes(f.severity));
    assert.ok(f.message.length > 0 && f.hint.length > 0);
  }
  assert.equal(parsed.handoffs[1]!.ok, true);
  assert.deepEqual(parsed.handoffs[1]!.findings.map((f) => [f.severity, f.code]), [['warning', 'missing-test-state']]);
  assert.equal(parsed.handoffs[2]!.ok, true);
  assert.deepEqual(parsed.handoffs[2]!.findings, []);
  noLeaks(json.stdout);
});

test('CLI: lint on named files, missing file, bundle, empty store, --space, --repo and --help', async () => {
  // Named files: the .md and the .json record give the same block; relative to the folder.
  await mkdir(path.join(filesDir, 'handoffs'), { recursive: true });
  await writeFile(path.join(filesDir, 'handoffs', 'one.md'), handoffMd());
  await writeFile(path.join(filesDir, 'handoffs', 'one.json'), JSON.stringify(record('lh_m1a2d30_00a030'), null, 2) + '\n');
  await writeFile(path.join(filesDir, 'handoffs', 'lone.md'), handoffMd({ note: '' }));

  const fromMd = await baton(['lint', 'handoffs/one.md'], filesDir);
  assert.equal(fromMd.code, 0, fromMd.stderr);
  assert.equal(fromMd.stdout, 'handoffs/one.md (id lh_m1a2d30_00a030): ok — 0 findings\n\nSummary: 1 handoff, 1 ok, 0 with errors.\n');
  const fromJson = await baton(['lint', 'handoffs/one.json'], filesDir);
  assert.equal(fromJson.code, 0, fromJson.stderr);
  assert.equal(fromJson.stdout, fromMd.stdout);

  const both = await baton(['lint', 'handoffs/lone.md', 'handoffs/one.md', '--json'], filesDir);
  assert.equal(both.code, 1);
  const parsed = JSON.parse(both.stdout) as LintReport;
  assert.equal(parsed.ok, false);
  assert.deepEqual(parsed.handoffs.map((h) => [h.id, h.file, h.ok]), [
    ['lone', 'handoffs/lone.md', false],
    ['lh_m1a2d30_00a030', 'handoffs/one.md', true],
  ]);
  assert.deepEqual(parsed.handoffs[0]!.findings.map((f) => [f.severity, f.code]), [
    ['error', 'missing-record'],
    ['error', 'missing-summary'],
    ['warning', 'missing-test-state'],
  ]);

  // Missing file argument: clear error on stderr, exit 1, stdout empty.
  const missing = await baton(['lint', 'handoffs/nope.md'], filesDir);
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, '');
  assert.equal(missing.stderr.trimEnd(), 'baton: Handoff file not found: handoffs/nope.md');
  const missingJson = await baton(['lint', 'handoffs/nope.md', '--json'], filesDir);
  assert.equal(missingJson.code, 1);
  assert.equal(missingJson.stdout, '');
  assert.equal(missingJson.stderr.trimEnd(), 'baton: Handoff file not found: handoffs/nope.md');

  // A bundle is checked with verify, not lint.
  await writeFile(path.join(filesDir, 'session.baton.json'), '{"format":"baton-handoff-bundle","version":1}\n');
  const bundle = await baton(['lint', 'session.baton.json'], filesDir);
  assert.equal(bundle.code, 1);
  assert.equal(bundle.stdout, '');
  assert.equal(bundle.stderr.trimEnd(), 'baton: session.baton.json is a handoff bundle, not a handoff: check it with `baton verify session.baton.json`; `baton lint` checks a handoff\'s content.');

  // Empty store: not a git folder, a git folder with no handoffs, and a missing --repo folder.
  const emptyText = await baton(['lint'], empty);
  assert.equal(emptyText.code, 0, emptyText.stderr);
  assert.equal(emptyText.stdout, 'No handoffs to lint.\n');
  const emptyJson = await baton(['lint', '--json'], empty);
  assert.equal(emptyJson.code, 0, emptyJson.stderr);
  assert.deepEqual(JSON.parse(emptyJson.stdout), { ok: true, handoffs: [] });
  const viaRepo = await baton(['lint', '--repo', empty], other);
  assert.equal(viaRepo.code, 0, viaRepo.stderr);
  assert.equal(viaRepo.stdout, 'No handoffs to lint.\n');
  const noDir = await baton(['lint', '--repo', path.join(empty, 'missing')], other);
  assert.equal(noDir.code, 0, noDir.stderr);
  assert.equal(noDir.stdout, 'No handoffs to lint.\n');

  // --repo from another folder lints that folder's store, files relative to it.
  const viaRepoApp = await baton(['lint', '--repo', repo, '--json'], other);
  assert.equal(viaRepoApp.code, 1);
  const appReport = JSON.parse(viaRepoApp.stdout) as LintReport;
  assert.deepEqual(appReport.handoffs.map((h) => h.id), [H_ERR, H_WARN, H_CLEAN]);
  assert.equal(appReport.handoffs[0]!.file, `.git/baton/handoffs/${H_ERR}.md`);

  // --space: only "local" is accepted.
  const local = await baton(['lint', '--space', 'local'], empty);
  assert.equal(local.code, 0, local.stderr);
  const badSpace = await baton(['lint', '--space', 'team'], empty);
  assert.equal(badSpace.code, 1);
  assert.equal(badSpace.stdout, '');
  assert.equal(badSpace.stderr.trimEnd(), 'baton: Unknown space "team": baton lint only reads this repository\'s local store (space "local"); it never touches a hub, another space or another machine.');

  // --help lists the command, its flags and the JSON shape.
  const help = await baton(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /^  lint \[file\.\.\.\]\s+/m);
  assert.ok(help.stdout.includes('[--space S] [--repo DIR] [--json]'), help.stdout);
  assert.ok(help.stdout.includes('[--json: { ok, handoffs: [{ id, file, ok, findings: [{ severity, code, message, hint }] }] }]'), help.stdout);
});

test('CLI: lint masks secrets in the id and never prints handoff text', async () => {
  const secret = LEAKS[7]!;
  const note = `Implemented it with ${secret} and abc123secretvalue. Tests: 2 pass.`;
  await writeFile(path.join(filesDir, 'handoffs', 'leaky.md'), handoffMd({ note }));
  await writeFile(path.join(filesDir, 'handoffs', 'leaky.json'), JSON.stringify(record(secret), null, 2) + '\n');
  const r = await baton(['lint', 'handoffs/leaky.md'], filesDir);
  assert.equal(r.code, 0, r.stderr);
  noLeaks(r.stdout);
  assert.ok(!r.stdout.includes('abc123secretvalue'));
  assert.match(r.stdout, /^handoffs\/leaky\.md \(id gh_\*\*\*\): ok — 0 findings$/m);
  const j = await baton(['lint', 'handoffs/leaky.md', '--json'], filesDir);
  assert.equal(j.code, 0, j.stderr);
  noLeaks(j.stdout);
  assert.ok(!j.stdout.includes('abc123secretvalue'));
  assert.equal((JSON.parse(j.stdout) as LintReport).handoffs[0]!.id, 'gh_***');
});
