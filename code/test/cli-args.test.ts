import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { parseArgs } from 'node:util';
import { startHub } from 'baton-hub';
import type { RunningHub } from 'baton-hub';
import { cliArgError, repeatedOptionError, withSessionDefault } from '../src/args.js';
import { programArgs } from './entry.js';

/**
 * The CLI's arguments, error messages and exit codes across the commands: a bad one is a
 * single `baton: ...` line on stderr with exit 1 and nothing on stdout, never a Node stack
 * trace; `--version` prints the version; number options are checked, not read as 0 or NaN;
 * and `--` ends the options like it does everywhere else.
 */

const cli = programArgs('cli').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));

let dir = '';
let home = '';
let repo = '';
let hub: RunningHub;

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

/** The child's environment: no BATON_* inherited from the shell, a scratch HOME and no saved space. */
function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith('BATON_')) out[k] = v;
  }
  return { ...out, HOME: home, USERPROFILE: home, BATON_CONFIG: path.join(dir, 'none.json'), ...extra };
}

function baton(args: string[], extra: Record<string, string> = {}, cwd = repo): Promise<Result> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [...cli, ...args], { cwd, env: cleanEnv(extra) }, (err, stdout, stderr) =>
      resolve({ code: err ? 1 : 0, stdout, stderr }),
    );
    child.stdin?.end();
  });
}

/** Whether a failure looks like a raw Node crash rather than a message for a person. */
const looksLikeCrash = (text: string): boolean => /node:internal|TypeError|ERR_PARSE_ARGS|\n\s+at /.test(text);

function assertRefused(res: Result, message: string, label: string): void {
  assert.equal(res.code, 1, `${label}: exit code\n${res.stderr}`);
  assert.equal(res.stdout, '', `${label}: stdout`);
  assert.equal(res.stderr, `baton: ${message}\n`, label);
  assert.ok(!looksLikeCrash(res.stderr), `${label}: a stack trace leaked:\n${res.stderr}`);
}

const usage = (message: string): string => `${message}. Run \`baton --help\` for usage.`;

// ---------------------------------------------------------------------------------------------
// Unit: the two helpers `parseArgs` never sees directly

const ARG_OPTIONS = {
  name: { type: 'string', short: 'n' },
  days: { type: 'string' },
  version: { type: 'string' },
  json: { type: 'boolean' },
  'mcp-port': { type: 'string' },
} as const;

function parseError(args: string[]): string {
  try {
    parseArgs({ args, allowPositionals: true, options: ARG_OPTIONS });
  } catch (err) {
    return cliArgError(err);
  }
  assert.fail(`parseArgs accepted ${args.join(' ')}`);
}

test('withSessionDefault adds latest to a bare --from-session, and rewrites nothing after --', () => {
  assert.deepEqual(withSessionDefault([]), []);
  assert.deepEqual(withSessionDefault(['ls']), ['ls']);
  assert.deepEqual(withSessionDefault(['handoff', '--from-session']), ['handoff', '--from-session', 'latest']);
  assert.deepEqual(withSessionDefault(['handoff', '--from-session', '--yes']), ['handoff', '--from-session', 'latest', '--yes']);
  assert.deepEqual(withSessionDefault(['handoff', '--from-session', 'codex']), ['handoff', '--from-session', 'codex']);
  // An empty value means the same as none.
  assert.deepEqual(withSessionDefault(['handoff', '--from-session=']), ['handoff', '--from-session=latest']);
  // A note from stdin: `-` is not a value, so the bare flag still means latest.
  assert.deepEqual(withSessionDefault(['handoff', '--from-session', '-']), ['handoff', '--from-session', 'latest', '-']);
  // After `--` every token is a positional, even one spelled like the flag.
  assert.deepEqual(withSessionDefault(['ack', 'art_1', '--', '--from-session']), ['ack', 'art_1', '--', '--from-session']);
  assert.deepEqual(withSessionDefault(['handoff', '--from-session', '--', '-']), ['handoff', '--from-session', 'latest', '--', '-']);
});

