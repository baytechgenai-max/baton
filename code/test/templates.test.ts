import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { handoffNote, renderHandoff } from '../src/handoff.js';
import type { CapturedState, CodeState } from '../src/handoff.js';
import { lintHandoff } from '../src/lint.js';
import type { LocalHandoff } from '../src/local.js';
import { noteNextSteps } from '../src/todo.js';
import {
  HANDOFF_TEMPLATES,
  TEMPLATE_KIND,
  TEMPLATE_LIMITS,
  TEMPLATE_NAMES,
  findTemplate,
  renderTemplateList,
  requireTemplate,
  templateSummaries,
} from '../src/templates.js';
import { LEAKS } from './session-fixtures.js';
import { programArgs } from './entry.js';

/**
 * Handoff-note templates: `baton templates`, `baton template <name> [--out FILE]` and the
 * `baton_template` MCP tool. Unit cases check the built-in templates, their lookups and that a
 * template note is lint-clean; the CLI and MCP cases drive the real programs with a scratch HOME
 * and git repository.
 */

const program = (name: 'cli' | 'mcp'): string[] => programArgs(name).map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));
const cli = program('cli');
const mcp = program('mcp');

let dir = '';
let home = '';
let repo = '';

function env(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('BATON_') || k.startsWith('GIT_') || k.startsWith('CODEX_') || k === 'CLAUDECODE' || k === 'CLAUDE_CONFIG_DIR') continue;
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
    BATON_USER: 'alice',
    BATON_MACHINE: 'a1',
    BATON_CONFIG: path.join(home, 'no-config.json'),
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

