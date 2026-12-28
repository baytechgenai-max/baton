import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { carriesMark, HANDOFF_MARK, parseBrief } from '../src/brief.js';
import type { SessionBrief } from '../src/brief.js';
import {
  callingAgent,
  captureCodeState,
  cleanRemote,
  fallbackCommitter,
  handoffNote,
  parseHandoff,
  receivingAgent,
  renderHandoff,
  resumeHandoff,
  sameRemote,
  writeAiderHandoff,
  writeAmazonQRules,
  writeClineRules,
  writeContinueRules,
  writeCopilotInstructions,
  writeGooseHints,
  writeOpenCodeInstructions,
  writeCursorRule,
  writeForgeContext,
  writeRooRules,
  writeZedRules,
} from '../src/handoff.js';

/**
 * Resumable handoffs against real git: a bare "origin", the sender's clone with pushed,
 * unpushed and uncommitted work, and a receiver's fresh clone that rebuilds it.
 */

let dir = '';
let origin = '';
let sender = '';

const ENV = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};
Object.assign(process.env, ENV);

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...ENV }, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

async function clone(name: string): Promise<string> {
  const to = path.join(dir, name);
  git(dir, 'clone', '--quiet', origin, to);
  return to;
}

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-handoff-test-'));
  origin = path.join(dir, 'origin.git');
  git(dir, 'init', '--quiet', '--bare', '-b', 'main', origin);
  sender = await clone('sender');
  await writeFile(path.join(sender, 'app.js'), 'console.log(1);\n');
  await writeFile(path.join(sender, '.gitignore'), 'node_modules/\n');
  git(sender, 'add', '-A');
  git(sender, 'commit', '--quiet', '-m', 'base');
  git(sender, 'push', '--quiet', 'origin', 'HEAD:main');
  git(sender, 'branch', '--quiet', '--set-upstream-to=origin/main');

  // Unpushed commit.
  await writeFile(path.join(sender, 'app.js'), 'console.log(2);\n');
  git(sender, 'commit', '--quiet', '-am', 'step one');
  // Uncommitted: a staged edit, an unstaged edit, untracked text with a code fence, a binary, a secret, an ignored file.
  await writeFile(path.join(sender, 'app.js'), 'console.log(3);\n// still to do\n');
  await mkdir(path.join(sender, 'docs'));
  await writeFile(path.join(sender, 'docs', 'notes.md'), 'Plan\n\n```js\nrun()\n```\n````\nfour\n````\n');
  git(sender, 'add', 'docs/notes.md');
  await writeFile(path.join(sender, 'docs', 'notes.md'), 'Plan v2\n\n```js\nrun()\n```\n````\nfour\n````\n');
  await writeFile(path.join(sender, 'logo.bin'), Buffer.from([0, 1, 2, 255, 0, 10, 13, 10]));
  await writeFile(path.join(sender, '.env'), 'TOKEN=secret\n');
  await mkdir(path.join(sender, 'node_modules'));
  await writeFile(path.join(sender, 'node_modules', 'x.js'), 'ignored\n');
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

test('the code state survives render and parse, and a fresh clone rebuilds the exact tree', async () => {
  const captured = await captureCodeState(sender);
  const s = captured.state;
  assert.equal(s.branch, 'main');
  assert.equal(s.base_ref, 'origin/main');
  assert.equal(s.commits, 1);
  assert.deepEqual(s.files, ['app.js', 'docs/notes.md', 'logo.bin']);
  assert.deepEqual(s.skipped, ['.env']);
  assert.ok(!captured.workPatch.includes('TOKEN=secret'), 'the secret file is not carried');
  assert.ok(!captured.workPatch.includes('ignored'), 'ignored files are not carried');
  // Capturing reads only: the sender's index and files are untouched.
  assert.equal(git(sender, 'diff', '--cached', '--name-only'), 'docs/notes.md');

  const md = renderHandoff({ name: 'handoff/main', note: 'Finish the TODO in app.js.', captured });
  assert.ok(md.includes('Finish the TODO in app.js.'));
  assert.ok(md.includes('baton resume handoff/main'));
  const parsed = parseHandoff(md);
  assert.ok(parsed);
  assert.deepEqual(parsed.state, s);
  assert.equal(parsed.commitsPatch, captured.commitsPatch);
  assert.equal(parsed.workPatch, captured.workPatch);

  const receiver = await clone('receiver');
  const res = await resumeHandoff(receiver, parsed, 'baton/main');
  assert.equal(res.matches, true, res.warnings.join('; '));
  assert.equal(res.tree, s.tree);
  assert.deepEqual(res.warnings, []);
  assert.equal(git(receiver, 'rev-parse', '--abbrev-ref', 'HEAD'), 'baton/main');
  assert.equal(git(receiver, 'log', '-1', '--format=%s'), 'step one');
  assert.equal(await readFile(path.join(receiver, 'app.js'), 'utf8'), 'console.log(3);\n// still to do\n');
  assert.deepEqual(await readFile(path.join(receiver, 'logo.bin')), Buffer.from([0, 1, 2, 255, 0, 10, 13, 10]));
  assert.equal(existsSync(path.join(receiver, '.env')), false);
});

test('a handoff saved with CRLF line endings (a Windows editor) parses the same: note, brief and both patches', async () => {
  const captured = await captureCodeState(sender);
  const brief: SessionBrief = {
    v: 1,
    agent: 'claude-code',
    session: '5f0c2a9e-1111-4222-8333-944445555666',
    prompts: 1,
    plan: [{ step: 'finish the TODO in app.js', status: 'in_progress' }],
    files: [{ path: 'app.js', change: 'edited' }],
    files_outside: 0,
    failed: [],
    questions: ['Should app.js print 3 or 4?'],
    commands: 0,
    tool_calls: 0,
    masked: 0,
    truncated: false,
  };
  // The note comes with CRLF (a note file from Windows): the rendered handoff is LF only.
  const md = renderHandoff({ name: 'handoff/crlf', note: 'Finish the TODO.\r\n\r\nNext steps:\r\n- run the tests\r\n', captured, brief });
  assert.ok(!md.includes('\r'), 'renderHandoff writes LF line endings');
  assert.equal(handoffNote(md), 'Finish the TODO.\n\nNext steps:\n- run the tests');
  assert.equal(parseBrief(md)?.plan[0]?.step, 'finish the TODO in app.js');

  const crlf = md.replace(/\n/g, '\r\n');
  const parsed = parseHandoff(crlf);
  assert.ok(parsed, 'a CRLF handoff still parses');
  assert.deepEqual(parsed.state, captured.state);
  assert.equal(parsed.commitsPatch, captured.commitsPatch);
  assert.equal(parsed.workPatch, captured.workPatch);
  assert.equal(handoffNote(crlf), handoffNote(md));
  assert.deepEqual(parseBrief(crlf), parseBrief(md));
});

