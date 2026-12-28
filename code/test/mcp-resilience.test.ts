import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { startHub } from 'baton-hub';
import type { RunningHub } from 'baton-hub';
import { HubClient } from '../src/client.js';
import { startGateway } from '../src/http.js';
import { INPUT_LIMITS, buildServer } from '../src/server.js';
import type { ServerOptions } from '../src/server.js';
import {
  STDIO_INVALID_REQUEST_CODE,
  STDIO_MAX_LINE_BYTES,
  STDIO_PARSE_ERROR_CODE,
  STDIO_TOO_LARGE_CODE,
  StdioLineFramer,
  checkStdioLine,
  createStdioTransport,
  stdioTooLargeMessage,
} from '../src/stdio.js';
import { programArgs } from './entry.js';

/**
 * Round 47, MCP resilience: a hostile, buggy or vanishing MCP host or agent against Baton's
 * stdio server and its remote HTTP gateway.
 *
 * What used to break:
 * - the SDK's stdio transport keeps a 10 MB line buffer and closes the server when a line is
 *   bigger, so an 11 MB inline publish (inside Baton's 25 MB content limit) killed the
 *   process silently: no reply, nothing on stderr, exit 0;
 * - malformed lines (non-JSON, JSON that is not a JSON-RPC message, a request without a method)
 *   were dropped without an answer;
 * - closing stdin while a tool call waited on the hub (baton_inbox long-polls up to 30 s)
 *   left the process running until the hub answered.
 */

const mcpProgram = programArgs('mcp').map((a) => (a === 'tsx' ? import.meta.resolve('tsx') : a));

let dir = '';
let hub: RunningHub;
let token = '';

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'baton-mcp-resilience-'));
  hub = await startHub({ dataDir: path.join(dir, 'hub'), port: 0 });
  token = (await HubClient.createSpace(hub.url, 'resilience')).token;
});

after(async () => {
  await hub?.close();
  await rm(dir, { recursive: true, force: true });
});

/** A fresh scratch HOME and the other places an agent or Baton would look, so no real folder is read. */
async function scratch(name: string): Promise<{ home: string; env: (extra?: Record<string, string>) => Record<string, string> }> {
  const home = path.join(dir, name);
  await mkdir(home, { recursive: true });
  return {
    home,
    env(extra = {}) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (v === undefined || k.startsWith('BATON_') || k.startsWith('GIT_') || k.startsWith('CODEX_') || k === 'CLAUDECODE' || k === 'CLAUDE_CONFIG_DIR') continue;
        out[k] = v;
      }
      return {
        ...out,
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: path.join(home, '.config'),
        XDG_DATA_HOME: path.join(home, '.local', 'share'),
        APPDATA: path.join(home, 'AppData', 'Roaming'),
        LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
        CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
        BATON_CONFIG: path.join(home, 'no-config.json'),
        BATON_USER: 'alice',
        BATON_MACHINE: 'a1',
        ...extra,
      };
    },
  };
}

interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** A raw stdio MCP host: writes lines to the real `baton-mcp` process and reads replies, with no SDK client in the way. */
class RawMcp {
  readonly child: ChildProcessWithoutNullStreams;
  readonly messages: any[] = [];
  readonly unparsed: string[] = [];
  stderr = '';
  private pending = '';
  private exitInfo: Exit | undefined;
  private exitWaiters: Array<(info: Exit) => void> = [];
  private messageWaiters: Array<() => void> = [];

  constructor(env: Record<string, string>, cwd: string, args: string[] = ['--agent', 'claude-code']) {
    this.child = spawn(process.execPath, [...mcpProgram, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdin.on('error', () => {}); // the server may already be gone (EPIPE)
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => this.onData(chunk));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk: string) => {
      this.stderr += chunk;
    });
    this.child.on('exit', (code, signal) => {
      this.exitInfo = { code, signal };
      for (const wake of this.exitWaiters.splice(0)) wake(this.exitInfo);
      for (const wake of this.messageWaiters.splice(0)) wake();
    });
  }

  private onData(chunk: string): void {
    this.pending += chunk;
    for (let nl = this.pending.indexOf('\n'); nl >= 0; nl = this.pending.indexOf('\n')) {
      const line = this.pending.slice(0, nl);
      this.pending = this.pending.slice(nl + 1);
      if (line.trim() === '') continue;
      try {
        this.messages.push(JSON.parse(line));
      } catch {
        this.unparsed.push(line);
      }
    }
    for (const wake of this.messageWaiters.splice(0)) wake();
  }

  sendRaw(line: string): void {
    if (this.child.stdin.destroyed || this.child.stdin.writableEnded) return;
    this.child.stdin.write(`${line}\n`);
  }

  send(message: unknown): void {
    this.sendRaw(JSON.stringify(message));
  }

  call(id: number | string, name: string, args?: unknown): void {
    const params: Record<string, unknown> = { name };
    if (args !== undefined) params.arguments = args;
    this.send({ jsonrpc: '2.0', id, method: 'tools/call', params });
  }

  /** Resolve with the first reply matching `predicate` (already received ones included). */
  waitMessage(predicate: (m: any) => boolean, what: string, ms = 60_000): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`timed out waiting for ${what}; replies so far: ids ${this.messages.map((m) => String(m.id)).join(',')}; stderr: ${this.stderr.slice(-300)}`));
      }, ms);
      const check = (): void => {
        const hit = this.messages.find(predicate);
        if (hit !== undefined) {
          clearTimeout(timer);
          resolve(hit);
          return;
        }
        if (this.exitInfo !== undefined) {
          clearTimeout(timer);
          reject(new Error(`baton-mcp exited (code ${this.exitInfo.code}) before ${what}; stderr: ${this.stderr.slice(-300)}`));
          return;
        }
        this.messageWaiters.push(check);
      };
      check();
    });
  }

  /** Resolve with the next reply after `before` messages were already received. */
  async nextReply(before: number, what: string, ms = 60_000): Promise<any> {
    await this.waitMessage(() => this.messages.length > before || false, what, ms);
    return this.messages[before];
  }

  get hasExited(): boolean {
    return this.exitInfo !== undefined;
  }

  waitExit(ms: number): Promise<Exit> {
    if (this.exitInfo !== undefined) return Promise.resolve(this.exitInfo);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`baton-mcp was still running ${ms} ms after its input closed`)), ms);
      this.exitWaiters.push((info) => {
        clearTimeout(timer);
        resolve(info);
      });
    });
  }

  async close(): Promise<void> {
    if (this.exitInfo !== undefined) return;
    try {
      this.child.kill();
    } catch {
      // already gone
    }
    await this.waitExit(10_000).catch(() => {});
  }
}

function initRequest(id: number | string, params: unknown = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'resilience', version: '0.0.0' } }): unknown {
  return { jsonrpc: '2.0', id, method: 'initialize', params };
}

const byId = (id: number | string) => (m: any) => m.id === id;

/** The text of a tool result: a raw JSON-RPC reply (result.content) or an SDK client result (content). */
function replyText(reply: any): string {
  return ((reply?.result?.content ?? reply?.content ?? []) as Array<{ text?: string }>).map((c) => c.text ?? '').join('\n');
}

// ---------------------------------------------------------------------------------------------
// Framing and line checks (pure)

test('stdio line framer: splits chunks, reassembles a split character, drops an over-limit line once and keeps framing', () => {
  const got: string[] = [];
  const over: number[] = [];
  const framer = new StdioLineFramer(10, (line) => got.push(line), (max) => over.push(max));
  framer.push(Buffer.from('{"id":1}\n{"id'));
  assert.deepEqual(got, ['{"id":1}'], 'a complete line is delivered before its chunk is finished');
  framer.push(Buffer.from('":2}\r\n'));
  assert.deepEqual(got, ['{"id":1}', '{"id":2}'], 'CRLF is accepted and the CR is dropped');

  // Exactly at the limit is fine; one byte over is dropped and reported once, then the next line works.
  framer.push(Buffer.from('1234567890\n'));
  assert.deepEqual(got.at(-1), '1234567890');
  const many = Buffer.concat([Buffer.from('x'.repeat(11)), Buffer.from('\n{"ok":1}\n')]);
  framer.push(many.subarray(0, 4));
  framer.push(many.subarray(4));
  assert.deepEqual(over, [10], 'the oversized line is reported once');
  assert.equal(got.at(-1), '{"ok":1}', 'framing resumes on the next line');
  assert.equal(got.length, 4);

  // Two oversized lines in one chunk: one report each; a partial line at the end is not delivered.
  framer.push(Buffer.from(`${'a'.repeat(30)}\n${'b'.repeat(30)}\ntail`));
  assert.deepEqual(over, [10, 10, 10]);
  assert.equal(got.length, 4, 'the unterminated tail waits for the rest of its line');
  framer.reset();
  framer.push(Buffer.from(' more\n'));
  assert.equal(got.at(-1), ' more', 'reset drops the partial line; the next complete line is delivered');

  // A multi-byte character split across two chunks is reassembled before decoding.
  const wide: string[] = [];
  const wideFramer = new StdioLineFramer(64, (line) => wide.push(line), () => {});
  const bytes = Buffer.from('{"q":"héllo 世界"}\n', 'utf8');
  for (let i = 0; i < bytes.length; i++) wideFramer.push(bytes.subarray(i, i + 1));
  assert.deepEqual(wide, ['{"q":"héllo 世界"}']);
});

