import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { HANDOFF_MARK, JCODE_CONTEXT, JCODE_FALLBACK, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection } from '../src/brief.js';
import { briefNextStep, callingAgent, writeJcodeContext } from '../src/handoff.js';
import { JcodeSession, jcodeHome, jcodeJournalPath, jcodeSessionPath, jcodeTodoPlan, parseJcodeSession } from '../src/jcode-session.js';
import { findSessions, parseSession, pickSession, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { JCODE_ID, JCODE_JOURNAL_ID, JCODE_SECOND_ID, at, jcodeJournalStory, jcodeShort, jcodeStory, writeJcodeSession } from './jcode-fixtures.js';
import { LEAKS, claudeSession } from './session-fixtures.js';

/**
 * jcode sessions in a brief, and the brief written where jcode reads its project prompt overlay: prompts (a hidden
 * context reminder and a display_role notice are not), applied edits (`edit`, `write` made or overwrote, `patch` /
 * `apply_patch` ✓ lines; failed, blocked and ✗ ones changed nothing), every way a bash run ends (exit code, promoted to
 * background, started in the background, refused, no result), the todo list (cancelled items dropped), open questions
 * (a user_response reply too), the journal replayed over the snapshot as jcode does; finding a folder's sessions under
 * ~/.jcode/sessions (JCODE_HOME, BATON_JCODE_DIR); the brief in `.jcode/prompt-overlay.md`, kept out of git, never
 * over a file of the person's own. Every path is under a temp folder; no real jcode folder is read.
 */

const rel = (root: string, f: string) => (f.startsWith(root) ? path.relative(root, f).split(path.sep).join('/') : f);

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

let dir = '';
before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-jcode-')));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A temp home with nothing of any agent's; jcode's home is `<home>/.jcode` unless the test moves it. */
async function home(name: string): Promise<{ env: NodeJS.ProcessEnv; h: string; repo: string; jhome: string }> {
  const h = path.join(dir, name);
  const repo = path.join(h, 'app');
  await mkdir(repo, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: h,
    USERPROFILE: h,
    BATON_CRUSH_DIR: path.join(h, 'crush'),
    BATON_GOOSE_DIR: path.join(h, 'goose'),
    BATON_QWEN_DIR: path.join(h, 'qwen'),
    BATON_ZED_DIR: path.join(h, 'zed'),
    BATON_ROO_DIR: path.join(h, 'roo'),
    BATON_KILO_DIR: path.join(h, 'kilo'),
    BATON_CLINE_DIR: path.join(h, 'cline'),
    BATON_VSCODE_DIR: path.join(h, 'vscode'),
    CONTINUE_GLOBAL_DIR: path.join(h, 'continue'),
    XDG_DATA_HOME: path.join(h, 'data'),
    CLAUDE_CONFIG_DIR: path.join(h, 'claude'),
    CODEX_HOME: path.join(h, 'codex'),
    BATON_CURSOR_DIR: path.join(h, 'cursor'),
    GEMINI_CLI_HOME: path.join(h, 'gemini'),
    COPILOT_HOME: path.join(h, 'copilot'),
    BATON_AIDER_HOME: path.join(h, 'aider'),
  };
  return { env, h, repo, jhome: path.join(h, '.jcode') };
}

function assertStory(rec: SessionRecord, repo: string): void {
  assert.equal(rec.agent, 'jcode');
  assert.equal(rec.cwd, repo);
  // The person's two prompts; the hidden context reminder and the scheduler's message are not prompts.
  assert.deepEqual(rec.prompts, ['Make greet() trim GREETING, then run the tests.', 'Also keep the old behaviour behind a flag.']);
  // The todo list as it last stood: the cancelled item is left out.
  assert.deepEqual(rec.plan, [
    { step: 'Trim GREETING in greet.js', status: 'completed' },
    { step: 'Cover GREETING=" hi " in test.js', status: 'in_progress' },
  ]);
  assert.equal(rec.planTool, 'todo');
  // Applied edits only: the failed edit and the blocked write changed nothing; write says "Created" or "Updated";
  // apply_patch's ✓ lines are the files it changed, its ✗ line changed nothing.
  assert.deepEqual(
    [...rec.files].map(([f, c]) => [rel(repo, f), c]),
    [
      ['greet.js', 'edited'],
      ['test/trim.test.js', 'created'],
      ['src/a.js', 'edited'],
      ['new.txt', 'created'],
      ['old.txt', 'deleted'],
    ],
  );
  assert.deepEqual(rec.commands, [
    { command: 'node test.js', failed: false },
    { command: "GREETING=' hi ' node test.js", failed: true, exit: 1 },
    { command: 'npm run build', failed: false, unrecorded: true }, // promoted to background after its timeout
    { command: 'npm run serve', failed: false, unrecorded: true }, // started in the background
    // `rm -rf /` was refused by the destructive-command gate (a tool error): it never ran.
    { command: 'npm run e2e', failed: false, unrecorded: true }, // no result
  ]);
  // The first turn's question was superseded by the next prompt; the user_response reply ends the session with a question.
  assert.deepEqual(rec.questions, ['Should test.js trim GREETING too?']);
  assert.equal(rec.toolCalls, 15);
  assert.equal(rec.start, Date.parse(at(0)));
  assert.equal(rec.end, Date.parse(at(14)));
}

test('a jcode session: prompts, applied edits, every way a command ends, the todo list, open questions; reasoning, outputs and file bodies never read', async () => {
  const { env, repo, jhome } = await home('read');
  const story = jcodeStory(repo);
  const file = await writeJcodeSession(jhome, JCODE_ID, story);
  // Parsed in memory.
  assertStory(parseSession('jcode', JSON.stringify(story), repo), repo);
  // From disk.
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [['jcode', JCODE_ID, file, repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, JCODE_ID);
  assertStory(rec, repo);
  const brief = buildBrief(rec, { root: repo, target: 'codex', prompts: true });
  const md = formatBrief(brief, 'codex', { from: 'pat/jcode@m1' });
  noLeaks(JSON.stringify(brief) + md);
  assert.match(md, /handoff from a jcode session/);
  assert.match(md, /- `GREETING=' hi ' node test\.js` \(exit 1\)/);
  assert.match(md, /Commands the previous agent ran, outcome not recorded by jcode[\s\S]*- `npm run build` \(outcome not recorded by jcode\)\n- `npm run serve` \(outcome not recorded by jcode\)\n- `npm run e2e` \(outcome not recorded by jcode\)/);
  assert.ok(!md.includes('rm -rf /'), 'a refused command never ran');
  assert.equal(parseBrief(renderBriefSection(brief))?.agent, 'jcode');
});

test('the journal replayed over the snapshot: stale lines skipped, duplicate message ids dropped, metadata and appended messages taken; a repeated id in a snapshot keeps the first copy', async () => {
  const { env, repo, jhome } = await home('journal');
  const { snapshot, journal } = jcodeJournalStory(repo);
  const file = await writeJcodeSession(jhome, JCODE_JOURNAL_ID, snapshot, `${journal}not json at all\n`);
  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file]), [['jcode', JCODE_JOURNAL_ID, file]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.id, JCODE_JOURNAL_ID);
  assert.deepEqual(rec.prompts, ['First prompt.', 'Second prompt.', 'Third prompt.']);
  assert.deepEqual(rec.commands, [{ command: 'node test.js', failed: true, exit: 2 }]);
  assert.equal(rec.toolCalls, 1);
  assert.equal(rec.start, Date.parse(at(0)));
  assert.equal(rec.end, Date.parse(at(6)));
  assert.ok(!rec.prompts.some((p) => p.includes('LEAK')), 'a stale or duplicate journal line is not read');

  // A snapshot that repeated a message id (an old replay bug) keeps the first copy; the second is not a prompt.
  const dup = {
    ...snapshot,
    messages: [...(snapshot.messages as Record<string, unknown>[]), { id: 'j1', role: 'user', content: [{ type: 'text', text: 'LEAK-DUPLICATE' }], timestamp: at(1) }],
  };
  const twice = parseSession('jcode', JSON.stringify(dup), repo);
  assert.deepEqual(twice.prompts, ['First prompt.']);
  assert.equal(twice.toolCalls, 0);
});