function record(id: string): LocalHandoff {
  return {
    v: 1,
    id,
    name: 'handoff/for-bob',
    version: 1,
    from: { user: 'alice', agent: 'claude-code', machine: 'a1' },
    created_at: '2026-12-28T10:00:00.000Z',
    tree: 'b'.repeat(40),
    branch: 'baton/for-bob',
  };
}

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-templates-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  await mkdir(home, { recursive: true });
  await mkdir(repo, { recursive: true });
  git(repo, 'init', '--quiet', '-b', 'main');
  await writeFile(path.join(repo, 'src-app.ts'), 'export const answer = 42;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'base');
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------
// Unit

test('built-in templates: bug-fix, review and release; sections come from the body and a template note lints without errors or warnings', () => {
  assert.deepEqual(TEMPLATE_NAMES, ['bug-fix', 'review', 'release']);
  assert.equal(TEMPLATE_KIND, 'handoff-note');
  assert.equal(HANDOFF_TEMPLATES.length, 3);
  for (const t of HANDOFF_TEMPLATES) {
    assert.equal(t.kind, TEMPLATE_KIND);
    assert.ok(t.title.length > 0, `${t.name} title`);
    assert.ok(t.when.length > 0, `${t.name} when`);
    assert.ok(t.body.endsWith('\n'), `${t.name} body ends with a newline`);
    assert.ok(!t.body.includes('\r'), `${t.name} body is LF`);
    assert.ok(!/[ \t]+\n/.test(t.body), `${t.name} body has no trailing spaces`);
    assert.ok(!/[ \t]{2,}\n/.test(t.body), `${t.name} body has no blank-line spaces`);
    const headings = [...t.body.matchAll(/^## (.+)$/gm)].map((m) => m[1]!.trim());
    assert.deepEqual([...t.sections], headings);
    assert.ok(t.sections.includes('Summary'), `${t.name} has a Summary`);
    assert.ok(t.sections.includes('Next steps'), `${t.name} has Next steps`);
    assert.ok(t.sections.includes('Open questions'), `${t.name} has Open questions`);
    assert.match(t.body, /\btests?\b/i, `${t.name} mentions tests`);
    assert.ok(t.body.includes('- [ ] '), `${t.name} lists next steps as open checkboxes`);
    for (const leak of LEAKS) assert.ok(!t.body.includes(leak), `"${leak}" in ${t.name}`);
    // `baton todo` reads the template's next steps as open steps.
    const steps = noteNextSteps(t.body);
    assert.equal(steps.length, 1, `${t.name} next steps`);
    assert.equal(steps[0]!.done, false);
    assert.ok(steps[0]!.text.length > 0);
    // Starting from the template and writing it as a handoff note passes `baton lint` (no errors or warnings).
    const md = renderHandoff({ name: 'handoff/for-bob', note: t.body, captured: captured() });
    assert.equal(handoffNote(md), t.body.trim());
    const lint = lintHandoff({ id: 'lh_m1a2c28_00a001', file: 'lh_m1a2c28_00a001.md', content: md, record: record('lh_m1a2c28_00a001') });
    assert.equal(lint.ok, true, `${t.name}: ${JSON.stringify(lint.findings)}`);
    const serious = lint.findings.filter((f) => f.severity !== 'info');
    assert.deepEqual(serious, [], `${t.name} should need no errors or warnings`);
  }
});

test('template lookup ignores case and surrounding spaces; unknown names are refused masked and capped', () => {
  assert.equal(findTemplate(' BUG-FIX ')?.name, 'bug-fix');
  assert.equal(findTemplate('Review')?.name, 'review');
  assert.equal(findTemplate('nope'), undefined);
  assert.equal(requireTemplate('release').name, 'release');

  assert.throws(() => requireTemplate('nope'), (err: Error) => {
    assert.equal(err.message, 'Unknown template "nope": available templates are bug-fix, review, release.');
    return true;
  });
  assert.throws(() => requireTemplate(''), (err: Error) => {
    assert.equal(err.message, 'Unknown template "": available templates are bug-fix, review, release.');
    return true;
  });

  // A secret-looking name is masked in the error and the shown name is capped.
  const secret = 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234';
  assert.throws(() => requireTemplate(secret), (err: Error) => {
    assert.ok(!err.message.includes(secret), err.message);
    assert.ok(err.message.includes('gh_***'), err.message);
    return true;
  });
  const long = 'x'.repeat(200);
  assert.throws(() => requireTemplate(long), (err: Error) => {
    const shown = /^Unknown template "([^"]*)"/.exec(err.message)?.[1] ?? '';
    assert.equal(shown.length, TEMPLATE_LIMITS.shown);
    assert.ok(shown.endsWith('…'), shown);
    return true;
  });
});

test('template summaries carry no body, and the list names each template and how to write a starter note', () => {
  const summaries = templateSummaries();
  assert.equal(summaries.length, 3);
  for (const [i, s] of summaries.entries()) {
    const t = HANDOFF_TEMPLATES[i]!;
    assert.deepEqual(s, { name: t.name, kind: t.kind, title: t.title, when: t.when, sections: [...t.sections] });
    assert.equal('body' in s, false);
  }
  // The summary is a copy: changing it does not change the built-in template.
  (summaries[0]!.sections as string[]).push('Changed');
  assert.equal(requireTemplate('bug-fix').sections.includes('Changed'), false);

  const text = renderTemplateList();
  const t = requireTemplate('bug-fix');
  assert.ok(text.startsWith('Handoff-note templates: baton template <name> [--out FILE]\n'));
  assert.ok(text.includes(`  bug-fix   ${t.title} — ${t.when}`), text);
  assert.ok(text.includes('  review    Review handoff — '), text);
  assert.ok(text.includes('  release   Release handoff — '), text);
  assert.ok(text.endsWith('Fill in the [bracketed] prompts, then: baton handoff note.md'), text);
  assert.ok(!text.includes('## Summary'), 'the list does not print template bodies');
});

// ---------------------------------------------------------------------------------------------
// CLI

test('CLI: templates lists them, template prints one (case-insensitive) and both have --json', async () => {
  const list = await baton(['templates']);
  assert.equal(list.code, 0, list.stderr);
  assert.equal(list.stderr, '');
  assert.equal(list.stdout, `${renderTemplateList()}\n`);

  const listJson = await baton(['templates', '--json']);
  assert.equal(listJson.code, 0, listJson.stderr);
  assert.deepEqual(JSON.parse(listJson.stdout), { templates: templateSummaries(), total: 3 });

  const bug = await baton(['template', 'bug-fix']);
  assert.equal(bug.code, 0, bug.stderr);
  assert.equal(bug.stderr, '');
  assert.equal(bug.stdout, requireTemplate('bug-fix').body);
  assert.ok(bug.stdout.includes('# Bug fix: [one line]'));
  assert.ok(bug.stdout.includes('## Next steps'));

  // Name lookup ignores case and surrounding spaces.
  const upper = await baton(['template', ' REVIEW ']);
  assert.equal(upper.code, 0, upper.stderr);
  assert.equal(upper.stdout, requireTemplate('review').body);

  const oneJson = await baton(['template', 'release', '--json']);
  assert.equal(oneJson.code, 0, oneJson.stderr);
  assert.deepEqual(JSON.parse(oneJson.stdout), requireTemplate('release'));
});

test('CLI: template writes a starter note with --out (creating folders, refusing to overwrite without -f) and --json shows the file', async () => {
  const outDir = path.join(dir, 'notes');
  await mkdir(outDir, { recursive: true });

  const first = await baton(['template', 'bug-fix', '--out', 'note.md'], outDir);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stderr, '');
  const file = path.join(outDir, 'note.md');
  const body = requireTemplate('bug-fix').body;
  assert.equal(await readFile(file, 'utf8'), body);
  assert.equal(
    first.stdout,
    `Wrote the bug-fix template to ${file} (${Buffer.byteLength(body, 'utf8')} bytes).\nFill in the [bracketed] prompts, then hand it off: baton handoff ${file}\n`,
  );

  // An existing note is not overwritten without -f / --force.
  await writeFile(file, 'my own notes\n');
  const kept = await baton(['template', 'review', '--out', 'note.md'], outDir);
  assert.equal(kept.code, 1);
  assert.equal(kept.stdout, '');
  assert.equal(kept.stderr, `baton: ${file} already exists. Pass -f to replace it.\n`);
  assert.equal(await readFile(file, 'utf8'), 'my own notes\n');

  const replaced = await baton(['template', 'review', '--out', 'note.md', '-f'], outDir);
  assert.equal(replaced.code, 0, replaced.stderr);
  assert.equal(await readFile(file, 'utf8'), requireTemplate('review').body);

  // Nested folders are created; --json includes the template and the file it was written to.
  const nested = await baton(['template', 'release', '--out', path.join('nested', 'dir', 'release.md'), '--json'], outDir);
  assert.equal(nested.code, 0, nested.stderr);
  const nestedFile = path.join(outDir, 'nested', 'dir', 'release.md');
  assert.equal(await readFile(nestedFile, 'utf8'), requireTemplate('release').body);
  assert.deepEqual(JSON.parse(nested.stdout), { ...requireTemplate('release'), file: nestedFile });

  // --out that is a folder, or under a file, says so in plain words (never "Pass -f" for a folder, never raw EISDIR / EEXIST).
  const folder = path.join(outDir, 'a-folder');
  await mkdir(folder, { recursive: true });
  const folderMessage = `baton: --out is a folder: ${folder}. Give \`--out\` a file path to write the template to.\n`;
  for (const extra of [[], ['-f']]) {
    const onFolder = await baton(['template', 'bug-fix', '--out', 'a-folder', ...extra], outDir);
    assert.equal(onFolder.code, 1);
    assert.equal(onFolder.stdout, '');
    assert.equal(onFolder.stderr, folderMessage);
  }
  const underFile = path.join(outDir, 'note.md', 'x.md');
  const onUnderFile = await baton(['template', 'bug-fix', '--out', path.join('note.md', 'x.md')], outDir);
  assert.equal(onUnderFile.code, 1);
  assert.equal(onUnderFile.stdout, '');
  assert.equal(onUnderFile.stderr, `baton: Cannot write the template to ${underFile}: ${path.join(outDir, 'note.md')} is not a folder.\n`);
  // The folder and the file are as they were.
  assert.equal(await readFile(path.join(outDir, 'note.md'), 'utf8'), requireTemplate('review').body);
});