test('cliArgError says a parseArgs error in one line, in words a baton user reads', () => {
  const suffix = ' Run `baton --help` for usage.';
  assert.equal(parseError(['--bogus']), `Unknown option '--bogus'.${suffix}`);
  assert.equal(parseError(['--name']), `Option '-n, --name' needs a value.${suffix}`);
  assert.equal(parseError(['-n']), `Option '-n, --name' needs a value.${suffix}`);
  assert.equal(parseError(['--version']), `Option '--version' needs a value.${suffix}`);
  assert.equal(parseError(['--days', '-1']), `Option '--days' needs a value; write --days=VALUE when it starts with "-".${suffix}`);
  assert.equal(parseError(['--mcp-port', '-1']), `Option '--mcp-port' needs a value; write --mcp-port=VALUE when it starts with "-".${suffix}`);
  assert.equal(parseError(['--json=true']), `Option '--json' does not take a value.${suffix}`);
  // Anything else is its own first line, with no stack and no doubled full stop.
  assert.equal(cliArgError(new Error('boom')), `boom.${suffix}`);
  assert.equal(cliArgError(new Error('boom.\nmore')), `boom.${suffix}`);
  assert.equal(cliArgError('plain text'), `plain text.${suffix}`);
  for (const args of [['--bogus'], ['--name'], ['--days', '-1'], ['--json=true']]) {
    assert.ok(!parseError(args).includes('\n'), args.join(' '));
  }
});

test('repeatedOptionError refuses a value option given twice; --tag, switches and `--` are fine', () => {
  const suffix = ' Run `baton --help` for usage.';
  const twice = (label: string): string => `Option '${label}' is given more than once; give it a single value.${suffix}`;
  assert.equal(repeatedOptionError([]), undefined);
  // Given twice, with a space or `=`, or once by long name and once by its short alias.
  assert.equal(repeatedOptionError(['activity', '--limit', '1', '--limit', '2']), twice('--limit'));
  assert.equal(repeatedOptionError(['activity', '--limit=abc', '--limit=2']), twice('--limit'));
  assert.equal(repeatedOptionError(['bundles', '--repo', 'a', '--repo', 'b']), twice('--repo'));
  assert.equal(repeatedOptionError(['pin', '--space', 'local', '--space', 'local']), twice('--space'));
  assert.equal(repeatedOptionError(['pull', 'x', '--version', '1', '--version', '2']), twice('--version'));
  assert.equal(repeatedOptionError(['archive', 'export', '-o', 'a', '--out', 'b']), twice('-o, --out'));
  assert.equal(repeatedOptionError(['archive', 'export', '-o', 'a', '-ob']), twice('-o, --out'));
  assert.equal(repeatedOptionError(['pin', '-n', 'a', '--name', 'b']), twice('-n, --name'));
  assert.equal(repeatedOptionError(['handoff', '-m', 'a', '--message', 'b']), twice('-m, --message'));
  // A short option inside a cluster (-yn bob = -y -n bob).
  assert.equal(repeatedOptionError(['handoff', '-yn', 'a', '-n', 'b']), twice('-n, --name'));
  // --from-session has its `latest` added first, as parseArgs sees it.
  assert.equal(repeatedOptionError(withSessionDefault(['handoff', '--from-session', '--from-session', 'codex'])), twice('--from-session'));
  // --tag collects a list: repeat it as often as you like, apart or in one cluster.
  assert.equal(repeatedOptionError(['bundles', '--tag', 'a', '--tag', 'b', '--tag=a']), undefined);
  assert.equal(repeatedOptionError(['bundles', '-t', 'a', '-tb']), undefined);
  assert.equal(repeatedOptionError(['pack', '--tag', 'a', '--tag', 'b']), undefined);
  // Repeating a switch means the same as giving it once; clusters of switches are fine too.
  assert.equal(repeatedOptionError(['activity', '--json', '--json']), undefined);
  assert.equal(repeatedOptionError(['handoff', '-y', '--yes']), undefined);
  assert.equal(repeatedOptionError(['bundles', '-f', '-ff', '--force']), undefined);
  assert.equal(repeatedOptionError(['handoff', '-yf', '-f']), undefined);
  // Nothing after `--` is an option, so a positional spelled like one is not a repetition.
  assert.equal(repeatedOptionError(['ack', 'art_1', '--', '--limit', '1', '--limit', '2']), undefined);
  assert.equal(repeatedOptionError(['bundles', '--tag', 'a', '--', '--tag', 'b']), undefined);
  // A value that happens to look like an option is consumed as the value, not counted as one.
  assert.equal(repeatedOptionError(['ack', 'art_1', '--message=--limit', '--limit', '2']), undefined);
});

