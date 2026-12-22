import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Hand-written jcode sessions, in the shapes of jcode's own session files (github.com/1jehuang/jcode at tag v1.11.7,
 * commit 632b29e: `crates/jcode-base/src/session.rs` `Session` / `StoredMessage`, `session/journal.rs`
 * `SessionJournalEntry` / `SessionJournalMeta`, `session/storage_paths.rs`, and the tools in
 * `crates/jcode-app-core/src/tool/` for their arguments and results). jcode was not run to make them. Every `LEAK-*`
 * text is something a brief must never carry (reasoning, tool output, file contents, the model's other words, jcode's
 * own context).
 */

export const JCODE_ID = 'session_fox_1797926400000';
export const JCODE_SECOND_ID = 'session_oak_1797926460000';
export const JCODE_JOURNAL_ID = 'session_elm_1797926500000';

/** 2026-12-20 10:mm:ss UTC, as jcode writes DateTime<Utc> (RFC 3339). */
export const at = (m: number, s = 0): string => new Date(Date.UTC(2026, 11, 20, 10, m, s)).toISOString();

type Rec = Record<string, unknown>;

const text = (t: string): Rec => ({ type: 'text', text: t });
const toolUse = (id: string, name: string, input: unknown): Rec => ({ type: 'tool_use', id, name, input });
const toolResult = (id: string, content: string, isError = false): Rec => ({ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) });
const message = (id: string, role: 'user' | 'assistant', time: string, content: Rec[], extra: Rec = {}): Rec => ({ id, role, content, timestamp: time, ...extra });

/** The pretty-printed todo array `build_todo_output` returns, then its Plan section. */
const TODO_RESULT = `${JSON.stringify(
  [
    { name: 'Trim GREETING in greet.js', status: 'completed', priority: 'high', confidence: 'verified' },
    { name: 'Cover GREETING=" hi " in test.js', status: 'in_progress', priority: 'high', confidence: 'plausible' },
    { name: 'Write the README', status: 'cancelled', priority: 'low', confidence: 'speculative' },
  ],
  null,
  2,
)}\n\nPlan:\n{\n  "title": "Trim GREETING",\n  "user_intention": "greet() should ignore spaces around GREETING",\n  "understands_user_intent": "clear"\n}`;

/**
 * The main session snapshot, in `root`: a hidden context reminder, two prompts, a display_role notice, a reasoning
 * block and the model's chatter; an edit, a write that made a file, a write that overwrote one, a failed edit, a
 * blocked write and a read; an apply_patch (one file modified, one created, one deleted, one refused); bash runs
 * (exit 0, exit 1, promoted to background after its foreground timeout, started in the background, refused by the
 * gate, and one with no result); a todo list with a cancelled item; a Jcode Desktop user_response that ends the
 * session with a question.
 */
