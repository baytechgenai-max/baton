import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AGENT_LABEL, SESSION_AGENTS } from '../src/session.js';
import { BRIEF_FORMATS, formatFor, knownAgent } from '../src/brief.js';
import { briefNextStep } from '../src/handoff.js';
import { CLIENTS, CLIENT_NAMES, GLOBAL_CLIENTS, configFile } from '../src/connect.js';

/**
 * Cross-integration consistency of every agent CLI Baton supports: the code's one agent list (SESSION_AGENTS and
 * its brief formats, labels and MCP clients), the CLI help and errors, README, code/README, docs/api.md and the
 * check scripts all name the same agents, and every agent has a reader, a brief format (resume --agent), an
 * mcp-config client (project, and --global where the client has a user file), a layout note and tests.
 *
 * Aider is the one documented exception to mcp-config: it is not an MCP client (README: "Aider is not an MCP
 * client, so a person runs it"), so it has no --client and keeps its session reader and resume layout.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file: string): string => readFileSync(path.join(root, file), 'utf8');
const lineWith = (text: string, needle: string): string => {
  const line = text.split('\n').find((l) => l.includes(needle));
  assert.ok(line, `no line containing ${JSON.stringify(needle)}`);
  return line;
};
const uniq = (xs: readonly string[]): string[] => [...new Set(xs)];

/** Agent labels as docs write them (a few have a GitHub / VS Code prefix variant). */
const LABEL_VARIANTS: Record<string, string[]> = {
  copilot: ['GitHub Copilot CLI', 'Copilot CLI'],
  vscode: ['GitHub Copilot Chat in VS Code', 'Copilot Chat in VS Code', 'VS Code Copilot Chat'],
};
const labelMatches = (text: string, agent: string): boolean => (LABEL_VARIANTS[agent] ?? [AGENT_LABEL[agent as keyof typeof AGENT_LABEL]]).some((l) => text.includes(l));

/** The prose list of agents a `--from-session` brief can come from (the list only, not the file shapes after it). */
const proseLists = (): [string, string][] => {
  const readme = read('README.md');
  const codeReadme = read('code/README.md');
  const cli = read('code/src/cli.ts');
  const session = read('code/src/session.ts');
  const between = (line: string, start: string, end: string): string => {
    const i = line.indexOf(start);
    const j = end === '' ? line.length : line.indexOf(end, i + start.length);
    assert.ok(i >= 0 && j > i, `could not cut ${JSON.stringify(start)}..${JSON.stringify(end)}`);
    return line.slice(i, j);
  };
  return [
    ['cli help', between(lineWith(cli, 'a brief of your Claude Code'), 'a brief of your ', " session'")],
    ['README --from-session', between(lineWith(readme, '`--from-session` reads your newest'), '`--from-session` reads your newest ', ' session for this checkout')],
    ['README CLI', between(lineWith(readme, 'brief from your Claude Code'), 'brief from your ', '')],
    ['code/README', between(lineWith(codeReadme, 'brief from your Claude Code'), 'brief from your ', ' session, shown to you first')],
    ['session.ts not-found', between(lineWith(session, "No ${agent ? AGENT_LABEL[agent] :"), "AGENT_LABEL[agent] : '", "'} session found")],
  ];
};