test('a handoff keeps a CRLF text file byte for byte, and a copy of it saved with CRLF line endings does too', async () => {
  // Like the two-machine run's host phase: uncommitted work with a CRLF file and a non-ASCII name.
  const bare = path.join(dir, 'origin-crlf.git');
  git(dir, 'init', '--quiet', '--bare', '-b', 'main', bare);
  const from = path.join(dir, 'crlf-sender');
  git(dir, 'clone', '--quiet', bare, from);
  await writeFile(path.join(from, 'server.js'), 'listen(80);\n');
  git(from, 'add', '-A');
  git(from, 'commit', '--quiet', '-m', 'base');
  git(from, 'push', '--quiet', 'origin', 'HEAD:main');
  git(from, 'branch', '--quiet', '--set-upstream-to=origin/main');
  await writeFile(path.join(from, 'server.js'), 'listen(Number(process.env.PORT) || 8080);\n');
  git(from, 'commit', '--quiet', '-am', 'port from env');
  await writeFile(path.join(from, 'windows.txt'), 'line one\r\nline two\r\n');
  await writeFile(path.join(from, 'caf\u00e9.md'), 'menu\n');

  const captured = await captureCodeState(from);
  assert.ok(captured.workPatch.includes('+line one\r\n'), 'the work patch carries the CR LF bytes');
  const md = renderHandoff({ name: 'handoff/crlf-file', note: 'Check it on Linux.', captured });
  assert.match(md, /^<!-- baton-handoff:v1 .* -->\n/, 'the handoff itself is written with an LF header line');
  const copies = [
    ['as written (LF lines)', md, 'crlf-recv-lf'],
    ['saved with CRLF line endings', md.replace(/\n/g, '\r\n'), 'crlf-recv-crlf'],
  ] as const;
  for (const [label, text, name] of copies) {
    const parsed = parseHandoff(text);
    assert.ok(parsed, `${label}: parses`);
    assert.equal(parsed.workPatch, captured.workPatch, `${label}: the work patch keeps the CR LF bytes`);
    const receiver = path.join(dir, name);
    git(dir, 'clone', '--quiet', bare, receiver);
    const res = await resumeHandoff(receiver, parsed, 'baton/crlf');
    assert.equal(res.matches, true, `${label}: ${res.warnings.join('; ')}`);
    assert.deepEqual(await readFile(path.join(receiver, 'windows.txt')), Buffer.from('line one\r\nline two\r\n'), label);
    assert.equal(await readFile(path.join(receiver, 'caf\u00e9.md'), 'utf8'), 'menu\n', label);
  }
});

