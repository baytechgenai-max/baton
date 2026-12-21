// Goose's config.yaml edited as text (src/goose-yaml.ts): hand-written fixtures in the shapes Goose writes; Goose
// itself never runs and no real config is read.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GOOSE_DESCRIPTION, YamlError, gooseEntryLines, hasGooseEntry, planGooseConfig, removeGooseConfig } from '../src/goose-yaml.js';

const server = { command: '/n/bin/node', args: ['/c/code/dist/mcp.js', '--agent', 'goose'] };
const entry = (indent: string) => gooseEntryLines(server).map((line) => indent + line);

test('the entry: name, type stdio, enabled, description, cmd, args, timeout, strings in JSON quoting', () => {
  assert.deepEqual(gooseEntryLines(server), [
    'baton:',
    '  name: baton',
    '  type: stdio',
    '  enabled: true',
    `  description: ${JSON.stringify(GOOSE_DESCRIPTION)}`,
    '  cmd: "/n/bin/node"',
    '  args: ["/c/code/dist/mcp.js", "--agent", "goose"]',
    '  timeout: 300',
  ]);
  assert.deepEqual(gooseEntryLines({ ...server, env: { PATH: '/n/bin' } }).at(-2), '  envs: {"PATH": "/n/bin"}');
});

test('no extensions key: a block is appended (a missing final newline is added first); removing leaves extensions: {}', () => {
  const text = 'GOOSE_PROVIDER: openai\nGOOSE_MODEL: gpt-4o';
  const added = planGooseConfig(text, server);
  assert.equal(added.status, 'add');
  assert.equal(added.text, `${text}\nextensions:\n${entry('  ').join('\n')}\n`);
  assert.ok(hasGooseEntry(added.text));
  assert.equal(planGooseConfig(added.text, server).status, 'same');
  const removed = removeGooseConfig(added.text);
  assert.equal(removed.status, 'remove');
  assert.equal(removed.text, `${text}\nextensions: {}\n`);
  assert.equal(removeGooseConfig(removed.text).status, 'absent');
  assert.equal(planGooseConfig('', server).text, `extensions:\n${entry('  ').join('\n')}\n`, 'an empty file');
});

test('extensions: {} (or null) with a comment on its line: the header takes the block, the comment stays; remove gives it back', () => {
  for (const empty of ['{}', 'null', '~', '']) {
    const text = `# Goose\nextensions: ${empty} # mine\nGOOSE_MODE: auto\n`.replace('extensions:  #', 'extensions: #');
    const added = planGooseConfig(text, server);
    assert.equal(added.text, `# Goose\nextensions: # mine\n${entry('  ').join('\n')}\nGOOSE_MODE: auto\n`, empty);
    const removed = removeGooseConfig(added.text);
    assert.equal(removed.text, '# Goose\nextensions: {} # mine\nGOOSE_MODE: auto\n');
  }
});

test('other entries at four-space indent: ours goes at their indent; CRLF line ends are kept', () => {
  const text = 'extensions:\r\n    fetch:\r\n        cmd: uvx\r\n        enabled: true\r\n        name: fetch\r\n        type: stdio\r\n';
  const added = planGooseConfig(text, server);
  assert.equal(added.text, `${text}    baton:\r\n${gooseEntryLines(server).slice(1).map((l) => `    ${l}`).join('\r\n')}\r\n`);
  assert.equal(planGooseConfig(added.text, server).status, 'same');
  assert.equal(removeGooseConfig(added.text).text, text);
});

test("an existing entry written with block lists, envs and the user's env_keys and available_tools: same server is 'same'; another is replaced with the user's keys kept", () => {
  const ours = 'extensions:\n  baton:\n    available_tools:\n    - baton_resume\n    args:\n    - /c/code/dist/mcp.js\n    - --agent\n    - goose\n    cmd: /n/bin/node\n    enabled: true\n    envs: {}\n    env_keys: []\n    name: baton\n    timeout: 300\n    type: stdio\n';
  assert.equal(planGooseConfig(ours, server).status, 'same');
  const moved = planGooseConfig(ours, { ...server, args: ['/new/mcp.js', '--agent', 'goose'] });
  assert.equal(moved.status, 'update');
  assert.ok(moved.text.includes('    available_tools:\n    - baton_resume\n'), moved.text);
  assert.ok(moved.text.includes('    env_keys: []\n'));
  assert.ok(moved.text.includes('    args: ["/new/mcp.js", "--agent", "goose"]\n'));
  // A different environment is a different server.
  assert.equal(planGooseConfig(ours.replace('envs: {}', 'envs: {"A": "1"}'), server).status, 'update');
});

test('refused, with the line: a block scalar or a value over several lines in our entry, a key indented unlike its neighbours, an indented start', () => {
  const cases: [string, RegExp][] = [
    ['extensions:\n  baton:\n    description: |\n      text\n    cmd: node\n', /line 3: a block scalar/],
    ['extensions:\n  baton:\n    cmd: node\n      more\n', /line 3: a value that runs over several lines/],
    ['extensions:\n  baton:\n    cmd: node\n   enabled: true\n', /indented/],
    ['  GOOSE_MODE: auto\n', /line 1 starts the file indented/],
    ['extensions:\n  baton:\n    cmd: node\n  baton:\n    cmd: node\n', /the "baton" entry is there twice \(line 4\)/],
  ];
  for (const [text, why] of cases) {
    assert.throws(() => planGooseConfig(text, server), (e: unknown) => e instanceof YamlError && why.test(e.message), text);
    assert.throws(() => removeGooseConfig(text), YamlError, text);
    assert.equal(hasGooseEntry(text), false);
  }
  assert.throws(() => planGooseConfig(null, server), /does not exist/);
});
