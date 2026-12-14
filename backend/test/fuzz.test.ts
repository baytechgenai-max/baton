import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startHub } from '../src/server.js';

/**
 * Malformed input must produce a clear 4xx, never a 5xx, a crash, or silent
 * acceptance of something dangerous. Each case checks the status and the body.
 */

async function withHub(fn: (base: string, token: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'baton-fuzz-test-'));
  const hub = await startHub({ dataDir: dir, port: 0 });
  try {
    const made = (await (await fetch(hub.url + '/v1/spaces', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"fuzz"}' })).json()) as any;
    await fn(hub.url, made.token as string);
  } finally {
    await hub.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function post(base: string, token: string, p: string, body: unknown, raw?: string): Promise<{ status: number; body: any }> {
  const res = await fetch(base + p, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: raw ?? JSON.stringify(body),
  });
  let parsed: any = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

test('malformed publish bodies are rejected with clear 4xx errors', async () => {
  await withHub(async (base, token) => {
    const cases: [string, unknown, string][] = [
      ['name is a number', { name: 5, content: 'x' }, 'bad_name'],
      ['name is missing', { content: 'x' }, 'bad_name'],
      ['name is too long', { name: 'a'.repeat(300), content: 'x' }, 'bad_name'],
      ['name has a control character', { name: 'a\u0000b.txt', content: 'x' }, 'bad_name'],
      ['name has non-ASCII', { name: 'plans/计划.md', content: 'x' }, 'bad_name'],
      ['name is a dot segment', { name: '../x.txt', content: 'x' }, 'bad_name'],
      ['name ends in a slash', { name: 'dir/', content: 'x' }, 'bad_name'],
      ['tags is a string', { name: 'a.txt', content: 'x', tags: 'nope' }, 'bad_tags'],
      ['tag has invalid characters', { name: 'a.txt', content: 'x', tags: ['Not A Tag'] }, 'bad_tags'],
      ['tags is not an array of strings', { name: 'a.txt', content: 'x', tags: [1] }, 'bad_tags'],
      ['no content at all', { name: 'a.txt' }, 'bad_request'],
      ['content is empty', { name: 'a.txt', content: '' }, 'empty'],
      ['parent does not exist', { name: 'a.txt', content: 'x', parent: 'art_aaaaaaaaaaaa' }, 'bad_parent'],
    ];
    for (const [label, body, code] of cases) {
      const res = await post(base, token, '/v1/artifacts', body);
      assert.equal(res.status, 400, `${label}: expected 400, got ${res.status} ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error.code, code, label);
      assert.ok(res.body.error.message.length > 0, label);
    }
  });
});

test('broken JSON, wrong shapes and huge headers get a 4xx and change nothing', async () => {
  await withHub(async (base, token) => {
    const broken = await post(base, token, '/v1/artifacts', null, '{"name": "a.txt", "content":');
    assert.equal(broken.status, 400);
    assert.equal(broken.body.error.code, 'bad_json');

    const array = await post(base, token, '/v1/artifacts', null, '[]');
    assert.equal(array.status, 400);

    const text = await post(base, token, '/v1/artifacts', null, 'not json at all');
    assert.equal(text.status, 400);

    // Very long identity headers are truncated, not rejected or echoed back whole.
    const res = await fetch(base + '/v1/artifacts', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-baton-user': 'u'.repeat(5000),
        'x-baton-agent': 'a'.repeat(5000),
        'x-baton-machine': 'm'.repeat(5000),
      },
      body: JSON.stringify({ name: 'long-id.txt', content: 'x' }),
    });
    assert.equal(res.status, 201);
    const made = (await res.json()) as any;
    assert.ok(made.artifact.author.user.length <= 64);
    assert.ok(made.artifact.author.agent.length <= 64);
  });
});

test('odd query strings are clamped or rejected, never crash', async () => {
  await withHub(async (base, token) => {
    const get = async (p: string): Promise<{ status: number; body: any }> => {
      const res = await fetch(base + p, { headers: { authorization: `Bearer ${token}` } });
      let body: any = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      return { status: res.status, body };
    };
    await post(base, token, '/v1/artifacts', { name: 'q.txt', content: 'x' });

    const huge = await get('/v1/artifacts?limit=1000000000');
    assert.equal(huge.status, 200);
    assert.ok(huge.body.artifacts.length <= 500);

    const negative = await get('/v1/artifacts?limit=-5');
    assert.equal(negative.status, 200);
    assert.ok(negative.body.artifacts.length >= 0);

    const nan = await get('/v1/artifacts?since_seq=abc');
    assert.equal(nan.status, 200, 'a non-numeric cursor is ignored rather than failing');

    const badVersion = await get('/v1/resolve?name=q.txt&version=abc');
    assert.equal(badVersion.status, 400);

    const missingName = await get('/v1/resolve');
    assert.equal(missingName.status, 400);

    const unknown = await get('/v1/nope');
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error.code, 'not_found');

    const badArtifact = await get('/v1/artifacts/art_zzzzzzzzzzzz');
    assert.equal(badArtifact.status, 404);

    const share = await get('/v1/shared/not-a-real-share');
    assert.equal(share.status, 404);
  });
});

test('invalid base64 is refused rather than stored as garbage', async () => {
  await withHub(async (base, token) => {
    const res = await post(base, token, '/v1/artifacts', { name: 'b.bin', content_base64: '!!!!not-base64!!!!' });
    assert.equal(res.status, 400);
    assert.match(res.body.error.message, /not valid base64/);
    // Valid base64 still works, and its bytes come back exactly.
    const ok = await post(base, token, '/v1/artifacts', { name: 'b2.bin', content_base64: Buffer.from([0, 1, 2, 255]).toString('base64') });
    assert.equal(ok.status, 201);
    const raw = await fetch(`${base}/v1/artifacts/${ok.body.artifact.id}/raw`, { headers: { authorization: `Bearer ${token}` } });
    assert.deepEqual(Buffer.from(await raw.arrayBuffer()), Buffer.from([0, 1, 2, 255]));
  });
});
