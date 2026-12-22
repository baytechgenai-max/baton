import assert from 'node:assert/strict';
import test from 'node:test';
import { clipboardPort, downloadName, isExternalLink } from '../src/data/env';
import { coalesce, followSpace, inPlaceEvent, parseSse } from '../src/data/live';
import { askAgentText, callTool, isSnapshot, mcpSource, refusedCallText, toSnapshot, viewingText, type ToolCaller, type ToolResult } from '../src/data/mcp-source';
import { ApiError, hubApi, restSource } from '../src/data/rest-source';
import { tokenFromInput } from '../src/flows/landing';
import type { Artifact } from '../src/types';

// Fakes only: no network, no browser, no host. Each port is a plain object.

const who = { user: 'pat lee', agent: 'web', machine: 'browser' };

function artifact(over: Partial<Artifact> = {}): Artifact {
  return {
    id: 'art_1',
    space: 'spc_1',
    seq: 1,
    name: 'plans/auth.md',
    version: 1,
    kind: 'markdown',
    mime: 'text/markdown',
    text: true,
    size: 10,
    sha256: 'x',
    tags: [],
    author: { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' },
    created_at: '2026-12-11T00:00:00.000Z',
    ack_count: 0,
    ...over,
  };
}

interface Call {
  url: string;
  init: RequestInit;
}

/** A fake hub: answers by path, records every request. */
function fakeFetch(routes: Record<string, () => Response>): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    calls.push({ url, init });
    const path = url.split('?')[0]!;
    const route = routes[path];
    return route ? route() : new Response(JSON.stringify({ error: { code: 'not_found', message: `No route ${path}.` } }), { status: 404 });
  };
  return { fetch: impl as typeof fetch, calls };
}

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('hubApi sends the token and the identity, and JSON bodies with a content type', async () => {
  const hub = fakeFetch({ '/v1/x': json({ ok: true }) });
  const api = hubApi({ token: 'tok', identity: () => who, fetch: hub.fetch });
  await api.json('/v1/x', { method: 'POST', body: '{}' });
  const headers = hub.calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers.authorization, 'Bearer tok');
  assert.equal(headers['x-baton-user'], 'pat%20lee', 'the user header is encoded');
  assert.equal(headers['x-baton-agent'], 'web');
  assert.equal(headers['x-baton-machine'], 'browser');
  assert.equal(headers['content-type'], 'application/json');
});

test('hubApi without a token sends no authorization header', async () => {
  const hub = fakeFetch({ '/v1/hub': json({ open_signup: true }) });
  await hubApi({ token: '', fetch: hub.fetch }).json('/v1/hub');
  assert.equal((hub.calls[0]!.init.headers as Record<string, string>).authorization, undefined);
});

test('hubApi errors carry the status and the hub message, or a generic one', async () => {
  const hub = fakeFetch({
    '/v1/a': json({ error: { code: 'forbidden', message: 'Read-only token.' } }, 403),
    '/v1/b': () => new Response('<html>bad gateway</html>', { status: 502 }),
  });
  const api = hubApi({ token: 't', fetch: hub.fetch });
  await assert.rejects(api.json('/v1/a'), (err: unknown) => err instanceof ApiError && err.status === 403 && err.message === 'Read-only token.');
  await assert.rejects(api.json('/v1/b'), (err: unknown) => err instanceof ApiError && err.message === 'The hub responded with HTTP 502.');
});

test('restSource load: one snapshot from three calls, inbox total and page size kept', async () => {
  const listed = [artifact()];
  const hub = fakeFetch({
    '/v1/space': json({ space: { id: 'spc_1', name: 'demo', created_at: '' }, role: 'write', you: who, hub: '', stats: {}, members: [] }),
    '/v1/artifacts': json({ artifacts: listed, seq: 7 }),
    '/v1/inbox': json({ artifacts: [], total: 42, you: who }),
  });
  const source = restSource(hubApi({ token: 't', fetch: hub.fetch }), { maxBytes: 1000, listLimit: 50 });
  const snap = await source.load('auth plan');
  assert.equal(snap.space.space.name, 'demo');
  assert.deepEqual(snap.artifacts, listed);
  assert.equal(snap.seq, 7);
  assert.equal(snap.inboxTotal, 42, 'the real inbox size survives the adapter');
  assert.equal(snap.listLimit, 50);
  assert.ok(hub.calls.some((c) => c.url === '/v1/artifacts?limit=50&q=auth%20plan'));
});

