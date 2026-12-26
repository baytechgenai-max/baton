import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { HubClient } from '../src/client.js';
import { configPath, readConfigFile, replaceFile, replaceFileSync, writeConfigFile } from '../src/config.js';
import { UI_BASE_URI, buildServer, loadUiResource, uiResourceUri } from '../src/server.js';
import { SseParser } from '../src/sse.js';
import { VERSION } from '../src/version.js';

/** Engine-stream regressions (2026-12-11): UI resource versioning, SSE parsing, config writes. */

let dir = '';
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-engine-test-'));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function connect(uiPath: string): Promise<Client> {
  // No hub is needed: listing tools and reading the UI resource never call it.
  const server = buildServer(new HubClient({ hub: 'http://127.0.0.1:9', token: '', user: 'u', agent: 'a', machine: 'm' }), { uiPath });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'resource-test', version: '0.0.0' });
  await client.connect(clientSide);
  return client;
}

async function galleryUri(client: Client): Promise<string> {
  const { tools } = await client.listTools();
  return (tools.find((t) => t.name === 'baton_gallery') as any)._meta.ui.resourceUri;
}

test('the UI resource URI carries the package version and a hash of the HTML', () => {
  const a = uiResourceUri('<!doctype html><p>one');
  const b = uiResourceUri('<!doctype html><p>two');
  assert.match(a, new RegExp(`^${UI_BASE_URI.replace(/[.?]/g, '\\$&')}\\?v=${VERSION.replace(/\./g, '\\.')}-[0-9a-f]{12}$`));
  assert.notEqual(a, b, 'different HTML, different URI');
  assert.equal(a, uiResourceUri('<!doctype html><p>one'), 'stable for the same HTML');
});

test('a rebuilt view gets a new URI, and each server serves exactly the HTML it advertised', async () => {
  const file = path.join(dir, 'mcp-app.html');
  await writeFile(file, '<!doctype html><p>build one');
  const first = await connect(file);
  const uri1 = await galleryUri(first);
  assert.equal(loadUiResource(file).uri, uri1);

  // Rebuild in place (different size and a later mtime), as `npm run build` would.
  await writeFile(file, '<!doctype html><p>build two, longer');
  const later = new Date(Date.now() + 5000);
  await utimes(file, later, later);
  const second = await connect(file);
  const uri2 = await galleryUri(second);
  assert.notEqual(uri2, uri1, 'hosts that cache by URI must see the new build');

  const old = (await first.readResource({ uri: uri1 })) as any;
  assert.equal(old.contents[0].text, '<!doctype html><p>build one', 'a running server keeps the snapshot it advertised');
  const fresh = (await second.readResource({ uri: uri2 })) as any;
  assert.equal(fresh.contents[0].text, '<!doctype html><p>build two, longer');
  assert.deepEqual(fresh.contents[0]._meta.ui, { permissions: { clipboardWrite: {} } });
  await Promise.all([first.close(), second.close()]);
});

test('a missing UI build falls back to a hashed placeholder instead of failing', () => {
  const ui = loadUiResource(path.join(dir, 'does-not-exist.html'));
  // Other candidates (the repo build) may exist; either way the URI must match the HTML.
  assert.equal(ui.uri, uiResourceUri(ui.html));
});

test('SSE parsing accepts LF, CRLF and CR line endings, split anywhere', () => {
  const lf = 'event: published\ndata: {"a":1}\nid: 7\n\n: keep-alive comment\n\nevent: acked\ndata:{"b":2}\n\n';
  const expected = [
    { event: 'published', data: '{"a":1}', id: '7' },
    { event: 'acked', data: '{"b":2}', id: '7' },
  ];
  for (const eol of ['\n', '\r\n', '\r']) {
    const text = lf.replace(/\n/g, eol);
    // Whole, and fed one character at a time (which splits every CRLF across two chunks).
    assert.deepEqual(new SseParser().push(text), expected, JSON.stringify(eol));
    const parser = new SseParser();
    const frames = [...text].flatMap((ch) => parser.push(ch));
    assert.deepEqual(frames, expected, `char by char ${JSON.stringify(eol)}`);
  }
});

test('SSE parsing joins multi-line data and waits for the blank line', () => {
  const parser = new SseParser();
  assert.deepEqual(parser.push('data: one\ndata: two\n'), []);
  assert.deepEqual(parser.push('\n'), [{ event: 'message', data: 'one\ntwo', id: undefined }]);
});