test('a handoff with a BOM, mixed line endings or a CRLF-saved header around an LF body keeps its note and both patches (round 41)', async () => {
  // A handoff is written with LF lines and a patch for a CRLF file keeps that file's `\r` before
  // each `\n`. A Windows editor may save the whole file with CRLF, add a UTF-8 BOM, or only part
  // of it (two tools, a merge, a copy pasted together). Deciding the line endings block by block,
  // from each block's opening fence line, must keep every variant exact:
  //  - header CRLF + LF body: converting everything stripped the `\r` of the CRLF file (round 40);
  //  - header LF + CRLF body: converting nothing left both patches empty;
  //  - a BOM left the header comment in the note.
  const bare = path.join(dir, 'origin-mixed.git');
  git(dir, 'init', '--quiet', '--bare', '-b', 'main', bare);
  const from = path.join(dir, 'mixed-sender');
  git(dir, 'clone', '--quiet', bare, from);
  await writeFile(path.join(from, 'server.js'), 'listen(80);\n');
  git(from, 'add', '-A');
  git(from, 'commit', '--quiet', '-m', 'base');
  git(from, 'push', '--quiet', 'origin', 'HEAD:main');
  git(from, 'branch', '--quiet', '--set-upstream-to=origin/main');
  await writeFile(path.join(from, 'server.js'), 'listen(Number(process.env.PORT) || 8080);\n');
  git(from, 'commit', '--quiet', '-am', 'port from env');
  await writeFile(path.join(from, 'windows.txt'), 'line one\r\nline two\r\n');
  await writeFile(path.join(from, 'caf\u00e9.md'), 'menu\n');

  const captured = await captureCodeState(from);
  const md = renderHandoff({ name: 'handoff/mixed', note: 'Check it.\nSecond line.', captured });
  const lines = md.split('\n');
  const codeAt = lines.indexOf('## Code state');
  const fenceAt = lines.findIndex((l) => /^`{3,}diff$/.test(l));
  assert.ok(codeAt > 0 && fenceAt > codeAt, 'the rendered handoff has a code state table and patch fences');
  const cr = (s: string[]): string => s.join('\n');
  const variants: [string, string][] = [
    ['LF as written', md],
    ['all CRLF', md.replace(/\n/g, '\r\n')],
    ['BOM + LF', `\uFEFF${md}`],
    ['BOM + all CRLF', `\uFEFF${md.replace(/\n/g, '\r\n')}`],
    ['header CRLF, LF body', md.replace('\n', '\r\n')],
    ['header LF, CRLF body', cr(lines.map((l, i) => (i === 0 ? l : `${l}\r`)))],
    ['CRLF above the code state, LF below', cr(lines.map((l, i) => (i < codeAt ? `${l}\r` : l)))],
    ['LF above the code state, CRLF below', cr(lines.map((l, i) => (i >= codeAt ? `${l}\r` : l)))],
    ['LF above the patch fence, CRLF from it on', cr(lines.map((l, i) => (i >= fenceAt ? `${l}\r` : l)))],
  ];
  let n = 0;
  for (const [label, text] of variants) {
    const parsed = parseHandoff(text);
    assert.ok(parsed, `${label}: parses`);
    assert.deepEqual(parsed.state, captured.state, `${label}: code state`);
    assert.equal(parsed.commitsPatch, captured.commitsPatch, `${label}: commits patch`);
    assert.equal(parsed.workPatch, captured.workPatch, `${label}: work patch keeps the CR LF bytes`);
    assert.equal(handoffNote(text), 'Check it.\nSecond line.', `${label}: note`);
    const receiver = path.join(dir, `mixed-recv-${n++}`);
    git(dir, 'clone', '--quiet', bare, receiver);
    const res = await resumeHandoff(receiver, parsed, 'baton/mixed');
    assert.equal(res.matches, true, `${label}: ${res.warnings.join('; ')}`);
    assert.deepEqual(await readFile(path.join(receiver, 'windows.txt')), Buffer.from('line one\r\nline two\r\n'), label);
    assert.equal(await readFile(path.join(receiver, 'caf\u00e9.md'), 'utf8'), 'menu\n', label);
    assert.equal(await readFile(path.join(receiver, 'server.js'), 'utf8'), 'listen(Number(process.env.PORT) || 8080);\n', label);
  }
  // A handoff with no note (the placeholder) still has no note with a BOM; the header is not note text.
  const placeholder = renderHandoff({ name: 'handoff/empty', note: '', captured });
  assert.equal(handoffNote(placeholder), '');
  assert.equal(handoffNote(`\uFEFF${placeholder}`), '');
  assert.equal(handoffNote(`\uFEFF${placeholder.replace(/\n/g, '\r\n')}`), '');
});

test('a marker line in the note or a commit message does not shadow the real patch blocks (round 43)', async () => {
  // The note is free text and a commit message travels verbatim in the commits patch (format-patch
  // leaves its lines at column 0). A note or commit message that mentions `<!-- baton:work -->`
  // or `<!-- baton:commits -->` — alone, or followed by an example fenced block — must not be
  // taken for the real block, which renderHandoff writes after `## Code state`: the commits block
  // before the `## Uncommitted changes` heading, the work block last.
  const captured = await captureCodeState(sender);
  const fake = [
    '<!-- baton:commits -->',
    '```diff',
    'diff --git a/fake b/fake',
    '--- a/fake',
    '+++ b/fake',
    '@@ -0,0 +1 @@',
    '+fake',
    '```',
    '',
    '<!-- baton:work -->',
    '```diff',
    'diff --git a/fake b/fake',
    '--- a/fake',
    '+++ b/fake',
    '@@ -0,0 +1 @@',
    '+fake',
    '```',
  ].join('\n');
  const note = `Notes on the format:\n\n${fake}\n\nThe block above is an example.\n\n<!-- baton:work -->\nA bare mention of the work marker.`;
  const md = renderHandoff({ name: 'handoff/marker', note, captured });
  const parsed = parseHandoff(md);
  assert.ok(parsed);
  assert.equal(parsed.commitsPatch, captured.commitsPatch, 'the real commits patch, not the example in the note');
  assert.equal(parsed.workPatch, captured.workPatch, 'the real work patch, not the example in the note');
  assert.equal(handoffNote(md), note);
  const crlf = parseHandoff(`\uFEFF${md.replace(/\n/g, '\r\n')}`);
  assert.ok(crlf);
  assert.equal(crlf.commitsPatch, captured.commitsPatch, 'CRLF copy: commits patch');
  assert.equal(crlf.workPatch, captured.workPatch, 'CRLF copy: work patch');

  // A bare marker line in the note (no fence after it) used to end the search with an empty patch.
  const bare = renderHandoff({ name: 'handoff/bare', note: 'First line.\n<!-- baton:work -->\nLast line.', captured });
  const bareParsed = parseHandoff(bare);
  assert.ok(bareParsed);
  assert.equal(bareParsed.commitsPatch, captured.commitsPatch);
  assert.equal(bareParsed.workPatch, captured.workPatch);
  assert.equal(handoffNote(bare), 'First line.\n<!-- baton:work -->\nLast line.');

  // The same markers in an unpushed commit message, which format-patch carries at column 0.
  const repo = path.join(dir, 'marker-sender');
  git(dir, 'clone', '--quiet', origin, repo);
  git(repo, 'branch', '--quiet', '--set-upstream-to=origin/main');
  await writeFile(path.join(repo, 'msg.txt'), `explain the handoff format\n\n${fake}\n`);
  await writeFile(path.join(repo, 'extra.txt'), 'x\n');
  git(repo, 'add', 'extra.txt');
  git(repo, 'commit', '--quiet', '-F', 'msg.txt');
  const withCommit = await captureCodeState(repo);
  assert.ok(withCommit.commitsPatch.includes(fake), 'the commit message is carried in the commits patch');
  const md2 = renderHandoff({ name: 'handoff/marker-commit', note: 'Check.', captured: withCommit });
  const parsed2 = parseHandoff(md2);
  assert.ok(parsed2);
  assert.equal(parsed2.commitsPatch, withCommit.commitsPatch, 'commits patch with a marker in its message');
  assert.equal(parsed2.workPatch, withCommit.workPatch, 'work patch after a commits patch with a marker in its message');
});

test('a handoff with no commits block does not take a commits example from the note, and one with no work block does not take a work example (round 44)', async () => {
  // The round-43 placement rules could still be met by an example in the note when the handoff
  // carries no block of its own: a note holding `<!-- baton:commits -->`, a ```diff example and
  // then a `## Uncommitted changes` heading was taken for the commits block of a work-only
  // handoff (resume ran `git am` on the example); a note holding `<!-- baton:work -->` and a
  // ```diff example was taken for the work block of a handoff with nothing to carry (resume ran
  // `git apply` on the example). Examples in the note sit before `## Code state`, where the real
  // blocks never are.
  const fresh = path.join(dir, 'origin-note-example.git');
  git(dir, 'init', '--quiet', '--bare', '-b', 'main', fresh);
  const clean = path.join(dir, 'note-clean-sender');
  git(dir, 'clone', '--quiet', fresh, clean);
  await writeFile(path.join(clean, 'app.js'), 'console.log(1);\n');
  git(clean, 'add', '-A');
  git(clean, 'commit', '--quiet', '-m', 'base');
  git(clean, 'push', '--quiet', 'origin', 'HEAD:main');
  git(clean, 'branch', '--quiet', '--set-upstream-to=origin/main');
  const fakeWork = [
    '<!-- baton:work -->',
    '```diff',
    'diff --git a/app.js b/app.js',
    '--- a/app.js',
    '+++ b/app.js',
    '@@ -1 +1 @@',
    '-console.log(1);',
    '+console.log(99);',
    '```',
  ].join('\n');

  // 1. Nothing to carry: the note's work example is not a work patch.
  const cleanCaptured = await captureCodeState(clean);
  assert.equal(cleanCaptured.commitsPatch, '');
  assert.equal(cleanCaptured.workPatch, '');
  const cleanNote = `Nothing to carry; the format looks like this:\n\n${fakeWork}\n\nThat was an example.`;
  const cleanMd = renderHandoff({ name: 'handoff/clean', note: cleanNote, captured: cleanCaptured });
  const cleanParsed = parseHandoff(cleanMd);
  assert.ok(cleanParsed);
  assert.equal(cleanParsed.workPatch, '', 'no work patch from the note example');
  assert.equal(cleanParsed.commitsPatch, '');
  assert.equal(renderHandoff({ name: 'handoff/clean', note: handoffNote(cleanMd), captured: cleanParsed }), cleanMd, 'round trip is stable');
  // Origin moves on before the receiver clones, so resume does not take its in-place path.
  const mover = path.join(dir, 'note-example-mover');
  git(dir, 'clone', '--quiet', fresh, mover);
  await writeFile(path.join(mover, 'newer.txt'), 'newer\n');
  git(mover, 'add', '-A');
  git(mover, 'commit', '--quiet', '-m', 'newer');
  git(mover, 'push', '--quiet', 'origin', 'HEAD:main');
  const cleanReceiver = path.join(dir, 'note-clean-receiver');
  git(dir, 'clone', '--quiet', fresh, cleanReceiver);
  const cleanRes = await resumeHandoff(cleanReceiver, cleanParsed, 'baton/clean');
  assert.equal(cleanRes.matches, true, cleanRes.warnings.join('; '));
  assert.deepEqual(cleanRes.warnings, []);
  assert.equal(await readFile(path.join(cleanReceiver, 'app.js'), 'utf8'), 'console.log(1);\n', 'the note example was not applied');
  assert.equal(git(cleanReceiver, 'log', '-1', '--format=%s'), 'base');

  // 2. Work only (no unpushed commits): a note's commits example followed by `## Uncommitted changes`
  // is not the commits block; the real work patch still applies and the example commit does not.
  const maker = path.join(dir, 'note-example-maker');
  git(dir, 'clone', '--quiet', fresh, maker);
  await writeFile(path.join(maker, 'injected.txt'), 'from the note\n');
  git(maker, 'add', 'injected.txt');
  git(maker, 'commit', '--quiet', '-m', 'injected commit');
  const injected = `${git(maker, 'format-patch', '--stdout', '--no-signature', 'HEAD~1..HEAD')}\n`;
  const workOnly = path.join(dir, 'note-workonly-sender');
  git(dir, 'clone', '--quiet', fresh, workOnly);
  git(workOnly, 'branch', '--quiet', '--set-upstream-to=origin/main');
  await writeFile(path.join(workOnly, 'app.js'), 'console.log(2);\n');
  const workCaptured = await captureCodeState(workOnly);
  assert.equal(workCaptured.commitsPatch, '');
  assert.ok(workCaptured.workPatch.length > 0);
  const exampleNote = `Format notes:\n\n<!-- baton:commits -->\n\`\`\`diff\n${injected.trimEnd()}\n\`\`\`\n\n## Uncommitted changes\n\n${fakeWork}\n`;
  const workMd = renderHandoff({ name: 'handoff/workonly', note: exampleNote, captured: workCaptured });
  for (const [label, text] of [['LF', workMd], ['BOM + CRLF', `\uFEFF${workMd.replace(/\n/g, '\r\n')}`]] as const) {
    const parsed = parseHandoff(text);
    assert.ok(parsed, `${label}: parses`);
    assert.equal(parsed.commitsPatch, '', `${label}: no commits patch from the note example`);
    assert.equal(parsed.workPatch, workCaptured.workPatch, `${label}: the real work patch`);
    assert.equal(renderHandoff({ name: 'handoff/workonly', note: exampleNote, captured: parsed }), workMd, `${label}: round trip is stable`);
  }
  const workReceiver = path.join(dir, 'note-workonly-receiver');
  git(dir, 'clone', '--quiet', fresh, workReceiver);
  const workRes = await resumeHandoff(workReceiver, parseHandoff(workMd)!, 'baton/workonly');
  assert.equal(workRes.matches, true, workRes.warnings.join('; '));
  assert.deepEqual(workRes.warnings, []);
  assert.equal(git(workReceiver, 'log', '-1', '--format=%s'), 'newer', 'no commit from the note was applied');
  assert.equal(existsSync(path.join(workReceiver, 'injected.txt')), false, 'the example commit was not applied');
  assert.equal(await readFile(path.join(workReceiver, 'app.js'), 'utf8'), 'console.log(2);\n', 'the real work patch was applied');

  // 3. Nothing to carry, with both examples and the `## Uncommitted changes` heading in the note.
  const bothNote = `Format notes:\n\n<!-- baton:commits -->\n\`\`\`diff\n${injected.trimEnd()}\n\`\`\`\n\n## Uncommitted changes\n\n${fakeWork}\n`;
  const bothMd = renderHandoff({ name: 'handoff/none', note: bothNote, captured: cleanCaptured });
  const bothParsed = parseHandoff(bothMd);
  assert.ok(bothParsed);
  assert.equal(bothParsed.commitsPatch, '', 'no commits patch from the note');
  assert.equal(bothParsed.workPatch, '', 'no work patch from the note');
});

test('a note that holds a `## Code state` heading neither ends the note nor starts the patch search there (round 45)', async () => {
  // The note is free text: it may quote the generated `## Code state` heading in prose or inside a
  // fenced example, and may paste a code-state table of its own. handoffNote used to end the note
  // at that line (the receiver lost the rest of it) and parseHandoff to start its patch search
  // there, so a note holding the heading followed by an example patch was taken for the handoff's
  // own block again (resume ran `git am` or `git apply` on the example). The generated boundary is
  // now the heading followed by this handoff's own table rows, and renderHandoff escapes a note's
  // own heading line so it cannot be mistaken for it.
  const fresh = path.join(dir, 'origin-state-note.git');
  git(dir, 'init', '--quiet', '--bare', '-b', 'main', fresh);
  const clean = path.join(dir, 'state-note-clean');
  git(dir, 'clone', '--quiet', fresh, clean);
  await writeFile(path.join(clean, 'app.js'), 'console.log(1);\n');
  git(clean, 'add', '-A');
  git(clean, 'commit', '--quiet', '-m', 'base');
  git(clean, 'push', '--quiet', 'origin', 'HEAD:main');
  git(clean, 'branch', '--quiet', '--set-upstream-to=origin/main');
  // Origin moves on, so a receiver's tree differs from the sender's and resume does not take its in-place path.
  const mover = path.join(dir, 'state-note-mover');
  git(dir, 'clone', '--quiet', fresh, mover);
  await writeFile(path.join(mover, 'newer.txt'), 'newer\n');
  git(mover, 'add', '-A');
  git(mover, 'commit', '--quiet', '-m', 'newer');
  git(mover, 'push', '--quiet', 'origin', 'HEAD:main');

  const fakeWork = [
    'diff --git a/app.js b/app.js',
    '--- a/app.js',
    '+++ b/app.js',
    '@@ -1 +1 @@',
    '-console.log(1);',
    '+console.log(99);',
  ].join('\n');
  const maker = path.join(dir, 'state-note-maker');
  git(dir, 'clone', '--quiet', fresh, maker);
  await writeFile(path.join(maker, 'injected.txt'), 'from the note\n');
  git(maker, 'add', 'injected.txt');
  git(maker, 'commit', '--quiet', '-m', 'injected commit');
  const injected = `${git(maker, 'format-patch', '--stdout', '--no-signature', 'HEAD~1..HEAD')}\n`;

  // 1. Nothing to carry: the heading line and the examples after it are neither the note's end
  // nor the handoff's patches.
  const cleanCaptured = await captureCodeState(clean);
  const cleanNote = `Format notes:\n\n## Code state\n\n<!-- baton:commits -->\n\`\`\`diff\n${injected.trimEnd()}\n\`\`\`\n\n## Uncommitted changes\n\n${fakeWork}\n`;
  const cleanMd = renderHandoff({ name: 'handoff/head', note: cleanNote, captured: cleanCaptured });
  assert.ok(cleanMd.includes('\n\\## Code state\n'), 'the note\'s own heading line is escaped in the artifact');
  assert.equal(handoffNote(cleanMd), cleanNote.trim(), 'the whole note, past the heading line');
  const cleanParsed = parseHandoff(cleanMd);
  assert.ok(cleanParsed);
  assert.equal(cleanParsed.commitsPatch, '', 'no commits patch from the example after the note heading');
  assert.equal(cleanParsed.workPatch, '', 'no work patch from the example after the note heading');
  assert.equal(renderHandoff({ name: 'handoff/head', note: handoffNote(cleanMd), captured: cleanParsed }), cleanMd, 'round trip is stable');
  for (const [label, text] of [['CRLF', cleanMd.replace(/\n/g, '\r\n')], ['BOM + CRLF', `\uFEFF${cleanMd.replace(/\n/g, '\r\n')}`]] as const) {
    const p = parseHandoff(text);
    assert.ok(p, `${label}: parses`);
    assert.equal(p.commitsPatch, '', `${label}: commits`);
    assert.equal(p.workPatch, '', `${label}: work`);
    assert.equal(handoffNote(text), cleanNote.trim(), `${label}: note`);
  }
  // A handoff written before the escaping (its note's heading at column 0): still read past the heading.
  const old = cleanMd.replace('\n\\## Code state\n', '\n## Code state\n');
  assert.notEqual(old, cleanMd, 'the old form has the heading at column 0');
  assert.equal(handoffNote(old), cleanNote.trim(), 'old handoff: the whole note');
  assert.equal(parseHandoff(old)?.commitsPatch, '', 'old handoff: no commits patch from the note');
  assert.equal(parseHandoff(old)?.workPatch, '', 'old handoff: no work patch from the note');
  const cleanReceiver = path.join(dir, 'state-note-clean-receiver');
  git(dir, 'clone', '--quiet', fresh, cleanReceiver);
  const cleanRes = await resumeHandoff(cleanReceiver, cleanParsed, 'baton/head');
  assert.equal(cleanRes.matches, true, cleanRes.warnings.join('; '));
  assert.deepEqual(cleanRes.warnings, []);
  assert.equal(await readFile(path.join(cleanReceiver, 'app.js'), 'utf8'), 'console.log(1);\n', 'the note example was not applied');
  assert.equal(git(cleanReceiver, 'log', '-1', '--format=%s'), 'base', 'no commit from the note was applied');
  assert.equal(existsSync(path.join(cleanReceiver, 'injected.txt')), false, 'the note example commit was not applied');

  // 2. Work only: the note's heading + commits example before `## Uncommitted changes` is not a commits block.
  const workOnly = path.join(dir, 'state-note-workonly');
  git(dir, 'clone', '--quiet', fresh, workOnly);
  git(workOnly, 'branch', '--quiet', '--set-upstream-to=origin/main');
  await writeFile(path.join(workOnly, 'app.js'), 'console.log(2);\n');
  const workCaptured = await captureCodeState(workOnly);
  assert.equal(workCaptured.commitsPatch, '');
  assert.ok(workCaptured.workPatch.length > 0);
  const workNote = `Format notes:\n\n## Code state\n\n<!-- baton:commits -->\n\`\`\`diff\n${injected.trimEnd()}\n\`\`\`\n\n## Uncommitted changes\n\n${fakeWork}\n`;
  const workMd = renderHandoff({ name: 'handoff/headwork', note: workNote, captured: workCaptured });
  const workParsed = parseHandoff(workMd);
  assert.ok(workParsed);
  assert.equal(workParsed.commitsPatch, '', 'no commits patch from the note');
  assert.equal(workParsed.workPatch, workCaptured.workPatch, 'the real work patch');
  assert.equal(handoffNote(workMd), workNote.trim());
  const workReceiver = path.join(dir, 'state-note-workonly-receiver');
  git(dir, 'clone', '--quiet', fresh, workReceiver);
  const workRes = await resumeHandoff(workReceiver, workParsed, 'baton/headwork');
  assert.equal(workRes.matches, true, workRes.warnings.join('; '));
  assert.deepEqual(workRes.warnings, []);
  assert.equal(git(workReceiver, 'log', '-1', '--format=%s'), 'newer', 'no commit from the note was applied');
  assert.equal(existsSync(path.join(workReceiver, 'injected.txt')), false);
  assert.equal(await readFile(path.join(workReceiver, 'app.js'), 'utf8'), 'console.log(2);\n', 'the real work patch was applied');

  // 3. Both blocks, with the heading inside a fenced example and a pasted table of another handoff
  // in the note: the whole note reads back and both real patches are chosen.
  const both = await captureCodeState(sender);
  assert.ok(both.commitsPatch.length > 0 && both.workPatch.length > 0);
  const otherTable = renderHandoff({
    name: 'handoff/other',
    note: 'Other handoff.',
    captured: {
      state: { ...both.state, remote: 'https://example.invalid/other.git', branch: 'other', base: 'f'.repeat(40), base_ref: 'origin/other', commits: 7, files: ['other.ts'], tree: '1'.repeat(40) },
      commitsPatch: '',
      workPatch: '',
    },
  }).split('\n').slice(0, 20).join('\n');
  assert.ok(otherTable.includes('## Code state') && otherTable.includes('| Working tree |'));
  const fencedNote = `The tail looks like this:\n\n\`\`\`md\n${otherTable}\n\`\`\`\n\nThe block format:\n\n<!-- baton:work -->\n\`\`\`diff\n${fakeWork}\n\`\`\`\n\nThat was an example.`;
  const fencedMd = renderHandoff({ name: 'handoff/fenced', note: fencedNote, captured: both });
  assert.equal(handoffNote(fencedMd), fencedNote, 'note with a fenced heading and pasted table');
  const fencedParsed = parseHandoff(fencedMd);
  assert.ok(fencedParsed);
  assert.equal(fencedParsed.commitsPatch, both.commitsPatch, 'real commits patch');
  assert.equal(fencedParsed.workPatch, both.workPatch, 'real work patch');
  assert.equal(renderHandoff({ name: 'handoff/fenced', note: handoffNote(fencedMd), captured: fencedParsed }), fencedMd, 'round trip is stable');

  // 4. A hand-edited handoff whose code-state table is gone still ends the note at its heading and
  // reads the blocks after it.
  const editBase = renderHandoff({ name: 'handoff/edit', note: 'Hand note.', captured: both });
  const edited = editBase.replace(/## Code state\n\n\| \| \|[\s\S]*?\n## Resume/, '## Code state\n\n(hand-written summary)\n\n## Resume');
  assert.notEqual(edited, editBase);
  assert.equal(handoffNote(edited), 'Hand note.');
  const editedParsed = parseHandoff(edited);
  assert.ok(editedParsed);
  assert.equal(editedParsed.commitsPatch, both.commitsPatch);
  assert.equal(editedParsed.workPatch, both.workPatch);
});

test('a pre-round-45 handoff whose note pastes its own code-state table keeps the whole note and its real blocks (round 46)', async () => {
  // A handoff written before round 45 escaped a note's `## Code state` line carries the note as the
  // sender wrote it. When the same code is handed off again (same repository, branch, base, commit
  // count, files and working-tree hash), a note that pastes that handoff's table — or a whole
  // handoff block — holds a byte-identical copy of the generated table, which comes before the real
  // tail. Round 45 matched the first such table, so the note ended at the pasted table and an
  // example patch after it could be parsed as the handoff's own block. The generated table is the
  // one the generated `## Resume` steps follow.
  const both = await captureCodeState(sender);
  const clean = { state: both.state, commitsPatch: '', workPatch: '' };
  const base = renderHandoff({ name: 'handoff/own', note: 'Base.', captured: clean });
  const tableStart = base.indexOf('## Code state');
  const ownTable = base.slice(tableStart, base.indexOf('\n\n## Resume', tableStart));
  assert.ok(ownTable.startsWith('## Code state\n\n| | |') && ownTable.includes('| Working tree |'));
  const fakeWork = [
    'diff --git a/app.js b/app.js',
    '--- a/app.js',
    '+++ b/app.js',
    '@@ -1 +1 @@',
    '-console.log(1);',
    '+console.log(99);',
  ].join('\n');
  const unescapeOld = (md: string): string => md.replace(/^\\(## Code state[ \t]*)$/gm, '$1');

  // 1. Nothing to carry: the pasted table is not the boundary, and the example after it is not a work patch.
  const cleanNote = `The code state of this handoff:\n\n${ownTable}\n\nHow a work block looks:\n\n<!-- baton:work -->\n\`\`\`diff\n${fakeWork}\n\`\`\`\n\nThat was an example.`;
  const cleanMd = unescapeOld(renderHandoff({ name: 'handoff/own', note: cleanNote, captured: clean }));
  for (const [label, text] of [['LF', cleanMd], ['CRLF', cleanMd.replace(/\n/g, '\r\n')], ['BOM + CRLF', `\uFEFF${cleanMd.replace(/\n/g, '\r\n')}`]] as const) {
    assert.equal(handoffNote(text), cleanNote, `${label}: the whole note`);
    const parsed = parseHandoff(text);
    assert.ok(parsed, `${label}: parses`);
    assert.equal(parsed.commitsPatch, '', `${label}: no commits patch`);
    assert.equal(parsed.workPatch, '', `${label}: the note's example is not the work patch`);
  }

  // 2. Both patches: the note's pasted table and example do not hide the real blocks.
  const dupNote = `Earlier handoff of the same code:\n\n${ownTable}\n\nA work example:\n\n<!-- baton:work -->\n\`\`\`diff\n${fakeWork}\n\`\`\`\n\nend.`;
  const dupMd = unescapeOld(renderHandoff({ name: 'handoff/own', note: dupNote, captured: both }));
  assert.equal(handoffNote(dupMd), dupNote, 'whole note with a pasted table and example');
  const dupParsed = parseHandoff(dupMd);
  assert.ok(dupParsed);
  assert.equal(dupParsed.commitsPatch, both.commitsPatch, 'real commits patch');
  assert.equal(dupParsed.workPatch, both.workPatch, 'real work patch');
  assert.equal(renderHandoff({ name: 'handoff/own', note: handoffNote(dupMd), captured: dupParsed }), renderHandoff({ name: 'handoff/own', note: dupNote, captured: both }), 're-rendered with the escapes');

  // 3. A note quoting a whole handoff block of the same code (a nested tail with its own Resume steps).
  const inner = unescapeOld(renderHandoff({ name: 'handoff/inner', note: 'Inner note.', captured: clean }));
  assert.ok(inner.includes('\n## Code state\n\n| | |'), 'the quoted block carries an unescaped table');
  const nestedNote = `Previous handoff:\n\n${inner}\n\nThat was the previous one.`;
  const nestedMd = unescapeOld(renderHandoff({ name: 'handoff/outer', note: nestedNote, captured: both }));
  assert.equal(handoffNote(nestedMd), nestedNote, 'whole note with a quoted handoff block');
  const nestedParsed = parseHandoff(nestedMd);
  assert.ok(nestedParsed);
  assert.equal(nestedParsed.commitsPatch, both.commitsPatch, 'real commits patch, not the quoted block');
  assert.equal(nestedParsed.workPatch, both.workPatch, 'real work patch');

  // 4. A commit message whose body quotes the whole generated tail (the same table and Resume steps):
  // the generated table before the commits block is still the boundary, not the copy inside the patch.
  const tail = base.slice(tableStart).trimEnd();
  const cmPatch = `From ${'0'.repeat(40)} Mon Sep 17 00:00:00 2001\nFrom: Test <test@example.invalid>\nDate: Mon, 1 Jan 2024 00:00:00 +0000\nSubject: [PATCH] subject\n\n${tail}\n---\n a.js | 1 +\n 1 file changed, 1 insertion(+)\n\n${fakeWork}\n-- \n2.40.0\n\n`;
  const cmCaptured = { state: both.state, commitsPatch: cmPatch, workPatch: `${fakeWork}\n` };
  const cmMd = renderHandoff({ name: 'handoff/cm', note: 'A commit quotes the tail.', captured: cmCaptured });
  const cmParsed = parseHandoff(cmMd);
  assert.ok(cmParsed);
  assert.equal(cmParsed.commitsPatch, cmPatch, 'commits patch with the tail quoted in its message');
  assert.equal(cmParsed.workPatch, cmCaptured.workPatch, 'work patch after that commits patch');
  assert.equal(handoffNote(cmMd), 'A commit quotes the tail.');
});

test('every brief writer recognises a brief Baton wrote after it was saved with CRLF, and overwrites it', async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  assert.equal(carriesMark(`${HANDOFF_MARK}\r\n\r\n# Handoff\r\n`, HANDOFF_MARK), true);
  assert.equal(carriesMark('# Theirs\r\n', HANDOFF_MARK), false);
  const writers = [
    ['copilot', writeCopilotInstructions],
    ['cline', writeClineRules],
    ['roo', writeRooRules],
    ['continue', writeContinueRules],
    ['zed', writeZedRules],
    ['goose', writeGooseHints],
    ['opencode', writeOpenCodeInstructions],
    ['amazon-q', writeAmazonQRules],
    ['aider', writeAiderHandoff],
  ] as const;
  for (const [name, write] of writers) {
    const repo = path.join(dir, 'crlf-' + name);
    git(dir, 'init', '--quiet', '-b', 'main', repo);
    const first = await write(repo, text);
    await writeFile(first.file, (await readFile(first.file, 'utf8')).replace(/\n/g, '\r\n'));
    const second = await write(repo, text.replace('# Handoff', '# Handoff 2'));
    assert.equal(second.file, first.file, `${name}: the CRLF copy is Baton's own, so the same file is rewritten`);
    assert.match(await readFile(first.file, 'utf8'), /# Handoff 2/, name);
  }
});

test('resume refuses a dirty checkout and an unknown base, and leaves the checkout as it was', async () => {
  const captured = await captureCodeState(sender);
  const receiver = await clone('receiver-dirty');
  await writeFile(path.join(receiver, 'app.js'), 'local edit\n');
  await assert.rejects(resumeHandoff(receiver, captured, 'baton/x'), /uncommitted changes/);
  git(receiver, 'checkout', '--', 'app.js');

  const bogus = { ...captured, state: { ...captured.state, base: 'f'.repeat(40) } };
  await assert.rejects(resumeHandoff(receiver, bogus, 'baton/y'), /needs to push|not in this checkout/);

  // A patch that cannot apply: the branch is removed and the old one checked out again.
  const broken = { ...captured, workPatch: 'diff --git a/nope b/nope\n--- a/nope\n+++ b/nope\n@@ -1 +1 @@\n-a\n+b\n' };
  await assert.rejects(resumeHandoff(receiver, broken, 'baton/z'), /did not apply/);
  assert.equal(git(receiver, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(git(receiver, 'branch', '--list', 'baton/z'), '');
  assert.equal(git(receiver, 'status', '--porcelain'), '');
});

test('who picks up: the agent running the command, else the agent the handoff was for, else cli', () => {
  // Claude Code sets CLAUDECODE=1 for the commands it runs; Codex sets CODEX_THREAD_ID (and CODEX_SANDBOX*).
  assert.equal(callingAgent({ CLAUDECODE: '1' }), 'claude-code');
  assert.equal(callingAgent({ CODEX_THREAD_ID: '019b' }), 'codex');
  assert.equal(callingAgent({ CODEX_SANDBOX: 'seatbelt' }), 'codex');
  assert.equal(callingAgent({}), undefined);
  assert.equal(callingAgent({ CLAUDECODE: '1', CODEX_THREAD_ID: '019b' }), undefined, 'one inside the other: no telling which');
  const none = {};
  // A same-person handoff from a Codex session (`--to` defaults to claude-code): Claude Code picks it up.
  assert.equal(receivingAgent({ user: 'alice', to: 'claude-code', target: 'claude-code', env: none }), 'claude-code');
  // The agent running the command wins over the address.
  assert.equal(receivingAgent({ user: 'alice', to: 'claude-code', target: 'claude-code', env: { CODEX_THREAD_ID: 'x' } }), 'codex');
  // --to-user bob: addressed to bob/codex.
  assert.equal(receivingAgent({ user: 'bob', to: 'bob/codex', target: 'codex', env: none }), 'codex');
  assert.equal(receivingAgent({ user: 'Bob', to: 'carol/cursor, bob/codex@desk', env: none }), 'codex');
  // Someone else's handoff, a person rather than an agent, or no handoff brief: still the CLI.
  assert.equal(receivingAgent({ user: 'alice', to: 'bob/codex', target: 'codex', env: none }), 'cli');
  assert.equal(receivingAgent({ user: 'alice', to: 'alice', env: none }), 'cli');
  assert.equal(receivingAgent({ user: 'alice', env: none }), 'cli');
  assert.equal(receivingAgent({ user: 'alice', to: 'x', target: 'not an agent!', env: none }), 'cli');
});

test('remote URLs lose their credentials and compare by host and path', () => {
  assert.equal(cleanRemote('https://user:ghp_secret@github.com/a/b.git'), 'https://github.com/a/b.git');
  assert.equal(cleanRemote('git@github.com:a/b.git'), 'git@github.com:a/b.git');
  assert.ok(sameRemote('git@github.com:A/b.git', 'https://github.com/a/b'));
  assert.ok(!sameRemote('https://github.com/a/b', 'https://github.com/a/c'));
  assert.equal(parseHandoff('# just a note\n'), null);
});

test('a checkout with nothing to carry still hands off its commit', async () => {
  const quiet = await clone('quiet');
  const captured = await captureCodeState(quiet);
  assert.equal(captured.state.commits, 0);
  assert.equal(captured.workPatch, '');
  assert.equal(captured.state.base, git(quiet, 'rev-parse', 'HEAD'));
  const md = renderHandoff({ name: 'n', note: '', captured });
  assert.ok(!md.includes('<!-- baton:work -->'));
  assert.deepEqual(parseHandoff(md)?.state, captured.state);
});

test('resume reports a working tree that does not match the sender', async () => {
  const captured = await captureCodeState(sender);
  const receiver = await clone('receiver-mismatch');
  const claimed = { ...captured, state: { ...captured.state, tree: '0'.repeat(40) } };
  const res = await resumeHandoff(receiver, claimed, 'baton/mismatch');
  assert.equal(res.matches, false);
  assert.equal(res.tree, captured.state.tree, 'the rebuilt tree is still the real one');
  assert.ok(res.warnings.some((w) => w.includes('differs from the sender')), res.warnings.join('; '));
});

/**
 * Run `fn` as on a machine with no git identity: no name or email in the environment, and a
 * global config that forbids guessing them (`user.useConfigOnly`), so git refuses to commit
 * just as it does on a fresh container or CI runner.
 */
async function withoutGitIdentity<T>(fn: () => Promise<T>): Promise<T> {
  const keys = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'GIT_CONFIG_GLOBAL'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const global = path.join(dir, 'no-identity.gitconfig');
  await writeFile(global, '[user]\n\tuseConfigOnly = true\n');
  for (const k of keys) delete process.env[k];
  process.env.GIT_CONFIG_GLOBAL = global;
  try {
    return await fn();
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test('resume on a machine with no git identity: refused up front, or committed as the fallback', async () => {
  const captured = await captureCodeState(sender);
  assert.equal(captured.state.commits, 1);
  const receiver = await clone('receiver-anon');
  const head = git(receiver, 'rev-parse', 'HEAD');

  // Without a fallback: refused before anything is touched, with the command that fixes it.
  // (Before 2026-12-17 git am failed half-way with "Committer identity unknown" and rolled back.)
  await withoutGitIdentity(() =>
    assert.rejects(resumeHandoff(receiver, captured, 'baton/anon'), (err: Error) => {
      assert.match(err.message, /no git identity/);
      assert.ok(err.message.includes('git config --global user.name'), err.message);
      return true;
    }),
  );
  assert.equal(git(receiver, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(git(receiver, 'rev-parse', 'HEAD'), head);
  assert.equal(git(receiver, 'branch', '--list', 'baton/anon'), '');
  assert.equal(git(receiver, 'status', '--porcelain'), '');

  // With the Baton identity as the fallback (what the CLI and the MCP tool pass): the commits
  // are rebuilt with the sender as author and the fallback as committer, and it says so.
  const fallback = fallbackCommitter({ user: 'Bob Q', agent: 'codex', machine: 'ci-box' });
  assert.deepEqual(fallback, { name: 'Bob Q/codex@ci-box via Baton', email: 'bob-q@baton.invalid' });
  const res = await withoutGitIdentity(() => resumeHandoff(receiver, captured, 'baton/anon', { fallbackCommitter: fallback }));
  assert.equal(res.matches, true, res.warnings.join('; '));
  assert.equal(res.committer, 'Bob Q/codex@ci-box via Baton <bob-q@baton.invalid>');
  assert.ok(res.warnings.some((w) => w.includes('no git identity') && w.includes('git config --global user.email')), res.warnings.join('; '));
  assert.equal(git(receiver, 'log', '-1', '--format=%s|%an <%ae>|%cn <%ce>'), 'step one|Test <test@example.invalid>|Bob Q/codex@ci-box via Baton <bob-q@baton.invalid>');

  // A machine that has an identity keeps using it: no fallback, no warning.
  const known = await clone('receiver-known');
  const plain = await resumeHandoff(known, captured, 'baton/known', { fallbackCommitter: fallback });
  assert.equal(plain.committer, undefined);
  assert.deepEqual(plain.warnings, []);
  assert.equal(git(known, 'log', '-1', '--format=%cn'), 'Test');
});

test('resume in the folder the sender worked in: picked up in place, nothing touched', async () => {
  // Its own checkout, as on one machine where Codex continues in Claude Code's folder. The
  // sender's secret-looking file (.env) is there too but was left out of the handoff: still in place.
  const captured = await captureCodeState(sender);
  const before = { status: git(sender, 'status', '--porcelain'), head: git(sender, 'rev-parse', 'HEAD'), branch: git(sender, 'rev-parse', '--abbrev-ref', 'HEAD') };
  const res = await resumeHandoff(sender, parseHandoff(renderHandoff({ name: 'handoff/main', note: '', captured }))!, 'baton/never');
  assert.equal(res.in_place, true);
  assert.equal(res.matches, true);
  assert.equal(res.branch, 'main');
  assert.equal(res.tree, captured.state.tree);
  assert.deepEqual({ status: git(sender, 'status', '--porcelain'), head: git(sender, 'rev-parse', 'HEAD'), branch: git(sender, 'rev-parse', '--abbrev-ref', 'HEAD') }, before);
  assert.equal(git(sender, 'branch', '--list', 'baton/never'), '');

  // The folder moved on since the handoff: not the handoff's files any more, so refused, with the way out.
  await writeFile(path.join(sender, 'later.txt'), 'edited after the handoff\n');
  try {
    await assert.rejects(resumeHandoff(sender, captured, 'baton/never'), /uncommitted changes that are not the handoff's.*git worktree add \.\.\/sender-resume/);
  } finally {
    await rm(path.join(sender, 'later.txt'));
  }
});

test('parseHandoff and parseBrief stay linear on hostile marker text: many begin markers with "--" and no closing "-->"', () => {
  // A host of begin markers, each followed by "--", with no "} -->" to end any of them: a lazy `.*?`
  // regex rescanned from every marker (quadratic: ~1.5 s at this size); a scan that looks for the
  // closing "} -->" once is linear.
  const hostile = (marker: string): string => `<!-- ${marker} {`.repeat(12_000) + '-- x '.repeat(12_000);
  for (const [marker, parse] of [
    ['baton-handoff:v1', parseHandoff],
    ['baton-session:v1', parseBrief],
  ] as const) {
    const text = hostile(marker);
    // CPU time, not wall time: a loaded machine stretches wall time of the same linear work.
    const before = process.cpuUsage();
    const out = parse(text);
    const used = process.cpuUsage(before);
    const ms = (used.user + used.system) / 1000;
    assert.equal(out, null);
    assert.ok(ms < 750, `${marker}: took ${ms.toFixed(0)} ms of CPU on ${text.length} bytes`);
  }
  // The generated headers still parse, and a marker quoted inside a note does not hide the real one.
  const good = '<!-- baton-handoff:v1 {"v":1,"remote":"","branch":"main","head":"' + 'a'.repeat(40) + '","base":"' + 'a'.repeat(40) + '","base_ref":"","commits":0,"tree":"' + 'b'.repeat(40) + '","files":[],"skipped":[]} -->\n';
  assert.equal(parseHandoff(good)?.state.branch, 'main');
  // Marker-like text that is not a JSON header does not hide the real header after it; a first
  // header that is JSON but not a code state is still the one read (null), as before.
  assert.equal(parseHandoff(`<!-- baton-handoff:v1 not json -->\n${good}`)?.state.branch, 'main');
  assert.equal(parseHandoff(`<!-- baton-handoff:v1 {"v":1,"base":"nothex"} -->\n${good}`), null);
  assert.deepEqual(parseBrief('<!-- baton-session:v1 {"v":1,"agent":"codex"} -->\n'), parseBrief('<!-- baton-session:v1 {"v":1,"agent":"codex"} -->\n'));
});

test('brief writers refuse a symbolic link inside the repository: nothing is written through it', async () => {
  const room = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-links-')));
  try {
    const outside = path.join(room, 'outside');
    await mkdir(outside);
    const repo = path.join(room, 'repo');
    await mkdir(repo);
    execFileSync('git', ['init', '-q'], { cwd: repo });
    // A linked rules folder (`.cursor` -> outside): cursor's rule file would land outside.
    await symlink(outside, path.join(repo, '.cursor'));
    await assert.rejects(writeCursorRule(repo, '# brief\n'), /\.cursor is a symbolic link/);
    // A dangling AGENTS.md link: OpenCode's writer would create the target outside.
    await symlink(path.join(outside, 'agents-target.md'), path.join(repo, 'AGENTS.md'));
    await assert.rejects(writeOpenCodeInstructions(repo, '# brief\n'), /AGENTS\.md is a symbolic link/);
    assert.deepEqual(await readdir(outside), []);
    // A linked `.baton` folder: a fallback brief (Forge, with the repository's own AGENTS.md) stays out.
    const repo2 = path.join(room, 'repo2');
    await mkdir(repo2);
    execFileSync('git', ['init', '-q'], { cwd: repo2 });
    await writeFile(path.join(repo2, 'AGENTS.md'), '# the repository own\n');
    await symlink(outside, path.join(repo2, '.baton'));
    await assert.rejects(writeForgeContext(repo2, '# brief\n'), /\.baton is a symbolic link/);
    assert.deepEqual(await readdir(outside), []);
    assert.equal(await readFile(path.join(repo2, 'AGENTS.md'), 'utf8'), '# the repository own\n');
    // A plain repository is written as before.
    const repo3 = path.join(room, 'repo3');
    await mkdir(repo3);
    execFileSync('git', ['init', '-q'], { cwd: repo3 });
    const res = await writeOpenCodeInstructions(repo3, '# brief\n');
    assert.equal(res.file, path.join(repo3, 'AGENTS.md'));
    assert.equal(await readFile(res.file, 'utf8'), '# brief\n');
  } finally {
    await rm(room, { recursive: true, force: true });
  }
});