const jmsg = (id: string, role: 'user' | 'assistant', time: string, content: Record<string, unknown>[], extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, role, content, timestamp: time, ...extra });
const jtext = (t: string): Record<string, unknown> => ({ type: 'text', text: t });
const jcall = (id: string, name: string, input: unknown): Record<string, unknown> => ({ type: 'tool_use', id, name, input });
const jresult = (id: string, content: string, isError = false): Record<string, unknown> => ({ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) });

test('the bash foreground timeout on the detached path (no "(not killed)") is still running: outcome not recorded by jcode, not a success', () => {
  const root = path.join(dir, 'detached');
  const snapshot = {
    id: 'session_det_1',
    parent_id: null,
    title: 'Run the suite',
    created_at: at(0),
    updated_at: at(1),
    working_dir: root,
    original_working_dir: root,
    status: 'Closed',
    messages: [
      jmsg('d1', 'user', at(0), [jtext('Run the suite.')]),
      // execute_reload_persistable_foreground (bash.rs): the Unix agent turn's ordinary foreground path. Its
      // timeout message has no "(not killed)" (that phrase is the in-process child path's).
      jmsg('d2', 'assistant', at(0, 10), [jcall('b1', 'bash', { command: 'npm test', timeout: 30000 })]),
      jmsg('d3', 'user', at(0, 40), [
        jresult(
          'b1',
          'Command exceeded the foreground timeout after 30.0s and is continuing in background.\n\nTask ID: bg-3\nName: npm test\nForeground time used: 30.0s\nOutput file: /tmp/bg-3.out\n\nUse the bg tool to check it.',
        ),
      ]),
    ],
  };
  const rec = parseJcodeSession(JSON.stringify(snapshot), root);
  assert.deepEqual(rec.commands, [{ command: 'npm test', failed: false, unrecorded: true }]);
});

