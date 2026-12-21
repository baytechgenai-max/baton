import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sqliteWriter } from './opencode-fixtures.js';

/**
 * Synthetic Goose sessions for the brief tests, written by hand in the shapes Goose's public source defines
 * (github.com/block/goose, tag v1.64.0: crates/goose/src/session/session_manager.rs, crates/oi-kit-provider-types/src/
 * conversation/message.rs, crates/goose/src/agents/platform_extensions/{developer,todo}; v1.20.0 goose-mcp developer for
 * the older tools; see src/goose-session.ts). No real Goose session was captured, and Goose did not run. Strings marked
 * LEAK must never reach a brief. A scratch `sessions/sessions.db` is laid out with the tables Goose creates (the columns
 * the reader asks for, and a few more).
 */

export const GOOSE_ID = '20261220_1';
export const GOOSE_CHILD_ID = '20261220_2';
/** 2026-12-20T10:00:00Z in Unix seconds, the fixture's clock. */
export const GOOSE_BASE = Date.UTC(2026, 11, 20, 10, 0, 0) / 1000;

type Json = Record<string, unknown>;

export interface GooseMsg {
  role: 'user' | 'assistant';
  content: Json[];
  /** Seconds after the base. */
  at: number;
  meta?: Json;
}

const text = (s: string): Json => ({ type: 'text', text: s });
const request = (id: string, name: string, args: Json): Json => ({ type: 'toolRequest', id, toolCall: { status: 'success', value: { name, arguments: args } } });
const ok = (id: string, body: string, structured?: Json, isError = false): Json => ({
  type: 'toolResponse',
  id,
  toolResult: { status: 'success', value: { content: [{ type: 'text', text: body }], isError, ...(structured ? { structuredContent: structured } : {}) } },
});
const failed = (id: string, error: string): Json => ({ type: 'toolResponse', id, toolResult: { status: 'error', error, error_data: { code: -32603, message: error } } });
const shellOut = (exit: number | undefined, extra: Json = {}): Json => ({ stdout: 'LEAK-TOOL-OUTPUT', stderr: '', ...(exit !== undefined ? { exit_code: exit } : {}), ...extra });
const user = (at: number, ...content: Json[]): GooseMsg => ({ role: 'user', content, at, meta: { userVisible: true, agentVisible: true } });
const agent = (at: number, ...content: Json[]): GooseMsg => ({ role: 'assistant', content, at, meta: { userVisible: true, agentVisible: true } });

const DECLINED = 'The user has declined to run this tool. DO NOT attempt to call this tool again. If there are no alternative methods to proceed, clearly explain the situation and STOP.';

