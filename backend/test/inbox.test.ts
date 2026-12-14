import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startHub } from '../src/server.js';

interface Who {
  user: string;
  agent: string;
  machine: string;
}

async function withHub(fn: (call: (method: string, p: string, who: Who, json?: unknown) => Promise<any>) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-inbox-test-'));
  const hub = await startHub({ dataDir: dir, port: 0 });
  try {
    const made = (await (await fetch(hub.url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"inbox"}' })).json()) as any;
    const call = async (method: string, p: string, who: Who, json?: unknown): Promise<any> => {
      const res = await fetch(hub.url + p, {
        method,
        headers: {
          authorization: `Bearer ${made.token}`,
          'x-baton-user': who.user,
          'x-baton-agent': who.agent,
          'x-baton-machine': who.machine,
          ...(json === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: json === undefined ? undefined : JSON.stringify(json),
      });
      return res.json();
    };
    await fn(call);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const alice: Who = { user: 'alice', agent: 'claude-code', machine: 'alice-mbp' };
const bob: Who = { user: 'bob', agent: 'codex', machine: 'bob-linux' };
const carol: Who = { user: 'carol', agent: 'cursor', machine: 'carol-pc' };

test('inbox pages are capped, newest first, and report the real total', async () => {
  await withHub(async (call) => {
    for (let i = 1; i <= 5; i++) {
      await call('POST', '/v1/artifacts', alice, { name: `handoff/${i}.md`, content: `task ${i}`, to: 'bob' });
    }
    const page = await call('GET', '/v1/inbox?limit=2', bob);
    assert.equal(page.total, 5);
    assert.deepEqual(page.artifacts.map((a: any) => a.name), ['handoff/5.md', 'handoff/4.md']);
    const all = await call('GET', '/v1/inbox', bob);
    assert.equal(all.artifacts.length, 5);
    assert.equal(all.total, 5);
  });
});

test('addressing: user/agent pairs, machines, and case are matched exactly as documented', async () => {
  await withHub(async (call) => {
    await call('POST', '/v1/artifacts', alice, { name: 'a.md', content: 'x', to: 'Bob/Codex' });
    await call('POST', '/v1/artifacts', alice, { name: 'b.md', content: 'x', to: 'bob@bob-linux' });
    await call('POST', '/v1/artifacts', alice, { name: 'c.md', content: 'x', to: 'bob/cursor' });
    await call('POST', '/v1/artifacts', alice, { name: 'd.md', content: 'x', to: 'carol, codex' });
    const names = (who: Who): Promise<string[]> => call('GET', '/v1/inbox', who).then((r) => r.artifacts.map((a: any) => a.name).sort());
    assert.deepEqual(await names(bob), ['a.md', 'b.md', 'd.md']);
    assert.deepEqual(await names(carol), ['d.md']);
    assert.deepEqual(await names({ user: 'bob', agent: 'cursor', machine: 'bob-linux' }), ['b.md', 'c.md']);
    assert.deepEqual(await names(alice), []);
  });
});

test('a direct handoff closes on the first ack; a broadcast closes per recipient', async () => {
  await withHub(async (call) => {
    const direct = await call('POST', '/v1/artifacts', alice, { name: 'direct.md', content: 'x', to: 'carol, codex' });
    const all = await call('POST', '/v1/artifacts', alice, { name: 'all.md', content: 'x', to: '*' });
    const names = (who: Who): Promise<string[]> => call('GET', '/v1/inbox', who).then((r) => r.artifacts.map((a: any) => a.name).sort());
    assert.deepEqual(await names(bob), ['all.md', 'direct.md']);
    assert.deepEqual(await names(carol), ['all.md', 'direct.md']);
    assert.deepEqual(await names(alice), [], 'authors never see their own handoffs');

    await call('POST', `/v1/artifacts/${direct.artifact.id}/ack`, bob, { note: 'mine' });
    await call('POST', `/v1/artifacts/${all.artifact.id}/ack`, bob, {});
    assert.deepEqual(await names(bob), []);
    assert.deepEqual(await names(carol), ['all.md'], 'the direct handoff is taken; the broadcast is still open for carol');
  });
});

test('publishing a new version of a handoff reopens it', async () => {
  await withHub(async (call) => {
    const v1 = await call('POST', '/v1/artifacts', alice, { name: 'plan.md', content: 'v1', to: 'bob' });
    await call('POST', `/v1/artifacts/${v1.artifact.id}/ack`, bob, {});
    assert.equal((await call('GET', '/v1/inbox', bob)).total, 0);
    await call('POST', '/v1/artifacts', alice, { name: 'plan.md', content: 'v2', to: 'bob' });
    const inbox = await call('GET', '/v1/inbox', bob);
    assert.equal(inbox.total, 1);
    assert.equal(inbox.artifacts[0].version, 2);
  });
});