// ---------------------------------------------------------------------------------------------
// CLI: version, help, parse errors, numeric flags

before(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'baton-cli-args-')));
  home = path.join(dir, 'home');
  repo = path.join(dir, 'app');
  for (const d of [home, repo]) await mkdir(d, { recursive: true });
  hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });
});

after(async () => {
  await hub?.close();
  await rm(dir, { recursive: true, force: true });
});

test('baton --version, -V and version print the version and exit 0; --help names both', async () => {
  const [byCmd, byFlag, byShort, help, bare, helpCmd] = await Promise.all([
    baton(['version']),
    baton(['--version']),
    baton(['-V']),
    baton(['--help']),
    baton([]),
    baton(['help']),
  ]);
  for (const [label, res] of [['version', byCmd], ['--version', byFlag], ['-V', byShort]] as const) {
    assert.equal(res.code, 0, `${label}: ${res.stderr}`);
    assert.equal(res.stderr, '', label);
    assert.match(res.stdout, /^\d+\.\d+\.\d+\n$/, label);
  }
  assert.equal(byFlag.stdout, byCmd.stdout);
  assert.equal(byShort.stdout, byCmd.stdout);
  for (const [label, res] of [['--help', help], ['no arguments', bare], ['help', helpCmd]] as const) {
    assert.equal(res.code, 0, `${label}: ${res.stderr}`);
    assert.equal(res.stderr, '', label);
    assert.ok(res.stdout.includes('Usage: baton <command>'), label);
    assert.match(res.stdout, /^  version\s+print the version of Baton \(also: baton --version\)$/m, label);
    assert.ok(res.stdout.includes('--version alone prints the version'), label);
  }
});

test('a bad option is one clean line on stderr, exit 1 and nothing on stdout', async () => {
  const cases: [string[], string][] = [
    [['--bogus'], "Unknown option '--bogus'"],
    [['ls', '--bogus'], "Unknown option '--bogus'"],
    [['push', '--bogus'], "Unknown option '--bogus'"],
    [['ls', '--bogus', '--help'], "Unknown option '--bogus'"],
    [['--help', '--bogus'], "Unknown option '--bogus'"],
    [['push', '--name'], "Option '-n, --name' needs a value"],
    [['pull', 'x', '--version'], "Option '--version' needs a value"],
    [['up', '--port'], "Option '--port' needs a value"],
    [['inbox', '--wait'], "Option '--wait' needs a value"],
    [['gc', '--days', '-1'], 'Option \'--days\' needs a value; write --days=VALUE when it starts with "-"'],
    [['up', '--mcp-port', '-1'], 'Option \'--mcp-port\' needs a value; write --mcp-port=VALUE when it starts with "-"'],
    [['mcp-config', '--json=true'], "Option '--json' does not take a value"],
  ];
  const results = await Promise.all(cases.map(([args]) => baton(args)));
  results.forEach((res, i) => {
    const [args, message] = cases[i]!;
    assertRefused(res, usage(message), args.join(' '));
  });
});