test('a journal line torn mid-write and glued to a complete entry: the glued entry is salvaged as jcode does; a torn tail is dropped', async () => {
  const { env, repo, jhome } = await home('salvage');
  const { snapshot } = jcodeJournalStory(repo);
  const meta = (m: number) => ({ updated_at: at(m), title: 'Old title', working_dir: repo, original_working_dir: repo, status: 'Active', saved: false });
  const entry = (m: number, ...msgs: Record<string, unknown>[]) => JSON.stringify({ meta: meta(m), append_messages: msgs });
  const torn = '{"meta":{"updated_at":"2026-12-20T10:04:00Z","title":"Ol';
  // A torn line without a newline, then the next append on the same line (persistence.rs
  // `salvage_glued_journal_entries`); a complete entry with a torn tail after it loses only the tail.
  const lines = [
    `${torn}${entry(4, jmsg('g1', 'user', at(4), [jtext('Salvaged prompt.')]))}`,
    `${entry(5, jmsg('g2', 'user', at(5), [jtext('After the torn tail.')]))}{"meta":{"updated_at":"2026`,
    '{ this is not json at all',
    entry(6, jmsg('g3', 'user', at(6), [jtext('Third prompt.')])),
  ];
  await writeJcodeSession(jhome, JCODE_JOURNAL_ID, snapshot, `${lines.join('\n')}\n`);
  const rec = await readSession((await findSessions(repo, env))[0]!, env);
  assert.deepEqual(rec.prompts, ['First prompt.', 'Salvaged prompt.', 'After the torn tail.', 'Third prompt.']);
  assert.equal(rec.end, Date.parse(at(6)));
});