test('stdio line checks: malformed JSON and JSON-RPC are answered with clear errors, notifications stay unanswered', () => {
  // The published cap fits any content the tool schemas accept, even every character JSON-escaped.
  assert.ok(STDIO_MAX_LINE_BYTES >= 6 * INPUT_LIMITS.content + 256 * 1024);
  assert.equal(stdioTooLargeMessage(STDIO_MAX_LINE_BYTES), stdioTooLargeMessage(STDIO_MAX_LINE_BYTES));
  assert.match(stdioTooLargeMessage(1234), /Payload Too Large: .* 1234 bytes on one line/);
  assert.match(stdioTooLargeMessage(1234), /baton_publish \{path\}/);

  const valid = (value: unknown): void => assert.equal(checkStdioLine(JSON.stringify(value)).kind, 'message', JSON.stringify(value));
  valid({ jsonrpc: '2.0', id: 1, method: 'ping' });
  valid({ jsonrpc: '2.0', method: 'notifications/initialized' });
  valid({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1, reason: 'x' } });
  valid({ jsonrpc: '2.0', id: 1, result: {} });
  valid({ jsonrpc: '2.0', id: 'a', error: { code: -1, message: 'x' } });

  const errorOf = (line: string): { id: unknown; code: number; message: string } => {
    const checked = checkStdioLine(line);
    assert.equal(checked.kind, 'error', `expected an error for ${line}`);
    assert.equal(checked.kind, 'error');
    return (checked as { kind: 'error'; error: { id: unknown; code: number; message: string } }).error;
  };
  assert.deepEqual(errorOf('not json'), { id: null, code: STDIO_PARSE_ERROR_CODE, message: 'Parse error: Invalid JSON' });
  assert.match(errorOf('').message, /Parse error: Invalid JSON/);
  assert.match(errorOf('[{"jsonrpc":"2.0","id":1,"method":"ping"}]').message, /batches are not supported over stdio/);
  assert.equal(errorOf('[1,2]').id, null);
  assert.equal(errorOf('123').code, STDIO_INVALID_REQUEST_CODE);
  assert.equal(errorOf('123').id, null);
  assert.equal(errorOf('{}').id, null);
  assert.equal(errorOf('{"jsonrpc":"2.0","id":7}').id, 7, 'the id a malformed request carried is echoed');
  assert.equal(errorOf('{"jsonrpc":"2.0","id":"abc","method":"tools/list","params":"bad"}').id, 'abc');
  assert.equal(errorOf('{"jsonrpc":"2.0","id":9,"result":{},"error":{"code":-1,"message":"x"}}').id, 9);
  assert.equal(errorOf('{"jsonrpc":"2.0","id":8,"method":"ping","extra":1}').code, STDIO_INVALID_REQUEST_CODE);

  // Notification-shaped invalid messages (a method, no id) are still not answered, as JSON-RPC requires.
  assert.equal(checkStdioLine('{"jsonrpc":"2.0","method":"notifications/cancelled","params":null}').kind, 'ignore');
  assert.equal(checkStdioLine('{"method":"notifications/initialized"}').kind, 'ignore');
});

// ---------------------------------------------------------------------------------------------
// Framed stdio transport in-process (small line cap, real server)

test('framed stdio: an over-limit line is answered Payload Too Large once and the session keeps serving', { timeout: 60_000 }, async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const replies: any[] = [];
  let pending = '';
  stdout.setEncoding('utf8');
  stdout.on('data', (chunk: string) => {
    pending += chunk;
    for (let nl = pending.indexOf('\n'); nl >= 0; nl = pending.indexOf('\n')) {
      const line = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      if (line.trim() !== '') replies.push(JSON.parse(line));
    }
  });
  const hubCalls: string[] = [];
  const fetchSpy: typeof fetch = async (input) => {
    hubCalls.push(String(input));
    throw new Error('no hub call is expected in this test');
  };
  const client = new HubClient({ hub: 'http://127.0.0.1:9', token: `bt_aaaaaaaaaa_${'0'.repeat(48)}`, user: 'alice', agent: 'claude-code', machine: 'a1' }, fetchSpy);
  const server = buildServer(client);
  const framed = createStdioTransport({ stdin, stdout, maxLineBytes: 1024 });
  await server.connect(framed.transport);
  framed.start();
  const waitFor = (predicate: () => boolean, what: string): Promise<void> => {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const tick = (): void => {
        if (predicate()) {
          resolve();
          return;
        }
        if (Date.now() - started > 20_000) {
          reject(new Error(`timed out waiting for ${what}; got ids ${replies.map((m) => String(m.id)).join(',')}`));
          return;
        }
        setTimeout(tick, 5);
      };
      tick();
    });
  };
  try {
    stdin.write(`${JSON.stringify(initRequest(1))}\n`);
    await waitFor(() => replies.length >= 1, 'initialize reply');
    assert.equal(replies[0].id, 1);

    // Notifications and blank lines: no reply.
    stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n\n   \n');

    // An oversized line split across two writes, then a malformed line and a valid call.
    const big = JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'baton_publish', arguments: { name: 'big.txt', content: 'x'.repeat(1500) } },
    });
    stdin.write(big.slice(0, 500));
    stdin.write(`${big.slice(500)}\n`);
    stdin.write('not json\n');
    stdin.write('{"jsonrpc":"2.0","id":9}\n');
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'baton_template', arguments: { name: 'bug-fix' } } })}\n`);
    await waitFor(() => replies.length >= 5, 'five replies');

    assert.deepEqual(replies.map((m) => m.id), [1, null, null, 9, 3], 'replies stay in order and the notification got none');
    assert.deepEqual(replies[1].error, { code: STDIO_TOO_LARGE_CODE, message: stdioTooLargeMessage(1024) });
    assert.ok(!JSON.stringify(replies[1]).includes('xxxx'), 'the oversized line is not echoed');
    assert.deepEqual(replies[2].error, { code: STDIO_PARSE_ERROR_CODE, message: 'Parse error: Invalid JSON' });
    assert.equal(replies[3].error.code, STDIO_INVALID_REQUEST_CODE);
    assert.equal(replies[4].result.structuredContent.template.name, 'bug-fix', 'the server still answers valid calls');

    // A second oversized line also recovers, and the connection keeps serving.
    stdin.write(`${'y'.repeat(2000)}\n`);
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' })}\n`);
    await waitFor(() => replies.length >= 7, 'two more replies');
    assert.equal(replies[5].error.code, STDIO_TOO_LARGE_CODE);
    assert.equal(replies[5].error.message, stdioTooLargeMessage(1024));
    assert.deepEqual(replies[6], { result: {}, jsonrpc: '2.0', id: 4 });

    // A request split across writes is reassembled and answered once its newline arrives.
    const split = JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'baton_template', arguments: { name: 'review' } } });
    stdin.write(split.slice(0, 12));
    stdin.write(split.slice(12, 60));
    stdin.write(`${split.slice(60)}\n`);
    await waitFor(() => replies.length >= 8, 'reply to the split request');
    assert.equal(replies[7].id, 5);
    assert.equal(replies[7].result.structuredContent.template.name, 'review');
    assert.deepEqual(hubCalls, [], 'nothing reached the hub');
    assert.equal(server.isConnected(), true);
  } finally {
    await server.close();
    framed.close();
  }
});

// ---------------------------------------------------------------------------------------------
// Raw stdio against the real `baton-mcp` program

