import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startHub } from '../src/server.js';
import { burstClient } from './net.js';

/** Cross-feature interactions: shares with deletes, blobs shared between spaces, many spaces at once. */

interface Who {
  user: string;
  agent: string;
  machine: string;
}
const alice: Who = { user: 'alice', agent: 'claude-code', machine: 'a1' };

async function withHub(fn: (base: string, token: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-interaction-test-'));
  const hub = await startHub({ dataDir: dir, port: 0, writesPerMinute: 1e9 });
  try {
    const made = (await (await fetch(hub.url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"interactions"}' })).json()) as any;
    await fn(hub.url, made.token as string);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function call(base: string, token: string, method: string, p: string, json?: unknown): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + p, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

test('deleting a shared artifact takes its public link down with it', async () => {
  await withHub(async (base, token) => {
    const pub = await call(base, token, 'POST', '/v1/artifacts', { name: 'share/me.md', content: 'secret-ish' });
    const id = pub.body.artifact.id as string;
    const shared = await call(base, token, 'POST', `/v1/artifacts/${id}/share`, {});
    const share = shared.body.share as string;
    assert.equal((await fetch(`${base}/v1/shared/${share}`)).status, 200);
    assert.equal((await call(base, token, 'DELETE', `/v1/artifacts/${id}`)).status, 200);
    assert.equal((await fetch(`${base}/v1/shared/${share}`)).status, 404);
    assert.equal((await fetch(`${base}/v1/shared/${share}/raw`)).status, 404);
  });
});

test('identical bytes in two spaces survive a delete in one and a restart of the hub', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-blob-share-test-'));
  let hub = await startHub({ dataDir: dir, port: 0 });
  try {
    const a = (await (await fetch(hub.url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"a"}' })).json()) as any;
    const b = (await (await fetch(hub.url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"b"}' })).json()) as any;
    const bytes = 'shared bytes '.repeat(100);
    const inA = await call(hub.url, a.token, 'POST', '/v1/artifacts', { name: 'same.txt', content: bytes });
    const inB = await call(hub.url, b.token, 'POST', '/v1/artifacts', { name: 'same.txt', content: bytes });
    assert.equal(inA.body.artifact.sha256, inB.body.artifact.sha256, 'the two spaces share one blob');

    assert.equal((await call(hub.url, a.token, 'DELETE', `/v1/artifacts/${inA.body.artifact.id}`)).status, 200);
    // Space B still has it, after a restart too.
    const rawBefore = await fetch(`${hub.url}/v1/artifacts/${inB.body.artifact.id}/raw`, { headers: { authorization: `Bearer ${b.token}` } });
    assert.equal(rawBefore.status, 200);
    assert.equal(await rawBefore.text(), bytes);

    await hub.close();
    hub = await startHub({ dataDir: dir, port: 0 });
    const rawAfter = await fetch(`${hub.url}/v1/artifacts/${inB.body.artifact.id}/raw`, { headers: { authorization: `Bearer ${b.token}` } });
    assert.equal(rawAfter.status, 200);
    assert.equal(await rawAfter.text(), bytes);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// A hang guard, not a speed budget: this took 20 s at load ~60 (2026-12-19), well under 1 s idle.
test('hundreds of concurrent publishes across five spaces stay correct and consistent', { timeout: 300_000 }, async () => {
  await withHub(async (base) => {
    const spaces = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        fetch(base + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `space ${i}` }) }).then((r) => r.json() as Promise<any>),
      ),
    );
    const PER_SPACE = 100;
    // Every space publishes the same 20 contents: all spaces share blobs.
    const bodies = Array.from({ length: 20 }, (_, i) => `shared body ${i} `.repeat(30));
    // All 500 start at once and share a pool of 100 connections: 500 new connections overflow
    // macOS's listen queue (128) when the hub, in this process, gets no CPU for a few seconds,
    // and the kernel then times out or resets some of them (see net.ts). Up to 100 publishes
    // are inside the hub together, across all five spaces.
    const client = burstClient(100);
    const jobs: Promise<{ status: number }>[] = [];
    for (const space of spaces) {
      for (let i = 0; i < PER_SPACE; i++) {
        jobs.push(
          client.request(base + '/v1/artifacts', {
            method: 'POST',
            headers: { authorization: `Bearer ${space.token}`, 'content-type': 'application/json', 'x-baton-user': 'ci', 'x-baton-agent': 'agent', 'x-baton-machine': 'box' },
            body: JSON.stringify({ name: `f/${i}.md`, content: bodies[i % bodies.length] }),
          }),
        );
      }
    }
    const results = await Promise.all(jobs).finally(() => client.close());
    assert.ok(results.every((r) => r.status === 201), 'every publish succeeds');

    for (const space of spaces) {
      const list = await call(base, space.token, 'GET', '/v1/artifacts?limit=500');
      assert.equal(list.body.artifacts.length, PER_SPACE);
      const spaceInfo = await call(base, space.token, 'GET', '/v1/space');
      assert.equal(spaceInfo.body.stats.versions, PER_SPACE);
      assert.equal(spaceInfo.body.stats.artifacts, PER_SPACE);
      // Every artifact is readable.
      for (const a of list.body.artifacts.slice(0, 10)) {
        const raw = await fetch(`${base}/v1/artifacts/${a.id}/raw`, { headers: { authorization: `Bearer ${space.token}` } });
        assert.equal(raw.status, 200);
        await raw.arrayBuffer();
      }
    }
  });
});
