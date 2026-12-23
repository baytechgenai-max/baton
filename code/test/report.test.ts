import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { buildBrief } from '../src/brief.js';
import type { SessionBrief } from '../src/brief.js';
import { bundleToRecord, makeBundle, parseBundle, serializeBundle } from '../src/bundle.js';
import { buildReport, escapeHtml, renderReportHtml, renderReportMarkdown } from '../src/report.js';
import { parseSession } from '../src/session.js';
import { LEAKS, claudeSession, codexCliSession, writeClaude, writeCodex } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * `baton report`: the session brief as a readable handoff report (Markdown or one self-contained
 * HTML file) from a session or a bundle. Unit cases build the brief directly; the CLI cases drive
 * the real binary with a scratch HOME, so no real agent store is read.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const ROOT = path.resolve('/Users/me/app');
const SESSION = '7a1b2c3d-0000-4000-8000-00000000abcd';
const CODEX_ID = '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001';

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

/** A Claude Code transcript with prompts, edits and shell runs (plus the usual leaks). */
function transcript(
  cwd: string,
  id: string,
  spec: { prompts: string[]; edits: { path: string; create?: boolean }[]; runs: string[]; at?: string },
): string {
  let t = Date.parse(spec.at ?? '2026-12-20T09:00:00.000Z');
  const lines: Record<string, unknown>[] = [];
  const base = (type: string): Record<string, unknown> => {
    const at = t;
    t += 1000;
    return { type, sessionId: id, cwd, gitBranch: 'main', isSidechain: false, uuid: `u${at}`, timestamp: new Date(at).toISOString() };
  };
  const user = (content: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ ...base('user'), message: { role: 'user', content }, ...extra });
  const assistant = (blocks: unknown[]): Record<string, unknown> => ({ ...base('assistant'), message: { role: 'assistant', content: blocks } });
  const result = (tid: string, failed: boolean, toolUseResult: unknown = {}): Record<string, unknown> => ({
    ...base('user'),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: failed ? 'Error: Exit code 1 LEAK-TOOL-OUTPUT' : 'ok LEAK-TOOL-OUTPUT', is_error: failed }] },
    toolUseResult,
  });
  for (const text of spec.prompts) lines.push(user(text));
  lines.push(assistant([{ type: 'thinking', thinking: 'LEAK-REASONING', signature: 'x' }]));
  spec.edits.forEach((edit, i) => {
    const tid = `edit-${i}`;
    lines.push(assistant([{ type: 'tool_use', id: tid, name: edit.create ? 'Write' : 'Edit', input: { file_path: path.join(cwd, edit.path), content: 'LEAK-FILE-BODY', old_string: 'LEAK-FILE-BODY', new_string: 'LEAK-FILE-BODY' } }]));
    lines.push(result(tid, false, edit.create ? { type: 'create', filePath: path.join(cwd, edit.path) } : { filePath: path.join(cwd, edit.path) }));
  });
  spec.runs.forEach((command, i) => {
    const tid = `run-${i}`;
    lines.push(assistant([{ type: 'tool_use', id: tid, name: 'Bash', input: { command } }]));
    lines.push(result(tid, true, { stdout: 'LEAK-TOOL-OUTPUT', stderr: '', metadata: { exit_code: 1 } }));
  });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

const directReport = () => {
  const rec = parseSession('claude-code', claudeSession(ROOT, SESSION));
  return buildReport(buildBrief(rec, { root: ROOT, prompts: true }));
};