test('raw stdio: malformed lines, notifications, unknown methods/tools and bad tools/call shapes get clear answers without wedging the session', { timeout: 120_000 }, async () => {
  const scratchDir = await scratch('raw-local');
  const m = new RawMcp(scratchDir.env(), scratchDir.home);
  try {
    // A request before initialize is answered (the SDK's stateless 2025-era server does not refuse it).
    m.send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    m.send({ jsonrpc: '2.0', id: 2, method: 'baton_unknown' });
    const list = await m.waitMessage(byId(1), 'tools/list before initialize');
    assert.equal(list.result.tools.length, 12);
    assert.ok(list.result.tools.some((t: any) => t.name === 'baton_template'));
    assert.equal((await m.waitMessage(byId(2), 'unknown method')).error.code, -32601);

    // Notifications without id never get a reply (valid, malformed, unknown).
    m.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    m.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 999, reason: 'x' } });
    m.send({ jsonrpc: '2.0', method: 'notifications/cancelled' });
    m.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: null });
    m.send({ jsonrpc: '2.0', method: 'notifications/whatever', params: {} });
    m.send({ jsonrpc: '2.0', id: 3, method: 'ping' });
    await m.waitMessage(byId(3), 'ping after notifications');
    assert.deepEqual(
      m.messages.map((x) => x.id).sort(),
      [1, 2, 3],
      'nothing was written for any notification',
    );

    // Malformed JSON-RPC: each bad line gets its own error; blank lines get none.
    const malformed: Array<{ line: string; id: number | string | null; code: number; match: RegExp }> = [
      { line: 'not json at all', id: null, code: STDIO_PARSE_ERROR_CODE, match: /Parse error: Invalid JSON/ },
      { line: '{"jsonrpc":"2.0","id":20,"method":"pi', id: null, code: STDIO_PARSE_ERROR_CODE, match: /Parse error: Invalid JSON/ },
      { line: '123', id: null, code: STDIO_INVALID_REQUEST_CODE, match: /not a valid JSON-RPC 2\.0 message/ },
      { line: '"a string"', id: null, code: STDIO_INVALID_REQUEST_CODE, match: /not a valid JSON-RPC 2\.0 message/ },
      { line: 'null', id: null, code: STDIO_INVALID_REQUEST_CODE, match: /not a valid JSON-RPC 2\.0 message/ },
      { line: '{}', id: null, code: STDIO_INVALID_REQUEST_CODE, match: /not a valid JSON-RPC 2\.0 message/ },
      { line: '[{"jsonrpc":"2.0","id":31,"method":"ping"}]', id: null, code: STDIO_INVALID_REQUEST_CODE, match: /batches are not supported over stdio/ },
      { line: '{"jsonrpc":"2.0","id":21}', id: 21, code: STDIO_INVALID_REQUEST_CODE, match: /not a valid JSON-RPC 2\.0 message/ },
      { line: '{"jsonrpc":"2.0","id":22,"method":"ping","extra":1}', id: 22, code: STDIO_INVALID_REQUEST_CODE, match: /not a valid JSON-RPC 2\.0 message/ },
      { line: '{"jsonrpc":"2.0","id":23,"result":{},"error":{"code":-1,"message":"x"}}', id: 23, code: STDIO_INVALID_REQUEST_CODE, match: /not a valid JSON-RPC 2\.0 message/ },
      { line: '{"jsonrpc":"2.0","id":"abc","method":"tools/list","params":"bad"}', id: 'abc', code: STDIO_INVALID_REQUEST_CODE, match: /not a valid JSON-RPC 2\.0 message/ },
    ];
    for (const sample of malformed) {
      const before = m.messages.length;
      m.sendRaw(sample.line);
      const reply = await m.nextReply(before, `reply to ${sample.line.slice(0, 40)}`);
      assert.equal(reply.jsonrpc, '2.0', sample.line);
      assert.equal(reply.error?.code, sample.code, sample.line);
      assert.equal(reply.error?.id, undefined, sample.line);
      assert.equal(reply.id, sample.id, sample.line);
      assert.match(reply.error?.message ?? '', sample.match, sample.line);
    }
    const beforeBlank = m.messages.length;
    m.sendRaw('');
    m.sendRaw('   ');
    m.send({ jsonrpc: '2.0', id: 24, method: 'ping' });
    await m.waitMessage(byId(24), 'ping after blank lines');
    assert.equal(m.messages.length, beforeBlank + 1, 'blank lines get no reply');

    // Unknown method and unknown tool: JSON-RPC errors with clear messages.
    m.send({ jsonrpc: '2.0', id: 25, method: 'no/such/method', params: {} });
    assert.deepEqual((await m.waitMessage(byId(25), 'unknown method')).error, { code: -32601, message: 'Method not found' });
    m.call(26, 'baton_nope', {});
    const unknownTool = await m.waitMessage(byId(26), 'unknown tool');
    assert.equal(unknownTool.error.code, -32602);
    assert.match(unknownTool.error.message, /Tool baton_nope not found/);

    // tools/call with missing / null / array / string arguments, or a missing / null name.
    m.call(30, 'baton_template', null);
    m.call(31, 'baton_template', []);
    m.call(32, 'baton_template', 'x');
    m.send({ jsonrpc: '2.0', id: 33, method: 'tools/call', params: { arguments: {} } });
    m.send({ jsonrpc: '2.0', id: 34, method: 'tools/call', params: { name: null, arguments: {} } });
    for (const id of [30, 31, 32, 33, 34]) {
      const reply = await m.waitMessage(byId(id), `invalid tools/call ${id}`);
      assert.equal(reply.error?.code, -32602, `id ${id}: ${JSON.stringify(reply).slice(0, 200)}`);
      assert.match(reply.error.message, /Invalid tools\/call request/);
    }
    // No arguments at all is valid for a tool whose arguments are optional.
    m.send({ jsonrpc: '2.0', id: 35, method: 'tools/call', params: { name: 'baton_template' } });
    assert.equal((await m.waitMessage(byId(35), 'template without arguments')).result.structuredContent.total, 3);

    // Bad option and argument types for baton_template and baton_publish: refused, never a stack trace.
    m.call(40, 'baton_template', { name: 5 });
    m.call(41, 'baton_template', { name: null });
    m.call(42, 'baton_template', { name: 'x'.repeat(INPUT_LIMITS.template + 1) });
    m.call(43, 'baton_template', { name: 'nope' });
    m.call(44, 'baton_template', { name: '  BUG-FIX  ' });
    m.call(45, 'baton_template', { name: '' });
    m.call(46, 'baton_template', { name: `sk-${'a'.repeat(30)}` });
    m.call(50, 'baton_publish', { name: 'x', content: 'y', from_session: {} });
    m.call(51, 'baton_publish', { name: 'x', content: 'y', from_session: 7 });
    m.call(52, 'baton_publish', { name: 'x', content: 'y', from_session: ['latest'] });
    m.call(53, 'baton_publish', { name: 'x', content: 'y', prompts: 'yes' });
    m.call(54, 'baton_publish', { name: 'x', content: 'y', tags: Array.from({ length: INPUT_LIMITS.tags + 1 }, (_, i) => `t${i}`) });
    m.call(55, 'baton_publish', { name: 'x', content: 'y', from_session: 'latest' });
    m.call(56, 'baton_publish', { name: 'x', content: 'y', prompts: true });
    m.call(57, 'baton_publish', { name: 'x', content: 'y', path: 'p', code_from: 'c' });
    m.call(58, 'baton_fetch', {});
    m.call(59, 'baton_inbox', { wait_seconds: 31 });
    m.call(60, 'baton_list', { limit: 201 });
    m.call(61, 'baton_resume', { repo: '.', branch: 'bad branch' });
    m.call(62, 'baton_share', { id: 'art_x', revoke: 'yes' });
    for (const id of [40, 41, 42, 50, 51, 52, 53, 54, 58, 59, 60, 61, 62]) {
      const reply = await m.waitMessage(byId(id), `validation refusal ${id}`);
      assert.equal(reply.result?.isError, true, `id ${id}: ${JSON.stringify(reply).slice(0, 200)}`);
      assert.match(replyText(reply), /Input validation error/, `id ${id}`);
      assert.ok(!/\n\s+at /.test(replyText(reply)), `id ${id} has no stack trace`);
    }
    const masked = await m.waitMessage(byId(46), 'secret-looking template name');
    assert.equal(masked.result.isError, true);
    assert.match(replyText(masked), /Unknown template "sk-\*\*\*"/);
    assert.ok(!replyText(masked).includes('sk-aaaa'), 'the secret-looking name is masked, not echoed');
    const unknown = await m.waitMessage(byId(43), 'unknown template');
    assert.equal(unknown.result.isError, true);
    assert.match(replyText(unknown), /Unknown template "nope": available templates are bug-fix, review, release\./);
    const upper = await m.waitMessage(byId(44), 'case-insensitive template');
    assert.equal(upper.result.isError, undefined);
    assert.equal(upper.result.structuredContent.template.name, 'bug-fix');
    const emptyName = await m.waitMessage(byId(45), 'empty template name');
    assert.equal(emptyName.result.isError, true);
    assert.match(replyText(emptyName), /Unknown template ""/);
    assert.match(replyText(await m.waitMessage(byId(55), 'from_session alone')), /"from_session" needs "code_from"/);
    assert.match(replyText(await m.waitMessage(byId(56), 'prompts alone')), /"prompts" goes with "from_session"/);
    assert.match(replyText(await m.waitMessage(byId(57), 'path and code_from')), /Give either "path" or "code_from", not both/);

    // Still healthy afterwards.
    m.call(70, 'baton_template', { name: 'release' });
    assert.equal((await m.waitMessage(byId(70), 'template after the refusals')).result.structuredContent.template.name, 'release');
    assert.deepEqual(m.unparsed, [], 'every stdout line was valid JSON');
  } finally {
    await m.close();
  }
});

test('raw stdio: unknown, absent and repeated initialize requests and a missing clientInfo do not crash the server', { timeout: 120_000 }, async () => {
  const scratchDir = await scratch('raw-lifecycle');
  const m = new RawMcp(scratchDir.env(), scratchDir.home);
  try {
    // An unknown protocol version: the server answers with one it speaks, as MCP negotiation says.
    m.send(initRequest(1, { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 'buggy-host', version: '0.1' } }));
    const first = await m.waitMessage(byId(1), 'initialize with an unknown version');
    assert.equal(first.result.serverInfo.name, 'baton');
    assert.match(first.result.protocolVersion, /^\d{4}-\d{2}-\d{2}$/);
    assert.notEqual(first.result.protocolVersion, '1999-01-01');

    // Repeated initialize: answered each time with the version asked for, and the session goes on.
    m.send(initRequest(2));
    m.send(initRequest(3));
    const second = await m.waitMessage(byId(2), 'second initialize');
    const third = await m.waitMessage(byId(3), 'third initialize');
    for (const r of [second, third]) {
      assert.equal(r.result.serverInfo.name, 'baton');
      assert.equal(r.result.protocolVersion, '2025-06-18');
    }

    // Missing clientInfo, missing protocolVersion and no params at all: a JSON-RPC error, not a crash.
    m.send(initRequest(4, { protocolVersion: '2025-06-18', capabilities: {} }));
    m.send(initRequest(5, { capabilities: {}, clientInfo: { name: 'x', version: '1' } }));
    m.send({ jsonrpc: '2.0', id: 6, method: 'initialize' });
    for (const id of [4, 5, 6]) {
      const reply = await m.waitMessage(byId(id), `bad initialize ${id}`);
      assert.equal(reply.result, undefined, `id ${id}`);
      assert.equal(typeof reply.error?.code, 'number');
      assert.equal(typeof reply.error?.message, 'string');
      assert.ok(reply.error.message.length > 0);
    }

    // The server keeps serving, and a valid initialize works again.
    m.send({ jsonrpc: '2.0', id: 7, method: 'ping' });
    assert.deepEqual((await m.waitMessage(byId(7), 'ping after bad initialize')).result, {});
    m.send(initRequest(8));
    assert.equal((await m.waitMessage(byId(8), 'initialize after bad ones')).result.serverInfo.name, 'baton');
    m.call(9, 'baton_template', { name: 'review' });
    assert.equal((await m.waitMessage(byId(9), 'template call')).result.structuredContent.template.name, 'review');
    assert.equal(m.hasExited, false, 'the process is alive');
    assert.deepEqual(m.unparsed, []);
  } finally {
    await m.close();
  }
});

