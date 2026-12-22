import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Hand-written oh-my-pi (`omp`) sessions, in the shapes of oh-my-pi's own JSONL session files (github.com/can1357/oh-my-pi at
 * tag v19.8.8: docs/session.md, packages/coding-agent/src/session/{session-title-slot,session-entries,session-loader}.ts,
 * packages/ai/src/types.ts, tools/{bash,write,ask,todo,details/bash}.ts and edit/schemas.ts). oh-my-pi was not run to
 * make them. Every `LEAK-*` text is something a brief must never carry (reasoning, tool output, file contents, the
 * model's other words).
 */

export const OMP_ID = '019c625b-b900-7000-8000-000000000001';
export const OMP_FORK_ID = '019c625b-b900-7000-8000-000000000002';

/** ISO time: 2026-12-20 10:mm:ss UTC. */
export const at = (m: number, s = 0): string => new Date(Date.UTC(2026, 11, 20, 10, m, s)).toISOString();

type Rec = Record<string, unknown>;

export const ompFolder = (dir: string): string => `--${dir.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`;

let seq = 0;
/** An eight-hex entry id (oh-my-pi's generated ids are short, the shape is all that matters). */
export const eid = (): string => (++seq).toString(16).padStart(8, '0');

/** The fixed-width first line (v3): `{ type: "title", v: 1, title, source, updatedAt, pad }`, 256 bytes with the newline. */
export function titleSlot(title: string, source: 'auto' | 'user' = 'auto'): string {
  const base = { type: 'title', v: 1, title, source, updatedAt: at(0) };
  const unpadded = `${JSON.stringify({ ...base, pad: '' })}\n`;
  const pad = ' '.repeat(256 - Buffer.byteLength(unpadded));
  return JSON.stringify({ ...base, pad });
}

export function header(cwd: string, id = OMP_ID, extra: Rec = {}): Rec {
  return { type: 'session', version: 3, id, timestamp: at(0), cwd, ...extra };
}

/** A `message` entry carrying `message`. */
export const entry = (id: string, parentId: string | null, time: string, message: Rec): Rec => ({ type: 'message', id, parentId, timestamp: time, message });
export const other = (type: string, id: string, parentId: string | null, time: string, extra: Rec = {}): Rec => ({ type, id, parentId, timestamp: time, ...extra });

export const user = (text: string, extra: Rec = {}): Rec => ({ role: 'user', content: text, timestamp: Date.UTC(2026, 11, 20, 10, 0, 0), ...extra });
export const assistant = (...content: Rec[]): Rec => ({ role: 'assistant', content, api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-5', timestamp: Date.UTC(2026, 11, 20, 10, 0, 0) });
export const text = (t: string): Rec => ({ type: 'text', text: t });
export const thinking = (t: string): Rec => ({ type: 'thinking', thinking: t });
export const toolCall = (id: string, name: string, args: Rec): Rec => ({ type: 'toolCall', id, name, arguments: args });
export const toolResult = (id: string, name: string, content: string, extra: Rec = {}): Rec => ({
  role: 'toolResult',
  toolCallId: id,
  toolName: name,
  content: [{ type: 'text', text: content }],
  isError: false,
  timestamp: Date.UTC(2026, 11, 20, 10, 0, 0),
  ...extra,
});

const done = (phases: { name: string; tasks: { content: string; status: string }[] }[], extra: Rec = {}): Rec => ({ details: { phases, ...extra } });

/**
 * The main session, in `root`: two prompts and one typed while it worked; a synthetic continuation and a developer
 * message (not prompts); a todo list; edits (replace, created, a failed one, a multi-file one, a refused file); every
 * way a bash call ends; an answered ask and an unanswered one; a question in the last message.
 */
export function ompStory(root: string): Rec[] {
  const j = (...p: string[]) => path.join(root, ...p);
  const e: Rec[] = [];
  let parent: string | null = null;
  let clock = 0;
  let calls = 0;
  const push = (m: Rec): void => {
    const id = eid();
    e.push(entry(id, parent, at(0, clock++), m));
    parent = id;
  };
  const command = (name: string, args: Rec, content: string, extra: Rec = {}): void => {
    const id = `call_${++calls}`;
    push(assistant(toolCall(id, name, args)));
    push(toolResult(id, name, content, extra));
  };
  push(other('title_change', eid(), null, at(0), {}));
  push(user('Make greet() trim GREETING, then run the tests.'));
  push(user('continue', { synthetic: true }));
  push({ role: 'developer', content: 'LEAK-SYSTEM', synthetic: true, timestamp: 0 });
  command('todo', { op: 'init', list: [{ phase: 'Work', items: ['read greet.js', 'trim GREETING', 'run the tests', 'drop this'] }] }, 'LEAK-TOOL-OUTPUT', {
    details: {
      op: 'init',
      phases: [
        {
          name: 'Work',
          tasks: [
            { content: 'read greet.js', status: 'completed' },
            { content: 'trim GREETING', status: 'in_progress' },
            { content: 'run the tests', status: 'pending' },
            { content: 'drop this', status: 'abandoned' },
          ],
        },
      ],
    },
  });
  command('read', { path: j('greet.js') }, 'LEAK-FILE-BODY');
  command('edit', { path: j('greet.js'), old_string: 'LEAK-FILE-BODY', new_string: 'process.env.GREETING.trim()' }, 'Successfully replaced text in greet.js', {
    details: { diff: '-LEAK-FILE-BODY\n+process.env.GREETING.trim()', path: j('greet.js'), op: 'update', oldText: 'LEAK-FILE-BODY', newText: 'LEAK-FILE-BODY' },
  });
  push(user('Also keep the old behaviour behind a flag.', { steering: true }));
  // Multi-file edit: one created, one updated, one rejected (skipped).
  command('edit', { path: j('a.js'), edits: [{ op: 'create', diff: 'LEAK-FILE-BODY\n' }, { op: 'update', diff: '@@\n' }, { op: 'update', diff: '' }] }, 'LEAK-FILE-BODY', {
    details: {
      diff: 'LEAK-FILE-BODY',
      perFileResults: [
        { path: j('test', 'trim.test.js'), op: 'create', diff: '+LEAK-FILE-BODY' },
        { path: j('lib', 'util.js'), op: 'update', diff: '+LEAK-FILE-BODY' },
        { path: j('bad.js'), op: 'update', diff: '', rejected: 'stale' },
      ],
    },
  });
  // Failed edit: nothing changed.
  command('edit', { path: j('src', 'missing.js'), old_string: 'a', new_string: 'b' }, 'File not found LEAK-TOOL-OUTPUT', { isError: true });
  // write: an edit (oh-my-pi does not say whether the file was new).
  command('write', { path: 'notes.md', content: 'LEAK-FILE-BODY' }, 'Successfully wrote 15 bytes to notes.md', { details: { resolvedPath: j('notes.md') } });
  // bash: success, failure (details.exitCode), failure without details (notice in the text), timeout, backgrounded, no result.
  command('bash', { command: 'node test.js' }, 'LEAK-TOOL-OUTPUT');
  command('bash', { command: 'npm run lint' }, 'LEAK-TOOL-OUTPUT\n\n[exit code 1]', { isError: true, details: { exitCode: 1 } });
  command('bash', { command: 'make test' }, 'LEAK-TOOL-OUTPUT\n\n[exit code 2]', { isError: true });
  command('bash', { command: 'sleep 999', timeout: 5 }, '[timed out after 5s]\nLEAK-TOOL-OUTPUT', { isError: true, details: { timedOut: true } });
  command('bash', { command: 'npm run serve' }, 'LEAK-TOOL-OUTPUT\n\n[backgrounded as job-1, deadline 60s total; result arrives as follow-up; never poll]', { details: { backgroundJobs: [{ id: 'job-1' }] } });
  push(assistant(toolCall('call_slow', 'bash', { command: 'node slow.js' })));
  // The person's own `!` commands.
  push({ role: 'bashExecution', command: 'git status', output: 'LEAK-TOOL-OUTPUT', exitCode: 0, cancelled: false, truncated: false, timestamp: 0 });
  push({ role: 'bashExecution', command: 'false', output: 'LEAK-TOOL-OUTPUT', exitCode: 1, cancelled: false, truncated: false, timestamp: 0 });
  // ask: answered (not open), then one timed out with no answer (open), and one with no result at all (open).
  command('ask', { html: '<form><fieldset><legend>Keep the flag on by default?</legend><input type="radio" name="q1"></fieldset></form>' }, 'LEAK-TOOL-OUTPUT', {
    details: { answers: [{ question: 'Keep the flag on by default?', answer: 'yes' }] },
  });
  command('ask', { html: '<form><fieldset><legend>Which node version (and &amp; why)?</legend><input name="q2" required></fieldset></form>' }, 'The ask timed out before the user answered its required fields; no answer was given.', {
    details: { answers: [], timedOut: true },
  });
  push(assistant(toolCall('call_last', 'ask', { html: '<form><fieldset><legend>Which tests should I run?</legend><textarea name="q3"></textarea></fieldset></form>' })));
  push(assistant(thinking('LEAK-REASONING: what next'), text('The test still reads GREETING untrimmed. Should test.js trim GREETING too?')));
  return e;
}

/** A second, short story: an automatic fork after a rewind (only the entries after `forkedAt` are its own). */
export function ompForkStory(root: string): { entries: Rec[]; forkedAt: string } {
  const j = (...p: string[]) => path.join(root, ...p);
  const first = eid();
  const copied = eid();
  const e: Rec[] = [
    entry(first, null, at(0), user('Old prompt that was rewound away.')),
    entry(copied, first, at(0, 1), assistant(toolCall('k1', 'edit', { path: j('copied.js'), old_string: 'a', new_string: 'b' }))),
    entry(eid(), copied, at(0, 2), toolResult('k1', 'edit', 'ok', { details: { path: j('copied.js'), op: 'update', diff: '+x' } })),
    entry(eid(), copied, at(1), user('Now update the docs.')),
    entry(eid(), null, at(1, 1), assistant(toolCall('k2', 'write', { path: j('docs.md'), content: 'LEAK-FILE-BODY' }))),
    entry(eid(), null, at(1, 2), toolResult('k2', 'write', 'ok', { details: { resolvedPath: j('docs.md') } })),
  ];
  // Re-point the last three at the branch after the fork.
  const lastThree = e.slice(3);
  let prev = e[2]!.id as string;
  for (const r of lastThree) {
    (r as Rec).parentId = prev;
    prev = r.id as string;
  }
  return { entries: e, forkedAt: copied };
}

/** Write one session file under `<agentDir>/sessions/<bucket>/<timestamp>_<id>.jsonl`; returns its path. */
export async function writeOmpSession(agentDir: string, cwd: string, id: string, entries: Rec[], options: { headerExtra?: Rec; slot?: string } = {}): Promise<string> {
  const dir = path.join(agentDir, 'sessions', ompFolder(cwd));
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `2026-12-20T10-00-00-000Z_${id}.jsonl`);
  const lines = [titleSlot(options.slot ?? 'Trim the greeting'), JSON.stringify(header(cwd, id, options.headerExtra ?? {})), ...entries.map((r) => JSON.stringify(r))];
  await writeFile(file, `${lines.join('\n')}\n`);
  return file;
}
