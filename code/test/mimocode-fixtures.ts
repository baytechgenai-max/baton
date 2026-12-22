import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sqliteWriter } from './opencode-fixtures.js';

/**
 * Synthetic MiMo Code sessions (XiaomiMiMo/MiMo-Code v0.1.18, commit c76be68), written the way MiMo Code keeps
 * them: a SQLite database `mimocode.db` in its data folder with OpenCode 1.x's `session` / `message` / `part`
 * tables (`packages/cli/src/session/session.sql.ts`), plus its own `task` table (the work items, `task/task.sql.ts`)
 * or, in older data, the `todo` table (`session/session.sql.ts`). Tool parts are OpenCode 1.x parts with MiMo Code's
 * snake_case inputs (`tool/edit.ts` `file_path` / `old_string` / `new_string`, `tool/apply_patch.ts` `patch_text`,
 * `tool/bash.ts` `command` and metadata `exit`), and the `task` tool's work items. No MiMo Code ran. Strings marked
 * LEAK must never reach a brief (see session-fixtures.ts).
 */

export const MIMOCODE_ID = 'ses_8f3a1c2d4beeRk9Tq2Wm5Xz7Hb';

export interface MimoStory {
  sessions: { info: Record<string, unknown> & { id: string; time: { created: number; updated: number } }; messages: { info: Record<string, unknown> & { id: string; time: { created: number } }; parts: Record<string, unknown>[] }[] }[];
  tasks?: { id: string; session_id: string; parent_task_id?: string | null; status: string; summary: string; created_at: number; last_event_at: number; ended_at?: number | null; cleanup_after?: number | null }[];
  todos?: { session_id: string; content: string; status: string; position: number }[];
}

const PROJECT = '6f0c7b1e0e2a4e0d8f0a0d2a4b6c8d0e';

/**
 * A MiMo Code session in `cwd`: a user prompt, a task tool call whose work items live in the `task` table, edits (one
 * failed, one creating a new file from an empty old_string, one outside the folder, a patch that moves a file), commands
 * with the exit codes MiMo Code keeps, one aborted, one timed out, one refused, one still running, an answered and an
 * open `question`, a sub-agent's child session.
 */