test('raw stdio with a hub: an 11 MB inline publish succeeds, content one character over the 25 MB cap is refused, and the server stays up', { timeout: 180_000 }, async () => {
  const scratchDir = await scratch('raw-big');
  const m = new RawMcp(scratchDir.env({ BATON_HUB: hub.url, BATON_TOKEN: token }), scratchDir.home);
  try {
    m.send(initRequest(1));
    await m.waitMessage(byId(1), 'initialize');
    // 11 MB used to exceed the SDK's 10 MB stdio line buffer: the server exited 0 without a reply.
    const content = 'z'.repeat(11 * 1024 * 1024);
    m.call(2, 'baton_publish', { name: 'resilience/big-inline.txt', content });
    const published = await m.waitMessage(byId(2), '11 MB inline publish', 150_000);
    assert.notEqual(published.result?.isError, true, replyText(published).slice(0, 300));
    assert.match(replyText(published), /Published: resilience\/big-inline\.txt v1 \[text, 11\.0 MB\]/);

    // One character over the published 25 MB content cap is refused at validation, with the field named.
    const over = 'q'.repeat(INPUT_LIMITS.content + 1);
    m.call(3, 'baton_publish', { name: 'resilience/over.txt', content: over });
    const refused = await m.waitMessage(byId(3), 'over-cap content refusal', 150_000);
    assert.equal(refused.result?.isError, true);
    assert.match(replyText(refused), new RegExp(`content: Too big: expected string to have <=${INPUT_LIMITS.content} characters`));
    assert.ok(!replyText(refused).includes('qqqqqqqqqq'), 'the oversized content is not echoed');

    // Nothing was published under the refused name, and the session still works.
    m.call(4, 'baton_list', { prefix: 'resilience/' });
    const listed = await m.waitMessage(byId(4), 'list after refusals');
    const names = (listed.result.structuredContent.artifacts as Array<{ name: string }>).map((a) => a.name);
    assert.ok(names.includes('resilience/big-inline.txt'));
    assert.ok(!names.includes('resilience/over.txt'));
    m.send({ jsonrpc: '2.0', id: 5, method: 'ping' });
    assert.deepEqual((await m.waitMessage(byId(5), 'ping')).result, {});
    assert.deepEqual(m.unparsed, []);
  } finally {
    await m.close();
  }
});

test('raw stdio with a hub: overlapping calls keep their ids, a burst of calls stays matched, and large fetch output arrives intact', { timeout: 180_000 }, async () => {
  const scratchDir = await scratch('raw-concurrency');
  const m = new RawMcp(scratchDir.env({ BATON_HUB: hub.url, BATON_TOKEN: token, BATON_USER: 'carol' }), scratchDir.home);
  try {
    m.send(initRequest(1));
    await m.waitMessage(byId(1), 'initialize');

    // A 600 KB artifact published directly to the hub, then fetched through MCP (output over 1.2 MB with the structured copy).
    const marker = 'END-OF-LARGE-ARTIFACT';
    const body = `${'a'.repeat(600_000)}${marker}`;
    await new HubClient({ hub: hub.url, token, user: 'bob', agent: 'codex', machine: 'b1' }).publish({ name: 'resilience/large.md', content: body });

    m.call(2, 'baton_fetch', { ref: 'resilience/large.md', max_bytes: 1_000_000 });
    const fetched = await m.waitMessage(byId(2), 'large fetch', 120_000);
    assert.notEqual(fetched.result?.isError, true);
    assert.equal(fetched.result.structuredContent.artifact.content, body, 'the structured content is whole');
    assert.ok(fetched.result.content[0].text.endsWith(body), 'the text content is whole');

    // Overlapping calls: a long-poll and quick calls at once. Responses must stay matched by id.
    const calls: Array<{ id: number; name: string; args: unknown; check: (reply: any) => void }> = [
      { id: 10, name: 'baton_inbox', args: { wait_seconds: 1 }, check: (r) => assert.ok(Array.isArray(r.structuredContent.artifacts)) },
      { id: 11, name: 'baton_template', args: { name: 'review' }, check: (r) => assert.equal(r.structuredContent.template.name, 'review') },
      { id: 12, name: 'baton_space', args: {}, check: (r) => assert.equal(r.structuredContent.space.name, 'resilience') },
      { id: 13, name: 'baton_template', args: { name: 'release' }, check: (r) => assert.equal(r.structuredContent.template.name, 'release') },
      { id: 14, name: 'baton_inbox', args: { wait_seconds: 0 }, check: (r) => assert.ok(Array.isArray(r.structuredContent.artifacts)) },
      { id: 15, name: 'baton_template', args: {}, check: (r) => assert.equal(r.structuredContent.total, 3) },
      { id: 16, name: 'baton_list', args: { prefix: 'resilience/' }, check: (r) => assert.ok(r.structuredContent.artifacts.some((a: any) => a.name === 'resilience/large.md')) },
      { id: 17, name: 'baton_template', args: { name: 'bug-fix' }, check: (r) => assert.equal(r.structuredContent.template.name, 'bug-fix') },
      { id: 18, name: 'baton_inbox', args: { wait_seconds: 1 }, check: (r) => assert.ok(Array.isArray(r.structuredContent.artifacts)) },
      { id: 19, name: 'baton_fetch', args: { ref: 'resilience/large.md', max_bytes: 100_000 }, check: (r) => { assert.equal(r.structuredContent.artifact.truncated, true); assert.match(r.content[0].text, /\[truncated: pass a larger max_bytes/); } },
      { id: 20, name: 'baton_template', args: { name: 'review' }, check: (r) => assert.equal(r.structuredContent.template.name, 'review') },
      { id: 21, name: 'baton_history', args: { name: 'resilience/large.md' }, check: (r) => assert.equal(r.structuredContent.versions.length, 1) },
    ];
    for (const c of calls) m.call(c.id, c.name, c.args);
    for (const c of calls) {
      const reply = await m.waitMessage(byId(c.id), `overlapping call ${c.id}`, 60_000);
      assert.equal(reply.result?.isError, undefined, `id ${c.id}: ${replyText(reply).slice(0, 200)}`);
      c.check(reply.result);
    }

    // A burst of 30 quick calls sent back-to-back.
    const burst = Array.from({ length: 30 }, (_, i) => ({ id: 100 + i, name: ['bug-fix', 'review', 'release'][i % 3]! }));
    for (const c of burst) m.call(c.id, 'baton_template', { name: c.name });
    for (const c of burst) {
      const reply = await m.waitMessage(byId(c.id), `burst call ${c.id}`);
      assert.equal(reply.result.structuredContent.template.name, c.name, `id ${c.id}`);
    }

    const expected = [1, 2, ...calls.map((c) => c.id), ...burst.map((c) => c.id)].sort((a, b) => a - b);
    const got = m.messages.map((x) => x.id).sort((a, b) => a - b);
    assert.deepEqual(got, expected, 'exactly one reply per request, in order by id, no duplicates or strays');
    assert.deepEqual(m.unparsed, [], 'no line was corrupted or interleaved');
  } finally {
    await m.close();
  }
});

test('raw stdio: closing stdin during a waiting tool call exits promptly, and a broken stdout exits cleanly', { timeout: 120_000 }, async () => {
  // (1) A long-poll is waiting on the hub when the host closes stdin (30 s hub wait, 45 s client timeout).
  const waiting = await scratch('raw-exit');
  const a = new RawMcp(waiting.env({ BATON_HUB: hub.url, BATON_TOKEN: token, BATON_USER: 'dave' }), waiting.home);
  try {
    a.send(initRequest(1));
    await a.waitMessage(byId(1), 'initialize');
    const listeners = hub.store.listenerCount('event');
    a.call(2, 'baton_inbox', { wait_seconds: 30 });
    // Wait until the long-poll is registered on the hub (no clock involved).
    while (hub.store.listenerCount('event') === listeners) await new Promise((r) => setImmediate(r));
    a.child.stdin.end();
    // Without the fix the process stayed alive until the hub answered (30 s) or the client timed out (45 s).
    const exited = await a.waitExit(20_000);
    assert.equal(exited.code, 0, `exit ${JSON.stringify(exited)}; stderr: ${a.stderr.slice(-300)}`);
    assert.ok(!/\n\s+at /.test(a.stderr), 'no stack trace on stderr');
  } finally {
    await a.close();
  }

  // (2) A host that closes its read end of stdout while the server is running: EPIPE, no crash, no stack.
  const epipe = await scratch('raw-epipe');
  const b = new RawMcp(epipe.env(), epipe.home);
  try {
    b.send(initRequest(1));
    await b.waitMessage(byId(1), 'initialize');
    b.child.stdout.destroy();
    b.call(2, 'baton_template', { args: {} });
    b.send({ jsonrpc: '2.0', id: 3, method: 'ping' });
    const exited = await b.waitExit(10_000);
    assert.equal(exited.code, 0, `exit ${JSON.stringify(exited)}; stderr: ${b.stderr.slice(-300)}`);
    assert.ok(!/\n\s+at /.test(b.stderr), 'no stack trace on stderr');
  } finally {
    await b.close();
  }

  // (3) An idle server exits 0 as soon as stdin closes.
  const idle = await scratch('raw-idle');
  const c = new RawMcp(idle.env(), idle.home);
  try {
    c.send(initRequest(1));
    await c.waitMessage(byId(1), 'initialize');
    c.child.stdin.end();
    const exited = await c.waitExit(10_000);
    assert.equal(exited.code, 0, `exit ${JSON.stringify(exited)}; stderr: ${c.stderr.slice(-300)}`);
  } finally {
    await c.close();
  }
});

test('baton-mcp --http refuses a bad or busy port with one clear line instead of a stack trace', { timeout: 60_000 }, async () => {
  const scratchDir = await scratch('raw-http-port');
  const run = (args: string[]): Promise<{ code: number | null; stderr: string }> =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [...mcpProgram, '--http', ...args], { cwd: scratchDir.home, env: scratchDir.env(), stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => (stderr += chunk));
      child.on('exit', (code) => resolve({ code, stderr }));
    });
  const bad = await run(['--port', 'abc']);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /^baton-mcp: Not a port: abc \(a whole number from 0 to 65535\)\./);
  assert.ok(!/\n\s+at /.test(bad.stderr), 'no stack trace');

  const outOfRange = await run(['--port', '70000']);
  assert.equal(outOfRange.code, 1);
  assert.match(outOfRange.stderr, /^baton-mcp: Not a port: 70000/);
  assert.ok(!/\n\s+at /.test(outOfRange.stderr));

  // A port already in use: one clear line, no stack trace.
  const blocker = net.createServer();
  await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const busyPort = (blocker.address() as net.AddressInfo).port;
  try {
    const busy = await run(['--port', String(busyPort), '--host', '127.0.0.1']);
    assert.equal(busy.code, 1);
    assert.match(busy.stderr, /^baton-mcp: /);
    assert.match(busy.stderr, /EADDRINUSE|address already in use/i);
    assert.ok(!/\n\s+at /.test(busy.stderr), 'no stack trace');
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }
});