test('a value option given more than once is refused instead of silently keeping the last', async () => {
  const twice = (label: string): string => usage(`Option '${label}' is given more than once; give it a single value`);
  const cases: [string[], string][] = [
    [['activity', '--limit', '1', '--limit', '2'], twice('--limit')],
    // Before: the bad first value was dropped and the command ran with 2.
    [['activity', '--limit', 'abc', '--limit', '2'], twice('--limit')],
    [['activity', '--limit=1', '--limit=abc'], twice('--limit')],
    [['space-stats', '--space', 'a', '--space', 'b'], twice('--space')],
    [['bundles', '--repo', '.', '--repo', '.'], twice('--repo')],
    [['tag', 'one.baton.json', 'plan', '--repo', '.', '--repo', '.'], twice('--repo')],
    [['archive', 'export', '--out', 'a.json', '--out', 'b.json'], twice('-o, --out')],
    [['archive', 'export', '-o', 'a.json', '--out', 'b.json'], twice('-o, --out')],
    [['archive', 'import', 'a.json', '--hub', 'http://a.example', '--hub', 'http://b.example'], twice('--hub')],
    [['pin', 'notes', '--space', 'local', '--space', 'local'], twice('--space')],
    [['handoff', '--from-session', 'latest', '--from-session', 'codex'], twice('--from-session')],
    [['handoff', '-n', 'a', '--name', 'b'], twice('-n, --name')],
    [['handoff', '-m', 'a', '--message', 'b'], twice('-m, --message')],
    [['pull', 'x', '--version', '1', '--version', '2'], twice('--version')],
  ];
  const results = await Promise.all(cases.map(([args]) => baton(args)));
  results.forEach((res, i) => {
    const [args, message] = cases[i]!;
    assertRefused(res, message, args.join(' '));
  });
  // Repeatable --tag still takes several values; repeating a switch still means giving it once.
  for (const args of [
    ['bundles', '--tag', 'plan', '--tag', 'wip'],
    ['bundles', '-t', 'plan', '-t', 'wip', '--json', '--json'],
    ['bundles', '--json', '--json', '--tag=plan', '--tag=wip'],
  ]) {
    const res = await baton(args);
    assert.equal(res.code, 0, `${args.join(' ')}: ${res.stderr}`);
    assert.equal(res.stderr, '', args.join(' '));
  }
  // A flag that is repeated but does not go with the command is still refused as a foreign one.
  const foreign = await baton(['pin', '-n', 'a', '--name', 'b', 'notes']);
  assertRefused(foreign, usage("Option '-n, --name' does not go with `baton pin`"), 'pin --name twice');
});

test('--version N is a positive whole number everywhere it takes one', async () => {
  const commands: [string, string[]][] = [
    ['pull', ['pull', 'handoff/main']],
    ['resume', ['resume']],
    ['send', ['send', 'handoff/main']],
    ['export-handoff', ['export-handoff']],
  ];
  const bad = ['0', 'abc', '1.5', '1e3', '-1', ''];
  const runs: Promise<{ label: string; res: Result }>[] = [];
  for (const [name, base] of commands) {
    for (const v of bad) {
      // A value that starts with a dash is given with `=`, as parseArgs requires.
      const flag = v.startsWith('-') ? [`--version=${v}`] : [`--version`, v];
      runs.push(baton([...base, ...flag]).then((res) => ({ label: `${name} --version ${JSON.stringify(v)}`, res })));
    }
  }
  for (const { label, res } of await Promise.all(runs)) {
    assertRefused(res, '--version must be a positive whole number.', label);
  }
  // A good value passes validation and fails later, for the reason the command has (no hub / no store here).
  const ok = await baton(['pull', 'handoff/main', '--version', '1']);
  assert.equal(ok.code, 1);
  assert.equal(ok.stdout, '');
  assert.match(ok.stderr, /^baton: No hub set up/, 'a valid --version reaches the command instead of being refused');
  for (const args of [['resume', 'handoff/main', '--version', '2'], ['send', 'handoff/main', '--version', '2'], ['export-handoff', '--version', '2']]) {
    const res = await baton(args);
    assert.equal(res.code, 1);
    assert.ok(!res.stderr.includes('--version'), `${args.join(' ')}: ${res.stderr}`);
    assert.ok(!looksLikeCrash(res.stderr), args.join(' '));
  }
});

test('--wait is a whole number of seconds from 0 to 30; --limit and --days stay checked', async () => {
  const badWait = [['inbox', '--wait', 'abc'], ['inbox', '--wait', '1.5'], ['inbox', '--wait=-5'], ['inbox', '--wait', '']];
  const results = await Promise.all(badWait.map((args) => baton(args)));
  results.forEach((res, i) => assertRefused(res, '--wait must be a whole number of seconds (0 to 30).', badWait[i]!.join(' ')));
  // Accepted values go on to the command: with no space saved, that is the no-token error.
  for (const args of [['inbox', '--wait', '0'], ['inbox', '--wait', '31'], ['search', 'x', '--limit', '1'], ['gc', '--days', '0', '--json']]) {
    const res = await baton(args);
    assert.ok(!res.stderr.includes('--wait must') && !res.stderr.includes('--limit must'), `${args.join(' ')}: ${res.stderr}`);
    assert.ok(!looksLikeCrash(res.stderr), args.join(' '));
  }
  const gc = await baton(['gc', '--days', '0', '--json']);
  assert.equal(gc.code, 0, gc.stderr);
});

