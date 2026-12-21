import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Synthetic Aider chat histories for the brief tests, written by hand in the format Aider's public
 * source defines (Aider-AI/aider tag v0.86.2, `aider/io.py`: `append_chat_history`, `user_input`,
 * `ai_output`, `tool_output`; see src/aider-session.ts). No real Aider history was captured, and no
 * Aider ran. Strings marked LEAK must never reach a brief.
 */

/** The session's id: its header's time, `YYYYMMDD-HHMMSS`. */
export const AIDER_ID = '20261220-100000';

/** A tool message or an answer: `> ` and two trailing spaces (a Markdown line break), as `append_chat_history` writes it. */
export const tool = (t: string): string => `> ${t}  `;

/** The person's message: one `#### ` line per line of it, each with two trailing spaces. */
export const you = (t: string): string => (t === '' ? '#### <blank>  ' : t.split('\n').map((l) => `#### ${l}  `).join('\n'));

/** A start: `"\n# aider chat started at ...\n\n"`, then the announcements Aider prints. */
export function started(at: string, extra: string[] = []): string {
  return [
    '',
    `# aider chat started at ${at}`,
    '',
    tool('Aider v0.86.2'),
    tool('Main model: claude-sonnet-4 with diff edit format, prompt cache, infinite output'),
    tool('Weak model: claude-3-5-haiku'),
    tool('Git repo: .git with 5 files'),
    tool('Repo-map: using 4096 tokens, auto refresh'),
    ...extra,
    '',
  ].join('\n');
}

/** The model's reply, as `ai_output` writes it: stripped, then a blank line. */
export const reply = (t: string): string => `\n${t.trim()}\n`;

const EDIT = (file: string, body = 'LEAK-FILE-BODY'): string => `${file}\n\`\`\`javascript\n<<<<<<< SEARCH\n=======\n${body}\n>>>>>>> REPLACE\n\`\`\``;
const TOKENS = tool('Tokens: 2.1k sent, 412 received. Cost: $0.01 message, $0.01 session.');

/** An older session of the same repository: it must not be the one read. */
export function olderSession(): string {
  return [started('2026-12-19 09:00:00'), you('Add a health endpoint.'), reply('Added GET /health.\n\nLEAK-OLD-SESSION'), tool('Applied edit to src/health.js'), tool('Commit 0a1b2c3 feat: add /health'), ''].join('\n');
}

/**
 * The story of the last session: a new file and an edit and a commit; `/test` that fails; a fix that
 * `/undo` takes back; a model-suggested command; `/run`; and a last turn whose
 * edit hit a lint failure nobody fixed, and whose reply ends in a question, with only `/exit` after it.
 */
export function aiderStory(): string {
  return [
    olderSession(),
    started('2026-12-20 10:00:00', [tool('Added src/server.js to the chat.')]),
    you('Make the port configurable with PORT and keep the tests green.'),
    reply(`I'll read PORT in a new config module.\n\n${EDIT('src/config.js')}\n\n${EDIT('src/server.js', 'LEAK-FILE-BODY')}`),
    TOKENS,
    tool('src/config.js'),
    tool('Create new file? (Y)es/(N)o [Yes]: y'),
    tool('Applied edit to src/config.js'),
    tool('Applied edit to src/server.js'),
    tool('Commit 3f2a9c1 feat: read PORT from the environment'),
    tool('You can use /undo to undo and discard each aider commit.'),
    '',
    you('/test npm test'),
    tool('Added 14 lines of output to the chat.'),
    reply('The failing test still expects 8080. I will fix it.\n\nLEAK-AGENT-CHATTER'),
    '',
    you('Fix the failing test: it expects 8080.'),
    reply(`Updating the test.\n\n${EDIT('test/server.test.js')}`),
    TOKENS,
    tool('Applied edit to test/server.test.js'),
    tool('Commit 9d1e7b2 test: expect the PORT default'),
    '',
    you('/test npm test'),
    '',
    you('/undo'),
    tool('Removed: 9d1e7b2 test: expect the PORT default'),
    tool('Now at:  3f2a9c1 feat: read PORT from the environment'),
    '',
    you('Check the build, then lint it.'),
    reply('Let me build it.\n\n```bash\nnpm run build\n```'),
    TOKENS,
    tool('npm run build'),
    tool("Run shell command? (Y)es/(N)o/(D)on't ask again [Yes]: y"),
    tool('Running npm run build'),
    tool("Add command output to the chat? (Y)es/(N)o/(D)on't ask again [Yes]: n"),
    '',
    you('/run npm run e2e'),
    tool('Add 1.2k tokens of command output to the chat? (Y)es/(N)o [Yes]: y'),
    tool('Added 31 lines of output to the chat.'),
    '',
    you('/test npm test'),
    tool('Added 9 lines of output to the chat.'),
    '',
    you('Now document PORT in the README.'),
    reply(`Adding a PORT section.\n\n${EDIT('README.md')}\n\nShould the README also list the default port, 3000?`),
    TOKENS,
    tool('Applied edit to README.md'),
    tool('README.md:1:1: MD041 first line should be a heading LEAK-TOOL-OUTPUT'),
    tool('Attempt to fix lint errors? (Y)es/(N)o [Yes]: n'),
    tool('Commit 5c4d3e2 docs: document PORT'),
    '',
    you('/exit'),
    '',
  ].join('\n');
}

/** Aider's file when the OS wrote it: lines end in CRLF. */
export const crlf = (text: string): string => text.replace(/\n/g, '\r\n');

/** Write a history at the top of a repository folder. */
export async function writeAiderHistory(repo: string, text: string, name = '.aider.chat.history.md'): Promise<string> {
  const file = path.join(repo, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return file;
}