test('jcode edges: multiedit, patch with moved-to, display_role notices and a bare [Scheduled task], a meta-only journal entry moving working_dir', () => {
  const root = path.join(dir, 'edges');
  const moved = path.join(dir, 'edges-moved');
  const snapshot = {
    id: 'session_edge_1',
    parent_id: null,
    title: 'Edges',
    created_at: at(0),
    updated_at: at(10),
    working_dir: root,
    original_working_dir: root,
    status: 'Active',
    messages: [
      jmsg('e1', 'user', at(0), [jtext('[Scheduled task]\nnightly check\nLEAK-SCHEDULE-NO-ROLE')]),
      jmsg('e2', 'user', at(0), [jtext('Jarvis prompt.')], { display_role: 'jarvis_user' }),
      jmsg('e3', 'user', at(0), [jtext('LEAK-BACKGROUND')], { display_role: 'background_task' }),
      jmsg('e4', 'user', at(0), [jtext('LEAK-ACTIVITY')], { display_role: 'file_activity' }),
      // An older multiedit call is an edit like edit.
      jmsg('e5', 'assistant', at(1), [jcall('c1', 'multiedit', { file_path: 'a.js', edits: [{ old_string: 'a', new_string: 'b' }] })]),
      jmsg('e6', 'user', at(1, 1), [jresult('c1', 'Edited a.js: applied 1 edits')]),
      // The patch tool (unified diff) reports ✓ lines too; a move changes both files.
      jmsg('e7', 'assistant', at(2), [jcall('c2', 'patch', { patch_text: '--- a/old.js\n+++ b/new.js\n' })]),
      jmsg('e8', 'user', at(2, 1), [jresult('c2', '✓ src/b.js: modified (2 hunks), moved to src/c.js\nLEAK-DIFF\n\n✓ src/d.js: deleted')]),
      // An assistant reasoning block only: not text, not a question.
      jmsg('e9', 'assistant', at(3), [{ type: 'anthropic_thinking', thinking: 'LEAK-THINKING', signature: 'x' }]),
    ],
  };
  const rec0 = parseJcodeSession(JSON.stringify(snapshot), root);
  assert.deepEqual(rec0.prompts, ['Jarvis prompt.']);
  assert.deepEqual(
    [...rec0.files].map(([f, c]) => [rel(root, f), c]),
    [
      ['a.js', 'edited'],
      ['src/b.js', 'edited'],
      ['src/c.js', 'edited'],
      ['src/d.js', 'deleted'],
    ],
  );
  assert.deepEqual(rec0.questions, []);

  // A meta-only journal entry written after the snapshot is taken (no messages to compare), ends the stale prefix
  // and applies its metadata: jcode `apply_journal_meta` moves the session's working_dir, and updated_at is the end.
  const parser = new JcodeSession(root);
  parser.snapshot(snapshot);
  // Written no later than the snapshot: stale, its working_dir is not taken.
  assert.equal(parser.journalLine(JSON.stringify({ meta: { updated_at: at(10), working_dir: path.join(dir, 'stale') } })), true);
  // Written after it: taken.
  assert.equal(parser.journalLine(JSON.stringify({ meta: { updated_at: at(11), working_dir: moved, original_working_dir: root } })), true);
  const rec = parser.finish();
  assert.equal(rec.cwd, moved);
  assert.equal(rec.end, Date.parse(at(11)));
});

