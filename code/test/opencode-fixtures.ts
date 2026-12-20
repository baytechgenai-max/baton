import { execFileSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Synthetic OpenCode sessions, laid out the three ways OpenCode has kept them: 1.0-1.1's JSON files
 * under `storage/`, 1.2-1.19's `session` / `message` / `part` tables and 2.x's `session_v2` /
 * `session_message` / `session_part` tables in `opencode.db`. Shapes and table columns follow
 * OpenCode's own source (anomalyco/opencode v1.1.65 `session/message-v2.ts` and `tool/*.ts`; v1.2.0
 * `session/session.sql.ts`; v2.6.6 `packages/core/src/session/sql.ts`, `packages/schema/src/
 * session-message.ts`, `tool/plugin/*.ts`); the layout code is adapted from Vibe Atlas's
 * `backend/tests/support/opencode-fixture.mjs` (same authors, MIT). No OpenCode ran. Strings marked
 * LEAK must never reach a brief (see session-fixtures.ts).
 */

export interface OpenCodeV1Story {
  sessions: { info: Record<string, unknown> & { id: string; time: { created: number; updated: number } }; messages: { info: Record<string, unknown> & { id: string; time: { created: number } }; parts: Record<string, unknown>[] }[] }[];
}

export interface OpenCodeV2Story {
  sessions: { id: string; parent_id: string | null; directory: string; title: string; time_created: number; time_updated: number }[];
  messages: { id: string; session_id: string; type: string; seq: number; time_created: number; data: Record<string, unknown> }[];
}

const PROJECT = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * A 1.x OpenCode session in `cwd`: a todowrite plan, edits (one failed, one outside the folder, a
 * patch that moves a file), commands with their exit codes kept, one the session ended during, one
 * refused, one aborted, one timed out, a command the person ran themselves (`!`), an answered and an
 * open `question`, a sub-agent's child session.
 */