test('every command that needs an argument says which one, with exit 1 and nothing on stdout', async () => {
  const cases: [string[], string][] = [
    [['pull'], 'Missing artifact name or id. Run `baton --help` for usage.'],
    [['push'], 'Missing file to push. Run `baton --help` for usage.'],
    [['history'], 'Missing artifact name. Run `baton --help` for usage.'],
    [['ack'], 'Missing artifact id. Run `baton --help` for usage.'],
    [['share'], 'Missing artifact id. Run `baton --help` for usage.'],
    [['rm'], 'Missing artifact id. Run `baton --help` for usage.'],
    [['join'], 'Missing invite URL. Run `baton --help` for usage.'],
    [['export'], 'Missing --out <file.baton.json> (where to write the bundle). Run `baton --help` for usage.'],
    [['import'], 'Missing file: baton import <file.baton.json|handoff-export.json> [--repo DIR].'],
    [['verify'], 'Missing bundle file: baton verify <file.baton.json> [--json].'],
    [['compare-bundles'], 'Compare two bundles: baton compare-bundles <a.baton.json> <b.baton.json> [--json]'],
    [['compare-bundles', 'a.baton.json'], 'Compare two bundles: baton compare-bundles <a.baton.json> <b.baton.json> [--json]'],
    [['brief'], 'baton brief needs --from-bundle <file.baton.json> (write one with `baton export <session> --out FILE`).'],
    [['report'], 'Which session or bundle: baton report <session-id|latest|AGENT|bundle.baton.json> [--repo DIR] [--html FILE | --md FILE] [--json]'],
    [['search'], 'What to search for: baton search <query> [--agent A] [--repo DIR] [--limit N] [--json]'],
    [['diff'], 'Compare two sessions: baton diff <sessionA> <sessionB> (ids, transcript paths, an agent name or latest). [--repo DIR] [--json]'],
    [['diff', 'latest'], 'Compare two sessions: baton diff <sessionA> <sessionB> (ids, transcript paths, an agent name or latest). [--repo DIR] [--json]'],
    [['frobnicate'], 'Unknown command "frobnicate". Run `baton --help` for usage.'],
    [['handoff'], 'Write what the next agent should know: -m "..." or a note file (- reads stdin), or add --from-session.'],
    [['handoff', '--from-session', '--prompts', '--no-prompt'], '--prompts and --no-prompt contradict each other: prompts are left out unless you pass --prompts.'],
    [['handoff', '--to-user', 'bob'], '--to-user, --prompts and --no-prompt go with --from-session.'],
    [['join', 'not-a-link'], 'That does not look like a Baton invite link (expected https://hub.example/#t=...).'],
    [['resume', '--hub', 'http://127.0.0.1:1', '--local'], '--local keeps the handoff in this repository; --hub sends it to a hub. Drop one.'],
    [['resume', 'handoff/main', '--hub', 'http://127.0.0.1:1', '--local'], '--local keeps the handoff in this repository; --hub sends it to a hub. Drop one.'],
  ];
  const results = await Promise.all(cases.map(([args]) => baton(args)));
  results.forEach((res, i) => {
    const [args, message] = cases[i]!;
    assertRefused(res, message, args.join(' '));
  });
});

test('a missing input file is named, not a raw ENOENT', async () => {
  const missing = path.join(dir, 'no-such-file.md');
  const [pushed, asDir, noted] = await Promise.all([
    baton(['push', missing]),
    baton(['push', repo]),
    baton(['handoff', missing]),
  ]);
  assertRefused(pushed, `File not found: ${missing}`, 'push missing file');
  assertRefused(asDir, `${repo} is not a file.`, 'push a directory');
  assertRefused(noted, `Note file not found: ${missing}`, 'handoff missing note file');
});