export function jcodeStory(root: string): Rec {
  const j = (...p: string[]) => path.join(root, ...p);
  const messages: Rec[] = [
    message('m01', 'user', at(0), [text('<system-reminder>\n# Session Context\nLEAK-SYSTEM-CONTEXT\n</system-reminder>')]),
    message('m02', 'user', at(0), [text('Make greet() trim GREETING, then run the tests.')]),
    message('m03', 'assistant', at(0, 2), [text('Should the flag default to on?')]),
    message('m04', 'user', at(1), [text('Also keep the old behaviour behind a flag.')]),
    message('m05', 'user', at(1, 30), [text('[Scheduled task]\nrun the nightly check\nLEAK-SCHEDULE')], { display_role: 'system' }),
    // Reasoning is never read; the text is the model's chatter; the edit changes greet.js.
    message('m06', 'assistant', at(2), [
      { type: 'reasoning', text: 'LEAK-REASONING' },
      text('LEAK-AGENT-CHATTER: editing greet.js now.'),
      toolUse('e1', 'edit', { file_path: j('greet.js'), old_string: 'LEAK-FILE-BODY', new_string: 'process.env.GREETING.trim()' }),
    ]),
    message('m07', 'user', at(2, 5), [toolResult('e1', 'Edited greet.js: replaced 1 occurrence(s)\nLEAK-TOOL-OUTPUT\n\nContext after edit (lines 1-3):\nLEAK-FILE-BODY')]),
    // A relative path: resolved from the session's working_dir; write reports "Created".
    message('m08', 'assistant', at(3), [toolUse('w1', 'write', { file_path: 'test/trim.test.js', content: 'LEAK-FILE-BODY\n' })]),
    message('m09', 'user', at(3, 5), [toolResult('w1', 'Created test/trim.test.js (1 lines):\nLEAK-TOOL-OUTPUT')]),
    // An overwrite: write reports "Updated": still an edit.
    message('m10', 'assistant', at(3, 10), [toolUse('w2', 'write', { file_path: j('greet.js'), content: 'LEAK-FILE-BODY\n' })]),
    message('m11', 'user', at(3, 15), [toolResult('w2', 'Updated greet.js (3 lines)\nLEAK-TOOL-OUTPUT')]),
    // Failed edit and blocked write: tool errors, nothing changed.
    message('m12', 'assistant', at(4), [toolUse('e2', 'edit', { file_path: j('src', 'missing.js'), old_string: 'a', new_string: 'b' })]),
    message('m13', 'user', at(4, 5), [toolResult('e2', 'Error: File not found: src/missing.js', true)]),
    message('m14', 'assistant', at(4, 6), [toolUse('w3', 'write', { file_path: 'README.md', content: 'LEAK-FILE-BODY' })]),
    message('m15', 'user', at(4, 7), [toolResult('w3', 'Error: blocked by a PreToolUse hook', true)]),
    // A read: counts as a tool call, changes nothing.
    message('m16', 'assistant', at(5), [toolUse('r1', 'read', { file_path: 'greet.js' })]),
    message('m17', 'user', at(5, 5), [toolResult('r1', '     1\tLEAK-FILE-BODY\n')]),
    // apply_patch: ✓ lines name the files and what happened; the ✗ line is a file it refused.
    message('m18', 'assistant', at(5, 10), [toolUse('p1', 'apply_patch', { patch_text: '*** Begin Patch\nLEAK-FILE-BODY\n*** End Patch' })]),
    message('m19', 'user', at(5, 15), [
      toolResult(
        'p1',
        '✓ src/a.js: modified (1 hunks)\nLEAK-DIFF\n\n✓ new.txt: created\n\n✓ old.txt: deleted\n\n✗ protected.txt: refused, this path is protected and must never be deleted by an agent',
      ),
    ]),
    // bash: exit 0 (no exit line), exit 1 ("\n\nExit code: 1").
    message('m20', 'assistant', at(6), [toolUse('b1', 'bash', { command: 'node test.js', timeout: 60000 })]),
    message('m21', 'user', at(6, 5), [toolResult('b1', 'ok\nLEAK-TOOL-OUTPUT')]),
    message('m22', 'assistant', at(7), [toolUse('b2', 'bash', { command: "GREETING=' hi ' node test.js", timeout: 60000 })]),
    message('m23', 'user', at(7, 5), [toolResult('b2', 'LEAK-TOOL-OUTPUT\n\nExit code: 1')]),
    // Outlived its foreground timeout: promoted to a background task, still running. jcode builds this message
    // itself (bash.rs), so no command output precedes it; the Unix detached foreground path says the same without
    // "(not killed)" (that case is its own test).
    message('m24', 'assistant', at(8), [toolUse('b3', 'bash', { command: 'npm run build', timeout: 30000 })]),
    message('m25', 'user', at(8, 30), [
      toolResult(
        'b3',
        'Command exceeded the foreground timeout after 30.0s and is continuing in background (not killed).\n\nTask ID: bg-1\nName: npm run build\n\nUse the bg tool to check it.',
      ),
    ]),
    // Started in the background: still running when the call returned.
    message('m26', 'assistant', at(9), [toolUse('b4', 'bash', { command: 'npm run serve', run_in_background: true })]),
    message('m27', 'user', at(9, 5), [toolResult('b4', 'Command started in background as requested.\n\nTask ID: bg-2\nName: serve')]),
    // Refused by the destructive-command gate: a tool error, never ran.
    message('m28', 'assistant', at(10), [toolUse('b5', 'bash', { command: 'rm -rf /' })]),
    message('m29', 'user', at(10, 5), [toolResult('b5', 'Error: refused: destructive command', true)]),
    // A bash call with no result at all.
    message('m30', 'assistant', at(11), [toolUse('b6', 'bash', { command: 'npm run e2e' })]),
    message('m31', 'assistant', at(12), [toolUse('t1', 'todo', { add: [{ name: 'Trim GREETING in greet.js', status: 'completed', priority: 'high', confidence: 'verified' }] })]),
    message('m32', 'user', at(12, 5), [toolResult('t1', TODO_RESULT)]),
    // Jcode Desktop's user_response: the reply shown to the person, and the open question in it.
    message('m33', 'assistant', at(13), [toolUse('u1', 'user_response', { content: 'All done. Should test.js trim GREETING too?', title: 'Summary' })]),
    message('m34', 'user', at(14), [toolResult('u1', 'All done. Should test.js trim GREETING too?')]),
  ];
  return {
    id: JCODE_ID,
    parent_id: null,
    title: 'Make greet() trim GREETING',
    custom_title: 'Trim GREETING',
    created_at: at(0),
    updated_at: at(14),
    messages,
    model: 'claude-sonnet-4-5',
    provider_key: 'anthropic',
    working_dir: root,
    original_working_dir: root,
    short_name: 'fox',
    status: 'Closed',
    saved: false,
    env_snapshots: [],
    memory_injections: [],
    replay_events: [],
  };
}