test('the agent table is one list: every reader has a label, a brief format, a resume format, a next step and an MCP client (Aider excepted, not an MCP client)', () => {
  assert.deepEqual(uniq(SESSION_AGENTS), [...SESSION_AGENTS], 'SESSION_AGENTS has no duplicate');
  // The newest agents are in the union (Codebuff, jcode, Reasonix, Qoder CLI, Qoder CLI CN, Factory Droid CLI, Devin CLI).
  for (const a of ['codebuff', 'jcode', 'reasonix', 'qoder', 'qodercn', 'droid', 'devin']) assert.ok(SESSION_AGENTS.includes(a as (typeof SESSION_AGENTS)[number]), a);
  const labels = new Set<string>();
  for (const agent of SESSION_AGENTS) {
    const label = AGENT_LABEL[agent];
    assert.ok(label && label.trim() !== '', `${agent}: AGENT_LABEL`);
    assert.ok(!labels.has(label), `${agent}: label ${JSON.stringify(label)} is unique`);
    labels.add(label);
    // Reader side: the agent is a brief format, formatFor maps its name back to itself, and it has a next-step note.
    assert.ok(BRIEF_FORMATS.includes(agent), `${agent}: in BRIEF_FORMATS`);
    assert.equal(formatFor(agent), agent, `${agent}: formatFor round-trips`);
    assert.equal(knownAgent(agent), true, `${agent}: knownAgent`);
    assert.ok(briefNextStep(agent, {}), `${agent}: briefNextStep`);
  }
  assert.deepEqual(uniq(BRIEF_FORMATS), [...BRIEF_FORMATS], 'BRIEF_FORMATS has no duplicate');
  assert.deepEqual([...BRIEF_FORMATS].sort(), [...SESSION_AGENTS].sort(), 'BRIEF_FORMATS and SESSION_AGENTS are the same list');

  // MCP clients: every agent has an mcp-config --client, plus the desktop app and dsh; Aider is not an MCP client.
  assert.deepEqual(uniq(CLIENTS), [...CLIENTS], 'CLIENTS has no duplicate');
  assert.deepEqual(SESSION_AGENTS.filter((a) => !(CLIENTS as readonly string[]).includes(a)), ['aider'], 'only Aider has no --client');
  assert.deepEqual(CLIENTS.filter((c) => !(SESSION_AGENTS as readonly string[]).includes(c)).sort(), ['claude-desktop', 'dsh']);
  assert.deepEqual(Object.keys(CLIENT_NAMES).sort(), [...CLIENTS].sort(), 'CLIENT_NAMES has one entry per client');
  assert.deepEqual(uniq(GLOBAL_CLIENTS), [...GLOBAL_CLIENTS], 'GLOBAL_CLIENTS has no duplicate');
  for (const client of GLOBAL_CLIENTS) assert.ok(CLIENTS.includes(client), `${client}: global client is a client`);

  // Project and --global files: every client has a project path; --global changes the file exactly for GLOBAL_CLIENTS.
  for (const client of CLIENTS) {
    for (const platform of ['darwin', 'win32'] as const) {
      const project = platform === 'win32' ? 'C:\\p' : '/p';
      const home = platform === 'win32' ? 'C:\\Users\\u' : '/h';
      const base = configFile(client, { platform, project }, { home, env: {} });
      const global = configFile(client, { platform, project }, { home, env: {}, global: true });
      assert.ok(platform === 'win32' ? /^[A-Za-z]:\\/.test(base) : base.startsWith('/'), `${client} ${platform}: ${base}`);
      if (GLOBAL_CLIENTS.includes(client)) assert.notEqual(global, base, `${client} ${platform}: --global has its own file`);
      else assert.equal(global, base, `${client} ${platform}: one file, --global ignored`);
    }
  }
});

test('CLI help and error messages list the same agents and clients as the code', () => {
  const cli = read('code/src/cli.ts');
  const help = cli.slice(cli.indexOf('const HELP = ['), cli.indexOf('].join'));
  const list = (s: string): string[] => s.split('|').map((x) => x.trim()).filter(Boolean);

  assert.deepEqual(list(help.match(/\[--client ([^\]]+)\]/)![1]!), [...CLIENTS], 'help --client');
  const fromSession = list(help.match(/--from-session \[latest\|ID\|([^\]]+)\]/)![1]!).filter((x) => x !== 'FILE');
  assert.deepEqual(fromSession, [...SESSION_AGENTS], 'help --from-session');
  assert.deepEqual(list(help.match(/then --to names the receiving agent \(([^)]+)\)/)![1]!).sort(), [...SESSION_AGENTS].sort(), 'help --to');
  assert.deepEqual(list(help.match(/\[--format ([^\]]+)\]/)![1]!), [...BRIEF_FORMATS], 'help --format');

  const fmtErr = cli.match(/--format must be ([^']+)\./)![1]!.replace(/ or /g, ', ');
  assert.deepEqual(fmtErr.split(', '), [...BRIEF_FORMATS], '--format error message');
  const clientErr = cli.match(/Unknown --client [^U]+Use ([^.]+)\./)![1]!.replace(/ or /g, ', ');
  assert.deepEqual(clientErr.split(', '), [...CLIENTS], 'Unknown --client error message');

  // Every "connect your agent" hint lists every client (the two defaults, claude-code and codex, may be named
  // separately from the parentheses), and names no unknown client.
  const hints = [...cli.matchAll(/mcp-config --client ([a-z-]+) --write\s+\(or ([^)]+)\)/g)].map((m) => [m[1]!, ...m[2]!.split(', ')]);
  assert.ok(hints.length >= 4, `${hints.length} hints`);
  for (const h of hints) {
    assert.deepEqual(h.filter((c) => !(CLIENTS as readonly string[]).includes(c)), [], 'connect hint names an unknown client');
    assert.deepEqual(CLIENTS.filter((c) => c !== 'claude-code' && c !== 'codex' && !h.includes(c)), [], 'connect hint missing a client');
  }

  // Every client with a --global file has its own --global note in the mcp-config help section.
  const section = help.slice(help.indexOf('mcp-config             print'), help.indexOf('Handoffs that carry code'));
  for (const client of GLOBAL_CLIENTS) {
    assert.ok(section.split('\n').some((l) => l.includes(client) && l.includes('--global')), `${client}: --global note in help`);
  }
});

