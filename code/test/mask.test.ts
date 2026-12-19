import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { BRIEF_LIMITS, buildBrief } from '../src/brief.js';
import { capForMasking, maskSecrets } from '../src/mask.js';
import { parseSession } from '../src/session.js';
import { claudeSession } from './session-fixtures.js';

/**
 * Secret masking beyond the basic formats (QA 2026-12-19, B-6) and its cost on hostile input
 * (B-7). Every fake secret is built from repeated letters, so no real-looking key sits in the
 * repository for a secret scanner to flag.
 */

const a = (n: number): string => 'a'.repeat(n);
const ROOT = path.join(path.sep, 'work', 'app');

test('masking: curl -u, passwords with @, HF, Slack webhooks, Google, SendGrid, Telegram, Authorization headers', () => {
  const telegram = `123456789:AA${a(33)}`;
  const cases: [string, string, string][] = [
    // [what, input, expected]
    ['curl -u', 'curl -u admin:S3cretPass https://api.example/x', 'curl -u admin:*** https://api.example/x'],
    ['curl -u quoted', "curl -u 'admin:pw' x", "curl -u 'admin:***' x"],
    ['curl -u attached', 'curl -uadmin:pw https://x.example', 'curl -uadmin:*** https://x.example'],
    ['curl --user', 'curl --user admin:p@ss https://x.example', 'curl --user admin:*** https://x.example'],
    ['curl --user=', 'curl --user=admin:pw https://x.example', 'curl --user=admin:*** https://x.example'],
    ['docker -u uid:gid is not a password', 'docker run -u 1000:1000 img', 'docker run -u 1000:1000 img'],
    ['git push -u', 'git push -u origin main', 'git push -u origin main'],
    ['@ in a URL password', 'psql postgres://u:p@ss@db.example:5432/app', 'psql postgres://***@db.example:5432/app'],
    [': and @ in a URL password', 'https://user:pa:s@s@host.example/x?next=a@b', 'https://***@host.example/x?next=a@b'],
    ['URL with a port only', 'curl https://host.example:8443/path', 'curl https://host.example:8443/path'],
    ['URL user without password', 'ssh://git@github.com/o/r', 'ssh://git@github.com/o/r'],
    ['Hugging Face', `use hf_${a(34)} for the model`, 'use hf_*** for the model'],
    ['Slack webhook', `curl -d x https://hooks.slack.com/services/T${a(8)}/B${a(8)}/${a(24)}`, 'curl -d x https://hooks.slack.com/services/***'],
    ['Google OAuth', `token ya29.A0${a(60)} expired`, 'token ya29.*** expired'],
    ['SendGrid', `key SG.${a(22)}.${a(43)} ok`, 'key SG.*** ok'],
    ['Telegram bot token', `curl https://api.telegram.org/bot${telegram}/getMe`, 'curl https://api.telegram.org/bot123456789:***/getMe'],
    ['Telegram bot token alone', `bot ${telegram}`, 'bot 123456789:***'],
    ['Authorization: token', 'curl -H "Authorization: token abcdef" x', 'curl -H "Authorization: token ***" x'],
    ['Authorization: Digest', 'Authorization: Digest username=admin, response=abc', 'Authorization: Digest ***'],
    ['Authorization: bare value (JSON)', '{"Authorization": "abc123"}', '{"Authorization": "***"}'],
    ['Proxy-Authorization: Basic', 'Proxy-Authorization: Basic dXNlcjpwYXNz', 'Proxy-Authorization: Basic ***'],
    ['Authorization: Bearer stays one mask', 'curl -H "Authorization: Bearer abcdefghijkl123" x', 'curl -H "Authorization: Bearer ***" x'],
    ['X-Api-Key header', 'X-Api-Key: abc123def', 'X-Api-Key: ***'],
    // Still left alone.
    ['prose', 'no secrets: run the tests and check the token count', 'no secrets: run the tests and check the token count'],
    ['times are not Telegram tokens', 'at 12:30:45 the build failed', 'at 12:30:45 the build failed'],
  ];
  const wrong: string[] = [];
  for (const [what, input, want] of cases) {
    const got = maskSecrets(input).text;
    if (got !== want) wrong.push(`${what}:\n  in:   ${input}\n  want: ${want}\n  got:  ${got}`);
  }
  assert.deepEqual(wrong, []);
  assert.equal(maskSecrets('curl -u admin:pw x').count, 1);
});

test('masking is linear: a megabyte of hostile input takes well under a second of CPU', () => {
  const MB = 1 << 20;
  const fill = (unit: string): string => unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
  // The first three were quadratic before (QA: 120 KB of "secret" took 6 s): a long run of name
  // characters full of secret words, a run of scheme characters, a run of JWT-prefixed tokens.
  const inputs: Record<string, string> = {
    secret: fill('secret'),
    'secret-': fill('secret-'),
    'a.': fill('a.'),
    'eyJ-': fill('eyJ-'),
    'sk-': fill('sk-a.'),
    'x://u:': fill('x://u:'),
    'token=': fill('token='),
    'k="': fill('k="'),
    'PEM begin': fill('-----BEGIN A '),
    'Authorization: ': fill('Authorization: '),
    '-u a:': fill('-u a:'),
    'digits:': fill('12345:'),
    'name + spaces': `API_TOKEN${' '.repeat(MB)}`,
  };
  const slow: string[] = [];
  for (const [what, text] of Object.entries(inputs)) {
    const before = process.cpuUsage();
    maskSecrets(text);
    const used = process.cpuUsage(before);
    const ms = (used.user + used.system) / 1000;
    if (ms >= 1000) slow.push(`${what}: ${ms.toFixed(0)} ms`);
  }
  assert.deepEqual(slow, []);
});

test('a pasted megabyte in a prompt is cut before masking, at a boundary that keeps no half secret', () => {
  // Cut at whitespace in the second half of the window.
  assert.deepEqual(capForMasking('short', 10), { text: 'short', cut: false });
  assert.deepEqual(capForMasking('aaaa bbbb cccc dddd', 12), { text: 'aaaa bbbb', cut: true });
  // No whitespace: back to the last character no token uses, so `sk-abc...` is not split.
  const run = `${a(30)},sk-${a(40)}`;
  assert.deepEqual(capForMasking(run, 40), { text: a(30), cut: true });
  // A URL password is never left half in the kept part.
  assert.equal(capForMasking(`x ${a(20)} https://u:${a(30)}@host`, 40).text, `x ${a(20)}`);

  const rec = parseSession('claude-code', claudeSession(ROOT));
  rec.prompts[0] = `${'secret'.repeat(200_000)} sk-${a(40)}`;
  const before = process.cpuUsage();
  const brief = buildBrief(rec, { root: ROOT, prompts: true });
  const used = process.cpuUsage(before);
  assert.ok((used.user + used.system) / 1000 < 1000, 'brief built in under a second of CPU');
  assert.equal(brief.goal!.length, BRIEF_LIMITS.prompt);
  assert.equal(brief.truncated, true);
});