test('startGateway refuses a non-integer port', async () => {
  await assert.rejects(startGateway({ hub: hub.url, port: Number('abc') }), /Not a port: NaN \(a whole number from 0 to 65535\)\./);
  await assert.rejects(startGateway({ hub: hub.url, port: -1 }), /Not a port: -1/);
  await assert.rejects(startGateway({ hub: hub.url, port: 1.5 }), /Not a port: 1\.5/);
});

// ---------------------------------------------------------------------------------------------
// HTTP gateway

/** Parse the JSON-RPC messages out of an SSE response body (each `data:` line is one message). */
function sseMessages(text: string): any[] {
  return text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice(5).trim()));
}

test('HTTP gateway: malformed bodies and JSON-RPC get clear JSON errors, notifications get 202, and the 4 MB cap is exact', { timeout: 120_000 }, async () => {
  const gateway = await startGateway({ hub: hub.url, port: 0 });
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const post = (body: string, extra: Record<string, string> = {}): Promise<Response> =>
    fetch(gateway.url, { method: 'POST', headers: { ...headers, ...extra }, body });
  const jsonError = async (res: Response): Promise<any> => {
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    const body = (await res.json()) as any;
    assert.equal(body.jsonrpc, '2.0');
    assert.equal(body.id, null);
    return body.error;
  };
  try {
    const notJson = await post('not json');
    assert.equal(notJson.status, 400);
    assert.deepEqual(await jsonError(notJson), { code: STDIO_PARSE_ERROR_CODE, message: 'Parse error: Invalid JSON' });

    const empty = await post('');
    assert.equal(empty.status, 400);
    assert.equal((await jsonError(empty)).code, STDIO_PARSE_ERROR_CODE);

    for (const body of ['123', 'null', '{}', '{"jsonrpc":"2.0"}', '{"jsonrpc":"2.0","id":9,"result":{},"error":{"code":-1,"message":"x"}}']) {
      const res = await post(body);
      assert.equal(res.status, 400, body);
      const err = await jsonError(res);
      assert.equal(err.code, STDIO_INVALID_REQUEST_CODE, body);
      assert.match(err.message, /not a valid JSON-RPC message/, body);
    }

    // A notification (no id) is accepted with 202 and no body.
    for (const body of [{ jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', method: 'notifications/whatever', params: {} }]) {
      const res = await post(JSON.stringify(body));
      assert.equal(res.status, 202);
      assert.equal(await res.text(), '');
    }

    // Unknown method, unknown tool, invalid tools/call shapes: JSON-RPC errors in the SSE stream.
    const method = await post(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'no/such' }));
    assert.equal(method.status, 200);
    assert.deepEqual(sseMessages(await method.text())[0].error, { code: -32601, message: 'Method not found' });
    const tool = await post(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nope', arguments: {} } }));
    assert.deepEqual(sseMessages(await tool.text())[0].error, { code: -32602, message: 'Tool nope not found' });
    for (const params of [{ name: 'baton_template', arguments: null }, { name: 'baton_template', arguments: [] }, { arguments: {} }, { name: null, arguments: {} }]) {
      const bad = await post(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params }));
      const msg = sseMessages(await bad.text())[0];
      assert.equal(msg.error?.code, -32602, JSON.stringify(params));
      assert.match(msg.error.message, /Invalid tools\/call request/);
    }
    // A batch still answers each request in legacy HTTP mode.
    const batch = await post(JSON.stringify([{ jsonrpc: '2.0', id: 5, method: 'ping' }, { jsonrpc: '2.0', id: 6, method: 'ping' }]));
    assert.deepEqual(sseMessages(await batch.text()).map((m) => m.id).sort(), [5, 6]);

    // Wrong content type and missing accept header.
    const wrongType = await post(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }), { 'content-type': 'text/plain' });
    assert.equal(wrongType.status, 415);
    assert.match((await jsonError(wrongType)).message, /Content-Type must be application\/json/);
    const noAccept = await post(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }), { accept: 'application/json' });
    assert.equal(noAccept.status, 406);
    assert.match((await jsonError(noAccept)).message, /must accept both application\/json and text\/event-stream/);

    // The 4 MB body cap is exact: just under is served, one byte over is 413 with a clear error and id null.
    const cap = 4 * 1024 * 1024;
    const core = JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'baton_template', arguments: {} } });
    const under = `${core}${' '.repeat(cap - core.length - 16)}`;
    assert.equal(Buffer.byteLength(under), cap - 16);
    const underRes = await post(under);
    assert.equal(underRes.status, 200);
    assert.equal(sseMessages(await underRes.text())[0].result.structuredContent.total, 3);
    const atCap = `${core}${' '.repeat(cap - core.length)}`;
    assert.equal(Buffer.byteLength(atCap), cap);
    const capRes = await post(atCap);
    assert.equal(capRes.status, 200, 'exactly 4 MiB is within the cap');
    const overRes = await post(`${atCap} `);
    assert.equal(overRes.status, 413);
    assert.deepEqual(await jsonError(overRes), { code: STDIO_TOO_LARGE_CODE, message: `Payload Too Large: Request body must not exceed ${cap} bytes` });

    // Cached auth/body parsing did not wedge the gateway.
    assert.equal((await fetch(gateway.url.replace('/mcp', '/healthz'))).status, 200);
  } finally {
    await gateway.close();
  }
});

test('HTTP gateway: abrupt disconnects mid-SSE or mid-request, and a slow reader, do not crash or wedge it', { timeout: 120_000 }, async () => {
  const problems: string[] = [];
  const onUncaught = (err: unknown): void => {
    problems.push(`uncaughtException: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  };
  const onRejection = (err: unknown): void => {
    problems.push(`unhandledRejection: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  };
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onRejection);
  const gateway = await startGateway({ hub: hub.url, port: 0 });
  try {
    const marker = 'SLOW-READER-END';
    await new HubClient({ hub: hub.url, token, user: 'erin', agent: 'codex', machine: 'e1' }).publish({
      name: 'resilience/slow.md',
      content: `${'s'.repeat(700_000)}${marker}`,
    });
    const health = async (): Promise<number> => (await fetch(gateway.url.replace('/mcp', '/healthz'))).status;
    const ping = async (): Promise<void> => {
      const res = await fetch(gateway.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' }),
      });
      assert.equal(res.status, 200);
      assert.deepEqual(sseMessages(await res.text())[0].result, {});
    };
    const open = (headers: Record<string, string>, body: Buffer): net.Socket => {
      const sock = net.connect(gateway.port, '127.0.0.1');
      sock.on('error', () => {});
      sock.write(
        `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\n` +
          `${Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')}Content-Length: ${body.length}\r\n\r\n`,
      );
      sock.write(body);
      return sock;
    };

    // (1) Disconnect while an inbox long-poll is waiting on the hub.
    {
      const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'baton_inbox', arguments: { wait_seconds: 3 } } }));
      const listeners = hub.store.listenerCount('event');
      const sock = open({ 'X-Baton-User': 'erin', 'X-Baton-Agent': 'codex', 'X-Baton-Machine': 'e1' }, body);
      while (hub.store.listenerCount('event') === listeners) await new Promise((r) => setImmediate(r));
      sock.destroy();
      assert.equal(await health(), 200);
      await ping();
    }

    // (2) Disconnect mid-SSE: the first chunk of a large SSE response arrives, the socket is cut.
    {
      const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'baton_fetch', arguments: { ref: 'resilience/slow.md', max_bytes: 1_000_000 } } }));
      const sock = open({ 'X-Baton-User': 'erin' }, body);
      await new Promise<void>((resolve) => sock.once('data', () => resolve()));
      sock.destroy();
      assert.equal(await health(), 200);
      await ping();
    }

    // (3) A slow reader: the socket is paused when the reply starts, resumes, and still gets the whole reply.
    {
      const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'baton_fetch', arguments: { ref: 'resilience/slow.md', max_bytes: 1_000_000 } } }));
      const sock = net.connect(gateway.port, '127.0.0.1');
      sock.on('error', () => {});
      await new Promise<void>((resolve) => sock.once('connect', resolve));
      sock.pause();
      sock.write(
        `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\n` +
          `Content-Length: ${body.length}\r\n\r\n`,
      );
      sock.write(body);
      // Stay paused until the server has pushed data at us (the kernel/stream buffer fills and the writer waits).
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no response data arrived while paused')), 20_000);
        sock.once('readable', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      let text = '';
      sock.setEncoding('utf8');
      sock.on('data', (chunk: string) => (text += chunk));
      sock.resume();
      await new Promise<void>((resolve, reject) => {
        const started = Date.now();
        const tick = (): void => {
          if (text.includes(marker)) {
            resolve();
            return;
          }
          if (Date.now() - started > 30_000) {
            reject(new Error(`slow reader did not get the whole reply (${text.length} bytes)`));
            return;
          }
          setTimeout(tick, 10);
        };
        tick();
      });
      assert.match(text, /^HTTP\/1\.1 200/);
      sock.destroy();
    }

    // (4) A partial request body, then the socket disappears.
    {
      const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: { pad: 'x'.repeat(2000) } }));
      const sock = open({}, body.subarray(0, 120));
      await new Promise((resolve) => setTimeout(resolve, 30));
      sock.destroy();
    }

    // (5) Twenty aborted long-polls at once.
    {
      const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'baton_inbox', arguments: { wait_seconds: 3 } } }));
      const socks = Array.from({ length: 20 }, () => open({ 'X-Baton-User': 'frank' }, body));
      for (const s of socks) s.destroy();
    }

    assert.equal(await health(), 200, 'still serving after all of that');
    await ping();
    // Give any late socket errors a turn to surface before checking.
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(problems, [], 'no uncaught exception or unhandled rejection');
  } finally {
    process.off('uncaughtException', onUncaught);
    process.off('unhandledRejection', onRejection);
    await gateway.close();
  }
});