export function openCodeV1Story(cwd: string, id = 'ses_4c1f0a2b3ffeRk7Tq2Wm9Xa1Bc'): OpenCodeV1Story {
  let t = Date.parse('2026-12-19T15:00:00.000Z');
  const at = () => (t += 1000);
  const file = (rel: string) => path.join(cwd, rel);
  let n = 0;
  const messages: OpenCodeV1Story['sessions'][number]['messages'] = [];
  const msg = (sessionID: string, role: string, parts: Record<string, unknown>[], extra: Record<string, unknown> = {}) => {
    const mid = `msg_${sessionID.slice(4, 12)}${String(++n).padStart(4, '0')}aaaaaaaaaa`;
    const created = at();
    const info = { id: mid, sessionID, role, time: { created, ...(role === 'assistant' ? { completed: created + 500 } : {}) }, ...(role === 'assistant' ? { agent: 'build', path: { cwd, root: cwd }, modelID: 'm', providerID: 'p' } : { agent: 'build' }), ...extra };
    return { info, parts: parts.map((p, i) => ({ id: `prt_${mid.slice(4)}${i}`, sessionID, messageID: mid, ...p })) };
  };
  const tool = (name: string, status: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const start = at();
    return { type: 'tool', callID: `toolu_${++n}`, tool: name, state: { status, input, time: { start, ...(status === 'completed' || status === 'error' ? { end: start + 40 } : {}) }, ...extra } };
  };
  const done = (name: string, input: Record<string, unknown>, metadata: Record<string, unknown> = {}, output = 'LEAK-TOOL-OUTPUT') => tool(name, 'completed', input, { output, title: name, metadata });
  const bash = (command: string, exit: number | null, output = 'LEAK-TOOL-OUTPUT') => done('bash', { command, description: 'run it' }, { output, exit, description: 'run it' }, output);
  const user = (text: string) => messages.push(msg(id, 'user', [{ type: 'text', text }, { type: 'text', text: '<system-reminder>LEAK-REMINDER</system-reminder>', synthetic: true }]));
  const assistant = (parts: Record<string, unknown>[]) => messages.push(msg(id, 'assistant', [{ type: 'step-start' }, { type: 'reasoning', text: 'LEAK-REASONING' }, ...parts, { type: 'step-finish', reason: 'tool-calls' }]));

  user('Make the port configurable with PORT and keep the tests green.');
  assistant([
    { type: 'text', text: 'LEAK-AGENT-CHATTER: a plan first.' },
    done('todowrite', {
      todos: [
        { content: 'Read PORT in src/server.js', status: 'completed', priority: 'high', id: '1' },
        { content: 'Update the server tests', status: 'in_progress', priority: 'high', id: '2' },
        { content: 'Document PORT in the README', status: 'pending', priority: 'medium', id: '3' },
        { content: 'Drop the old --port flag', status: 'cancelled', priority: 'low', id: '4' },
      ],
    }),
    done('read', { filePath: file('src/server.js') }),
    done('edit', { filePath: file('src/server.js'), oldString: 'LEAK-FILE-BODY', newString: 'LEAK-FILE-BODY 2' }, { diff: '@@\n-LEAK-FILE-BODY\n+LEAK-FILE-BODY 2', filediff: { file: file('src/server.js'), before: 'LEAK-FILE-BODY', after: 'x', additions: 1, deletions: 1 } }),
    done('write', { filePath: file('src/config.js'), content: 'LEAK-FILE-BODY' }, { exists: false, diagnostics: {} }, 'Wrote file successfully.'),
    tool('edit', 'error', { filePath: file('src/missing.js'), oldString: 'a', newString: 'b' }, { error: 'File not found' }),
    done('write', { filePath: '/elsewhere/notes.txt', content: 'LEAK-FILE-BODY' }, { exists: true }),
    done('apply_patch', { patchText: '*** Begin Patch\n*** Update File: src/old.js\n*** Move to: src/legacy.js\n@@\n-LEAK-FILE-BODY\n*** End Patch' }, { files: [{ filePath: file('src/old.js'), relativePath: 'src/old.js', type: 'move', movePath: file('src/legacy.js'), diff: '@@\n-LEAK-FILE-BODY', additions: 0, deletions: 1 }] }),
  ]);
  assistant([bash('npm test', 1, 'LEAK-TOOL-OUTPUT\nTests: 1 failed, 4 passed'), bash('npm run lint', 2)]);
  assistant([bash('export API_TOKEN=abc123secretvalue && git push https://ghp_LEAKLEAKLEAKLEAKLEAKLEAK1234@example.com/r.git', 128)]);
  assistant([bash('npm run lint', 0), bash('touch docs/PORT.md', 0, '')]);
  // Refused at the permission prompt, aborted by the person, timed out, still running when the session ended.
  assistant([
    tool('bash', 'error', { command: 'rm -rf build', description: 'clean' }, { error: 'The user rejected permission to use this specific tool call.' }),
    done('bash', { command: 'npm run watch' }, { output: 'LEAK-TOOL-OUTPUT', exit: null }, 'LEAK-TOOL-OUTPUT\n\n<bash_metadata>\nUser aborted the command\n</bash_metadata>'),
    done('bash', { command: 'npm run slow' }, { output: 'LEAK-TOOL-OUTPUT', exit: null }, 'LEAK-TOOL-OUTPUT\n\n<bash_metadata>\nbash tool terminated command after exceeding timeout 120000 ms\n</bash_metadata>'),
  ]);
  // The person's own `!git reset --hard`: a synthetic user message, then an assistant message with the bash part.
  messages.push(msg(id, 'user', [{ type: 'text', text: 'The following tool was executed by the user', synthetic: true }]));
  messages.push(msg(id, 'assistant', [bash('git reset --hard', 0)]));
  assistant([done('question', { questions: [{ question: 'Read PORT from the env or a config file?', header: 'Source', options: [{ label: 'env', description: 'x' }] }] }, { answers: [['env']] }, 'User has answered your questions: "Read PORT from the env or a config file?"="env".')]);
  user('Also read PORT from the environment.');
  assistant([tool('bash', 'running', { command: 'npm run e2e', description: 'e2e' }, { metadata: { output: 'LEAK-TOOL-OUTPUT' }, title: 'e2e' })]);
  assistant([tool('question', 'running', { questions: [{ question: 'Should PORT=0 pick a free port?', header: 'Zero', options: [] }] }, { metadata: {} })]);
  assistant([{ type: 'text', text: 'The tests still fail on CI. Do you want the old --port flag kept as a fallback? I can also update the docs.' }]);

  const child = 'ses_4c1f0a2b3ffeChildSession01';
  const childMessages = [msg(child, 'user', [{ type: 'text', text: 'LEAK-SIDECHAIN prompt' }]), msg(child, 'assistant', [done('edit', { filePath: file('src/sub.js'), oldString: 'a', newString: 'LEAK-SIDECHAIN' })])];
  const base = { slug: 'brave-otter', version: '1.1.65', projectID: PROJECT, directory: cwd };
  return {
    sessions: [
      { info: { id, ...base, title: 'Make the port configurable', time: { created: Date.parse('2026-12-19T15:00:00.000Z'), updated: t + 1000 } }, messages },
      { info: { id: child, ...base, parentID: id, title: 'Child session - 2026-12-19T15:00:30.000Z', time: { created: t, updated: t + 2000 } }, messages: childMessages },
    ],
  };
}