export function mimoStory(cwd: string, id = MIMOCODE_ID): MimoStory {
  let t = Date.parse('2026-12-21T09:00:00.000Z');
  const at = () => (t += 1000);
  const file = (rel: string) => path.join(cwd, rel);
  let n = 0;
  const messages: MimoStory['sessions'][number]['messages'] = [];
  const msg = (sessionID: string, role: string, parts: Record<string, unknown>[], extra: Record<string, unknown> = {}) => {
    const mid = `msg_${sessionID.slice(4, 12)}${String(++n).padStart(4, '0')}bbbbbbbbbb`;
    const created = at();
    const info = { id: mid, sessionID, role, time: { created, ...(role === 'assistant' ? { completed: created + 500 } : {}) }, ...(role === 'assistant' ? { agent: 'build', path: { cwd, root: cwd }, modelID: 'mimo-v2', providerID: 'mimo' } : { agent: 'build' }), ...extra };
    return { info, parts: parts.map((p, i) => ({ id: `prt_${mid.slice(4)}${String(i).padStart(2, '0')}`, sessionID, messageID: mid, ...p })) };
  };
  const tool = (name: string, status: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const start = at();
    return { type: 'tool', callID: `call_${++n}`, tool: name, state: { status, input, time: { start, ...(status === 'completed' || status === 'error' ? { end: start + 40 } : {}) }, ...extra } };
  };
  const done = (name: string, input: Record<string, unknown>, metadata: Record<string, unknown> = {}, output = 'LEAK-TOOL-OUTPUT') => tool(name, 'completed', input, { output, title: name, metadata });
  const bash = (command: string, exit: number | null, output = 'LEAK-TOOL-OUTPUT', meta: Record<string, unknown> = {}) => done('bash', { command, description: 'run it' }, { output, exit, description: 'run it', truncated: false, ...meta }, output);
  const user = (text: string) => messages.push(msg(id, 'user', [{ type: 'text', text }, { type: 'text', text: '<system-reminder>LEAK-REMINDER</system-reminder>', synthetic: true }]));
  const assistant = (parts: Record<string, unknown>[]) => messages.push(msg(id, 'assistant', [{ type: 'step-start' }, { type: 'reasoning', text: 'LEAK-REASONING' }, ...parts, { type: 'step-finish', reason: 'tool-calls' }]));

  user('Make the port configurable with PORT and keep the tests green.');
  assistant([
    { type: 'text', text: 'LEAK-AGENT-CHATTER: a plan first.' },
    done('task', { operation: { action: 'create', summary: 'Read PORT in src/server.js' } }, { id: 'T1', status: 'open' }, 'Created T1 (open): Read PORT in src/server.js'),
    done('read', { file_path: file('src/server.js') }),
    done('edit', { file_path: file('src/server.js'), old_string: 'LEAK-FILE-BODY', new_string: 'LEAK-FILE-BODY 2' }, { diff: '@@\n-LEAK-FILE-BODY\n+LEAK-FILE-BODY 2', filediff: { file: file('src/server.js'), patch: '@@ -1 +1 @@\n-LEAK-FILE-BODY\n+LEAK-FILE-BODY 2', additions: 1, deletions: 1 }, diagnostics: {} }, 'Edit applied successfully.'),
    done('write', { file_path: file('src/config.js'), content: 'LEAK-FILE-BODY' }, { exists: false, diff: '@@\n+LEAK-FILE-BODY', filepath: file('src/config.js'), diagnostics: {} }, 'Wrote file successfully.'),
    done('edit', { file_path: file('src/new.js'), old_string: '', new_string: 'LEAK-FILE-BODY' }, { diff: '@@ -0,0 +1 @@\n+LEAK-FILE-BODY', filediff: { file: file('src/new.js'), patch: '@@ -0,0 +1 @@\n+LEAK-FILE-BODY', additions: 1, deletions: 0 }, diagnostics: {} }, 'Edit applied successfully.'),
    tool('edit', 'error', { file_path: file('src/missing.js'), old_string: 'a', new_string: 'b' }, { error: 'File not found' }),
    done('write', { file_path: '/elsewhere/notes.txt', content: 'LEAK-FILE-BODY' }, { exists: true, filepath: '/elsewhere/notes.txt', diagnostics: {} }),
    done('apply_patch', { patch_text: '*** Begin Patch\n*** Update File: src/old.js\n*** Move to: src/legacy.js\n@@\n-LEAK-FILE-BODY\n*** End Patch' }, { files: [{ filePath: file('src/old.js'), relativePath: 'src/old.js', type: 'move', movePath: file('src/legacy.js'), patch: '@@\n-LEAK-FILE-BODY', additions: 0, deletions: 1 }] }, 'Success. Updated the following files:\nM src/old.js -> src/legacy.js'),
  ]);
  assistant([bash('npm test', 1, 'LEAK-TOOL-OUTPUT\nTests: 1 failed, 4 passed'), bash('npm run lint', 2)]);
  assistant([bash('export API_TOKEN=abc123secretvalue && git push https://ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234@example.com/r.git', 128)]);
  assistant([bash('npm run lint', 0), bash('touch docs/PORT.md', 0, '')]);
  // Refused at the permission prompt, aborted by the person, timed out, still running when the session ended.
  assistant([
    tool('bash', 'error', { command: 'rm -rf build', description: 'clean' }, { error: 'The user rejected permission to use this specific tool call.' }),
    bash('npm run watch', null, 'LEAK-TOOL-OUTPUT\n\n<bash_metadata>\nUser aborted the command\n</bash_metadata>'),
    bash('npm run slow', null, 'LEAK-TOOL-OUTPUT\n\n<bash_metadata>\nbash tool terminated command after exceeding timeout 120000 ms. If this command is expected to take longer and is not waiting for interactive input, retry with a larger timeout value in milliseconds.\n</bash_metadata>'),
  ]);
  assistant([done('question', { questions: [{ question: 'Read PORT from the env or a config file?', header: 'Source', options: [{ label: 'env', description: 'x' }] }] }, { answers: [['env']] }, 'User has answered your questions: "Read PORT from the env or a config file?"="env".')]);
  user('Also read PORT from the environment.');
  assistant([tool('bash', 'running', { command: 'npm run e2e', description: 'e2e' }, { metadata: { output: 'LEAK-TOOL-OUTPUT' }, title: 'e2e' })]);
  assistant([tool('question', 'running', { questions: [{ question: 'Should PORT=0 pick a free port?', header: 'Zero', options: [] }] }, { metadata: {} })]);
  assistant([{ type: 'text', text: 'The tests still fail on CI. Do you want the old --port flag kept as a fallback? I can also update the docs.' }]);

  const child = 'ses_8f3a1c2d4beeChildSession01';
  const childMessages = [msg(child, 'user', [{ type: 'text', text: 'LEAK-SIDECHAIN prompt' }]), msg(child, 'assistant', [done('edit', { file_path: file('src/sub.js'), old_string: 'a', new_string: 'LEAK-SIDECHAIN' })])];
  const base = { slug: 'brave-otter', version: '0.1.18', projectID: PROJECT, directory: cwd };
  return {
    sessions: [
      { info: { id, ...base, title: 'Make the port configurable', time: { created: Date.parse('2026-12-21T09:00:00.000Z'), updated: t + 1000 } }, messages },
      { info: { id: child, ...base, parentID: id, title: 'Child session', time: { created: t, updated: t + 2000 } }, messages: childMessages },
    ],
    tasks: [
      { id: 'T1', session_id: id, status: 'done', summary: 'Read PORT in src/server.js', created_at: 1000, last_event_at: 2000, ended_at: 2000 },
      { id: 'T2', session_id: id, status: 'in_progress', summary: 'Update the server tests', created_at: 3000, last_event_at: 4000 },
      { id: 'T3', session_id: id, status: 'open', summary: 'Document PORT in the README', created_at: 5000, last_event_at: 5000 },
      { id: 'T4', session_id: id, status: 'abandoned', summary: 'Drop the old --port flag', created_at: 6000, last_event_at: 6000, ended_at: 6000 },
      { id: 'T5', session_id: id, status: 'blocked', summary: 'Wait on the API review', created_at: 7000, last_event_at: 7000 },
    ],
  };
}