test('restSource load: the publisher filter travels as the hub author query', async () => {
  const hub = fakeFetch({
    '/v1/space': json({ space: { id: 'spc_1', name: 'demo', created_at: '' }, role: 'write', you: who, hub: '', stats: {}, members: [] }),
    '/v1/artifacts': json({ artifacts: [], seq: 1 }),
    '/v1/inbox': json({ artifacts: [], total: 0, you: who }),
  });
  const source = restSource(hubApi({ token: 't', fetch: hub.fetch }), { maxBytes: 1000, listLimit: 50 });
  await source.load('', 'codex');
  assert.ok(hub.calls.some((c) => c.url === '/v1/artifacts?limit=50&q=&author=codex'), hub.calls.map((c) => c.url).join(' '));
  await source.load('plan', 'alice mbp');
  assert.ok(hub.calls.some((c) => c.url === '/v1/artifacts?limit=50&q=plan&author=alice%20mbp'));
});

test('restSource reads with the surface limit and fetches bytes for images and downloads', async () => {
  const hub = fakeFetch({
    '/v1/artifacts/art_1': json({ artifact: { ...artifact(), content: 'hi', truncated: false } }),
    '/v1/artifacts/art_1/raw': () => new Response(new Uint8Array([1, 2, 3])),
    '/v1/artifacts/art_1/share': json({ artifact: artifact(), share: 's', url: 'https://hub/s/s' }),
    '/v1/history': json({ versions: [artifact({ version: 2 }), artifact()] }),
    '/v1/artifacts/art_1/ack': json({ artifact: { ...artifact(), ack_count: 1, acks: [{ by: who, at: '' }] } }),
  });
  const blobs: Blob[] = [];
  const source = restSource(hubApi({ token: 't', fetch: hub.fetch }), {
    maxBytes: 1234,
    objectUrl: (b) => {
      blobs.push(b);
      return 'blob:fake';
    },
  });
  assert.equal((await source.read(artifact())).content, 'hi');
  assert.ok(hub.calls[0]!.url.endsWith('?content=1&max_bytes=1234'));
  assert.equal(await source.imageUrl!(artifact()), 'blob:fake');
  assert.equal(blobs[0]!.size, 3);
  assert.equal((await source.raw!(artifact())).size, 3);
  assert.equal(await source.share!(artifact()), 'https://hub/s/s');
  assert.equal((await source.history('plans/auth.md')).length, 2);
  assert.equal((await source.ack!(artifact()))?.ack_count, 1, 'the pickup answer carries the updated record');
});

test('parseSse handles LF, CRLF, CR, comments and frames split anywhere', () => {
  assert.deepEqual(parseSse('event: published\ndata: {"seq":1}\n\nevent: ping\ndata: {}\n\nevent: par').frames, [
    { event: 'published', data: '{"seq":1}' },
    { event: 'ping', data: '{}' },
  ]);
  assert.equal(parseSse('event: par').rest, 'event: par');
  assert.deepEqual(parseSse('event: acked\r\ndata: x\r\n\r\n').frames, [{ event: 'acked', data: 'x' }]);
  assert.deepEqual(parseSse('event:deleted\rdata:y\r\r').frames.length, 0, 'a trailing CR waits: it may be half of a CRLF');
  assert.deepEqual(parseSse('event:deleted\rdata:y\r\rx').frames, [{ event: 'deleted', data: 'y' }]);
  assert.deepEqual(parseSse(': keepalive\n\ndata: a\ndata: b\n\n').frames, [{ event: 'message', data: 'a\nb' }]);
  // Split mid-CRLF: the first chunk holds the CR back, the second completes the frame.
  const first = parseSse('event: shared\r\ndata: z\r\n\r');
  assert.equal(first.frames.length, 0);
  assert.deepEqual(parseSse(`${first.rest}\n`).frames, [{ event: 'shared', data: 'z' }]);
});