/** The main session of the story: v1.64 developer tools, the todo extension, an elicitation, every way a command ends. */
export function gooseMessages(): GooseMsg[] {
  return [
    user(0, text('make sum handle empty arguments, then add a test')),
    agent(10, text('LEAK-REASONING I will look at the file first.'), request('t1', 'developer__shell', { command: 'cat src/sum.ts' })),
    user(11, ok('t1', 'LEAK-TOOL-OUTPUT', shellOut(0))),
    agent(20, request('t2', 'developer__edit', { path: 'src/sum.ts', before: 'LEAK-FILE-BODY a + b', after: 'LEAK-FILE-BODY (a ?? 0) + (b ?? 0)' }), request('t3', 'developer__write', { path: 'tests/sum.test.ts', content: 'LEAK-FILE-BODY test' })),
    user(21, ok('t2', 'Edited src/sum.ts (1 lines -> 1 lines)'), ok('t3', 'Created tests/sum.test.ts (5 lines)')),
    // A write that failed changed nothing; an overwrite is an edit, not a creation.
    agent(30, request('t4', 'developer__write', { path: 'docs/missing/README.md', content: 'x' }), request('t5', 'developer__write', { path: 'src/avg.ts', content: 'LEAK-FILE-BODY' })),
    user(31, ok('t4', 'Failed to create directory docs/missing: permission denied', undefined, true), ok('t5', 'Wrote src/avg.ts (3 lines)')),
    agent(40, request('t6', 'developer__shell', { command: 'npm test' }), request('t7', 'developer__shell', { command: 'sleep 600', timeout_secs: 5 })),
    user(
      41,
      ok('t6', 'LEAK-TOOL-OUTPUT\n\nCommand exited with code 1', shellOut(1), true),
      ok('t7', 'LEAK-TOOL-OUTPUT\n\nCommand timed out after 5 seconds', shellOut(undefined, { timed_out: true }), true),
    ),
    agent(50, request('t8', 'developer__shell', { command: 'npm run lint' }), request('t9', 'developer__shell', { command: 'git push --force origin main' }), request('t10', 'developer__shell', { command: 'npm run build' })),
    user(51, ok('t8', 'clean', shellOut(0)), ok('t9', DECLINED, undefined, true)),
    // The first plan is overwritten by the second; an elicitation answered and one left open.
    agent(
      60,
      request('t11', 'todo__todo_write', { content: '- [ ] fix sum\n- [ ] add test' }),
      { type: 'actionRequired', data: { actionType: 'elicitation', id: 'e1', message: 'Which runner should the tests use?', requestedSchema: {} } },
    ),
    user(61, ok('t11', 'Updated (27 chars)'), { type: 'actionRequired', data: { actionType: 'elicitationResponse', id: 'e1', userData: { runner: 'vitest' }, action: 'accept' } }),
    agent(
      70,
      request('t12', 'todo__todo_write', { content: '- [x] fix sum\n- [x] add test\n- [~] run the linter\n- [ ] update the docs' }),
      request('t13', 'developer__text_editor', { command: 'str_replace', path: 'src/old.ts', old_str: 'LEAK-FILE-BODY', new_str: 'x' }),
      request('t14', 'developer__shell', { command: "sed -i 's/a/b/' src/sed.ts" }),
      request('t15', 'developer__shell', { command: 'make' }),
      request('t16', 'developer__shell', { command: 'rm -rf dist' }),
      request('t17', 'chatrecall__search', { query: 'x' }),
      { type: 'actionRequired', data: { actionType: 'elicitation', id: 'e2', message: 'Should the README mention PORT too?', requestedSchema: {} } },
    ),
    user(71, ok('t12', 'Updated (80 chars)'), ok('t13', 'Text has been replaced'), ok('t14', 'ok', shellOut(0)), ok('t15', 'LEAK-TOOL-OUTPUT'), failed('t16', 'permission mode: chat'), ok('t17', 'LEAK-TOOL-OUTPUT')),
    // A compaction summary (not shown to the person) and a slash command are not prompts.
    { role: 'user', content: [text('LEAK-PERSON compaction summary')], at: 80, meta: { userVisible: false, agentVisible: true } },
    user(81, text('/compact')),
    user(90, text('also run the linter')),
    agent(100, text('LEAK-AGENT-CHATTER Done. Do you want the tests split into two files?')),
  ];
}

/** The sub-agent session of the story: it ran a command that failed and wrote a report. */
export function gooseChildMessages(): GooseMsg[] {
  return [
    user(0, text('LEAK-PERSON run the deep lint')),
    agent(5, request('c1', 'developer__shell', { command: 'npm run lint:deep' }), request('c2', 'developer__write', { path: 'lint-report.txt', content: 'LEAK-FILE-BODY' })),
    user(6, ok('c1', 'LEAK-TOOL-OUTPUT\n\nCommand exited with code 2', shellOut(2), true), ok('c2', 'Created lint-report.txt (2 lines)')),
  ];
}

const sql = (s: string): string => `'${s.replaceAll("'", "''")}'`;
const stamp = (secs: number): string => new Date(secs * 1000).toISOString().slice(0, 19).replace('T', ' ');

export interface GooseSessionRow {
  id: string;
  name?: string;
  cwd: string;
  type?: string;
  parent?: string | null;
  messages: GooseMsg[];
  /** `updated_at`, seconds after the base. */
  updated?: number;
  /** Write `created_timestamp` in milliseconds (some releases did). */
  millis?: boolean;
}

/** The tables of Goose's schema (version 18, the columns the reader uses and a few it does not). */
const SCHEMA = `
CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
INSERT INTO schema_version (version) VALUES (18);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', user_set_name BOOLEAN DEFAULT FALSE,
  session_type TEXT NOT NULL DEFAULT 'user', working_dir TEXT NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, extension_data TEXT DEFAULT '{}', total_tokens INTEGER, goose_mode TEXT NOT NULL DEFAULT 'auto',
  parent_session_id TEXT
);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT, session_id TEXT NOT NULL REFERENCES sessions(id), role TEXT NOT NULL,
  content_json TEXT NOT NULL, created_timestamp INTEGER NOT NULL, timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP, tokens INTEGER, metadata_json TEXT
);
`;