// ---------------------------------------------------------------------------------------------
// baton_publish options and baton_template: bad combinations refused before any hub call

async function connectInMemory(serverOptions: ServerOptions, fetchImpl: typeof fetch): Promise<{ client: Client; close: () => Promise<void> }> {
  const server = buildServer(
    new HubClient({ hub: 'http://127.0.0.1:9', token: `bt_aaaaaaaaaa_${'0'.repeat(48)}`, user: 'alice', agent: 'claude-code', machine: 'a1' }, fetchImpl),
    serverOptions,
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'resilience-test', version: '0.0.0' });
  await client.connect(clientSide);
  return { client, close: () => client.close() };
}

test('baton_publish options and baton_template: wrong types, unknown templates and missing companions are refused cleanly, with no hub call', { timeout: 60_000 }, async () => {
  const scratchDir = await scratch('options-hub');
  const someFile = path.join(scratchDir.home, 'note.md');
  await writeFile(someFile, '# note\n');
  const plainDir = path.join(scratchDir.home, 'not-a-repo');
  await mkdir(plainDir, { recursive: true });
  const missing = path.join(scratchDir.home, 'no-such-folder');
  const hubCalls: string[] = [];
  const fetchSpy: typeof fetch = async (input) => {
    hubCalls.push(String(input));
    return new Response(JSON.stringify({ error: { code: 'unexpected', message: 'no hub call expected' } }), { status: 500, headers: { 'content-type': 'application/json' } });
  };

  // Hub-configured local server (the default).
  {
    const { client, close } = await connectInMemory({}, fetchSpy);
    try {
      const call = async (name: string, args: Record<string, unknown>): Promise<any> => client.callTool({ name, arguments: args });
      const errorText = async (name: string, args: Record<string, unknown>, match: RegExp): Promise<void> => {
        const res: any = await call(name, args);
        const text = replyText(res);
        assert.equal(res.isError, true, `${name} ${JSON.stringify(args)}: ${text.slice(0, 200)}`);
        assert.match(text, match, `${name} ${JSON.stringify(args)}`);
        assert.ok(!/\n\s+at /.test(text), 'no stack trace');
      };

      await errorText('baton_publish', { name: 'x', content: 'y', from_session: 'latest' }, /"from_session" needs "code_from"/);
      await errorText('baton_publish', { name: 'x', content: 'y', from_session: true }, /"from_session" needs "code_from"/);
      await errorText('baton_publish', { name: 'x', content: 'y', prompts: true }, /"prompts" goes with "from_session"/);
      await errorText('baton_publish', { name: 'x', path: someFile, code_from: plainDir, from_session: true }, /Give either "path" or "code_from", not both/);
      await errorText('baton_publish', { name: 'x', path: someFile, from_session: 'latest' }, /Give either "path" or "code_from", not both/);
      for (const from_session of [{}, 7, ['latest'], null]) {
        await errorText('baton_publish', { name: 'x', content: 'y', from_session }, /Input validation error: .*from_session/);
      }
      for (const prompts of ['yes', 1, null]) {
        await errorText('baton_publish', { name: 'x', content: 'y', prompts }, /Input validation error: .*prompts/);
      }
      await errorText('baton_publish', { name: 5, content: 'y' }, /Input validation error: .*name/);
      await errorText('baton_publish', { name: 'x', content: null }, /Input validation error: .*content/);
      await errorText('baton_publish', { name: 'x', content: 'y', tags: [1, 2] }, /Input validation error: .*tags/);
      // Both given, but no code_from: the first thing missing is named.
      await errorText('baton_publish', { from_session: 'latest', prompts: true }, /"from_session" needs "code_from"/);
      // code_from checks happen before any publish: a folder that does not exist, or is no checkout, is refused clearly.
      await errorText('baton_publish', { code_from: missing }, /does not exist/);
      await errorText('baton_publish', { code_from: missing, from_session: true }, /does not exist/);
      await errorText('baton_publish', { code_from: plainDir }, /not inside a git checkout/);
      await errorText('baton_publish', { code_from: plainDir, from_session: 'latest' }, /not inside a git checkout/);
      await errorText('baton_publish', { name: 'x', code_from: someFile }, /not a folder|not inside a git checkout/);

      // baton_template: bad arguments are refused; the list and a good template never need the hub.
      await errorText('baton_template', { name: 5 }, /Input validation error: .*name/);
      await errorText('baton_template', { name: null }, /Input validation error: .*name/);
      await errorText('baton_template', { name: 'x'.repeat(INPUT_LIMITS.template + 1) }, /Input validation error: .*name/);
      await errorText('baton_template', { name: '' }, /Unknown template ""/);
      await errorText('baton_template', { name: 'nope' }, /Unknown template "nope": available templates are bug-fix, review, release\./);
      const secretName = `sk-${'b'.repeat(30)}`;
      const maskedRes: any = await call('baton_template', { name: secretName });
      assert.equal(maskedRes.isError, true);
      assert.match(replyText(maskedRes), /Unknown template "sk-\*\*\*"/);
      assert.ok(!replyText(maskedRes).includes(secretName), 'a secret-looking name is masked in the error');

      const listed: any = await call('baton_template', {});
      assert.equal(listed.isError, undefined);
      assert.equal(listed.structuredContent.total, 3);
      const one: any = await call('baton_template', { name: 'RELEASE' });
      assert.equal(one.structuredContent.template.name, 'release');
      const argsMissing: any = await call('baton_template', { name: 'bug-fix' });
      assert.equal(argsMissing.structuredContent.template.name, 'bug-fix');

      assert.deepEqual(hubCalls, [], 'every refusal happened before any hub request');
    } finally {
      await close();
    }
  }

  // Remote gateway server: local paths, checkouts and sessions are refused before any work.
  {
    const { client, close } = await connectInMemory({ remote: true }, fetchSpy);
    try {
      const errorText = async (name: string, args: Record<string, unknown>, match: RegExp): Promise<void> => {
        const res: any = await client.callTool({ name, arguments: args });
        const text = replyText(res);
        assert.equal(res.isError, true, `${name}: ${text.slice(0, 200)}`);
        assert.match(text, match, `${name}`);
        assert.ok(!/\n\s+at /.test(text), 'no stack trace');
      };
      for (const args of [
        { name: 'x', path: someFile },
        { name: 'x', code_from: plainDir },
        { name: 'x', code_from: plainDir, from_session: true },
        { name: 'x', from_session: 'latest', prompts: true },
      ]) {
        await errorText('baton_publish', args, /cannot read your local files or sessions/);
      }
      await errorText('baton_fetch', { ref: 'x', save_to: someFile }, /cannot write to your local files/);
      await errorText('baton_resume', { repo: plainDir }, /cannot touch your local files/);
      await errorText('baton_template', { name: 'nope' }, /Unknown template/);
      const remoteTemplate: any = await client.callTool({ name: 'baton_template', arguments: { name: 'bug-fix' } });
      assert.equal(remoteTemplate.isError, undefined);
      assert.equal(remoteTemplate.structuredContent.template.name, 'bug-fix');
      assert.deepEqual(hubCalls, []);
    } finally {
      await close();
    }
  }

  // No hub set up (local-only server): only a code handoff with code_from is kept here; other publishes are refused before reading a file.
  {
    const { client, close } = await connectInMemory({ local: true }, fetchSpy);
    try {
      const errorText = async (name: string, args: Record<string, unknown>, match: RegExp): Promise<void> => {
        const res: any = await client.callTool({ name, arguments: args });
        const text = replyText(res);
        assert.equal(res.isError, true, `${name}: ${text.slice(0, 200)}`);
        assert.match(text, match, `${name}`);
        assert.ok(!/\n\s+at /.test(text), 'no stack trace');
      };
      await errorText('baton_publish', { name: 'x', content: 'y' }, /No hub set up: baton_publish keeps a handoff in this repository only with "code_from"/);
      await errorText('baton_publish', { path: someFile }, /No hub set up/);
      await errorText('baton_publish', { from_session: 'latest' }, /"from_session" needs "code_from"/);
      await errorText('baton_publish', { prompts: true }, /"prompts" goes with "from_session"/);
      await errorText('baton_publish', { code_from: missing }, /does not exist/);
      await errorText('baton_publish', { code_from: plainDir }, /not inside a git checkout/);
      await errorText('baton_inbox', { repo: missing }, /does not exist/);
      await errorText('baton_fetch', { ref: 'x', repo: plainDir, max_bytes: 0 }, /Input validation error: .*max_bytes/);
      const listed: any = await client.callTool({ name: 'baton_template', arguments: {} });
      assert.equal(listed.isError, undefined);
      assert.equal(listed.structuredContent.total, 3);
      assert.deepEqual(hubCalls, []);
    } finally {
      await close();
    }
  }
});