test('coalesce: one leading call, then at most one trailing call per window', () => {
  const pending: Array<() => void> = [];
  const timers = { setTimeout: ((fn: () => void) => pending.push(fn)) as unknown as typeof setTimeout };
  let calls = 0;
  const schedule = coalesce(() => (calls += 1), 250, timers);
  schedule();
  schedule();
  schedule();
  assert.equal(calls, 1, 'a burst calls once at the start');
  pending.shift()!();
  assert.equal(calls, 2, 'and once more after the window');
  pending.shift()!();
  assert.equal(calls, 2, 'nothing new: no further call');
});

test('followSpace refreshes on changes, not on pings, and stops when the token is rejected', async () => {
  let opened = 0;
  const stream = (text: string) => () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(text));
          c.close();
        },
      }),
    );
  const hub = fakeFetch({});
  const api = hubApi({ token: 't', fetch: hub.fetch });
  const answers = [stream('event: hello\ndata: {}\n\nevent: ping\ndata: {}\n\n'), stream('event: published\r\ndata: {}\r\n\r\n'), json({ error: { message: 'gone' } }, 401)];
  const fake = {
    send: async (path: string, init?: RequestInit) => {
      opened += 1;
      const res = answers.shift()!();
      if (!res.ok) throw new ApiError(res.status, 'gone');
      void path;
      void init;
      return res;
    },
    json: api.json,
  };
  let changes = 0;
  await followSpace(fake, () => (changes += 1), { sleep: async () => {}, windowMs: 0 });
  assert.equal(opened, 3, 'reconnects after each closed stream until a 401');
  assert.equal(changes, 1, 'hello and ping are not changes; one publish is');
});

test('in-place events: pickups and links carry the full record; anything else re-lists', () => {
  const record = { ...artifact(), ack_count: 1, acks: [] };
  const frame = (event: string, data: unknown) => ({ event, data: JSON.stringify(data) });
  assert.equal(inPlaceEvent(frame('acked', { type: 'acked', space: 'spc_1', seq: 9, artifact: record }))?.seq, 9);
  assert.equal(inPlaceEvent(frame('shared', { type: 'shared', space: 'spc_1', seq: 3, artifact: record }))?.artifact.id, 'art_1');
  assert.equal(inPlaceEvent(frame('published', { type: 'published', space: 'spc_1', seq: 9, artifact: record })), null, 'a new version changes the list');
  assert.equal(inPlaceEvent(frame('deleted', { artifact: record })), null);
  const { ack_count: _drop, ...old } = record;
  assert.equal(inPlaceEvent(frame('acked', { artifact: old })), null, 'a hub without ack_count on events falls back to a re-list');
  assert.equal(inPlaceEvent({ event: 'acked', data: '{not json' }), null);
});

test('followSpace hands in-place events to onArtifact and re-lists only when needed', async () => {
  const record = { ...artifact(), ack_count: 1 };
  const body = [
    `event: acked\ndata: ${JSON.stringify({ type: 'acked', space: 'spc_1', seq: 5, artifact: record })}\n\n`,
    `event: acked\ndata: ${JSON.stringify({ type: 'acked', space: 'spc_1', seq: 6, artifact: { ...record, id: 'art_2' } })}\n\n`,
  ].join('');
  let sent = 0;
  const fake = {
    send: async () => {
      sent += 1;
      if (sent > 1) throw new ApiError(401, 'stop');
      return new Response(body);
    },
    json: async <T>() => ({}) as T,
  };
  const applied: Array<[string, number]> = [];
  let changes = 0;
  await followSpace(
    fake,
    {
      onChange: () => (changes += 1),
      // art_1 patches completely; art_2 is an open handoff, so it also asks for a re-list.
      onArtifact: (e) => (applied.push([e.artifact.id, e.seq]), e.artifact.id === 'art_1'),
    },
    { sleep: async () => {}, windowMs: 0 },
  );
  assert.deepEqual(applied, [
    ['art_1', 5],
    ['art_2', 6],
  ]);
  assert.equal(changes, 1, 'only the incomplete patch causes a re-list');
});