/** A short snapshot (one prompt) for the listing tests. */
export function jcodeShort(root: string, id: string, title: string, minute: number): Rec {
  return {
    id,
    parent_id: null,
    title,
    created_at: at(minute),
    updated_at: at(minute, 30),
    messages: [message(`${id}-m1`, 'user', at(minute), [text(`Work on ${title}.`)])],
    working_dir: root,
    original_working_dir: root,
    status: 'Closed',
    saved: false,
  };
}

/** A snapshot and the journal written over it: a stale line (already in the snapshot), a new line, then a duplicate. */
export function jcodeJournalStory(root: string): { snapshot: Rec; journal: string } {
  const snapshot: Rec = {
    id: JCODE_JOURNAL_ID,
    parent_id: null,
    title: 'Old title',
    custom_title: null,
    created_at: at(0),
    updated_at: at(2),
    messages: [
      message('j1', 'user', at(0), [text('First prompt.')]),
      message('j2', 'assistant', at(1), [text('LEAK-AGENT-CHATTER: first answer.')]),
    ],
    working_dir: root,
    original_working_dir: root,
    status: 'Active',
    saved: false,
  };
  const entry = (updatedAt: string, append: Rec[], extra: Rec = {}): string =>
    JSON.stringify({ meta: { updated_at: updatedAt, title: 'Old title', custom_title: null, working_dir: root, original_working_dir: root, ...extra }, append_messages: append });
  const lines = [
    // Already in the snapshot (its message id is seen): skipped, metadata and all.
    entry(at(2), [message('j2', 'assistant', at(1), [text('LEAK-DUPLICATE')])], { custom_title: 'Stale title' }),
    // New: taken whole.
    entry(at(5), [message('j3', 'user', at(3), [text('Second prompt.')]), message('j4', 'assistant', at(4), [toolUse('c1', 'bash', { command: 'node test.js' })])], { custom_title: 'New title' }),
    // After the first new line: taken, but the message id already seen (j4) is dropped.
    entry(at(6), [message('j4', 'assistant', at(4), [text('LEAK-DUPLICATE')]), message('j5', 'user', at(5), [toolResult('c1', 'ok\n\nExit code: 2')]), message('j6', 'user', at(6), [text('Third prompt.')])]),
  ];
  return { snapshot, journal: lines.join('\n') + '\n' };
}

/** Write a snapshot (and optionally its journal) under `<home>/sessions/`; returns the snapshot path. */
export async function writeJcodeSession(home: string, id: string, snapshot: Rec, journal?: string): Promise<string> {
  const dir = path.join(home, 'sessions');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.json`);
  await writeFile(file, JSON.stringify(snapshot, null, 2));
  if (journal !== undefined) await writeFile(path.join(dir, `${id}.journal.jsonl`), journal);
  return file;
}