// ---------------------------------------------------------------------------------------------
// All 12 tools: a tool × malformed-value matrix over the SDK client, raw stdio and the gateway

// One valid call per tool (the fields filled below), so a single-key mutation reaches the handler.
const MATRIX_BASE: Record<string, Record<string, unknown>> = {
  baton_publish: { name: 'matrix/one.txt', content: 'hi' },
  baton_fetch: { ref: 'matrix/one.txt' },
  baton_list: {},
  baton_inbox: {},
  baton_resume: { repo: '.' },
  baton_ack: { id: 'art_000000000000' },
  baton_template: {},
  baton_history: { name: 'matrix/one.txt' },
  baton_share: { id: 'art_000000000000' },
  baton_delete: { id: 'art_000000000000' },
  baton_space: {},
  baton_gallery: {},
};

/** A value that is of the key's type (so only the type rule itself can refuse it). */
function otherOfType(v: unknown): unknown[] {
  if (typeof v === 'string') return ['x'];
  if (typeof v === 'boolean') return [false, true];
  if (typeof v === 'number') return [1];
  if (Array.isArray(v)) return [['x']];
  return [];
}

const HOSTILE = ['\u001b[31mRED\u001b[0m', 'a\u0000b', 'line1\nline2\r\nline3', '../../etc/passwd', '<script>alert(1)</script>', '"quote\' back\\slash', '$(rm -rf /) ; `id`', 'sk-' + 'x'.repeat(30), '\u202e\u200b\ufeffzero', '😀😀'];
const WRONG = [null, [], {}, 0, -1, 1e20, true, 'x', ['x'], { x: 1 }];
const LIMIT: Record<string, number> = { name: INPUT_LIMITS.name, ref: INPUT_LIMITS.ref, id: INPUT_LIMITS.id, to: INPUT_LIMITS.to, message: INPUT_LIMITS.message, tag: INPUT_LIMITS.tag, note: INPUT_LIMITS.note, q: INPUT_LIMITS.query, author: INPUT_LIMITS.author, kind: INPUT_LIMITS.kind, branch: INPUT_LIMITS.branch, path: INPUT_LIMITS.path, repo: INPUT_LIMITS.path };

interface MatrixCase {
  tool: string;
  label: string;
  args: Record<string, unknown>;
  /** 'refuse': the schema or the handler must say no; 'any': a clean answer either way is fine. */
  expect: 'refuse' | 'any';
}

function malformedMatrix(artifactId: string): MatrixCase[] {
  const cases: MatrixCase[] = [];
  for (const tool of Object.keys(MATRIX_BASE)) {
    const base = { ...MATRIX_BASE[tool], ...(tool === 'baton_ack' || tool === 'baton_share' ? { id: artifactId } : {}) };
    for (const [key, value] of Object.entries(base)) {
      for (const v of WRONG) {
        if (v === 'x' && typeof value === 'string') continue; // a string is valid for a string key
        cases.push({ tool, label: `${key}=${JSON.stringify(v).slice(0, 20)}`, args: { ...base, [key]: v }, expect: 'refuse' });
      }
      const over = LIMIT[key];
      if (over !== undefined && typeof value === 'string') {
        cases.push({ tool, label: `${key} over its limit`, args: { ...base, [key]: 'x'.repeat(over + 1) }, expect: 'refuse' });
      }
      for (const h of HOSTILE) {
        if (typeof value !== 'string') continue;
        cases.push({ tool, label: `${key}=hostile`, args: { ...base, [key]: h }, expect: 'any' });
      }
    }
    cases.push({ tool, label: 'unknown keys', args: { ...base, zzz_unknown: { a: 1 } }, expect: 'any' });
    cases.push({ tool, label: '__proto__', args: JSON.parse(`{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}${JSON.stringify(base).length > 2 ? ',' + JSON.stringify(base).slice(1, -1) : ''}}`), expect: 'any' });
  }
  // Tool-specific option pairs and ranges the schemas cannot express.
  const p = MATRIX_BASE.baton_publish!;
  for (const extra of [
    { from_session: 'latest' }, { from_session: true }, { prompts: true }, { path: 'note.md', code_from: '.' },
    { path: 'note.md', from_session: 'latest' }, { code_from: '/no/such/folder' },
  ]) cases.push({ tool: 'baton_publish', label: `options ${JSON.stringify(extra).slice(0, 60)}`, args: { name: 'matrix/two.txt', content: 'y', ...extra }, expect: 'refuse' });
  for (const [key, v] of [['version', 0], ['version', -1], ['version', 1.5], ['version', 1e20], ['max_bytes', 0], ['max_bytes', -1], ['max_bytes', 1.5]] as const) {
    cases.push({ tool: 'baton_fetch', label: `${key}=${v}`, args: { ref: 'matrix/one.txt', [key]: v }, expect: 'refuse' });
  }
  for (const v of [0, -1, 201, 1e20, 1.5]) cases.push({ tool: 'baton_list', label: `limit=${v}`, args: { limit: v }, expect: 'refuse' });
  for (const v of [31, -1, 1.5, '30']) cases.push({ tool: 'baton_inbox', label: `wait_seconds=${JSON.stringify(v)}`, args: { wait_seconds: v }, expect: 'refuse' });
  for (const v of ['a b', '-x', '../x']) cases.push({ tool: 'baton_resume', label: `branch=${v}`, args: { repo: '.', branch: v }, expect: 'refuse' });
  for (const v of ['nope', 'CODE', 'x'.repeat(INPUT_LIMITS.template + 1), null]) cases.push({ tool: 'baton_resume', label: `format=${JSON.stringify(v)}`, args: { repo: '.', format: v }, expect: 'refuse' });
  for (const v of ['nope', '', 'x'.repeat(INPUT_LIMITS.template + 1)]) cases.push({ tool: 'baton_template', label: `name=${JSON.stringify(v).slice(0, 20)}`, args: { name: v }, expect: v === 'nope' || v === '' ? 'refuse' : 'refuse' });
  return cases;
}

