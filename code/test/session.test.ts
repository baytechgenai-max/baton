import assert from 'node:assert/strict';
import { mkdtemp, rm, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { BRIEF_LIMITS, buildBrief, formatBrief, formatFor, parseBrief, renderBriefSection } from '../src/brief.js';
import type { SessionBrief } from '../src/brief.js';
import { briefNextStep, handoffNote, renderHandoff } from '../src/handoff.js';
import { maskSecrets } from '../src/mask.js';
import { commandFiles, findSessions, parseSession, pickSession, promptText, questionsIn, readSession } from '../src/session.js';
import type { SessionRecord } from '../src/session.js';
import { LEAKS, claudeSession, codexCliSession, codexDesktopSession, codexExecSession, codexSubagentSession, writeClaude, writeCodex } from './session-fixtures.js';

/**
 * Session briefs: the Claude Code and Codex parsers on synthetic transcripts (shapes checked
 * read-only against local sessions, counts only), masking, caps, the artifact round trip, the
 * two receiving formats, and finding sessions on disk.
 */

const ROOT = path.join(path.sep, 'work', 'app');

function noLeaks(text: string): void {
  for (const leak of LEAKS) assert.ok(!text.includes(leak), `"${leak}" leaked into:\n${text}`);
}

test('Claude Code: goal, latest prompt, todo list, files, failing commands and open questions; nothing else', () => {
  const rec = parseSession('claude-code', claudeSession(ROOT));
  assert.equal(rec.id, '5f0c2a9e-1111-4222-8333-944445555666');
  assert.equal(rec.cwd, ROOT);
  // The caveat, the bare /clear, the task notification and the sub-agent prompt are not prompts.
  assert.deepEqual(rec.prompts, ['Add a --port flag to the server, default 8080, and make the tests pass.', 'Also accept PORT from the environment.']);
  assert.equal(rec.planTool, 'TodoWrite');
  assert.deepEqual(rec.plan.map((s) => s.status), ['completed', 'in_progress', 'pending']);

  const brief = buildBrief(rec, { root: ROOT, target: 'codex', prompts: true });
  assert.equal(brief.goal, 'Add a --port flag to the server, default 8080, and make the tests pass.');
  assert.equal(brief.latest, 'Also accept PORT from the environment.');
  assert.deepEqual(brief.plan[1], { step: 'Update the server tests', status: 'in_progress' });
  // The failed Edit did not change anything; the file outside the repository is counted, not named.
  assert.deepEqual(brief.files, [
    { path: 'src/server.js', change: 'edited' },
    { path: 'src/port.js', change: 'created' },
  ]);
  assert.equal(brief.files_outside, 1);
  // `npm run lint` failed, then passed: only commands whose last run failed are listed. Secrets masked.
  assert.deepEqual(brief.failed, [
    { command: 'npm test', exit: 1 },
    { command: 'export API_TOKEN=*** && git push https://gh_***@example.com/r.git', exit: 128 },
  ]);
  assert.ok(brief.masked >= 2, String(brief.masked));
  // The question answered before the latest prompt is closed; the unanswered one and the last message's question are open.
  assert.deepEqual(brief.questions, ['Should --port accept 0 for a random port?', 'Do you want me to keep the old SERVER_PORT variable as a fallback?']);
  assert.equal(brief.commands, 4);
  assert.equal(brief.prompts, 2);
  assert.equal(brief.agent, 'claude-code');
  assert.equal(brief.started, '2026-12-19T09:00:01.000Z');
  noLeaks(JSON.stringify(brief));
  noLeaks(renderBriefSection(brief));
});

test('Claude Code: the api-request-blob copies of tool calls (Claude Code 2.1.346+) are not counted again', () => {
  // Recent transcripts repeat tool_use blocks in a second entry of type "api-request-blob"
  // (same tool_use id, no result). Only user and assistant entries are read, so these add nothing.
  const blob = (content: unknown[]) => JSON.stringify({ type: 'api-request-blob', message: { role: 'assistant', content } });
  const extra = [
    blob([{ type: 'tool_use', id: 't6', name: 'Bash', input: { command: 'npm test' } }]),
    blob([{ type: 'tool_use', id: 'b1', name: 'Write', input: { file_path: `${ROOT}/src/blob-only.js`, content: 'x' } }]),
    blob([{ type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'make deploy' } }]),
    blob([{ type: 'tool_use', id: 'b3', name: 'TodoWrite', input: { todos: [{ content: 'from a blob', status: 'pending', activeForm: 'x' }] } }]),
  ].join('\n');
  const plain = buildBrief(parseSession('claude-code', claudeSession(ROOT)), { root: ROOT, target: 'codex', prompts: true });
  const withBlobs = buildBrief(parseSession('claude-code', claudeSession(ROOT) + extra + '\n'), { root: ROOT, target: 'codex', prompts: true });
  assert.deepEqual(withBlobs, plain);
  assert.equal(withBlobs.commands, 4);
});