test('--hub must be an http(s) URL', async () => {
  const [bare, wrongScheme, okScheme] = await Promise.all([
    baton(['ls', '--hub', 'notaurl', '--token', 't']),
    baton(['whoami', '--hub', 'ftp://x', '--token', 't']),
    baton(['ls', '--hub', 'http://127.0.0.1:1', '--token', 't']),
  ]);
  assertRefused(
    bare,
    'This is not a hub address: "notaurl". Use a URL like http://127.0.0.1:8787, or run `baton up --local` for a hub on this machine. (bad_hub)',
    '--hub notaurl',
  );
  assertRefused(wrongScheme, 'A hub address must be an http:// or https:// URL (got "ftp://x"). (bad_hub)', '--hub ftp://x');
  // A real http URL goes on to the request: an unreachable hub, said as one.
  assert.equal(okScheme.code, 1);
  assert.match(okScheme.stderr, /^baton: Cannot reach the Baton hub at http:\/\/127\.0\.0\.1:1 .*\(unreachable\)\n$/s);
});

test('up checks --port, --mcp-port and --for before it starts a hub or saves a config', { timeout: 30_000 }, async () => {
  const config = path.join(home, '.baton', 'config.json');
  const cases: [string[], string][] = [
    [['up', '--port', '0x10'], 'Not a port: 0x10 (a whole number from 0 to 65535).'],
    [['up', '--port', ''], 'Not a port:  (a whole number from 0 to 65535).'],
    [['up', '--port', '70000'], 'Not a port: 70000 (a whole number from 0 to 65535).'],
    [['up', '--port', '1.5'], 'Not a port: 1.5 (a whole number from 0 to 65535).'],
    [['up', '--mcp-port', 'abc'], 'Not a port: abc (a whole number from 0 to 65535).'],
    [['up', '--for', ''], '--for needs at least one name, comma-separated, e.g. --for alice,bob.'],
    [['up', '--for', ' , '], '--for needs at least one name, comma-separated, e.g. --for alice,bob.'],
    [['up', '--for', Array.from({ length: 21 }, (_, i) => `p${i}`).join(',')], '--for takes at most 20 names.'],
  ];
  const results = await Promise.all(cases.map(([args]) => baton(args)));
  results.forEach((res, i) => assertRefused(res, cases[i]![1], cases[i]![0].join(' ')));
  assert.equal(existsSync(config), false, 'a refused `baton up` started nothing and saved no config');
});

test('mcp-config --remote must be an http(s) URL', async () => {
  const [bare, wrongScheme, good] = await Promise.all([
    baton(['mcp-config', '--remote', 'notaurl']),
    baton(['mcp-config', '--remote', 'ftp://x/mcp']),
    baton(['mcp-config', '--remote', 'https://baton.example/mcp', '--agent', 'claude-web']),
  ]);
  assertRefused(bare, '--remote needs the gateway\'s URL, like https://hub.example/mcp (got "notaurl").', '--remote notaurl');
  assertRefused(wrongScheme, '--remote needs the gateway\'s URL, like https://hub.example/mcp (got "ftp://x/mcp").', '--remote ftp://x/mcp');
  assert.equal(good.code, 0, good.stderr);
  assert.equal(JSON.parse(good.stdout).mcpServers.baton.url, 'https://baton.example/mcp');
});

// ---------------------------------------------------------------------------------------------
// CLI against a hub: `--` keeps a positional as written, and --wait reaches the command

