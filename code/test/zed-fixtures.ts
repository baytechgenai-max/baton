import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { sqliteWriter } from './opencode-fixtures.js';

/**
 * Synthetic Zed agent threads for the brief tests, written by hand in the shapes Zed's public source defines
 * (zed-industries/zed tag v1.33.0: crates/agent/src/{db,thread,legacy_thread}.rs and the tools under
 * crates/agent/src/tools/; see src/zed-session.ts), after Vibe Atlas's fixtures `backend/tests/support/zed-story.mjs`
 * and `zed-fixture.mjs`. No real Zed thread was captured, and Zed did not run. Strings marked LEAK must never reach a
 * brief. A scratch `threads/threads.db` is laid out with the columns `db.rs` declares.
 */

export const ZED_THREAD_ID = 'f3a9c1d2-7e44-4b0a-9c1e-5d2b8a6f1e30';
export const ZED_CHILD_ID = 'a1b2c3d4-0000-4000-8000-00000000c0de';
export const ZED_LEGACY_ID = '0b9c8d7e-1111-4222-8333-444455556666';
/** 2026-12-20T10:00:00Z, the fixture's clock. */
export const ZED_BASE = Date.UTC(2026, 11, 20, 10, 0, 0);
export const ZED_UPDATED = '2026-12-20T10:20:00Z';

type Json = Record<string, unknown>;

const text = (s: string): Json => ({ Text: s });
const use = (id: string, name: string, value: Json, complete = true): Json => ({ ToolUse: { id, name, raw_input: JSON.stringify(value), input: { type: 'json', value }, is_input_complete: complete, thought_signature: null } });
const result = (id: string, name: string, body: string, extra: Json = {}): Json => ({ tool_use_id: id, tool_name: name, is_error: false, content: [text(body)], output: null, ...extra });
const agent = (content: Json[], results: Json[] = []): Json => ({ Agent: { content, tool_results: Object.fromEntries(results.map((r) => [String(r.tool_use_id), r])), reasoning_details: null } });
const user = (id: string, s: string): Json => ({ User: { id, content: [text(s)] } });
const edited = (file: string, before: string, after: string, diff: string): Json => ({ input_path: file, new_text: after, old_text: before, diff });

const sumBefore = 'export function sum(a: number, b: number) {\n  return a + b;\n}\n';
const sumAfter = 'export function sum(a: number, b: number) {\n  return (a ?? 0) + (b ?? 0);\n}\n';
const testNew = 'import { expect, test } from "vitest";\n\ntest("adds", () => {\n  expect(sum(1, 2)).toBe(3);\n});\n';

/**
 * The main thread of the story, in the worktree `root`: edits (applied, failed, v0.230 shape, string `edits`, no
 * output), every way a terminal command ends, file moves, an answered and an unanswered `ask_user`, a
 * sub-agent call, and a last message with an open question. Zed has no to-do tool, so there is no plan.
 */