test('where jcode keeps its sessions: <home>/sessions/<id>.json and the journal beside it; JCODE_HOME, BATON_JCODE_DIR; by folder, name, id or file', async () => {
  // The home: $JCODE_HOME as given, else ~/.jcode; BATON_JCODE_DIR replaces both.
  assert.equal(jcodeHome({ HOME: '/h' }, 'linux'), path.posix.join('/h', '.jcode'));
  assert.equal(jcodeHome({ HOME: '/h' }, 'darwin'), path.posix.join('/h', '.jcode'));
  assert.equal(jcodeHome({ HOME: '/h', JCODE_HOME: '/jh' }, 'linux'), '/jh');
  assert.equal(jcodeHome({ HOME: '/h', JCODE_HOME: '/jh', BATON_JCODE_DIR: '/b' }, 'darwin'), '/b');
  assert.equal(jcodeHome({ USERPROFILE: 'C:\\Users\\a' }, 'win32'), path.win32.join('C:\\Users\\a', '.jcode'));
  assert.equal(jcodeHome({ USERPROFILE: 'C:\\Users\\a', JCODE_HOME: 'D:\\jh' }, 'win32'), 'D:\\jh');
  assert.equal(jcodeHome({ USERPROFILE: 'C:\\Users\\a', JCODE_HOME: 'D:\\jh', BATON_JCODE_DIR: 'E:\\b' }, 'win32'), 'E:\\b');
  // The paths: sessions/<id>.json, and the snapshot's stem + .journal.jsonl.
  assert.equal(jcodeSessionPath('/jh', 'session_fox_1'), path.join('/jh', 'sessions', 'session_fox_1.json'));
  assert.equal(jcodeJournalPath(path.join('/jh', 'sessions', 'session_fox_1.json')), path.join('/jh', 'sessions', 'session_fox_1.journal.jsonl'));

  const { env, h, repo, jhome } = await home('where');
  const main = await writeJcodeSession(jhome, JCODE_ID, jcodeStory(repo));
  const second = await writeJcodeSession(jhome, JCODE_SECOND_ID, jcodeShort(repo, JCODE_SECOND_ID, 'Second task', 20));
  // A session of a folder inside the checkout counts; one of another folder does not.
  const sub = path.join(repo, 'sub');
  await mkdir(sub, { recursive: true });
  const inner = await writeJcodeSession(jhome, 'session_sub_1', jcodeShort(sub, 'session_sub_1', 'Inside', 21));
  const elsewhere = path.join(h, 'elsewhere');
  await mkdir(elsewhere, { recursive: true });
  await writeJcodeSession(jhome, 'session_other_1', jcodeShort(elsewhere, 'session_other_1', 'Elsewhere', 7));
  // Not session files: backups, in-flight temp files, other JSON.
  await writeFile(path.join(jhome, 'sessions', `${JCODE_ID}.bak`), JSON.stringify(jcodeStory(repo)));
  await writeFile(path.join(jhome, 'sessions', `${JCODE_ID}.tmp.123.456`), JSON.stringify(jcodeStory(repo)));
  await writeFile(path.join(jhome, 'sessions', 'notes.json'), JSON.stringify({ hello: 'world' }));
  await writeFile(path.join(jhome, 'sessions', 'broken.json'), '{ not json');

  const found = await findSessions(repo, env);
  assert.deepEqual(found.map((s) => [s.agent, s.id, s.file, s.cwd]), [
    ['jcode', 'session_sub_1', inner, sub],
    ['jcode', JCODE_SECOND_ID, second, repo],
    ['jcode', JCODE_ID, main, repo],
  ]);
  assert.equal((await pickSession(found, 'jcode', repo)).file, inner);
  assert.equal((await pickSession(found, JCODE_SECOND_ID.slice(0, 12), repo)).file, second);
  // By path: the id and folder come from the snapshot.
  const byFile = await pickSession([], main, path.join(h, 'other'));
  assert.deepEqual([byFile.agent, byFile.id, byFile.cwd], ['jcode', JCODE_ID, repo]);
  // A file that is not a jcode snapshot (no created_at / updated_at / messages) is not claimed as one.
  const otherJson = path.join(dir, 'not-jcode.json');
  await writeFile(otherJson, JSON.stringify({ hello: 'world', messages: [] }));
  await assert.rejects(pickSession([], otherJson, repo), /is not a Gemini CLI session/);

  // JCODE_HOME moves the home; BATON_JCODE_DIR wins over it.
  const other = await home('where-jcode-home');
  await writeJcodeSession(path.join(other.h, 'custom-jcode'), JCODE_ID, jcodeStory(other.repo));
  assert.deepEqual((await findSessions(other.repo, { ...other.env, JCODE_HOME: path.join(other.h, 'custom-jcode') })).map((s) => s.id), [JCODE_ID]);
  assert.deepEqual((await findSessions(other.repo, { ...other.env, JCODE_HOME: path.join(other.h, 'nope'), BATON_JCODE_DIR: path.join(other.h, 'custom-jcode') })).map((s) => s.id), [JCODE_ID]);

  // None here: the message says where jcode's are read from.
  const none = await home('where-none');
  await assert.rejects(pickSession(await findSessions(none.repo, none.env), 'jcode', none.repo), /No jcode session found for app\..*~\/\.jcode\/sessions \(jcode\).*jcode: JCODE_HOME \/ BATON_JCODE_DIR/);
});

test('jcode edges: an empty snapshot reads as an empty record, junk and unreadable files are skipped, a missing home lists nothing, a symlinked checkout finds the same session, win32 forms', async () => {
  const { env, h, repo, jhome } = await home('edges');
  const sessions = path.join(jhome, 'sessions');
  await mkdir(sessions, { recursive: true });
  const empty = path.join(sessions, 'j-empty.json');
  await writeFile(empty, JSON.stringify({ id: 'j-empty', created_at: '2026-12-23T00:00:00Z', updated_at: '2026-12-23T00:00:00Z', working_dir: repo, messages: [] }));
  await writeFile(path.join(sessions, 'j-junk.json'), '{"hello":"world","messages":[]}');
  await writeFile(path.join(sessions, 'j-broken.json'), '{');
  const found = (await findSessions(repo, env)).filter((s) => s.agent === 'jcode');
  assert.deepEqual(found.map((s) => [s.id, s.file, s.cwd]), [['j-empty', empty, repo]]);
  const rec = await readSession(found[0]!, env);
  assert.equal(rec.agent, 'jcode');
  assert.equal(rec.cwd, repo);
  assert.deepEqual(rec.prompts, []);
  assert.deepEqual(rec.plan, []);

  // A symlinked checkout finds the same session (folder aliases cover the real path).
  const link = path.join(h, 'app-link');
  await symlink(repo, link);
  assert.deepEqual((await findSessions(link, env)).filter((s) => s.agent === 'jcode').map((s) => s.id), ['j-empty']);

  // No jcode home: nothing listed, no error; other readers unaffected.
  const none = path.join(h, 'none');
  assert.deepEqual((await findSessions(repo, { ...env, BATON_JCODE_DIR: path.join(none, 'jcode'), JCODE_HOME: undefined })).filter((s) => s.agent === 'jcode'), []);

  // win32 path forms (built with path.win32, never path.posix.resolve on this host). A relative JCODE_HOME resolves
  // against process.cwd(), as jcode's own current_dir does; on darwin with platform win32 that is path.win32.resolve(cwd, rel).
  assert.equal(jcodeHome({ USERPROFILE: 'C:\\Users\\me', JCODE_HOME: 'D:\\jh' }, 'win32'), 'D:\\jh');
  assert.equal(jcodeHome({ USERPROFILE: 'C:\\Users\\me', JCODE_HOME: 'rel' }, 'win32'), path.win32.resolve(process.cwd(), 'rel'));
});