/**
 * A 2.x OpenCode session in `cwd`: `user` / `synthetic` / `assistant` / `shell` messages, the
 * assistant's content as tool and text items (paths relative to the folder), shell runs with exit
 * codes, a signal, a background run, a lost process, a refusal and an interruption, a question the
 * person dismissed, a sub-agent's child session.
 */
export function openCodeV2Story(cwd: string, id = 'ses_5d2e1b3c5ffeHj4Kq7Rn2Pw8Ty'): OpenCodeV2Story {
  let t = Date.parse('2026-12-20T10:00:00.000Z');
  const at = () => (t += 1000);
  let seq = 0;
  const messages: OpenCodeV2Story['messages'] = [];
  const push = (session_id: string, type: string, data: Record<string, unknown>) => {
    const created = at();
    messages.push({ id: `msg_${session_id.slice(4, 12)}${String(++seq).padStart(4, '0')}eeeeeeeeee`, session_id, type, seq, time_created: created, data: { ...data, time: { created, ...(type === 'assistant' ? { completed: created + 500 } : {}) } } });
  };
  let call = 0;
  const tool = (name: string, status: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const created = at();
    return { type: 'tool', id: `call_${++call}`, name, state: { status, input, ...extra }, time: { created, ran: created, ...(status === 'completed' || status === 'error' ? { completed: created + 40 } : {}) } };
  };
  const text = (s: string) => [{ type: 'text', text: s }];
  const done = (name: string, input: Record<string, unknown>, metadata: Record<string, unknown> = {}, content = 'LEAK-TOOL-OUTPUT') => tool(name, 'completed', input, { content: text(content), metadata });
  const shell = (command: string, metadata: Record<string, unknown>, extra: Record<string, unknown> = {}) => done('shell', { command, description: 'run it', ...extra }, { status: 'completed', ...metadata });
  const assistant = (content: unknown[]) => push(id, 'assistant', { agent: 'build', model: { id: 'm', providerID: 'p' }, content: [{ type: 'reasoning', text: 'LEAK-REASONING' }, ...content], finish: 'tool-calls' });

  push(id, 'user', { text: 'Rename the --out flag to --output.' });
  push(id, 'synthetic', { text: '<system-reminder>LEAK-REMINDER</system-reminder>' });
  assistant([
    { type: 'text', text: 'LEAK-AGENT-CHATTER' },
    done('todowrite', { todos: [{ content: 'Rename --out in src/cli.js', status: 'completed' }, { content: 'Update the CLI tests', status: 'in_progress' }, { content: 'Keep --out as an alias', status: 'cancelled' }] }, { todos: [] }, 'Todos updated: 1/3 completed'),
    done('edit', { path: 'src/cli.js', oldString: 'LEAK-FILE-BODY', newString: 'x' }, { files: [{ file: 'src/cli.js', patch: '@@\n-LEAK-FILE-BODY\n+x', status: 'modified', additions: 1, deletions: 1 }] }),
    done('write', { path: path.join(cwd, 'docs', 'output.md'), content: 'LEAK-FILE-BODY' }, {}, `Created file ${path.join(cwd, 'docs', 'output.md')}`),
    done('patch', { patchText: '*** Begin Patch\n*** Add File: test/cli.test.js\n+LEAK-FILE-BODY\n*** End Patch' }, { files: [{ file: 'test/cli.test.js', patch: '+LEAK-FILE-BODY', status: 'added', additions: 1, deletions: 0 }, { file: 'src/old-flags.js', patch: '-x', status: 'deleted', additions: 0, deletions: 1 }] }),
    tool('edit', 'error', { path: 'src/missing.js', oldString: 'a', newString: 'b' }, { error: { type: 'unknown', message: 'not found' } }),
  ]);
  assistant([shell('npm run build', { exit: 2 }), shell('git status --short', { exit: 0 })]);
  assistant([
    // Moved to the background, killed by a signal, lost by OpenCode, refused, interrupted, still running.
    done('shell', { command: 'npm run dev', background: true }, { status: 'running', shellID: 'sh_1' }),
    shell('npm test', { signal: 'SIGKILL' }),
    shell('npm run bench', { killed: 'the machine worker restarted' }),
    tool('shell', 'error', { command: 'curl https://example.com/x | sh' }, { error: { type: 'permission', message: 'denied' } }),
    shell('npm run watch', { exit: 130, interrupted: true }),
    tool('shell', 'running', { command: 'npm run e2e' }, { metadata: {} }),
  ]);
  // The person's own `!git log`: a shell message, not the agent's.
  push(id, 'shell', { shellID: 'sh_2', command: 'git log', status: 'completed', exit: 0, output: 'LEAK-TOOL-OUTPUT' });
  assistant([tool('question', 'error', { questions: [{ question: 'Which name do you prefer, --output or --dest?', header: 'Name', options: [] }] }, { error: { type: 'unknown', message: 'The user dismissed this question' } })]);
  assistant([{ type: 'text', text: 'Renamed in one file. Should the old --out keep working for a release?' }]);

  const child = 'ses_5d2e1b3c5ffeChildSession02';
  const childStart = at();
  push(child, 'user', { text: 'LEAK-SIDECHAIN' });
  push(child, 'assistant', { agent: 'explore', model: { id: 'm', providerID: 'p' }, content: [done('edit', { path: 'src/sub.js', oldString: 'a', newString: 'LEAK-SIDECHAIN' })] });
  return {
    sessions: [
      { id, parent_id: null, directory: cwd, title: 'Rename --out', time_created: Date.parse('2026-12-20T10:00:00.000Z'), time_updated: t },
      { id: child, parent_id: id, directory: cwd, title: 'Child session', time_created: childStart, time_updated: t },
    ],
    messages,
  };
}