test('buildReport turns the brief into the report sections, and both renderings carry the same content', () => {
  const rec = parseSession('claude-code', claudeSession(ROOT, SESSION));
  const brief = buildBrief(rec, { root: ROOT, prompts: true });
  const r = buildReport(brief);

  assert.equal(r.v, 1);
  assert.equal(r.title, 'Handoff report: Claude Code session 7a1b2c3d');
  assert.equal(r.agent, 'claude-code');
  assert.equal(r.agent_label, 'Claude Code');
  assert.equal(r.session, SESSION);
  assert.equal(r.goal, 'Add a --port flag to the server, default 8080, and make the tests pass.');
  assert.equal(r.latest, 'Also accept PORT from the environment.');
  assert.equal(r.prompts_omitted, false);
  assert.deepEqual(r.done.map((s) => s.step), ['Parse --port in the CLI']);
  assert.deepEqual(r.next_steps.map((s) => [s.step, s.status]), [
    ['Update the server tests', 'in_progress'],
    ['Document the flag in the README', 'pending'],
  ]);
  assert.equal(r.plan_tool, 'TodoWrite');
  assert.deepEqual(r.files.map((f) => [f.path, f.change]), [
    ['src/server.js', 'edited'],
    ['src/port.js', 'created'],
  ]);
  assert.equal(r.files_outside, 1);
  assert.deepEqual(r.failed, [
    { command: 'npm test', exit: 1 },
    { command: 'export API_TOKEN=*** && git push https://gh_***@example.com/r.git', exit: 128 },
  ]);
  assert.deepEqual(r.unrecorded, []);
  assert.deepEqual(r.questions, [
    'Should --port accept 0 for a random port?',
    'Do you want me to keep the old SERVER_PORT variable as a fallback?',
  ]);
  assert.equal(r.counts.prompts, 2);
  assert.equal(r.counts.commands, 4);
  assert.equal(r.truncated, false);
  assert.match(r.time, /^2026-12-19 \d\d:\d\d to \d\d:\d\d UTC$/);

  const md = renderReportMarkdown(r);
  assert.match(md, /^# Handoff report: Claude Code session 7a1b2c3d$/m);
  assert.match(md, /^- \*\*Agent:\*\* Claude Code$/m);
  assert.match(md, /^- \*\*Session:\*\* `7a1b2c3d-0000-4000-8000-00000000abcd`$/m);
  assert.match(md, /^- \*\*Time:\*\* 2026-12-19 /m);
  assert.match(md, /^## Goal$/m);
  assert.match(md, /^> Add a --port flag to the server, default 8080, and make the tests pass\.$/m);
  assert.match(md, /^\*\*Latest request:\*\*$/m);
  assert.match(md, /^> Also accept PORT from the environment\.$/m);
  assert.match(md, /^## What was done$/m);
  assert.match(md, /^- \[x\] Parse --port in the CLI$/m);
  assert.match(md, /^## Files changed$/m);
  assert.match(md, /^- `src\/server\.js` \(edited\)$/m);
  assert.match(md, /^- `src\/port\.js` \(created\)$/m);
  assert.match(md, /^- and 1 file outside the repository \(not named\)$/m);
  assert.match(md, /^## Commands$/m);
  assert.match(md, /^- `npm test` \(exit 1\)$/m);
  assert.match(md, /^- `export API_TOKEN=\*\*\* && git push https:\/\/gh_\*\*\*@example\.com\/r\.git` \(exit 128\)$/m);
  assert.ok(!md.includes('npm run lint'), 'a command that failed and then passed is not listed');
  assert.match(md, /^## Next steps$/m);
  assert.match(md, /^- \[~\] Update the server tests$/m);
  assert.match(md, /^- \[ \] Document the flag in the README$/m);
  assert.match(md, /^- Should --port accept 0 for a random port\?$/m);
  assert.match(md, /^- Do you want me to keep the old SERVER_PORT variable as a fallback\?$/m);
  noLeaks(md);

  const html = renderReportHtml(r);
  assert.match(html, /^<!doctype html>$/m);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>Handoff report: Claude Code session 7a1b2c3d<\/title>/);
  assert.match(html, /<dt>Agent<\/dt><dd>Claude Code<\/dd>/);
  assert.match(html, /<dt>Session<\/dt><dd><code>7a1b2c3d-0000-4000-8000-00000000abcd<\/code><\/dd>/);
  assert.match(html, /<dt>Time<\/dt><dd>2026-12-19 /);
  assert.match(html, /<h2>Goal<\/h2>/);
  assert.match(html, /<blockquote>Add a --port flag to the server, default 8080, and make the tests pass\.<\/blockquote>/);
  assert.match(html, /<h2>What was done<\/h2>/);
  assert.match(html, /<span class="status">\[x\]<\/span> Parse --port in the CLI/);
  assert.match(html, /<h2>Files changed<\/h2>/);
  assert.match(html, /<code>src\/server\.js<\/code> \(edited\)/);
  assert.match(html, /<h2>Commands<\/h2>/);
  assert.match(html, /<code>npm test<\/code> \(exit 1\)/);
  assert.match(html, /<h2>Next steps<\/h2>/);
  assert.match(html, /<span class="status">\[~\]<\/span> Update the server tests/);
  assert.match(html, /Should --port accept 0 for a random port\?/);
  noLeaks(html);
});

test('a synthetic session and its exported bundle produce the same report content', () => {
  const rec = parseSession('claude-code', claudeSession(ROOT, SESSION));
  const direct = buildReport(buildBrief(rec, { root: ROOT, prompts: true }));

  const bundle = parseBundle(serializeBundle(makeBundle(rec, { cwd: ROOT, now: new Date('2026-12-23T01:02:03.000Z') })));
  const rebuilt = bundleToRecord(bundle, { root: ROOT });
  const fromBundle = buildReport(buildBrief(rebuilt, { root: ROOT, prompts: true }));

  assert.deepEqual(fromBundle, direct);
  assert.equal(renderReportMarkdown(fromBundle), renderReportMarkdown(direct));
  assert.equal(renderReportHtml(fromBundle), renderReportHtml(direct));
});

test('html escapes markup in file names, prompts, steps, commands and questions', () => {
  const rec = parseSession(
    'claude-code',
    transcript(ROOT, SESSION, {
      prompts: ['Fix <b>bold</b> & "quoted" <script>alert(1)</script>'],
      edits: [{ path: 'src/<script>alert.js', create: true }, { path: 'src/<img src=x onerror=alert(1)>.js', create: true }],
      runs: ['echo <script>bad</script> && test "<" ">" "&"'],
    }),
    ROOT,
  );
  const r = buildReport(buildBrief(rec, { root: ROOT, prompts: true }));
  const html = renderReportHtml(r);
  assert.ok(!html.includes('<script'), 'no raw <script tag in the HTML');
  assert.ok(!html.includes('<img'), 'no raw <img tag in the HTML');
  assert.ok(html.includes('&lt;script&gt;alert.js'), 'the file name is escaped');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;.js'), 'the second file name is escaped');
  assert.ok(html.includes('Fix &lt;b&gt;bold&lt;/b&gt; &amp; &quot;quoted&quot; &lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('echo &lt;script&gt;bad&lt;/script&gt; &amp;&amp; test &quot;&lt;&quot; &quot;&gt;&quot; &quot;&amp;&quot;'));
  // The Markdown keeps the text as code, not as markup.
  const md = renderReportMarkdown(r);
  assert.ok(md.includes('`src/<script>alert.js`'));
  assert.equal(escapeHtml(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
});

test('the html is one self-contained, print-friendly file with no scripts or external requests', () => {
  // A session whose own text has no URL, so any URL in the file would be the template's.
  const rec = parseSession('codex', codexCliSession(ROOT, CODEX_ID));
  const r = buildReport(buildBrief(rec, { root: ROOT, prompts: true }));
  const html = renderReportHtml(r);
  assert.match(html, /<dt>Agent<\/dt><dd>Codex<\/dd>/);
  assert.match(html, /Fix the flaky retry test in test\/retry\.test\.js\./);
  assert.ok(html.startsWith('<!doctype html>\n<html lang="en">'));
  assert.ok(html.includes('<meta charset="utf-8">'));
  assert.ok(html.includes('<style>'));
  assert.ok(html.includes('@media print'));
  assert.ok(html.includes('break-inside: avoid'));
  for (const banned of ['<script', '<link', '<img', '<iframe', '<object', '<embed', ' src=', ' href=', '@import', 'url(', 'http://', 'https://', '//cdn', 'javascript:']) {
    assert.ok(!html.includes(banned), `the HTML must not contain ${banned}`);
  }
  // No URL at all: nothing to fetch when the file is opened offline.
  assert.ok(!/https?:\/\//i.test(html));
});

test('report handles empty sections, commits, unrecorded commands and omitted prompts', () => {
  const brief: SessionBrief = {
    v: 1,
    agent: 'codex',
    session: '0193aaaa-bbbb-7ccc-8ddd-eeeeffff0001',
    prompts: 0,
    prompts_omitted: true,
    plan: [],
    files: [],
    files_outside: 0,
    failed: [],
    questions: [],
    commands: 0,
    tool_calls: 0,
    masked: 0,
    truncated: true,
  };
  const empty = buildReport(brief);
  assert.equal(empty.time, 'not recorded');
  assert.equal(empty.prompts_omitted, true);
  const md = renderReportMarkdown(empty);
  assert.match(md, /The prompts were left out of this report\./);
  assert.match(md, /\*\*Time:\*\* not recorded/);
  assert.equal((md.match(/None recorded\./g) ?? []).length, 3);
  assert.match(md, /Shortened to fit\./);
  const html = renderReportHtml(empty);
  assert.match(html, /<dt>Time<\/dt><dd>not recorded<\/dd>/);
  assert.match(html, /class="empty">The prompts were left out of this report\.<\/p>/);
  assert.match(html, /class="empty">None recorded\.<\/p>/);
  assert.match(html, /Shortened to fit\./);

  const withMore = buildReport({
    ...brief,
    prompts: 3,
    prompts_omitted: false,
    goal: 'Ship the report',
    plan: [{ step: 'Write the module', status: 'completed' }, { step: 'Wire the CLI', status: 'pending' }],
    commits: ['abc1234 add report'],
    failed: [],
    unrecorded: ['npm run build'],
    questions: [],
    files: [{ path: 'src/report.ts', change: 'created' }],
    files_untraced: ['notes.txt'],
    truncated: false,
  });
  const more = renderReportMarkdown(withMore);
  assert.match(more, /^> Ship the report$/m);
  assert.match(more, /^- \[x\] Write the module$/m);
  assert.match(more, /^- commit `abc1234 add report`$/m);
  assert.match(more, /^- `src\/report\.ts` \(created\)$/m);
  assert.match(more, /^\*\*Also uncommitted, not traced to the session/m);
  assert.match(more, /^- `notes\.txt`$/m);
  assert.match(more, /Commands run \(outcome not recorded by Codex\):/);
  assert.match(more, /^- `npm run build`$/m);
  assert.match(more, /^- \[ \] Wire the CLI$/m);
  const moreHtml = renderReportHtml(withMore);
  assert.match(moreHtml, /commit <code>abc1234 add report<\/code>/);
  assert.match(moreHtml, /outcome not recorded by Codex/);
});

// ---------------------------------------------------------------------------------------------
// The CLI

let dir = '';
let home = '';
let repo = '';
let other = '';
let emptyRepo = '';
let bundleFile = '';
let bundleCodex = '';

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
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-report-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  other = path.join(dir, 'elsewhere');
  emptyRepo = path.join(dir, 'empty');
  await mkdir(home, { recursive: true });
  await mkdir(repo, { recursive: true });
  await mkdir(other, { recursive: true });
  await mkdir(emptyRepo, { recursive: true });
  const aFile = await writeClaude(path.join(home, '.claude'), repo, SESSION, claudeSession(repo, SESSION));
  await utimes(aFile, new Date('2026-12-19T09:05:00Z'), new Date('2026-12-19T09:05:00Z'));
  const cFile = await writeCodex(path.join(home, '.codex'), CODEX_ID, codexCliSession(repo, CODEX_ID));
  await utimes(cFile, new Date('2026-12-19T08:05:00Z'), new Date('2026-12-19T08:05:00Z'));
  bundleFile = path.join(dir, 'claude.baton.json');
  bundleCodex = path.join(dir, 'codex.baton.json');
  const expA = await baton(['export', SESSION.slice(0, 8), '--out', bundleFile, '--repo', repo]);
  assert.equal(expA.code, 0, expA.stderr);
  const expC = await baton(['export', 'codex', '--out', bundleCodex, '--repo', repo]);
  assert.equal(expC.code, 0, expC.stderr);
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('CLI: default prints Markdown to stdout; a session and its bundle give the same report', async () => {
  const fromSession = await baton(['report', 'latest']);
  assert.equal(fromSession.code, 0, fromSession.stderr);
  assert.match(fromSession.stdout, /^# Handoff report: Claude Code session 7a1b2c3d$/m);
  assert.match(fromSession.stdout, /^## Goal$/m);
  assert.match(fromSession.stdout, /^> Add a --port flag to the server, default 8080, and make the tests pass\.$/m);
  assert.match(fromSession.stdout, /^## What was done$/m);
  assert.match(fromSession.stdout, /^- \[x\] Parse --port in the CLI$/m);
  assert.match(fromSession.stdout, /^## Files changed$/m);
  assert.match(fromSession.stdout, /^- `src\/server\.js` \(edited\)$/m);
  assert.match(fromSession.stdout, /^## Commands$/m);
  assert.match(fromSession.stdout, /^- `npm test` \(exit 1\)$/m);
  assert.match(fromSession.stdout, /^## Next steps$/m);
  assert.match(fromSession.stdout, /^- \[ \] Document the flag in the README$/m);
  noLeaks(fromSession.stdout);

  // The same session by id prefix, and its exported bundle, give byte-identical Markdown.
  const byId = await baton(['report', SESSION.slice(0, 8)]);
  assert.equal(byId.code, 0, byId.stderr);
  assert.equal(byId.stdout, fromSession.stdout);
  const fromBundle = await baton(['report', bundleFile], {}, other);
  assert.equal(fromBundle.code, 0, fromBundle.stderr);
  assert.equal(fromBundle.stdout, fromSession.stdout);
  // A bundle under another .json name is recognised by its content, not just its file name.
  const renamed = path.join(dir, 'renamed.json');
  await writeFile(renamed, await readFile(bundleFile, 'utf8'));
  const fromRenamed = await baton(['report', renamed], {}, other);
  assert.equal(fromRenamed.code, 0, fromRenamed.stderr);
  assert.equal(fromRenamed.stdout, fromSession.stdout);

  // --json is the same structured report either way.
  const jsonSession = await baton(['report', 'latest', '--json']);
  const jsonBundle = await baton(['report', bundleFile, '--json'], {}, other);
  assert.equal(jsonSession.code, 0, jsonSession.stderr);
  assert.equal(jsonBundle.code, 0, jsonBundle.stderr);
  const a = JSON.parse(jsonSession.stdout);
  const b = JSON.parse(jsonBundle.stdout);
  assert.deepEqual(b, a);
  assert.deepEqual(a, directReport());
  assert.deepEqual(Object.keys(a), [
    'v', 'title', 'agent', 'agent_label', 'session', 'started', 'ended', 'time', 'goal', 'latest', 'prompts_omitted',
    'done', 'next_steps', 'commits', 'plan', 'plan_tool', 'files', 'files_outside', 'files_untraced', 'failed', 'unrecorded', 'questions', 'counts', 'truncated',
  ]);
  noLeaks(jsonSession.stdout);

  // Another agent's session by agent name, and --repo from elsewhere.
  const codex = await baton(['report', 'codex', '--repo', repo], {}, other);
  assert.equal(codex.code, 0, codex.stderr);
  assert.match(codex.stdout, /^# Handoff report: Codex session 0193aaaa$/m);
  assert.match(codex.stdout, /^> Fix the flaky retry test in test\/retry\.test\.js\.$/m);
  assert.match(codex.stdout, /^- `npm test -- retry` \(exit 1\)$/m);
  noLeaks(codex.stdout);
});

test('CLI: --md writes Markdown, --html writes one self-contained file, --no-prompt leaves prompts out', async () => {
  const plain = await baton(['report', 'latest']);
  assert.equal(plain.code, 0, plain.stderr);

  const mdFile = path.join(dir, 'out', 'report.md');
  const md = await baton(['report', 'latest', '--md', mdFile]);
  assert.equal(md.code, 0, md.stderr);
  assert.match(md.stdout, /Report written to .*report\.md \([^)]+, Markdown\):/);
  assert.match(md.stdout, /Handoff report: Claude Code session 7a1b2c3d/);
  assert.equal(await readFile(mdFile, 'utf8'), `${plain.stdout.trimEnd()}\n`);

  const htmlFile = path.join(dir, 'out', 'report.html');
  const html = await baton(['report', 'latest', '--html', htmlFile]);
  assert.equal(html.code, 0, html.stderr);
  assert.match(html.stdout, /Report written to .*report\.html \([^)]+, self-contained HTML\):/);
  assert.match(html.stdout, /Open it in a browser, or print it from there\./);
  const text = await readFile(htmlFile, 'utf8');
  assert.ok(text.startsWith('<!doctype html>'));
  assert.ok(text.includes('<style>'));
  assert.ok(text.includes('@media print'));
  assert.ok(text.includes('<dt>Agent</dt><dd>Claude Code</dd>'));
  assert.ok(text.includes('<dt>Session</dt><dd><code>7a1b2c3d-0000-4000-8000-00000000abcd</code></dd>'));
  for (const banned of ['<script', '<link', ' src=', ' href=', '@import', 'url(', 'javascript:']) assert.ok(!text.includes(banned), banned);
  assert.ok(!/<(?:script|link|img|iframe|object|embed|a)\b/i.test(text), 'no element that could load anything or link out');
  noLeaks(text);

  // The HTML from the session and from the bundle are identical too.
  const htmlFromBundle = await baton(['report', bundleFile, '--html', path.join(dir, 'out', 'bundle.html')], {}, other);
  assert.equal(htmlFromBundle.code, 0, htmlFromBundle.stderr);
  assert.equal(await readFile(path.join(dir, 'out', 'bundle.html'), 'utf8'), text);

  // --json with a file reports what was written.
  const jsonOut = await baton(['report', 'latest', '--json', '--md', path.join(dir, 'out', 'again.md')]);
  assert.equal(jsonOut.code, 0, jsonOut.stderr);
  const written = JSON.parse(jsonOut.stdout);
  assert.equal(written.format, 'md');
  assert.equal(written.file, path.join(dir, 'out', 'again.md'));
  assert.ok(written.bytes > 0);
  assert.deepEqual(written.report, directReport());

  // --no-prompt leaves the goal and latest prompt out.
  const quiet = await baton(['report', 'latest', '--no-prompt']);
  assert.equal(quiet.code, 0, quiet.stderr);
  assert.match(quiet.stdout, /The prompts were left out of this report\./);
  assert.ok(!quiet.stdout.includes('Add a --port flag'));
  assert.ok(!quiet.stdout.includes('Also accept PORT'));
});

test('CLI: report reads an imported bundle by id in a repository with no session store', async () => {
  const bobHome = path.join(dir, 'home-bob');
  await mkdir(bobHome, { recursive: true });
  const bobEnv = { HOME: bobHome, USERPROFILE: bobHome, XDG_DATA_HOME: path.join(bobHome, '.local', 'share'), CLAUDE_CONFIG_DIR: path.join(bobHome, '.claude'), BATON_USER: 'bob', BATON_MACHINE: 'b2' };
  const repoB = path.join(dir, 'repo-bob');
  await mkdir(repoB, { recursive: true });
  execFileSync('git', ['init', '--quiet', '-b', 'main', repoB], { cwd: dir, env: env(bobEnv), stdio: 'ignore' });
  const imp = await baton(['import', bundleCodex, '--repo', repoB], bobEnv, repoB);
  assert.equal(imp.code, 0, imp.stderr);
  const byId = await baton(['report', CODEX_ID.slice(0, 8), '--repo', repoB], bobEnv, repoB);
  assert.equal(byId.code, 0, byId.stderr);
  assert.match(byId.stdout, /^# Handoff report: Codex session 0193aaaa$/m);
  assert.match(byId.stdout, /^- `npm test -- retry` \(exit 1\)$/m);
  const byBundle = await baton(['report', bundleCodex, '--repo', repoB], bobEnv, repoB);
  assert.equal(byBundle.code, 0, byBundle.stderr);
  assert.equal(byId.stdout, byBundle.stdout);
});

test('CLI: missing sessions, missing bundles and bad arguments fail clearly', async () => {
  const none = await baton(['report']);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /baton: Which session or bundle: baton report <session-id\|latest\|AGENT\|bundle\.baton\.json>/);

  const missingSession = await baton(['report', 'nosuchsession']);
  assert.equal(missingSession.code, 1);
  assert.match(missingSession.stderr, /baton: No session matches "nosuchsession"\./);

  const empty = await baton(['report', 'latest', '--repo', emptyRepo], {}, other);
  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /baton: No Claude Code, Codex, .* session found for empty\./);

  const missingBundle = await baton(['report', path.join(dir, 'nope.baton.json')]);
  assert.equal(missingBundle.code, 1);
  assert.match(missingBundle.stderr, /baton: Handoff bundle not found:/);

  const both = await baton(['report', 'latest', '--html', path.join(dir, 'a.html'), '--md', path.join(dir, 'a.md')]);
  assert.equal(both.code, 1);
  assert.match(both.stderr, /Give one of --html FILE or --md FILE, not both\./);

  const tampered = JSON.parse(await readFile(bundleFile, 'utf8'));
  tampered.record.prompts[0] = 'changed after export';
  const tamperedFile = path.join(dir, 'tampered.baton.json');
  await writeFile(tamperedFile, JSON.stringify(tampered));
  const bad = await baton(['report', tamperedFile]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /checksum does not match/);

  const help = await baton(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.ok(help.stdout.includes('report <session-id|latest|AGENT|bundle.baton.json>'), help.stdout);
  assert.ok(help.stdout.includes('--html FILE'), help.stdout);
  assert.ok(help.stdout.includes('--md FILE'), help.stdout);
});