test('the todo result: the JSON array before Plan/Goals; cancelled items dropped, synonyms mapped', () => {
  assert.deepEqual(jcodeTodoPlan('[{"name":"a","status":"done"},{"name":"b","status":"in progress"},{"name":"c","status":"cancelled"},{"name":"d","status":"pending"}]\n\nPlan:\n{"title":"x"}'), [
    { step: 'a', status: 'completed' },
    { step: 'b', status: 'in_progress' },
    { step: 'd', status: 'pending' },
  ]);
  assert.equal(jcodeTodoPlan('not a todo result'), undefined);
  assert.equal(jcodeTodoPlan('[{"name":"a"'), undefined);
});

test('the briefs for jcode: name, format, mark, to-dos for its todo tool; what to do next; jcode marks its shells with JCODE_SESSION_ID', () => {
  const root = path.join(dir, 'fmt', 'app');
  const rec = parseJcodeSession(JSON.stringify(jcodeStory(root)), root);
  const brief = buildBrief(rec, { root, target: 'jcode', prompts: true });
  const md = formatBrief(brief, 'jcode', { from: 'pat/jcode@m1', note: 'Over to you.' });
  assert.equal(md.split('\n')[0], HANDOFF_MARK);
  assert.match(md, /# Handoff from a jcode session, for jcode\n/);
  assert.match(md, /Picked up from pat\/jcode@m1, jcode session/);
  assert.match(md, /the user and this repository's own AGENTS\.md, \.jcode\/prompt-overlay\.md and settings come first\. Delete this file once the work is picked up/);
  assert.match(md, /## To-dos\n\nRecreate them with todo \(add items with name, status pending, in_progress or completed, priority and confidence\) and keep working from the one in progress:\n\n- \[x\] Trim GREETING in greet\.js\n- \[ \] Cover GREETING=" hi " in test\.js \(in progress\)/);
  const other = buildBrief(parseSession('claude-code', claudeSession(root)), { root, target: 'jcode', prompts: true });
  const fromClaude = formatBrief(other, 'jcode', { from: 'pat/claude-code@m1' });
  assert.match(fromClaude, /# Handoff from a Claude Code session, for jcode\n/);
  noLeaks(md + fromClaude);
  for (const [name, format] of [['jcode', 'jcode'], ['JCODE', 'jcode'], ['jcode-cli', 'jcode'], ['jcodex', 'codex'], ['pi', 'pi'], ['kimi', 'kimi']] as const) {
    assert.equal(formatFor(name), format, name);
  }
  for (const name of ['jcode', 'JCODE']) assert.ok(knownAgent(name), name);
  assert.equal(knownAgent('jcodex'), false);
  assert.match(briefNextStep('jcode', {}) ?? '', /^Next: start a new jcode session \(jcode\) at the top of this repository \(jcode reads \.jcode\/prompt-overlay\.md and AGENTS\.md of its working folder into its system prompt when a session starts\): when the line above says \.jcode\/prompt-overlay\.md.*"read \.baton\/handoff\.md"/);
  assert.match(briefNextStep('jcode', { JCODE_SESSION_ID: 'session_fox_1' }) ?? '', /^The brief is in jcode's project prompt overlay now \(\.jcode\/prompt-overlay\.md, or the file named above\)/);
  assert.equal(callingAgent({ JCODE_SESSION_ID: 'session_fox_1' }), 'jcode');
  assert.equal(callingAgent({ JCODE_SESSION_ID: 'session_fox_1', CLAUDECODE: '1' }), undefined, 'one agent inside another: no telling which asked');
  assert.equal(callingAgent({ JCODE_HOME: '/jh' }), undefined);
});

function gitRepo(name: string): string {
  const repo = path.join(dir, name);
  execFileSync('git', ['init', '--quiet', '-b', 'main', repo]);
  return repo;
}

function commit(repo: string, ...files: string[]): void {
  execFileSync('git', ['add', ...files], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'own files'], { cwd: repo });
}

const status = (repo: string) => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: repo, encoding: 'utf8' });

test("the brief where jcode reads it: .jcode/prompt-overlay.md, kept out of git; .baton/handoff.md beside the person's own; never over a file of theirs", async () => {
  const text = `${HANDOFF_MARK}\n\n# Handoff\n`;
  const overlay = (repo: string) => path.join(repo, ...JCODE_CONTEXT.split('/'));
  const fallback = (repo: string) => path.join(repo, ...JCODE_FALLBACK.split('/'));
  assert.deepEqual([JCODE_CONTEXT, JCODE_FALLBACK], ['.jcode/prompt-overlay.md', '.baton/handoff.md']);

  // Nothing of jcode's: made with its folder, rewritten by a second resume, never committed; AGENTS.md stays.
  const a = gitRepo('jc-a');
  await writeFile(path.join(a, 'AGENTS.md'), '# Ours\n');
  commit(a, 'AGENTS.md');
  const first = await writeJcodeContext(a, text);
  assert.deepEqual([first.file, first.via, first.excluded], [overlay(a), 'overlay', true]);
  await writeJcodeContext(a, text.replace('# Handoff', '# Handoff 2'));
  assert.match(await readFile(overlay(a), 'utf8'), /# Handoff 2/);
  assert.equal(await readFile(path.join(a, 'AGENTS.md'), 'utf8'), '# Ours\n');
  assert.equal(status(a), '', 'the brief is not a change git sees');

  // The person's own .jcode/prompt-overlay.md: left alone, the brief goes to .baton/handoff.md.
  const b = gitRepo('jc-b');
  await mkdir(path.join(b, '.jcode'), { recursive: true });
  await writeFile(overlay(b), '# Mine\n');
  const r = await writeJcodeContext(b, text);
  assert.deepEqual([r.file, r.via], [fallback(b), 'file']);
  assert.equal(await readFile(overlay(b), 'utf8'), '# Mine\n');

  // Their own in another letter case (a case-insensitive disk reads it as .jcode/prompt-overlay.md): left alone too.
  const c = gitRepo('jc-c');
  await mkdir(path.join(c, '.jcode'), { recursive: true });
  await writeFile(path.join(c, '.jcode', 'prompt-overlay.md'), '# Mine, lower case\n');
  assert.equal((await writeJcodeContext(c, text)).via, 'file');
  assert.equal(await readFile(path.join(c, '.jcode', 'prompt-overlay.md'), 'utf8'), '# Mine, lower case\n');

  // A tracked .jcode/prompt-overlay.md (even one Baton wrote) is not changed; with .baton/handoff.md someone else's too, nothing is written.
  const t = gitRepo('jc-t');
  await mkdir(path.join(t, '.jcode'), { recursive: true });
  await writeFile(overlay(t), `${HANDOFF_MARK}\n# Tracked\n`);
  commit(t, JCODE_CONTEXT);
  assert.equal((await writeJcodeContext(t, text)).via, 'file');
  await writeFile(fallback(t), '# Theirs\n');
  await assert.rejects(writeJcodeContext(t, text), /has a \.jcode\/prompt-overlay\.md that Baton did not write \(or git tracks it\) and a \.baton\/handoff\.md the same; Baton overwrites neither/);
  assert.equal(await readFile(fallback(t), 'utf8'), '# Theirs\n');

  // From a folder inside the repository: the repository's top, where jcode starts.
  const f = gitRepo('jc-f');
  await mkdir(path.join(f, 'src'), { recursive: true });
  assert.equal((await writeJcodeContext(path.join(f, 'src'), text)).file, overlay(f));
});