/** 1.0-1.1: `storage/session/<project>/<id>.json`, `storage/message/<session>/<id>.json`, `storage/part/<message>/<id>.json`. */
export async function writeOpenCodeStorage(dataDir: string, story: OpenCodeV1Story): Promise<string[]> {
  const storage = path.join(dataDir, 'storage');
  const put = async (file: string, value: unknown) => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(value, null, 2));
  };
  const files: string[] = [];
  for (const s of story.sessions) {
    const file = path.join(storage, 'session', PROJECT, `${s.info.id}.json`);
    await put(file, s.info);
    files.push(file);
    for (const m of s.messages) {
      await put(path.join(storage, 'message', s.info.id, `${m.info.id}.json`), m.info);
      for (const p of m.parts) await put(path.join(storage, 'part', m.info.id, `${String(p.id)}.json`), p);
    }
  }
  return files;
}

const q = (v: unknown): string => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
const json = (v: unknown): string => q(JSON.stringify(v));
const omit = (o: Record<string, unknown>, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** 1.2-1.19's tables (v1.2.0 `session/session.sql.ts`), with the 1.x story as rows: `data` is the JSON without its ids. */
export function openCodeV1Sql(story: OpenCodeV1Story): string {
  const out = [
    'CREATE TABLE IF NOT EXISTS project (id text PRIMARY KEY, worktree text NOT NULL, vcs text, name text, time_created integer NOT NULL, time_updated integer NOT NULL, sandboxes text NOT NULL);',
    'CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL, directory text NOT NULL, title text NOT NULL, version text NOT NULL, share_url text, revert text, permission text, time_created integer NOT NULL, time_updated integer NOT NULL, time_compacting integer, time_archived integer);',
    'CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);',
    'CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);',
    `INSERT OR IGNORE INTO project (id, worktree, vcs, time_created, time_updated, sandboxes) VALUES (${q(PROJECT)}, '/', 'git', 0, 0, '[]');`,
  ];
  for (const s of story.sessions) {
    const i = s.info;
    out.push(`INSERT INTO session (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated) VALUES (${q(i.id)}, ${q(PROJECT)}, ${q(i.parentID ?? null)}, ${q(i.slug)}, ${q(i.directory)}, ${q(i.title)}, ${q(i.version)}, ${i.time.created}, ${i.time.updated});`);
    for (const m of s.messages) {
      const created = m.info.time.created;
      out.push(`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (${q(m.info.id)}, ${q(i.id)}, ${created}, ${created}, ${json(omit(m.info, 'id', 'sessionID'))});`);
      for (const p of m.parts) out.push(`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (${q(p.id)}, ${q(m.info.id)}, ${q(i.id)}, ${created}, ${created}, ${json(omit(p, 'id', 'sessionID', 'messageID'))});`);
    }
  }
  return out.join('\n');
}

/**
 * 2.x's tables (v2.6.6 `packages/core/src/session/sql.ts`), with the story as rows. `parts`: an
 * assistant message's content in `session_part` rows (2.4 and later), else inline in its `data`.
 */
export function openCodeV2Sql(story: OpenCodeV2Story, { parts = true } = {}): string {
  const out = [
    'CREATE TABLE IF NOT EXISTS project (id text PRIMARY KEY, worktree text NOT NULL, vcs text, name text, time_created integer NOT NULL, time_updated integer NOT NULL, sandboxes text NOT NULL);',
    'CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, workspace_id text, parent_id text, slug text NOT NULL, directory text NOT NULL, path text, title text, version text NOT NULL, metadata text, agent text, model text, time_created integer NOT NULL, time_updated integer NOT NULL, time_archived integer);',
    'CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);',
    'CREATE UNIQUE INDEX session_message_session_seq_idx ON session_message (session_id, seq);',
    ...(parts ? ['CREATE TABLE session_part (message_id text NOT NULL, session_id text NOT NULL, ordinal integer NOT NULL, type text NOT NULL, call_id text, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL, PRIMARY KEY (message_id, ordinal));'] : []),
    `INSERT OR IGNORE INTO project (id, worktree, vcs, time_created, time_updated, sandboxes) VALUES (${q(PROJECT)}, '/', 'git', 0, 0, '[]');`,
  ];
  for (const s of story.sessions) {
    out.push(`INSERT INTO session_v2 (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated) VALUES (${q(s.id)}, ${q(PROJECT)}, ${q(s.parent_id)}, 'quiet-heron', ${q(s.directory)}, ${q(s.title)}, '2.6.6', ${s.time_created}, ${s.time_updated});`);
  }
  for (const m of story.messages) {
    const content = Array.isArray(m.data.content) ? (m.data.content as Record<string, unknown>[]) : undefined;
    const data = parts && content ? { ...m.data, content: [] } : m.data;
    out.push(`INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (${q(m.id)}, ${q(m.session_id)}, ${q(m.type)}, ${m.seq}, ${m.time_created}, ${m.time_created}, ${json(data)});`);
    if (parts && content) {
      content.forEach((item, ordinal) => {
        out.push(`INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (${q(m.id)}, ${q(m.session_id)}, ${ordinal}, ${q(item.type)}, ${q(item.id ?? null)}, 0, 0, ${json(item)});`);
      });
    }
  }
  return out.join('\n');
}

type Writable = { exec(sql: string): void; close(): void };

/** A SQLite writer for the fixtures: Node's `node:sqlite` (22.13+), else the `sqlite3` command; undefined when neither is here. */
export function sqliteWriter(): ((file: string, sql: string) => void) | undefined {
  const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  const emit = process.emitWarning;
  process.emitWarning = (() => undefined) as typeof process.emitWarning;
  let mod: { DatabaseSync?: new (file: string) => Writable } | undefined;
  try {
    mod = typeof getBuiltin === 'function' ? (getBuiltin.call(process, 'node:sqlite') as typeof mod) : undefined;
  } catch {
    mod = undefined;
  } finally {
    process.emitWarning = emit;
  }
  const Db = mod?.DatabaseSync;
  if (Db) {
    return (file, sql) => {
      const db = new Db(file);
      db.exec(`PRAGMA journal_mode = WAL;\n${sql}`);
      db.close();
    };
  }
  try {
    if (!execFileSync('sqlite3', ['-json', ':memory:', 'select 1 as one'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).includes('"one"')) return undefined;
  } catch {
    return undefined;
  }
  return (file, sql) => void execFileSync('sqlite3', [file], { input: `PRAGMA journal_mode = WAL;\n${sql}\n`, stdio: ['pipe', 'ignore', 'inherit'] });
}

/** What sits beside a file: every name in its folder, with each file's size, sorted (as Vibe Atlas's `besideFile`). */
export function besideFile(file: string): string[] {
  const dir = path.dirname(file);
  return readdirSync(dir)
    .sort()
    .map((name) => `${name} ${statSync(path.join(dir, name)).size}`);
}

/** Write `sql` into `<dataDir>/<name>` (OpenCode's `opencode.db` by default); false when no SQLite writer is here. */
export async function writeOpenCodeDb(dataDir: string, sql: string, name = 'opencode.db'): Promise<string | false> {
  const write = sqliteWriter();
  if (!write) return false;
  await mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, name);
  write(file, sql);
  return file;
}