/** A session whose plan is only in the older `todo` table (`content`, `status`, `position`; a cancelled one dropped). */
export function mimoTodoStory(cwd: string, id = 'ses_9a4b2c3d5ceeTodoTableOnly1'): MimoStory {
  const created = Date.parse('2026-12-20T08:00:00.000Z');
  const info = { id, slug: 'quiet-heron', version: '0.1.10', projectID: PROJECT, directory: cwd, title: 'Todo table', time: { created, updated: created + 5000 } };
  const messages = [
    { info: { id: 'msg_todo_0001', sessionID: id, role: 'user', time: { created } }, parts: [{ id: 'prt_todo_1', type: 'text', text: 'Add a --verbose flag.' }] },
    { info: { id: 'msg_todo_0002', sessionID: id, role: 'assistant', time: { created: created + 1000, completed: created + 1500 } }, parts: [{ id: 'prt_todo_2', type: 'tool', callID: 'call_todo_1', tool: 'bash', state: { status: 'completed', input: { command: 'npm test' }, output: 'ok', title: 'tests', metadata: { exit: 0, output: 'ok' }, time: { start: created + 1100, end: created + 1200 } } }] },
  ];
  return {
    sessions: [{ info, messages }],
    todos: [
      { session_id: id, content: 'Add --verbose to src/cli.js', status: 'completed', position: 0 },
      { session_id: id, content: 'Cover --verbose in test/cli.test.js', status: 'in_progress', position: 1 },
      { session_id: id, content: 'Drop the old --quiet alias', status: 'cancelled', position: 2 },
      { session_id: id, content: 'Document --verbose', status: 'pending', position: 3 },
    ],
  };
}