/** An older release's tables: no `session_type`, no `parent_session_id`, no `message_id`. */
const OLD_SCHEMA = `
CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT, working_dir TEXT NOT NULL, created_at TIMESTAMP, updated_at TIMESTAMP);
CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content_json TEXT NOT NULL, created_timestamp INTEGER NOT NULL, metadata_json TEXT);
`;

/** The SQL that fills the two tables with `rows` (`old`: the older tables, whose rows have fewer columns). */
export function gooseSql(rows: GooseSessionRow[], old = false): string {
  const out = [old ? OLD_SCHEMA : SCHEMA];
  for (const r of rows) {
    const updated = r.updated ?? Math.max(0, ...r.messages.map((m) => m.at));
    const times = `${sql(stamp(GOOSE_BASE))}, ${sql(stamp(GOOSE_BASE + updated))}`;
    out.push(
      old
        ? `INSERT INTO sessions (id, name, working_dir, created_at, updated_at) VALUES (${sql(r.id)}, ${sql(r.name ?? 'Handle empty arguments')}, ${sql(r.cwd)}, ${times});`
        : `INSERT INTO sessions (id, name, working_dir, session_type, created_at, updated_at, parent_session_id) VALUES (${sql(r.id)}, ${sql(r.name ?? 'Handle empty arguments')}, ${sql(r.cwd)}, ${sql(r.type ?? 'user')}, ${times}, ${r.parent ? sql(r.parent) : 'NULL'});`,
    );
    for (const [i, m] of r.messages.entries()) {
      const created = GOOSE_BASE + m.at;
      const values = `${sql(r.id)}, ${sql(m.role)}, ${sql(JSON.stringify(m.content))}, ${r.millis ? created * 1000 : created}, ${m.meta ? sql(JSON.stringify(m.meta)) : 'NULL'}`;
      out.push(
        old
          ? `INSERT INTO messages (session_id, role, content_json, created_timestamp, metadata_json) VALUES (${values});`
          : `INSERT INTO messages (message_id, session_id, role, content_json, created_timestamp, metadata_json) VALUES (${sql(`msg_${r.id}_${i}`)}, ${values});`,
      );
    }
  }
  return out.join('\n');
}

/** Write `<dataDir>/sessions/sessions.db`; false when no SQLite writer is here. */
export async function writeGooseDb(dataDir: string, rows: GooseSessionRow[], old = false): Promise<string | false> {
  const write = sqliteWriter();
  if (!write) return false;
  const dir = path.join(dataDir, 'sessions');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'sessions.db');
  write(file, gooseSql(rows, old));
  return file;
}

/** A session before 1.10.0: `sessions/<id>.jsonl`, a metadata line then one message per line (`created` in seconds, tool results as a content array). */
export function gooseLegacyJsonl(cwd: string, id = '20250601_090000'): string {
  const meta = { id, description: 'Old session', working_dir: cwd, created_at: '2025-06-01T09:00:00Z', updated_at: '2025-06-01T09:10:00Z', extension_data: {}, message_count: 4 };
  const lines: unknown[] = [
    meta,
    { id: 'm1', role: 'user', created: 1748768400, content: [text('rename the helper')], metadata: { userVisible: true, agentVisible: true } },
    { id: 'm2', role: 'assistant', created: 1748768410, content: [request('l1', 'developer__text_editor', { command: 'str_replace', path: 'src/helper.ts', old_str: 'a', new_str: 'b' }), request('l2', 'developer__shell', { command: 'npm test' })] },
    // Before CallToolResult the value was the content array itself, and the shell kept no exit code.
    { id: 'm3', role: 'user', created: 1748768420, content: [{ type: 'toolResponse', id: 'l1', toolResult: { status: 'success', value: [{ type: 'text', text: 'Successfully replaced' }] } }, { type: 'toolResponse', id: 'l2', toolResult: { status: 'success', value: [{ type: 'text', text: 'LEAK-TOOL-OUTPUT' }] } }] },
    { id: 'm4', role: 'assistant', created: 1748768430, content: [text('Renamed it. Should I update the changelog?')] },
  ];
  return `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;
}

export async function writeLegacy(dataDir: string, id: string, body: string): Promise<string> {
  const dir = path.join(dataDir, 'sessions');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  await writeFile(file, body);
  return file;
}