test('CLI: template errors are clear (missing or unknown name, extra arguments, bad flags) and never echo a secret', async () => {
  const missing = await baton(['template']);
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, '');
  assert.equal(missing.stderr, 'baton: Which template: baton template <name> (baton templates lists them).\n');

  const extra = await baton(['template', 'bug-fix', 'review']);
  assert.equal(extra.code, 1);
  assert.equal(extra.stdout, '');
  assert.equal(extra.stderr, 'baton: baton template takes one name (baton templates lists them).\n');

  const listExtra = await baton(['templates', 'bug-fix']);
  assert.equal(listExtra.code, 1);
  assert.equal(listExtra.stdout, '');
  assert.equal(listExtra.stderr, 'baton: baton templates takes no arguments; to print one template run `baton template <name>`.\n');

  const unknown = await baton(['template', 'nope']);
  assert.equal(unknown.code, 1);
  assert.equal(unknown.stdout, '');
  assert.equal(unknown.stderr, 'baton: Unknown template "nope": available templates are bug-fix, review, release.\n');

  const secret = 'ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234';
  const leaked = await baton(['template', secret]);
  assert.equal(leaked.code, 1);
  assert.ok(!leaked.stderr.includes(secret), leaked.stderr);
  assert.match(leaked.stderr, /^baton: Unknown template "gh_\*\*\*": available templates are bug-fix, review, release\.\n$/);

  const forceAlone = await baton(['template', 'bug-fix', '-f']);
  assert.equal(forceAlone.code, 1);
  assert.equal(forceAlone.stdout, '');
  assert.equal(forceAlone.stderr, 'baton: -f / --force goes with --out FILE.\n');

  const emptyOut = await baton(['template', 'bug-fix', '--out', '']);
  assert.equal(emptyOut.code, 1);
  assert.equal(emptyOut.stdout, '');
  assert.equal(emptyOut.stderr, 'baton: --out needs a file path, e.g. --out note.md.\n');

  const wrongFlag = await baton(['templates', '--out', 'x.md']);
  assert.equal(wrongFlag.code, 1);
  assert.equal(wrongFlag.stdout, '');
  assert.equal(
    wrongFlag.stderr,
    "baton: Option '-o, --out' does not go with `baton templates`; use `baton template <name> --out FILE` to write a starter note. Run `baton --help` for usage.\n",
  );
  const wrongTemplateFlag = await baton(['template', 'bug-fix', '--repo', '.']);
  assert.equal(wrongTemplateFlag.code, 1);
  assert.match(wrongTemplateFlag.stderr, /^baton: Option '--repo' does not go with `baton template`\./);

  const help = await baton(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.ok(help.stdout.includes('templates              '), 'help lists templates');
  assert.ok(help.stdout.includes('template <name>'), 'help lists template <name>');
});