test('mcpSource: tool errors carry the tool text; bad gallery data is refused', async () => {
  const calls: Array<{ name: string; arguments?: Record<string, unknown> }> = [];
  const results: Record<string, ToolResult> = {
    baton_gallery: { structuredContent: { nope: true } },
    baton_fetch: { structuredContent: { artifact: { ...artifact(), content: 'body' } } },
    baton_ack: { isError: true, content: [{ type: 'text', text: 'Read-only token.' }] },
    baton_ack_ok: { structuredContent: { artifact: { ...artifact(), ack_count: 1, acks: [] } } },
    baton_share: { structuredContent: { url: 'https://hub/s/x' } },
    baton_history: { structuredContent: { versions: [artifact()] } },
  };
  const host: ToolCaller = {
    async callServerTool(params) {
      calls.push(params);
      return results[params.name] ?? { isError: true, content: [] };
    },
  };
  const source = mcpSource(host, { maxBytes: 999 });
  await assert.rejects(source.load(''), /Unexpected response from baton_gallery/);
  assert.equal((await source.read(artifact())).content, 'body');
  assert.deepEqual(calls.at(-1), { name: 'baton_fetch', arguments: { ref: 'art_1', max_bytes: 999 } });
  await assert.rejects(source.ack!(artifact()), /Read-only token\./);
  results.baton_ack = results.baton_ack_ok!;
  assert.equal((await source.ack!(artifact()))?.ack_count, 1, 'a pickup answers with the updated record');
  results.baton_ack = { structuredContent: {} };
  assert.equal(await source.ack!(artifact()), undefined, 'no record: the gallery re-reads instead');
  assert.equal(await source.share!(artifact()), 'https://hub/s/x');
  assert.equal((await source.history('plans/auth.md')).length, 1);
  await assert.rejects(callTool(host, 'baton_missing', {}), /baton_missing failed\./);
  assert.equal(source.raw, undefined, 'the chat frame has no byte download');
});

test('mcpSource: a chat app refusing the call says so and what to do; other failures pass through', async () => {
  // dsh-mcp-apps 0.3.1's refusals, as seen in DeepSeek Harness on 2026-12-21 (infra/dsh-check.mjs).
  const refusals = [
    'Tool "baton_fetch" is not permitted for this session',
    'Cannot request approval while agent "session-1" is idle',
    'Tool call "baton_fetch" was rejected by approval policy (denied)',
    'Approval request for tool "baton_fetch" was cancelled',
    'Approval service is unavailable for tool "baton_fetch"',
  ];
  for (const message of refusals) {
    const host: ToolCaller = { callServerTool: async () => Promise.reject(new Error(message)) };
    await assert.rejects(mcpSource(host, { maxBytes: 1 }).read({ id: 'a1' } as Artifact), (err: Error) => {
      assert.ok(err.message.startsWith('The chat app did not let this view call Baton ('), err.message);
      assert.ok(err.message.includes(message));
      assert.ok(err.message.includes('baton_fetch itself'));
      assert.ok(err.message.includes('allowAppToolCalls: allow'));
      return true;
    });
  }
  const down = new Error('MCP error -32001: Request timed out');
  await assert.rejects(callTool({ callServerTool: async () => Promise.reject(down) }, 'baton_fetch', {}), (err) => err === down);
  assert.equal(refusedCallText('baton_fetch', 'fetch failed'), undefined);
});