test('README, code/README and docs/api.md list every agent and client, with a layout note for each', () => {
  const readme = read('README.md');
  const codeReadme = read('code/README.md');
  const api = read('docs/api.md');

  // Connect your agent: one mcp-config line per client, no unknown client.
  const readmeClients = new Set([...readme.matchAll(/baton mcp-config --client ([a-z-]+) --write/g)].map((m) => m[1]!));
  assert.deepEqual(CLIENTS.filter((c) => !readmeClients.has(c)), [], 'README mcp-config lines missing a client');
  assert.deepEqual([...readmeClients].filter((c) => !(CLIENTS as readonly string[]).includes(c)), [], 'README mcp-config lines name an unknown client');

  // --from-session agent ids in the README prose list.
  const ids = new Set([...lineWith(readme, '`--from-session` reads your newest').matchAll(/`([a-z][a-z-]+)`/g)].map((m) => m[1]!));
  assert.deepEqual(SESSION_AGENTS.filter((a) => !ids.has(a)), [], 'README --from-session list missing an agent');

  // --format lists in README's CLI block and receiving-side paragraph.
  const cliFmt = listOf(lineWith(readme, '[--format codex|').match(/\[--format ([^\]]+)\]/)![1]!);
  assert.deepEqual(cliFmt, [...BRIEF_FORMATS], 'README CLI --format');
  const recv = lineWith(readme, 'On the receiving side');
  const recvFmt = listOf(recv.match(/\(`--format ([^`]+)`/)![1]!);
  assert.deepEqual(recvFmt, [...BRIEF_FORMATS], 'README receiving --format');

  // Layout notes: the receiving-side paragraph has a note for every agent (baton resume --agent <id>, and a handoff
  // sent --to <id>), not merely the --agent list in the CLI block below; Claude Code, Codex and Open Interpreter
  // are the three the opening sentence describes (the default AGENTS.md block).
  const describedUpFront = new Set(['claude-code', 'codex', 'open-interpreter']);
  for (const agent of SESSION_AGENTS) {
    if (describedUpFront.has(agent)) continue;
    assert.ok(recv.includes(`baton resume --agent ${agent}`), `README layout note missing baton resume --agent ${agent}`);
    assert.ok(recv.includes(`\`--to ${agent}\``), `README layout note missing --to ${agent}`);
  }
  // The README's "all <n> agents" count is the table's size (a new agent must update it too).
  assert.ok(readme.includes(`Tested with synthetic sessions of all ${countWord(SESSION_AGENTS.length)} agents`), `README says the wrong agent count (expected ${countWord(SESSION_AGENTS.length)})`);

  // code/README: the client list, the --from-session picks list, the --format list and the layout notes.
  const crClients = ['claude-code', ...listOf(lineWith(codeReadme, 'also: claude-desktop').match(/also: ([^)]+)\)/)![1]!, ', ')];
  assert.deepEqual(crClients, [...CLIENTS], 'code/README --client list');
  const crPicks = listOf(lineWith(codeReadme, 'picks that agent').match(/\(--from-session ([^)]+) picks that agent/)![1]!);
  assert.deepEqual(crPicks.sort(), [...SESSION_AGENTS].sort(), 'code/README --from-session picks');
  const crFmt = listOf(lineWith(codeReadme, '[--format ').match(/\[--format ([^\]]+)\]/)![1]!);
  assert.deepEqual(crFmt, [...BRIEF_FORMATS], 'code/README --format');
  for (const agent of SESSION_AGENTS) {
    if (agent === 'claude-code' || agent === 'codex') continue;
    assert.ok(codeReadme.includes(`(--agent ${agent})`), `code/README layout note missing (--agent ${agent})`);
  }

  // The brief's contents table has one row per capability (no stale duplicate left beside the newer one).
  for (const prefix of ['| The plan or todo list', '| Files the session changed', '| Commands whose most recent run failed', '| Questions the agent asked']) {
    assert.equal(readme.split('\n').filter((l) => l.startsWith(prefix)).length, 1, `README table: one row for ${prefix}`);
  }

  // docs/api.md: the agent field row names every session agent.
  const row = lineWith(api, '| `agent` |');
  for (const agent of SESSION_AGENTS) assert.ok(row.includes(`\`${agent}\``), `docs/api.md agent row missing ${agent}`);
});