test('CLI: a template note filled in, written to a file, handed off locally, lints clean and its next steps show in baton todo', async () => {
  const notesDir = path.join(dir, 'handoff-notes');
  await mkdir(notesDir, { recursive: true });
  const out = await baton(['template', 'bug-fix', '--out', 'bug-fix.md'], notesDir);
  assert.equal(out.code, 0, out.stderr);
  const starter = await readFile(path.join(notesDir, 'bug-fix.md'), 'utf8');
  const filled = starter
    .replace('# Bug fix: [one line]', '# Bug fix: login redirected to the wrong page after an empty next')
    .replace(
      '[What was broken, what you changed, and where you stopped; one or two sentences the next agent can act on.]',
      'Empty next= values sent users to /. Now they stay on the page and see an error.',
    )
    .replace(
      '[Commands run and their result, e.g. `npm test` — 42 pass, 0 fail. Say what was not run.]',
      'Tests: npm test — 42 pass, 0 fail.',
    )
    .replace('[What the next agent should do first.]', 'Add a regression test for the empty next= case.');
  assert.notEqual(filled, starter);
  await writeFile(path.join(notesDir, 'bug-fix.md'), filled);

  const handed = await baton(['handoff', path.join(notesDir, 'bug-fix.md'), '--local', '--name', 'handoff/bug-fix'], repo);
  assert.equal(handed.code, 0, handed.stderr);
  assert.match(handed.stdout, /Handed off, in this repository \(no hub\): handoff\/bug-fix v1 id=lh_\S+/);

  const lint = await baton(['lint', '--json'], repo);
  assert.equal(lint.code, 0, lint.stderr);
  const parsed = JSON.parse(lint.stdout) as { ok: boolean; handoffs: { ok: boolean; findings: { severity: string; code: string }[] }[] };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.handoffs.length, 1);
  assert.equal(parsed.handoffs[0]!.ok, true);
  assert.deepEqual(parsed.handoffs[0]!.findings.filter((f) => f.severity !== 'info'), []);

  const todo = await baton(['todo', '--json'], repo);
  assert.equal(todo.code, 0, todo.stderr);
  const listed = JSON.parse(todo.stdout) as { handoffs: { name: string; steps: { text: string; done: boolean }[] }[]; open: number };
  const steps = listed.handoffs.flatMap((h) => h.steps);
  assert.equal(listed.open, 1);
  assert.deepEqual(steps, [{ text: 'Add a regression test for the empty next= case.', done: false }]);
});