test('mcpSource maps baton_gallery counts onto the snapshot, and tolerates older servers', async () => {
  const space = { space: { id: 'spc_1', name: 'demo', created_at: '' } };
  const full = { space, artifacts: [artifact()], limit: 100, inbox: [artifact()], inbox_total: 130, seq: 12, query: { q: '', tag: '' } };
  const snap = toSnapshot(full)!;
  assert.equal(snap.inboxTotal, 130);
  assert.equal(snap.listLimit, 100);
  assert.equal(snap.seq, 12);
  assert.equal('inbox_total' in snap, false, 'only the gallery’s own names are passed on');
  const old = toSnapshot({ space, artifacts: [], inbox: [] })!;
  assert.equal(old.inboxTotal, undefined);
  assert.equal(old.listLimit, undefined);
  assert.equal(toSnapshot({ ...full, inbox_total: -1, limit: 'x' })!.inboxTotal, undefined, 'nonsense counts are dropped');
  assert.equal(toSnapshot({ artifacts: [] }), null);
  const host: ToolCaller = { callServerTool: async () => ({ structuredContent: full }) };
  assert.equal((await mcpSource(host, { maxBytes: 1 }).load('')).inboxTotal, 130);
});

test('mcpSource load: the publisher filter goes to baton_gallery as author, and narrows the inbox here', async () => {
  const calls: Array<{ name: string; arguments?: Record<string, unknown> }> = [];
  const bob = artifact({ id: 'art_2', author: { user: 'bob', agent: 'codex', machine: 'bob-linux' } });
  const full = {
    space: { space: { id: 'spc_1', name: 'demo', created_at: '' } },
    artifacts: [bob, artifact()],
    limit: 100,
    inbox: [bob, artifact()],
    inbox_total: 2,
    seq: 1,
    query: { q: '', tag: '' },
  };
  const host: ToolCaller = {
    callServerTool: async (params) => {
      calls.push(params);
      return { structuredContent: full };
    },
  };
  const source = mcpSource(host, { maxBytes: 1 });
  const snap = await source.load('plan', ' Bob ');
  assert.deepEqual(calls[0], { name: 'baton_gallery', arguments: { q: 'plan', author: 'Bob' } });
  assert.deepEqual(snap.inbox.map((a) => a.id), ['art_2'], 'the inbox is narrowed to the publisher');
  assert.equal(snap.inboxTotal, 2, 'the real inbox total stays the hub\'s count');
  await source.load('', '');
  assert.deepEqual(calls[1], { name: 'baton_gallery', arguments: {} }, 'no filter sends no author');
});

test('mcpSource: the snapshot guard and the presence/ask texts', () => {
  assert.equal(isSnapshot({ space: {}, artifacts: [], inbox: [] }), true);
  assert.equal(isSnapshot({ space: {}, artifacts: [] }), false);
  assert.equal(isSnapshot(undefined), false);
  assert.match(viewingText(artifact()), /^The user is viewing Baton artifact "plans\/auth\.md" v1 \(id art_1\), published by alice\/claude-code@alice-mbp\.$/);
  assert.match(askAgentText(artifact()), /baton_fetch/);
});

test('env helpers: clipboard port, link allowlist, download name', async () => {
  assert.equal(clipboardPort(undefined), undefined);
  assert.equal(clipboardPort({}), undefined);
  const written: string[] = [];
  const clipboard = {
    prefix: '',
    async writeText(this: { prefix: string }, t: string) {
      written.push(this.prefix + t);
    },
  };
  await clipboardPort(clipboard)!('hello');
  assert.deepEqual(written, ['hello'], 'writeText keeps its receiver');
  assert.equal(isExternalLink('https://example.com'), true);
  assert.equal(isExternalLink('mailto:a@b.c'), true);
  assert.equal(isExternalLink('javascript:alert(1)'), false);
  assert.equal(isExternalLink('#t=secret'), false);
  assert.equal(downloadName('plans/auth.md'), 'auth.md');
  assert.equal(downloadName('top.txt'), 'top.txt');
  assert.equal(downloadName('dir/'), 'artifact');
});

test('landing: an invite link or a bare token both open the space', () => {
  assert.equal(tokenFromInput('  https://hub.example/#t=abc123 '), 'abc123');
  assert.equal(tokenFromInput('abc123'), 'abc123');
  assert.equal(tokenFromInput('   '), '');
});