test('`--` ends the options: ack -- --from-session records that note as written', async () => {
  const cfg = path.join(dir, 'alice.json');
  const init = await baton(['init', 'qa space', '--hub', hub.url, '--user', 'alice', '--agent', 'cli', '--machine', 'a1'], { BATON_CONFIG: cfg });
  assert.equal(init.code, 0, init.stderr);
  const src = path.join(dir, 'notes.md');
  await writeFile(src, '# Notes\n\nship it\n');
  const pushed = await baton(['push', src, '--name', 'docs/notes.md', '--to', 'alice'], { BATON_CONFIG: cfg });
  assert.equal(pushed.code, 0, pushed.stderr);
  const listed = await baton(['ls', '--json'], { BATON_CONFIG: cfg });
  assert.equal(listed.code, 0, listed.stderr);
  const id = (JSON.parse(listed.stdout) as { artifacts: { id: string }[] }).artifacts[0]!.id;

  // Before the fix, withSessionDefault rewrote this into `--from-session latest` and the note became
  // "--from-session latest".
  const acked = await baton(['ack', id, '--', '--from-session'], { BATON_CONFIG: cfg });
  assert.equal(acked.code, 0, acked.stderr);
  const detail = await baton(['pull', 'docs/notes.md', '--json'], { BATON_CONFIG: cfg });
  assert.equal(detail.code, 0, detail.stderr);
  assert.deepEqual((JSON.parse(detail.stdout) as { acks: { note?: string }[] }).acks.map((a) => a.note), ['--from-session']);

  // And a valid --wait is accepted by the hub (0 returns at once).
  const inbox = await baton(['inbox', '--wait', '0', '--json'], { BATON_CONFIG: cfg });
  assert.equal(inbox.code, 0, inbox.stderr);
  assert.deepEqual(JSON.parse(inbox.stdout).artifacts, []);
  const [refusedWait] = await Promise.all([baton(['inbox', '--wait', 'soon'], { BATON_CONFIG: cfg })]);
  assertRefused(refusedWait, '--wait must be a whole number of seconds (0 to 30).', 'inbox --wait soon (with a hub)');
});

test('a --repo that does not exist, or is a file, says so (not "git is not installed")', async () => {
  const missing = path.join(dir, 'no-such-repo');
  const file = path.join(dir, 'not-a-repo.txt');
  await writeFile(file, 'x');
  const noHub = (cmd: string, dir: string): string =>
    `No hub set up, and ${dir} ${dir === file ? 'is not a folder' : 'does not exist'}. With no hub, \`baton ${cmd}\` reads the handoffs kept in a repository (--repo DIR). For a shared space: \`baton join <invite-url>\`, or \`baton up\`.`;
  const [lsMissing, lsFile, pullMissing, listMissing, listFile, exportMissing, handoffMissing, handoffFile, handoffPlain] = await Promise.all([
    baton(['ls', '--repo', missing]),
    baton(['ls', '--repo', file]),
    baton(['pull', 'x', '--repo', missing]),
    baton(['resume', '--list', '--repo', missing]),
    baton(['resume', '--list', '--repo', file]),
    baton(['export-handoff', '--repo', missing]),
    baton(['handoff', '--repo', missing, '-m', 'hi']),
    baton(['handoff', '--repo', file, '-m', 'hi']),
    baton(['handoff', '--repo', repo, '-m', 'hi']),
  ]);
  assertRefused(lsMissing, noHub('ls', missing), 'ls --repo missing');
  assertRefused(lsFile, noHub('ls', file), 'ls --repo file');
  assertRefused(pullMissing, noHub('pull', missing), 'pull --repo missing');
  assertRefused(listMissing, `${missing} does not exist.`, 'resume --list --repo missing');
  assertRefused(listFile, `${file} is not a folder.`, 'resume --list --repo file');
  assertRefused(exportMissing, `${missing} does not exist.`, 'export-handoff --repo missing');
  assertRefused(handoffMissing, `${missing} does not exist.`, 'handoff --repo missing');
  assertRefused(handoffFile, `${file} is not a folder.`, 'handoff --repo file');
  // A folder that exists but is not a checkout keeps its own message.
  assertRefused(handoffPlain, `${repo} is not inside a git checkout.`, 'handoff --repo plain folder');
  for (const [label, res] of [['ls missing', lsMissing], ['resume --list missing', listMissing], ['handoff missing', handoffMissing]] as const) {
    assert.ok(!/git is not installed|spawn ENOTDIR/.test(res.stderr), `${label}: ${res.stderr}`);
  }
});

test('baton --version needs no config file: a broken one is left alone', async () => {
  // The version commands must not touch the config file, even a broken one.
  const broken = path.join(dir, 'broken.json');
  await writeFile(broken, '{ not json');
  const res = await baton(['--version'], { BATON_CONFIG: broken });
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /^\d+\.\d+\.\d+\n$/);
  assert.equal(await readFile(broken, 'utf8'), '{ not json');
});