// ---------------------------------------------------------------------------------------------
// MCP

test('MCP: baton_template lists the templates with no name, returns one with a name, and refuses unknown or oversized names', async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: mcp, env: env(), cwd: dir, stderr: 'ignore' });
  const client = new Client({ name: 'templates-test', version: '0.0.0' });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === 'baton_template');
    assert.ok(tool, 'baton_template is registered');
    assert.equal(tool.annotations?.readOnlyHint, true);

    const list: any = await client.callTool({ name: 'baton_template', arguments: {} });
    assert.ok(!list.isError, list.content[0]?.text);
    assert.deepEqual(list.structuredContent, { templates: templateSummaries(), total: 3 });
    const listText = (list.content as { text: string }[]).map((c) => c.text).join('\n');
    assert.ok(listText.includes('bug-fix'));
    assert.ok(listText.includes('review'));
    assert.ok(listText.includes('release'));
    assert.ok(!listText.includes('## Summary'));

    const one: any = await client.callTool({ name: 'baton_template', arguments: { name: 'BUG-FIX' } });
    assert.ok(!one.isError, one.content[0]?.text);
    assert.deepEqual(one.structuredContent, { template: requireTemplate('bug-fix') });
    const oneText = (one.content as { text: string }[]).map((c) => c.text).join('\n');
    assert.ok(oneText.includes('# Bug fix: [one line]'));
    assert.ok(oneText.includes('## Next steps'));

    const unknown: any = await client.callTool({ name: 'baton_template', arguments: { name: 'nope' } });
    assert.equal(unknown.isError, true);
    assert.match((unknown.content as { text: string }[]).map((c) => c.text).join('\n'), /Unknown template "nope": available templates are bug-fix, review, release\./);

    const longName = 'x'.repeat(TEMPLATE_LIMITS.name + 1);
    const tooLong: any = await client.callTool({ name: 'baton_template', arguments: { name: longName } });
    assert.equal(tooLong.isError, true);
    const errText = (tooLong.content as { text: string }[]).map((c) => c.text).join('\n');
    assert.match(errText, /\bname\b/);
    assert.ok(!errText.includes(longName), 'the oversized name is not echoed');
  } finally {
    await client.close();
  }
});