test('Codex CLI: user_message events, update_plan, shell exit codes and apply_patch (a refused patch changes nothing)', () => {
  const rec = parseSession('codex', codexCliSession(ROOT));
  // The prompt is logged twice (response item and event) and the environment context is not a prompt.
  assert.deepEqual(rec.prompts, ['Fix the flaky retry test in test/retry.test.js.']);
  const brief = buildBrief(rec, { root: ROOT, prompts: true });
  assert.equal(brief.goal, 'Fix the flaky retry test in test/retry.test.js.');
  assert.equal(brief.latest, undefined);
  assert.equal(brief.plan_tool, 'update_plan');
  assert.deepEqual(brief.plan, [
    { step: 'Reproduce the flake', status: 'completed' },
    { step: 'Replace the sleep with a fake timer', status: 'in_progress' },
    { step: 'Run the suite 20 times', status: 'pending' },
  ]);
  assert.deepEqual(brief.files, [
    { path: 'src/retry.js', change: 'edited' },
    { path: 'test/clock.js', change: 'created' },
  ]);
  assert.deepEqual(brief.failed, [
    { command: 'npm test -- retry', exit: 1 },
    { command: 'git push origin HEAD', exit: 128 },
  ]);
  assert.deepEqual(brief.questions, ['Should the retry count come from config instead of a constant?']);
  noLeaks(JSON.stringify(brief));
});

test('Codex Desktop: item_completed UserMessage, CommandExecution, FileChange and the final AgentMessage', () => {
  const rec = parseSession('codex', codexDesktopSession(ROOT));
  assert.deepEqual(rec.prompts, ['Rename the --out flag and update its callers.']);
  const brief = buildBrief(rec, { root: ROOT });
  assert.deepEqual(brief.files, [
    { path: 'src/cli.js', change: 'edited' },
    { path: 'src/flags.js', change: 'created' },
  ]);
  // The exec script's command is counted once, from its CommandExecution event.
  assert.equal(brief.commands, 2);
  assert.deepEqual(brief.failed, [{ command: 'npm run build', exit: 2 }]);
  assert.deepEqual(brief.questions, ['Which name do you prefer, --output or --dest?']);
  noLeaks(JSON.stringify(brief));
});

test('Codex as current releases write it: exec_command patches, and one that exited 1 changed nothing', () => {
  const rec = parseSession('codex', codexExecSession(ROOT));
  assert.deepEqual(rec.prompts, ['Make the cache size configurable.']);
  const brief = buildBrief(rec, { root: ROOT, target: 'claude-code' });
  // Only the patch that applied; `src/missing.js` was refused ("Process exited with code 1").
  assert.deepEqual(brief.files, [{ path: 'src/cache.js', change: 'edited' }]);
  // Commands come from the CommandExecution events; the patches are not commands.
  assert.deepEqual(brief.failed, [{ command: 'npm test', exit: 1 }]);
  assert.equal(brief.commands, 1);
  assert.deepEqual(brief.questions, ['Should 0 turn the cache off?']);
  noLeaks(JSON.stringify(brief) + formatBrief(brief, 'claude-code', { from: 'a/codex@m' }));
});