const q = (v: unknown): string => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
const json = (v: unknown): string => q(JSON.stringify(v));
const omit = (o: Record<string, unknown>, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/**
 * MiMo Code's tables (v0.1.18 `session/session.sql.ts`, `task/task.sql.ts`) with the story as rows. `task` and `todo`
 * tables are made only when the story has rows for them (`todo` without `task`: data from before the task registry,
 * `todo` with an older schema that has no `cleanup_after` on `task` when `oldTask` is set).
 */
export function mimoSql(story: MimoStory, { oldTask = false }: { oldTask?: boolean } = {}): string {
  const out = [
    'CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, workspace_id text, parent_id text, context_from text, context_watermark text, slug text NOT NULL, directory text NOT NULL, title text NOT NULL, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, time_compacting integer, time_archived integer);',
    'CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, agent_id text NOT NULL DEFAULT \'main\', time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);',
    'CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);',
  ];
  if (story.tasks) {
    out.push(
      oldTask
        ? 'CREATE TABLE task (id text NOT NULL, session_id text NOT NULL, parent_task_id text, status text NOT NULL, summary text NOT NULL, created_at integer NOT NULL, last_event_at integer NOT NULL, ended_at integer, PRIMARY KEY (session_id, id));'
        : 'CREATE TABLE task (id text NOT NULL, session_id text NOT NULL, parent_task_id text, status text NOT NULL, summary text NOT NULL, owner text, created_at integer NOT NULL, last_event_at integer NOT NULL, ended_at integer, cleanup_after integer, PRIMARY KEY (session_id, id));',
    );
  }
  if (story.todos) out.push('CREATE TABLE todo (session_id text NOT NULL, content text NOT NULL, status text NOT NULL, position integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, PRIMARY KEY (session_id, position));');
  for (const s of story.sessions) {
    const i = s.info;
    out.push(`INSERT INTO session (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated) VALUES (${q(i.id)}, ${q(PROJECT)}, ${q(i.parentID ?? null)}, ${q(i.slug)}, ${q(i.directory)}, ${q(i.title)}, ${q(i.version)}, ${(i.time as { created: number }).created}, ${(i.time as { updated: number }).updated});`);
    for (const m of s.messages) {
      const created = m.info.time.created;
      out.push(`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (${q(m.info.id)}, ${q(i.id)}, ${created}, ${created}, ${json(omit(m.info, 'id', 'sessionID'))});`);
      for (const p of m.parts) out.push(`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (${q(p.id)}, ${q(m.info.id)}, ${q(i.id)}, ${created}, ${created}, ${json(omit(p, 'id', 'sessionID', 'messageID'))});`);
    }
  }
  for (const k of story.tasks ?? []) {
    out.push(
      oldTask
        ? `INSERT INTO task (id, session_id, parent_task_id, status, summary, created_at, last_event_at, ended_at) VALUES (${q(k.id)}, ${q(k.session_id)}, ${q(k.parent_task_id ?? null)}, ${q(k.status)}, ${q(k.summary)}, ${k.created_at}, ${k.last_event_at}, ${q(k.ended_at ?? null)});`
        : `INSERT INTO task (id, session_id, parent_task_id, status, summary, created_at, last_event_at, ended_at, cleanup_after) VALUES (${q(k.id)}, ${q(k.session_id)}, ${q(k.parent_task_id ?? null)}, ${q(k.status)}, ${q(k.summary)}, ${k.created_at}, ${k.last_event_at}, ${q(k.ended_at ?? null)}, ${q(k.cleanup_after ?? null)});`,
    );
  }
  for (const d of story.todos ?? []) out.push(`INSERT INTO todo (session_id, content, status, position, time_created, time_updated) VALUES (${q(d.session_id)}, ${q(d.content)}, ${q(d.status)}, ${d.position}, 0, 0);`);
  return out.join('\n');
}

/** Write `sql` into `<dataDir>/<name>` (MiMo Code's `mimocode.db` by default); false when no SQLite writer is here. */
export async function writeMimoDb(dataDir: string, sql: string, name = 'mimocode.db'): Promise<string | false> {
  const write = sqliteWriter();
  if (!write) return false;
  await mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, name);
  write(file, sql);
  return file;
}
