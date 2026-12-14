import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_UI, parseStored, readStored, readUiConfig, uiQuery, writeStored } from '../src/ui/config.js';

/** A minimal in-memory Storage so the resolver can be tested without a browser. */
function memory(initial: string | null = null): Storage {
  let value = initial;
  return {
    get length() {
      return value === null ? 0 : 1;
    },
    clear() {
      value = null;
    },
    getItem() {
      return value;
    },
    key() {
      return value === null ? null : 'baton.ui';
    },
    removeItem() {
      value = null;
    },
    setItem(_key: string, next: string) {
      value = String(next);
    },
  } as Storage;
}

test('no URL or storage means the defaults', () => {
  assert.deepEqual(readUiConfig(''), DEFAULT_UI);
});

test('valid URL values win over everything', () => {
  const storage = memory(JSON.stringify({ layout: 'classic', density: 'comfortable', theme: 'dark' }));
  assert.deepEqual(readUiConfig('?layout=focus&density=compact&theme=light', storage), {
    layout: 'focus',
    density: 'compact',
    theme: 'light',
  });
});

test('stored preferences apply when the URL is silent', () => {
  const storage = memory();
  writeStored(storage, { layout: 'focus', density: 'compact', theme: 'dark' });
  assert.deepEqual(readUiConfig('', storage), { layout: 'focus', density: 'compact', theme: 'dark' });
});

test('an invalid URL value falls back to the stored choice, not the default', () => {
  const storage = memory(JSON.stringify({ layout: 'focus', density: 'compact', theme: 'dark' }));
  assert.deepEqual(readUiConfig('?layout=bogus&density=&theme=nope', storage), {
    layout: 'focus',
    density: 'compact',
    theme: 'dark',
  });
});

test('malformed or hostile storage is ignored', () => {
  for (const raw of ['{not json', 'null', '[]', '"focus"', '{"layout":"bogus","theme":42}']) {
    assert.deepEqual(readStored(memory(raw)), {}, raw);
  }
  assert.deepEqual(readUiConfig('', memory('{not json')), DEFAULT_UI);
});

test('parseStored keeps only valid keys', () => {
  assert.deepEqual(parseStored('{"layout":"focus","density":"compact","theme":"dark","extra":1}'), {
    layout: 'focus',
    density: 'compact',
    theme: 'dark',
  });
  assert.deepEqual(parseStored('{"layout":"focus","density":"nope"}'), { layout: 'focus' });
});

test('uiQuery carries only non-default choices', () => {
  assert.equal(uiQuery(DEFAULT_UI), '');
  assert.equal(uiQuery({ layout: 'focus', density: 'compact', theme: 'dark' }), 'layout=focus&density=compact&theme=dark');
  assert.equal(uiQuery({ layout: 'classic', density: 'compact', theme: 'system' }), 'density=compact');
});

test('storage failures do not throw and do not lose the in-memory default', () => {
  const throwing = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
  } as unknown as Storage;
  assert.deepEqual(readStored(throwing), {});
  assert.deepEqual(readUiConfig('?layout=focus', throwing), { ...DEFAULT_UI, layout: 'focus' });
  writeStored(throwing, DEFAULT_UI);
});