/** The reply text of a tool result, and whether it is a clean refusal (no stack, a named reason). */
function refusalProblem(tool: string, label: string, reply: any): string | undefined {
  const text = replyText(reply);
  const isError = reply?.result?.isError ?? reply?.isError;
  if (isError !== true) return `${tool} ${label}: not refused: ${text.slice(0, 160)}`;
  if (!/^(Input validation error:|Baton error:|No handoff in this repository's store)/.test(text)) return `${tool} ${label}: unexpected error text: ${text.slice(0, 200)}`;
  if (/\n\s+at |node:internal|\.js:\d+:\d+/.test(text)) return `${tool} ${label}: stack trace in the reply`;
  return undefined;
}

test('all 12 tools: a malformed-value matrix is refused cleanly (in process), the space still answers and nothing is polluted', { timeout: 180_000 }, async () => {
  const seeder = new HubClient({ hub: hub.url, token, user: 'bob', agent: 'codex', machine: 'b1' });
  const seeded = await seeder.publish({ name: 'matrix/one.md', content: '# one\n', to: 'matrix' });
  const server = buildServer(new HubClient({ hub: hub.url, token, user: 'matrix', agent: 'claude-code', machine: 'm1' }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'matrix', version: '0.0.0' });
  await client.connect(clientSide);
  const result: string[] = [];
  try {
    // The publish baseline creates the artifact fetch/history use; ack/share/delete seed their own.
    const first: any = await client.callTool({ name: 'baton_publish', arguments: { name: 'matrix/one.txt', content: 'hi' } });
    assert.equal(first.isError, undefined, replyText(first));
    const cases = malformedMatrix(seeded.artifact.id);
    const started = Date.now();
    for (const c of cases) {
      let reply: any;
      try {
        reply = await client.callTool({ name: c.tool, arguments: c.args });
      } catch (err) {
        result.push(`${c.tool} ${c.label}: threw ${String((err as Error).message).slice(0, 160)}`);
        continue;
      }
      const isError = reply?.result?.isError ?? reply?.isError;
      const problem = refusalProblem(c.tool, c.label, reply);
      if (problem && (c.expect === 'refuse' || isError === true)) result.push(problem);
      if (c.expect === 'any' && isError === true) {
        const text = replyText(reply);
        if (/\n\s+at |node:internal/.test(text)) result.push(`${c.tool} ${c.label}: stack trace`);
      }
    }
    const ms = Date.now() - started;
    assert.deepEqual(result, [], `${cases.length} cases in ${ms} ms`);
    assert.ok(ms < 60_000, `the matrix took ${ms} ms, so nothing hung`);

    // The session still works, and no prototype key was picked up by the server.
    const space: any = await client.callTool({ name: 'baton_space', arguments: {} });
    assert.equal(space.isError, undefined);
    assert.equal(({} as Record<string, unknown>).polluted, undefined, 'Object.prototype was not polluted');
    assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted'), false);
  } finally {
    await client.close();
  }
});

test('all 12 tools over raw stdio and the HTTP gateway: wrong-typed arguments, over-limit strings and junk JSON-RPC get clean answers, and the server keeps serving', { timeout: 180_000 }, async () => {
  // One wrong-typed key and one over-limit string per tool, plus a non-object `arguments` for each.
  const slices: { tool: string; key: string; wrong: unknown; over?: string; optionalOnly?: boolean }[] = [
    { tool: 'baton_publish', key: 'content', wrong: [], over: 'x'.repeat(INPUT_LIMITS.content + 1) },
    { tool: 'baton_fetch', key: 'ref', wrong: {}, over: 'x'.repeat(INPUT_LIMITS.ref + 1) },
    { tool: 'baton_list', key: 'limit', wrong: 'many' },
    { tool: 'baton_inbox', key: 'wait_seconds', wrong: 'long' },
    { tool: 'baton_resume', key: 'repo', wrong: [], over: 'x'.repeat(INPUT_LIMITS.path + 1) },
    { tool: 'baton_ack', key: 'id', wrong: 5, over: 'x'.repeat(INPUT_LIMITS.id + 1) },
    { tool: 'baton_template', key: 'name', wrong: {}, over: 'x'.repeat(INPUT_LIMITS.template + 1) },
    { tool: 'baton_history', key: 'name', wrong: [], over: 'x'.repeat(INPUT_LIMITS.name + 1) },
    { tool: 'baton_share', key: 'id', wrong: false, over: 'x'.repeat(INPUT_LIMITS.id + 1) },
    { tool: 'baton_delete', key: 'id', wrong: [], over: 'x'.repeat(INPUT_LIMITS.id + 1) },
    { tool: 'baton_space', key: '', wrong: undefined, optionalOnly: true },
    { tool: 'baton_gallery', key: 'tag', wrong: [], over: 'x'.repeat(INPUT_LIMITS.tag + 1) },
  ];

  const REQUIRED_ARG_TOOLS = new Set(['baton_fetch', 'baton_resume', 'baton_ack', 'baton_history', 'baton_share', 'baton_delete']);

  // Raw stdio.
  {
    const scratchDir = await scratch('matrix-stdio');
    const m = new RawMcp(scratchDir.env({ BATON_HUB: hub.url, BATON_TOKEN: token }), scratchDir.home);
    try {
      m.send(initRequest(1));
      await m.waitMessage(byId(1), 'initialize');
      let id = 10;
      const expectRefusal = (reply: any, what: string): void => {
        const text = replyText(reply);
        assert.equal(reply.result?.isError, true, `${what}: ${text.slice(0, 200)}`);
        assert.match(text, /^Input validation error:/, what);
        assert.ok(!/\n\s+at |node:internal/.test(text), `${what}: no stack`);
      };
      for (const s of slices) {
        if (!s.optionalOnly) {
          m.call(id, s.tool, { [s.key]: s.wrong });
          expectRefusal(await m.waitMessage(byId(id), `${s.tool} ${s.key} wrong type`), `${s.tool} ${s.key} wrong type`);
          id++;
        }
        if (s.over !== undefined) {
          m.call(id, s.tool, { [s.key]: s.over });
          expectRefusal(await m.waitMessage(byId(id), `${s.tool} ${s.key} over its limit`), `${s.tool} ${s.key} over its limit`);
          id++;
        }
        // Non-object `arguments`: a well-formed reply (a tool with required fields refuses it; one
        // whose fields are all optional may read null as no arguments).
        m.send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: s.tool, arguments: null } });
        const raw = await m.waitMessage((x) => x.id === id, `${s.tool} null arguments`);
        assert.ok('result' in raw || 'error' in raw, `${s.tool} null arguments: ${JSON.stringify(raw).slice(0, 160)}`);
        if (raw.error !== undefined) assert.equal(raw.error.code, -32602, `${s.tool} null arguments`);
        if (REQUIRED_ARG_TOOLS.has(s.tool)) assert.ok(raw.error?.code === -32602 || raw.result?.isError === true, `${s.tool} null arguments must be refused`);
        assert.ok(!String(raw.error?.message ?? '').includes('\n    at '), 'no stack in the SDK error');
        id++;
      }
      // Junk the matrix does not cover: unknown method, __proto__ as a tool name, a batch, a truncated line.
      for (const [label, line, code] of [
        ['unknown method', JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/nope' }), -32601],
        ['tool named __proto__', JSON.stringify({ jsonrpc: '2.0', id: id + 1, method: 'tools/call', params: { name: '__proto__', arguments: {} } }), -32602],
        ['batch', JSON.stringify([{ jsonrpc: '2.0', id: 'b', method: 'ping' }]), STDIO_INVALID_REQUEST_CODE],
        ['truncated json', '{"jsonrpc":"2.0","id":"t","method":"tools/call"', STDIO_PARSE_ERROR_CODE],
      ] as const) {
        m.sendRaw(line);
        const reply = await m.waitMessage((x) => x.error?.code === code, label);
        assert.equal(reply.error.code, code, label);
        assert.ok(!String(reply.error.message).includes('\n    at '), label);
      }
      id += 2;
      // Still serving, and no line was corrupted.
      m.send({ jsonrpc: '2.0', id: 'alive', method: 'tools/call', params: { name: 'baton_template', arguments: {} } });
      const alive = await m.waitMessage(byId('alive'), 'template after the matrix');
      assert.equal(alive.result.structuredContent.total, 3);
      assert.deepEqual(m.unparsed, []);
      assert.equal(m.hasExited, false);
    } finally {
      await m.close();
    }
  }

  // HTTP gateway.
  {
    const gateway = await startGateway({ hub: hub.url, port: 0 });
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-baton-user': 'matrix', 'x-baton-agent': 'claude-code', 'x-baton-machine': 'm1' };
    const post = (body: unknown): Promise<Response> => fetch(gateway.url, { method: 'POST', headers, body: JSON.stringify(body) });
    const sseMessages = (text: string): any[] => text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5).trim()));
    try {
      let id = 1;
      const GATEWAY_BODY_CAP = 4 * 1024 * 1024;
      for (const s of slices) {
        for (const raw of [s.optionalOnly ? undefined : s.wrong, ...(s.over !== undefined ? [s.over] : [])].filter((v) => v !== undefined)) {
          // The gateway refuses anything over its 4 MB body cap before the tool sees it (the exact boundary is covered by
          // the 4 MB cap test above). An over-limit string far larger than the cap (the 25 MB content value) cannot reach
          // the tool through the gateway at all, and uploading it only to be cut off by an early 413 failed with
          // "fetch failed" on Windows, so the gateway matrix skips values over the cap.
          if (typeof raw === 'string' && raw.length > GATEWAY_BODY_CAP) continue;
          const value = raw;
          const body = { jsonrpc: '2.0', id, method: 'tools/call', params: { name: s.tool, arguments: { [s.key]: value } } };
          const res = await post(body);
          if (Buffer.byteLength(JSON.stringify(body)) > 4 * 1024 * 1024) {
            // Over the gateway's 4 MB body cap (its own exact boundary test covers that): still a clean refusal.
            assert.equal(res.status, 413, `${s.tool} ${s.key}`);
            const err = (await res.json()) as any;
            assert.deepEqual(err.error, { code: STDIO_TOO_LARGE_CODE, message: 'Payload Too Large: Request body must not exceed 4194304 bytes' });
            id++;
            continue;
          }
          assert.equal(res.status, 200, `${s.tool} ${s.key}`);
          const msg = sseMessages(await res.text())[0];
          const text = replyText(msg);
          assert.equal(msg.result?.isError, true, `${s.tool} ${s.key}: ${text.slice(0, 160)}`);
          assert.match(text, /^Input validation error:/, `${s.tool} ${s.key}`);
          assert.ok(!/\n\s+at |node:internal/.test(text), `${s.tool} ${s.key}: no stack`);
          id++;
        }
        const nullArgs = await post({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: s.tool, arguments: null } });
        const nullMsg = sseMessages(await nullArgs.text())[0];
        assert.ok(nullMsg.result !== undefined || nullMsg.error !== undefined, `${s.tool} null arguments`);
        if (nullMsg.error !== undefined) assert.equal(nullMsg.error.code, -32602, `${s.tool} null arguments`);
        if (REQUIRED_ARG_TOOLS.has(s.tool)) assert.ok(nullMsg.error?.code === -32602 || nullMsg.result?.isError === true, `${s.tool} null arguments must be refused`);
        id++;
      }
      const proto = await post({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'constructor', arguments: {} } });
      assert.equal(sseMessages(await proto.text())[0].error?.code, -32602);
      const health = await fetch(gateway.url.replace('/mcp', '/healthz'));
      assert.equal(health.status, 200, 'the gateway still serves');
      const space = await post({ jsonrpc: '2.0', id: id + 100, method: 'tools/call', params: { name: 'baton_space', arguments: {} } });
      assert.equal(sseMessages(await space.text())[0].result?.isError, undefined, 'and still answers tools');
    } finally {
      await gateway.close();
    }
  }
});