test('config writes replace the file atomically and leave no temporary files', async () => {
  const saved = process.env.BATON_CONFIG;
  process.env.BATON_CONFIG = path.join(dir, 'cfg', 'config.json');
  try {
    await writeConfigFile({ hub: 'http://hub.example', token: 'bt_x' });
    await writeConfigFile({ user: 'alice' });
    assert.deepEqual(await readConfigFile(), { hub: 'http://hub.example', token: 'bt_x', user: 'alice' });
    assert.deepEqual(await readdir(path.dirname(configPath())), ['config.json']);
    if (process.platform !== 'win32') {
      const { stat } = await import('node:fs/promises');
      assert.equal((await stat(configPath())).mode & 0o777, 0o600, 'the token file stays private');
    }
    assert.ok((await readFile(configPath(), 'utf8')).endsWith('}\n'));
  } finally {
    if (saved === undefined) delete process.env.BATON_CONFIG;
    else process.env.BATON_CONFIG = saved;
  }
});

test('replaceFile retries transient Windows locks and fails fast elsewhere', async () => {
  const busy = (code: string) => Object.assign(new Error(code), { code });
  let calls = 0;
  const flaky = async () => {
    if (++calls < 3) throw busy('EPERM');
  };
  await replaceFile('a', 'b', flaky, 'win32');
  assert.equal(calls, 3, 'two EPERMs, then success');

  calls = 0;
  await assert.rejects(replaceFile('a', 'b', flaky, 'linux'), /EPERM/);
  assert.equal(calls, 1, 'POSIX permission errors are real');

  calls = 0;
  const missing = async () => {
    calls++;
    throw busy('ENOENT');
  };
  await assert.rejects(replaceFile('a', 'b', missing, 'win32'), /ENOENT/);
  assert.equal(calls, 1, 'only lock-style errors are retried');
});

test('replaceFileSync (mcp-config writes) retries the same transient Windows locks, with backoff, and fails fast elsewhere', () => {
  const busy = (code: string) => Object.assign(new Error(code), { code });
  const waits: number[] = [];
  let calls = 0;
  const flaky = () => {
    if (++calls <= 3) throw busy(calls === 2 ? 'EBUSY' : 'EPERM');
  };
  replaceFileSync('a', 'b', flaky, 'win32', (ms) => waits.push(ms));
  assert.equal(calls, 4, 'three locks (EPERM, EBUSY, EPERM), then success');
  assert.deepEqual(waits, [10, 20, 40], 'waits grow with each attempt');

  calls = 0;
  assert.throws(() => replaceFileSync('a', 'b', flaky, 'linux', () => assert.fail('no wait on POSIX')), /EPERM/);
  assert.equal(calls, 1, 'POSIX permission errors are real');

  calls = 0;
  assert.throws(
    () => replaceFileSync('a', 'b', () => { calls++; throw busy('ENOENT'); }, 'win32', () => assert.fail('no retry for ENOENT')),
    /ENOENT/,
  );
  assert.equal(calls, 1, 'only lock-style errors are retried');

  calls = 0;
  assert.throws(() => replaceFileSync('a', 'b', () => { calls++; throw busy('EACCES'); }, 'win32', () => {}), /EACCES/);
  assert.equal(calls, 9, 'gives up after nine attempts');
});

test('a config file with a UTF-8 byte order mark (a Windows editor) still reads, and the next write drops it', async () => {
  const saved = process.env.BATON_CONFIG;
  process.env.BATON_CONFIG = path.join(dir, 'bom', 'config.json');
  try {
    await mkdir(path.dirname(configPath()), { recursive: true });
    await writeFile(configPath(), '\ufeff{"hub":"http://hub.example","token":"bt_x"}\n');
    assert.deepEqual(await readConfigFile(), { hub: 'http://hub.example', token: 'bt_x' });
    await writeConfigFile({ user: 'alice' });
    assert.deepEqual(await readConfigFile(), { hub: 'http://hub.example', token: 'bt_x', user: 'alice' });
    assert.ok(!(await readFile(configPath(), 'utf8')).startsWith('\ufeff'), 'the rewritten file has no BOM');
  } finally {
    if (saved === undefined) delete process.env.BATON_CONFIG;
    else process.env.BATON_CONFIG = saved;
  }
});