test('prompts: harness notes are skipped, slash commands keep their arguments, reminders are cut out', () => {
  assert.equal(promptText('<task-notification>x</task-notification>'), undefined);
  assert.equal(promptText('[Request interrupted by user]'), undefined);
  assert.equal(promptText('<environment_context>x</environment_context>'), undefined);
  assert.equal(promptText('# AGENTS.md instructions for /x\n...'), undefined);
  assert.equal(promptText('<command-name>/review</command-name><command-message>review</command-message><command-args>PR 12</command-args>'), '/review PR 12');
  assert.equal(promptText('<command-name>/clear</command-name><command-args></command-args>'), undefined);
  assert.equal(promptText('Fix it\n<system-reminder>no</system-reminder>\nplease'), 'Fix it\n\nplease');
  assert.deepEqual(questionsIn('Done.\n- Should we ship? Maybe.\n```\nwhat?\n```\nOK?'), ['Should we ship?']);
});

test('prompts are left out unless the sender opts in, and the brief says so (noPrompts still wins)', () => {
  const rec = parseSession('claude-code', claudeSession(ROOT));
  for (const opts of [{}, { prompts: false }, { noPrompts: true }, { prompts: true, noPrompts: true }]) {
    const brief = buildBrief(rec, { root: ROOT, ...opts });
    assert.equal(brief.goal, undefined, JSON.stringify(opts));
    assert.equal(brief.latest, undefined);
    assert.equal(brief.prompts_omitted, true);
    assert.equal(brief.prompts, 2);
    const text = JSON.stringify(brief) + renderBriefSection(brief);
    assert.ok(!text.includes('--port flag'), text);
    assert.ok(!text.includes('PORT from the environment'), text);
    assert.match(formatBrief(brief, 'codex', { from: 'a/claude-code@m' }), /left the prompts out/);
  }
  const opted = buildBrief(rec, { root: ROOT, prompts: true });
  assert.equal(opted.prompts_omitted, undefined);
  assert.match(opted.goal!, /--port flag/);
});

test('masking: key formats, URL credentials, Baton tokens and invites, NAME=value, home folders; prose is left alone', () => {
  const home = os.homedir();
  const cases: [string, string][] = [
    ['OPENAI_API_KEY=sk-abcdefghijklmnop1234 npm start', 'OPENAI_API_KEY=*** npm start'],
    ['curl -H "Authorization: Bearer abcdefghijkl123" https://u:pw@x.example/a', 'curl -H "Authorization: Bearer ***" https://***@x.example/a'],
    ['git clone https://ghp_abcdefghijklmnopqrstuv1234@github.com/o/r', 'git clone https://gh_***@github.com/o/r'],
    ['stripe sk_live_abcdefghijkl and AKIAABCDEFGHIJKLMNOP', 'stripe sk_live_*** and AKIA***'],
    ['open https://hub.example/#t=bt_abc_0123456789abcdef0123', 'open https://hub.example/#t=***'],
    ['{"password": "hunter22", "user": "a"}', '{"password": ***, "user": "a"}'],
    ['psql --password=hunter22 db', 'psql --password=*** db'],
    [`cat ${home}/notes.txt /Users/someone/x /home/other/y`, 'cat ~/notes.txt ~/x ~/y'],
    ['-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----', '[private key masked]'],
    ['token: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', 'token: [jwt ***]'],
    ['no secrets: run the tests and check the token count', 'no secrets: run the tests and check the token count'],
  ];
  for (const [input, want] of cases) assert.equal(maskSecrets(input).text, want, input);
  assert.equal(maskSecrets('plain words').count, 0);
});