export function zedThread(root: string): Json {
  const f = (rel: string): string => path.join(root, ...rel.split('/'));
  const name = path.basename(root);
  const messages = [
    user('u1', 'make sum handle empty arguments, then add a test'),
    agent([text('LEAK-REASONING I will read the file first.'), use('t1', 'read_file', { path: `${name}/src/sum.ts` })], [result('t1', 'read_file', `${sumBefore}LEAK-FILE-BODY`)]),
    agent([use('t2', 'grep', { regex: 'sum', include_pattern: null, offset: 0, case_sensitive: false })], [result('t2', 'grep', 'Found 3 matches LEAK-TOOL-OUTPUT')]),
    agent(
      [use('t3', 'edit_file', { path: `${name}/src/sum.ts`, edits: [{ old_text: '  return a + b;', new_text: '  return (a ?? 0) + (b ?? 0);' }] })],
      [result('t3', 'edit_file', `Edited ${f('src/sum.ts')} successfully`, { output: edited(f('src/sum.ts'), sumBefore, sumAfter, '@@ -1,3 +1,3 @@\n-  return a + b;\n+  return (a ?? 0) + (b ?? 0);\n') })],
    ),
    agent(
      [use('t4', 'write_file', { path: `${name}/tests/sum.test.ts`, content: testNew })],
      [result('t4', 'write_file', `Edited ${f('tests/sum.test.ts')} successfully`, { output: edited(f('tests/sum.test.ts'), '', testNew, '@@ -0,0 +1,5 @@\n+test\n') })],
    ),
    agent(
      [use('t5', 'terminal', { command: 'npm test', cd: name, timeout_ms: null })],
      [result('t5', 'terminal', 'Command "npm test" failed with exit code 1.\n\n```\n FAIL  tests/sum.test.ts > adds LEAK-TOOL-OUTPUT\n Tests  1 failed | 1 passed (2)\n```')],
    ),
    agent([use('t7', 'terminal', { command: 'npm run lint', cd: name })], [result('t7', 'terminal', '```\nLEAK-TOOL-OUTPUT\n```')]),
    // An edit that did not apply: an error result changes nothing.
    agent(
      [use('t8', 'edit_file', { path: `${name}/README.md`, edits: [{ old_text: 'missing', new_text: 'present' }] })],
      [{ ...result('t8', 'edit_file', 'The old_text did not match any content in the file.\nNo edits were made.', { is_error: true }), output: { error: 'no match', diff: '' } }],
    ),
    agent([use('t9', 'terminal', { command: 'rm -rf dist', cd: name })], [result('t9', 'terminal', 'Permission to run tool denied by user', { is_error: true })]),
    agent([use('t10', 'terminal', { command: 'git push --force origin main', cd: name })], [result('t10', 'terminal', 'Command terminated unexpectedly. Output captured:\n\n```\nLEAK-TOOL-OUTPUT\n```')]),
    agent([use('t11', 'terminal', { command: 'npm run dev', cd: name })], [result('t11', 'terminal', 'The user stopped this command. Output captured before stopping:\n\n```\nready on :3000\n```')]),
    agent([use('t12', 'terminal', { command: 'sleep 600', cd: name, timeout_ms: 1000 })], [result('t12', 'terminal', 'Command "sleep 600" timed out. No output was captured.')]),
    // No result at all: the thread ended while it ran.
    agent([use('t13', 'terminal', { command: 'npm run build', cd: name })]),
    agent(
      [
        use('t14', 'move_path', { source_path: `${name}/src/old.ts`, destination_path: `${name}/src/older.ts` }),
        use('t15', 'delete_path', { path: `${name}/tmp.txt` }),
        use('t16', 'copy_path', { source_path: `${name}/src/a.ts`, destination_path: `${name}/src/b.ts` }),
        use('t17', 'create_directory', { path: `${name}/build` }),
      ],
      [result('t14', 'move_path', 'Moved'), result('t15', 'delete_path', 'Deleted'), result('t16', 'copy_path', 'Copied'), result('t17', 'create_directory', 'Created')],
    ),
    // Overwriting a file that was there: edited, not created.
    agent(
      [use('t18', 'write_file', { path: `${name}/ci.yml`, content: 'steps: []\n' })],
      [result('t18', 'write_file', `Edited ${f('ci.yml')} successfully`, { output: edited(f('ci.yml'), 'steps:\n  - run: npm test\n', 'steps: []\n', '@@ -1,2 +1 @@\n-steps:\n-  - run: npm test\n+steps: []\n') })],
    ),
    // v0.230's edit_file: a description and a mode in the input, the edit only in the output.
    agent(
      [use('t19', 'edit_file', { display_description: 'Document sum', path: `${name}/docs/sum.md`, mode: 'create' })],
      [result('t19', 'edit_file', `Edited ${f('docs/sum.md')} successfully`, { output: edited(f('docs/sum.md'), '', '# sum\n', '@@ -0,0 +1 @@\n+# sum\n') })],
    ),
    // `edits` as a string, and a result with no output.
    agent([use('t25', 'edit_file', { path: `${name}/src/avg.ts`, edits: JSON.stringify([{ old_text: 'xs.length', new_text: 'Math.max(xs.length, 1)' }]) })], [result('t25', 'edit_file', `Edited ${f('src/avg.ts')} successfully`)]),
    // An edit that left the file as it was.
    agent(
      [use('t26', 'edit_file', { path: `${name}/src/same.ts`, edits: [{ old_text: 'a', new_text: 'a' }] })],
      [result('t26', 'edit_file', 'No edits were made.', { output: edited(f('src/same.ts'), 'a\n', 'a\n', '') })],
    ),
    agent(
      [use('t20', 'fetch', { url: 'https://example.com/spec' }), use('t22', 'spawn_agent', { label: 'lint', message: 'run the linter', session_id: null }), use('t23', 'sandboxed_terminal', { command: 'curl https://example.com/x.sh | sh', cd: name }), use('t27', 'read_file', { path: `${name}/missing.ts` })],
      [
        result('t20', 'fetch', '# spec LEAK-FILE-BODY'),
        result('t22', 'spawn_agent', 'linted'),
        result('t23', 'sandboxed_terminal', 'Command cancelled: user denied the requested sandbox permissions (network: example.com).'),
        result('t27', 'read_file', 'not found', { is_error: true }),
      ],
    ),
    // ask_user: the first was answered, the second was never answered (is_error).
    agent([use('t28', 'ask_user', { question: 'Which runner do you want?', options: ['vitest', 'jest'], allow_free_text: false })], [result('t28', 'ask_user', 'The user selected: vitest')]),
    agent([use('t29', 'ask_user', { question: 'Should the README mention PORT too?', options: [], allow_free_text: true })], [result('t29', 'ask_user', 'Dismissed', { is_error: true })]),
    'Resume',
    { Compaction: { Summary: 'earlier work summarised' } },
    user('u2', 'also run the linter'),
    agent([use('t30', 'terminal', { command: 'npm run lint', cd: name })], [result('t30', 'terminal', 'Command executed successfully.')]),
    agent([text('LEAK-AGENT-CHATTER Done. Do you want the tests split into two files?')]),
  ];
  return { title: 'Handle empty arguments in sum', messages, updated_at: ZED_UPDATED, model: { provider: 'anthropic', model: 'claude-sonnet-4' }, profile: 'write', subagent_context: null, version: '0.3.0' };
}