test('every prose list of --from-session agents names all of them once (no duplicate, none dropped)', () => {
  for (const [name, text] of proseLists()) {
    for (const agent of SESSION_AGENTS) assert.ok(labelMatches(text, agent), `${name}: missing ${agent} (${AGENT_LABEL[agent as keyof typeof AGENT_LABEL]})`);
    assert.equal(text.split('Open Interpreter').length - 1, 1, `${name}: Open Interpreter is listed once`);
  }
});

test('the check scripts have a synthetic session and both legs for every agent', () => {
  const tryHandoff = read('infra/try-handoff.mjs');
  const synthetic = read('infra/synthetic-sessions.mjs');
  const writers: Record<string, string> = {
    'claude-code': 'writeClaudeSession', codex: 'writeCodexRollout', 'open-interpreter': 'writeOpenInterpreterRollout', cursor: 'writeCursorSession', gemini: 'writeGeminiSession', opencode: 'writeOpenCodeSession', copilot: 'writeCopilotSession', cline: 'writeClineTask', aider: 'writeAiderHistory', roo: 'writeRooTask', kilo: 'writeKiloSession', zed: 'writeZedThread', vscode: 'writeVscodeChat', goose: 'writeGooseSession', continue: 'writeContinueSession', qwen: 'writeQwenSession', crush: 'writeCrushSession', kimi: 'writeKimiSession', codebuff: 'writeCodebuffSession', codewhale: 'writeCodewhaleSession', freehand: 'writeFreehandSession', forge: 'writeForgeSession', openhands: 'writeOpenHandsSession', vibe: 'writeVibeSession', 'amazon-q': 'writeAmazonQSession', deepcode: 'writeDeepCodeSession', mimocode: 'writeMimoCodeSession', omp: 'writeOmpSession', pi: 'writePiSession', jcode: 'writeJcodeSession', janus: 'writeJanusSession', reasonix: 'writeReasonixSession', qoder: 'writeQoderSession', qodercn: 'writeQodercnSession', droid: 'writeDroidSession', devin: 'writeDevinSession',
  };
  for (const agent of SESSION_AGENTS) {
    const writer = writers[agent];
    assert.ok(writer, `${agent}: has a synthetic session writer in this test`);
    assert.match(synthetic, new RegExp(`export async function ${writer}\\(`), `${agent}: ${writer} exported`);
    assert.ok(tryHandoff.includes(`'--from-session', '${agent}'`), `try-handoff: --from-session ${agent} leg`);
    if (agent !== 'codex') assert.ok(tryHandoff.includes(`'--to', '${agent}'`), `try-handoff: --to ${agent} leg`);
  }

  // The test runner keeps tests away from the real homes of Qoder CLI and Qoder CLI CN: their own overrides are
  // set to a scratch folder that does not exist, and their variables (the CLIs' markers included) are cleared.
  const runner = read('code/scripts/run-tests.mjs');
  for (const name of ['BATON_QODER_DIR', 'BATON_QODERCN_DIR']) {
    assert.match(runner, new RegExp(`${name}: path\\.join\\(os\\.tmpdir\\(\\), 'baton-test-no-[a-z]+-dir'\\)`), `run-tests.mjs sets ${name}`);
  }
  for (const name of ['QODER_CONFIG_DIR', 'QODER_CLI_HOME', 'QODER_CONFIG_DIR_NAME', 'QODER_CLI', 'QODERCN_CONFIG_DIR', 'QODERCN_CLI_HOME', 'QODERCN_CONFIG_DIR_NAME', 'QODERCN_CLI', 'QODERCN_HOME']) {
    assert.ok(runner.includes(`'${name}'`), `run-tests.mjs clears ${name}`);
  }
});

/** 0-99 in English words, as the README spells the agent count ("thirty-four"). */
function countWord(n: number): string {
  const ones = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  if (n < 20) return ones[n]!;
  if (n < 100) return tens[Math.floor(n / 10)]! + (n % 10 ? `-${ones[n % 10]}` : '');
  throw new Error(`countWord: ${n}`);
}

function listOf(s: string, sep: string | RegExp = '|'): string[] {
  return s.split(sep).map((x) => x.trim()).filter(Boolean);
}