test('masked briefs pass the leak check that guards the public demo', async () => {
  const leakCheck = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'infra', 'check-demo.mjs')).href;
  const { leakPatterns } = (await import(leakCheck)) as { leakPatterns: () => [string, RegExp][] };
  const home = os.homedir();
  const rec = parseSession('claude-code', claudeSession(ROOT));
  rec.prompts[0] = `Use the invite https://hub.example/#t=bt_abc_0123456789abcdef0123 and read ${home}/secrets.txt with Bearer abcdefghijkl123`;
  const brief = buildBrief(rec, { root: ROOT, prompts: true });
  const text = JSON.stringify(brief) + renderBriefSection(brief) + formatBrief(brief, 'codex', { from: 'a/b@c' });
  for (const [what, re] of leakPatterns()) {
    if (what === 'loopback address') continue;
    assert.ok(!re.test(text), `${what} in:\n${text}`);
  }
});

test('caps: long prompts, long plans and many files are cut, and the brief says so', () => {
  const rec = parseSession('claude-code', claudeSession(ROOT));
  rec.prompts[0] = 'x'.repeat(10_000);
  rec.plan = Array.from({ length: 100 }, (_, i) => ({ step: `step ${i} ${'y'.repeat(500)}`, status: 'pending' as const }));
  for (let i = 0; i < 200; i++) rec.files.set(path.join(ROOT, `gen/f${i}.js`), 'created');
  rec.commands = Array.from({ length: 20 }, (_, i) => ({ command: `false ${i}`, failed: true, exit: 1 }));
  const brief = buildBrief(rec, { root: ROOT, prompts: true });
  assert.equal(brief.truncated, true);
  assert.equal(brief.goal!.length, BRIEF_LIMITS.prompt);
  assert.ok(brief.goal!.endsWith('…'));
  assert.equal(brief.plan.length, BRIEF_LIMITS.steps);
  assert.ok(brief.plan.every((s) => s.step.length <= BRIEF_LIMITS.step));
  assert.equal(brief.files.length, BRIEF_LIMITS.files);
  // The newest failures are kept.
  assert.deepEqual(brief.failed.map((c) => c.command), ['false 15', 'false 16', 'false 17', 'false 18', 'false 19']);
  assert.ok(Buffer.byteLength(JSON.stringify(brief)) <= BRIEF_LIMITS.bytes);
});

test('the brief round-trips through the handoff artifact, even with comment and fence markers in a prompt', () => {
  const rec = parseSession('claude-code', claudeSession(ROOT));
  rec.prompts[0] = 'Fix it --> now <!-- baton-session:v1 {"v":1} --> ```js\nx\n``` -- done';
  const brief = buildBrief(rec, { root: ROOT, target: 'codex', prompts: true });
  const md = renderHandoff({
    name: 'handoff/main',
    note: 'Port is half done.',
    brief,
    captured: { state: { v: 1, remote: '', branch: 'main', head: 'a'.repeat(40), base: 'a'.repeat(40), base_ref: 'origin/main', commits: 0, tree: 'b'.repeat(40), files: [], skipped: [] }, commitsPatch: '', workPatch: '' },
  });
  assert.deepEqual(parseBrief(md), brief);
  assert.equal(handoffNote(md), 'Port is half done.');
  // The readable section sits between the note and the code state.
  assert.ok(md.indexOf('## Session brief') > md.indexOf('Port is half done.'));
  assert.ok(md.indexOf('## Session brief') < md.indexOf('## Code state'));
  assert.equal(parseBrief('no brief here'), null);
});