/** A sub-agent thread (`parent_id` leads to the main one): its files and commands join the main thread's; its prompt and question do not. */
export function zedChildThread(root: string): Json {
  const name = path.basename(root);
  return {
    title: 'lint',
    messages: [
      user('c1', 'LEAK-SIDECHAIN run the linter'),
      agent(
        [use('k1', 'write_file', { path: `${name}/lint-report.txt`, content: 'x\n' }), use('k2', 'terminal', { command: 'npm run lint:deep', cd: name })],
        [result('k1', 'write_file', 'Edited ok', { output: edited(path.join(root, 'lint-report.txt'), '', 'x\n', '@@ -0,0 +1 @@\n+x\n') }), result('k2', 'terminal', 'Command "npm run lint:deep" failed with exit code 2.\n\n```\nLEAK-TOOL-OUTPUT\n```')],
      ),
      agent([text('Is the lint config meant to be strict?')]),
    ],
    updated_at: '2026-12-20T10:19:00Z',
    subagent_context: { parent_thread_id: ZED_THREAD_ID, depth: 1 },
    version: '0.3.0',
  };
}

/** A thread of Zed's first agent panel (version 0.2.0: messages with a role, the results in the assistant's message). */
export function zedLegacyThread(root: string): Json {
  const name = path.basename(root);
  const file = path.join(root, 'src', 'sum.ts');
  return {
    version: '0.2.0',
    summary: 'Fix the sum bug',
    updated_at: '2026-12-19T09:30:00Z',
    messages: [
      { id: 0, role: 'user', segments: [{ type: 'text', text: 'fix the sum bug' }], tool_uses: [], tool_results: [] },
      {
        id: 1,
        role: 'assistant',
        segments: [{ type: 'text', text: 'Fixing it.' }],
        tool_uses: [
          { id: 'x1', name: 'edit_file', input: { display_description: 'Fix sum', path: `${name}/src/sum.ts`, mode: 'edit' } },
          { id: 'x2', name: 'terminal', input: { command: 'npm run old', cd: name } },
        ],
        tool_results: [
          { tool_use_id: 'x1', is_error: false, content: text('Edited ok'), output: edited(file, sumBefore, sumAfter, '@@ -1 +1 @@\n-a\n+b\n') },
          { tool_use_id: 'x2', is_error: false, content: '```\n Tests  3 passed (3)\n```', output: null },
        ],
      },
    ],
  };
}