test('a brief from someone else is checked and capped, not trusted', () => {
  const hostile = {
    v: 1,
    agent: 'claude-code',
    session: 's'.repeat(5000),
    goal: 'g'.repeat(50_000),
    prompts: -3,
    plan: [{ step: 'ok', status: 'rm -rf' }, { nope: true }, ...Array.from({ length: 500 }, () => ({ step: 'z', status: 'pending' }))],
    files: [{ path: 'a.js', change: 'owned' }],
    failed: [{ command: 'x', exit: 'NaN' }],
    questions: ['q?', 7],
    extra: 'ignored',
  };
  const b = parseBrief(`<!-- baton-session:v1 ${JSON.stringify(hostile)} -->`)!;
  assert.equal(b.session.length, BRIEF_LIMITS.id);
  assert.equal(b.goal!.length, BRIEF_LIMITS.prompt);
  assert.equal(b.prompts, 0);
  assert.deepEqual(b.plan[0], { step: 'ok', status: 'pending' });
  assert.equal(b.plan.length, BRIEF_LIMITS.steps - 1);
  assert.deepEqual(b.files, [{ path: 'a.js', change: 'edited' }]);
  assert.deepEqual(b.failed, [{ command: 'x' }]);
  assert.deepEqual(b.questions, ['q?']);
  assert.ok(!('extra' in b));
  assert.equal(parseBrief('<!-- baton-session:v1 {"v":2,"agent":"codex"} -->'), null);
  assert.equal(parseBrief('<!-- baton-session:v1 {"v":1,"agent":"cursor"} -->'), null);
});

test('receiving formats: an AGENTS.md block with update_plan for Codex, a CLAUDE.md block with TodoWrite for Claude Code', () => {
  const brief: SessionBrief = buildBrief(parseSession('claude-code', claudeSession(ROOT)), { root: ROOT, target: 'codex', prompts: true });
  const ctx = { from: 'alice/claude-code@a1', note: 'Half done.', branch: 'baton/main', matches: true };
  const codex = formatBrief(brief, 'codex', ctx);
  assert.match(codex, /^# AGENTS\.md: handoff from a Claude Code session\n/);
  assert.match(codex, /## Task\n\n> Add a --port flag/);
  assert.match(codex, /Load it with `update_plan`/);
  assert.match(codex, /1\. \[completed\] Parse --port in the CLI\n2\. \[in_progress\] Update the server tests/);
  assert.match(codex, /Rebuilt on branch `baton\/main`; the working tree matches/);
  assert.match(codex, /`src\/port\.js` \(created\)/);
  assert.match(codex, /- `npm test` \(exit 1\)/);
  assert.match(codex, /- Should --port accept 0 for a random port\?/);
  assert.match(codex, /Handoff note from alice\/claude-code@a1:\n\n> Half done\./);
  const claude = formatBrief(brief, 'claude-code', ctx);
  assert.match(claude, /^# CLAUDE\.md: handoff from a Claude Code session\n/);
  assert.match(claude, /IMPORTANT: /);
  assert.match(claude, /Recreate it with TodoWrite/);
  assert.match(claude, /- \[x\] Parse --port in the CLI\n- \[ \] Update the server tests \(in progress\)\n- \[ \] Document/);
  assert.match(claude, /## Before you continue/);
  assert.equal(formatFor('claude-code'), 'claude-code');
  assert.equal(formatFor('Claude'), 'claude-code');
  assert.equal(formatFor('codex'), 'codex');
  assert.equal(formatFor('cursor'), 'codex');
  assert.equal(formatFor(undefined), 'codex');
  noLeaks(codex + claude);
});

let dir = '';
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-session-test-'));
});
after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('files a command wrote: sed -i, perl -i, redirections, tee, touch, cp/mv targets and rm; nothing it cannot be sure of', () => {
  const at = (cmd: string, cwd = ROOT) => commandFiles(cmd, cwd).map((f) => `${path.relative(ROOT, f.path).split(path.sep).join('/')}:${f.change}`);
  assert.deepEqual(at("sed -i 's/hello/hi/' test.js"), ['test.js:command']);
  assert.deepEqual(at("sed -i '' -e 's/a/b/' src/a.js src/b.js"), ['src/a.js:command', 'src/b.js:command'], "macOS's -i '' and -e");
  assert.deepEqual(at('sed --in-place=.bak "s/x/y/" lib/x.js'), ['lib/x.js:command']);
  assert.deepEqual(at("perl -pi -e 's/a/b/g' README.md"), ['README.md:command']);
  assert.deepEqual(at('node gen.js > out/data.json 2>/dev/null && echo ok >> log.txt'), ['out/data.json:command', 'log.txt:command']);
  assert.deepEqual(at('printf x | tee -a notes.md'), ['notes.md:command']);
  assert.deepEqual(at('cd web && touch .keep && rm -f old.js'), ['web/.keep:command', 'web/old.js:deleted']);
  assert.deepEqual(at('cp tmpl.json config.json; mv a.txt b.txt'), ['config.json:command', 'b.txt:command']);
  assert.deepEqual(at('npm test 2>&1 >&2'), [], 'fd duplication writes no file');
  // Reading, globs, variables and unquoted-to-the-end lines name nothing.
  assert.deepEqual(at("sed 's/a/b/' x.js; cat a > /dev/null; rm *.log; echo $X > $OUT; grep -n foo src"), []);
  assert.deepEqual(at("sed -i 's/a/b/ x.js"), [], 'an unbalanced quote: give up');
});

test('the brief lists files changed by a command, and uncommitted ones not traced to the session apart', () => {
  const rec: SessionRecord = {
    agent: 'claude-code',
    id: 'abcdef12-0000',
    cwd: ROOT,
    prompts: [],
    plan: [],
    files: new Map([[path.join(ROOT, 'greet.js'), 'edited' as const]]),
    commands: [
      { command: "sed -i 's/hello/hi/' test.js", failed: false },
      { command: 'sed -i "s/a/b/" broken.js', failed: true, exit: 1 },
      { command: 'echo x > greet.js', failed: false },
    ],
    questions: [],
    toolCalls: 3,
  };
  // The parser adds what the commands wrote (the edit tools win for a file they also touched).
  const parsed = parseSession('claude-code', [
    JSON.stringify({ type: 'assistant', sessionId: 's', cwd: ROOT, message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: "sed -i 's/hello/hi/' test.js" } }] } }),
    JSON.stringify({ type: 'user', sessionId: 's', cwd: ROOT, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '' }] } }),
    JSON.stringify({ type: 'assistant', sessionId: 's', cwd: ROOT, message: { content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: "sed -i 's/x/y/' never.js" } }] } }),
    JSON.stringify({ type: 'user', sessionId: 's', cwd: ROOT, message: { content: [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'Error: Exit code 2' }] } }),
  ].join('\n'));
  assert.deepEqual([...parsed.files], [[path.resolve(ROOT, 'test.js'), 'command']], 'a failed command changed nothing');
  rec.files.set(path.join(ROOT, 'test.js'), 'command');
  const b = buildBrief(rec, { root: ROOT, uncommitted: ['greet.js', 'test.js', 'NOTES.md'] });
  assert.deepEqual(b.files, [{ path: 'greet.js', change: 'edited' }, { path: 'test.js', change: 'command' }]);
  assert.deepEqual(b.files_untraced, ['NOTES.md']);
  const section = renderBriefSection(b);
  assert.match(section, /- `test\.js` \(changed by a command\)/);
  assert.match(section, /\*\*Also uncommitted, not traced to the session \(changed by hand, earlier, or by a command Baton could not read\):\*\*\n\n- `NOTES\.md`/);
  const back = parseBrief(`note\n\n${section}`);
  assert.deepEqual(back?.files, b.files);
  assert.deepEqual(back?.files_untraced, ['NOTES.md']);
  const agents = formatBrief(b, 'codex', { from: 'alice/claude-code@m' });
  assert.match(agents, /Files the session changed: `greet\.js` \(edited\), `test\.js` \(changed by a command\)\./);
  assert.match(agents, /- Also uncommitted, not traced to the session .*: `NOTES\.md`\./);
  // Nothing untraced: no such line.
  assert.equal(buildBrief(rec, { root: ROOT, uncommitted: ['greet.js', 'test.js'] }).files_untraced, undefined);
});