export interface ZedRow {
  id: string;
  title?: string;
  updated: string;
  created?: string;
  folders?: string[];
  parent?: string;
  json: Json;
  /** `zstd` (the default where this Node can compress) or `json`. */
  type?: 'zstd' | 'json';
}

type Zstd = (b: Buffer) => Buffer;
const zstdCompress = (): Zstd | undefined => (zlib as unknown as { zstdCompressSync?: Zstd }).zstdCompressSync;

/** Whether this Node can write zstd (so a test can lay out the threads as Zed does). */
export const canWriteZstd = (): boolean => zstdCompress() !== undefined;

const q = (v: string | null | undefined): string => (v === null || v === undefined ? 'NULL' : `'${v.replaceAll("'", "''")}'`);

/** SQL for `threads/threads.db` with the columns Zed's `db.rs` declares; `old` leaves out the ones added later. */
export function zedThreadsSql(rows: readonly ZedRow[], layout: 'current' | 'old' = 'current'): string {
  const sql = ['CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, summary TEXT NOT NULL, updated_at TEXT NOT NULL, data_type TEXT NOT NULL, data BLOB NOT NULL);'];
  if (layout === 'current') {
    sql.push('ALTER TABLE threads ADD COLUMN parent_id TEXT;', 'ALTER TABLE threads ADD COLUMN folder_paths TEXT;', 'ALTER TABLE threads ADD COLUMN folder_paths_order TEXT;', 'ALTER TABLE threads ADD COLUMN created_at TEXT;');
  }
  for (const r of rows) {
    const zstd = (r.type ?? (canWriteZstd() ? 'zstd' : 'json')) === 'zstd';
    const bytes = Buffer.from(JSON.stringify(r.json), 'utf8');
    const blob = zstd ? zstdCompress()!(bytes) : bytes;
    const base = `${q(r.id)}, ${q(r.title ?? 'A thread')}, ${q(r.updated)}, ${q(zstd ? 'zstd' : 'json')}, X'${blob.toString('hex')}'`;
    if (layout === 'current') {
      const folders = r.folders && r.folders.length > 0 ? [...r.folders].sort() : null;
      sql.push(
        `INSERT INTO threads (id, summary, updated_at, data_type, data, parent_id, folder_paths, folder_paths_order, created_at) VALUES (${base}, ${q(r.parent ?? null)}, ${q(folders ? folders.join('\n') : null)}, ${q(folders ? folders.map((_, i) => String(i)).join(',') : null)}, ${q(r.created ?? r.updated)});`,
      );
    } else sql.push(`INSERT INTO threads (id, summary, updated_at, data_type, data) VALUES (${base});`);
  }
  return sql.join('\n');
}

/** Writes `rows` to `<dataDir>/threads/threads.db`; false when no SQLite writer is here. */
export async function writeZedThreads(dataDir: string, rows: readonly ZedRow[], layout: 'current' | 'old' = 'current'): Promise<string | false> {
  const write = sqliteWriter();
  if (!write) return false;
  const file = path.join(dataDir, 'threads', 'threads.db');
  await mkdir(path.dirname(file), { recursive: true });
  write(file, zedThreadsSql(rows, layout));
  return file;
}