test('resume in a terminal says how the brief reaches the agent; inside the agent it does not', () => {
  assert.match(briefNextStep('codex', {}) ?? '', /^Next: start Codex in this folder and give it the AGENTS\.md block below/);
  assert.match(briefNextStep('claude-code', {}) ?? '', /^Next: start Claude Code in this folder and give it the CLAUDE\.md block below/);
  assert.equal(briefNextStep('codex', { CODEX_THREAD_ID: 't' }), undefined);
  assert.equal(briefNextStep('claude-code', { CLAUDECODE: '1' }), undefined);
});

test('finding sessions: by folder for Claude Code (subfolders too), by session_meta for Codex, sub-agents left out', async () => {
  const repo = path.join(dir, 'repo');
  const env = { HOME: path.join(dir, 'home'), CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex') };
  const stamp = async (file: string, minute: number) => {
    const t = new Date(Date.UTC(2026, 11, 19, 9, minute));
    await utimes(file, t, t);
  };
  await stamp(await writeClaude(env.CLAUDE_CONFIG_DIR, repo, 'aaaa1111-0000-4000-8000-000000000001', claudeSession(repo, 'aaaa1111-0000-4000-8000-000000000001')), 1);
  await stamp(await writeClaude(env.CLAUDE_CONFIG_DIR, path.join(repo, 'web'), 'aaaa2222-0000-4000-8000-000000000002', claudeSession(path.join(repo, 'web'), 'aaaa2222-0000-4000-8000-000000000002')), 2);
  // A sibling folder whose name merely starts the same is not this repository.
  await stamp(await writeClaude(env.CLAUDE_CONFIG_DIR, `${repo}-old`, 'bbbb0000-0000-4000-8000-000000000003', claudeSession(`${repo}-old`, 'bbbb0000-0000-4000-8000-000000000003')), 9);
  await stamp(await writeCodex(env.CODEX_HOME, 'cccc0000-0000-7000-8000-000000000004', codexCliSession(repo, 'cccc0000-0000-7000-8000-000000000004')), 3);
  await stamp(await writeCodex(env.CODEX_HOME, 'cccc0000-0000-7000-8000-000000000005', codexSubagentSession(repo, 'cccc0000-0000-7000-8000-000000000004')), 8);
  await stamp(await writeCodex(env.CODEX_HOME, 'cccc0000-0000-7000-8000-000000000006', codexCliSession(path.join(dir, 'elsewhere'), 'cccc0000-0000-7000-8000-000000000006')), 7);

  const found = await findSessions(repo, env);
  assert.deepEqual(
    found.map((s) => [s.agent, s.id]),
    [
      ['codex', 'cccc0000-0000-7000-8000-000000000004'],
      ['claude-code', 'aaaa2222-0000-4000-8000-000000000002'],
      ['claude-code', 'aaaa1111-0000-4000-8000-000000000001'],
    ],
  );
  assert.equal((await pickSession(found, 'latest', repo)).agent, 'codex');
  assert.equal((await pickSession(found, undefined, repo)).agent, 'codex');
  assert.equal((await pickSession(found, 'claude-code', repo)).id, 'aaaa2222-0000-4000-8000-000000000002');
  assert.equal((await pickSession(found, 'aaaa1111', repo)).id, 'aaaa1111-0000-4000-8000-000000000001');
  await assert.rejects(pickSession(found, 'aaaa', repo), /More than one session starts with "aaaa"/);
  await assert.rejects(pickSession(found, 'zzzz9', repo), /No session matches "zzzz9"/);
  await assert.rejects(pickSession(found.filter((s) => s.agent === 'codex'), 'claude-code', repo), /No Claude Code session found/);
  const byFile = await pickSession([], found[2]!.file, repo);
  assert.equal(byFile.agent, 'claude-code');
  const codexFile = await pickSession([], found[0]!.file, repo);
  assert.equal(codexFile.agent, 'codex');
  // Reading from disk streams the same record as parsing in memory.
  const rec = await readSession(found[0]!);
  assert.deepEqual(rec.prompts, ['Fix the flaky retry test in test/retry.test.js.']);
  assert.equal(rec.plan.length, 3);
});
