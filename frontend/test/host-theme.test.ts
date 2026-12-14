import assert from 'node:assert/strict';
import test from 'node:test';
import { applyHostTheme, clearHostTheme, isSafeColor, mapHostColors } from '../src/ui/host-theme';

/** Minimal Document stand-in: just the inline-style surface we touch. */
function fakeDoc(): { doc: Document; props: Map<string, string> } {
  const props = new Map<string, string>();
  const style = {
    setProperty: (key: string, value: string) => props.set(key, value),
    removeProperty: (key: string) => props.delete(key),
  };
  return { doc: { documentElement: { style } } as unknown as Document, props };
}

test('host colours map onto the semantic --baton-color-* tokens', () => {
  const { doc, props } = fakeDoc();
  applyHostTheme(
    {
      '--color-background-primary': '#101014',
      '--color-text-primary': ' rgb(245, 245, 245) ',
      '--color-border-primary': 'rgb(30 30 36)',
    },
    doc,
  );
  assert.equal(props.get('--baton-color-bg'), '#101014');
  assert.equal(props.get('--baton-color-fg'), 'rgb(245, 245, 245)');
  assert.equal(props.get('--baton-color-border'), 'rgb(30 30 36)');
});

test('a second application clears stale values and skips invalid ones', () => {
  const { doc, props } = fakeDoc();
  applyHostTheme({ '--color-background-primary': '#101014', '--color-text-primary': '#fff' }, doc);
  applyHostTheme({ '--color-text-primary': 'url(evil)' }, doc);
  assert.equal(props.has('--baton-color-bg'), false, 'the old background is cleared');
  assert.equal(props.has('--baton-color-fg'), false, 'the injection attempt is ignored');
  clearHostTheme(doc);
  applyHostTheme(undefined, doc);
  assert.equal(props.size, 0);
});

test('the first valid host key per token wins, so a secondary never paints over a primary', () => {
  const mapped = mapHostColors({
    '--color-border-primary': '#222',
    '--color-border-secondary': '#999',
    '--color-text-secondary': 'url(x)',
    '--color-text-tertiary': '#777',
  });
  assert.equal(mapped.get('--baton-color-border'), '#222');
  assert.equal(mapped.get('--baton-color-fg-muted'), '#777', 'an invalid primary choice falls through to the next key');
});

test('light-dark() and modern colour functions are accepted; anything that can fetch or chain is not', () => {
  for (const ok of ['light-dark(#fafafa, #101014)', 'oklch(70% 0.1 250)', 'color-mix(in srgb, red 40%, white)', 'rgb(0 0 0 / 50%)', 'transparent', '#abcd']) {
    assert.ok(isSafeColor(ok, undefined), ok);
  }
  for (const bad of [
    'rgb(1,2,3) url(https://x.test/a.png)',
    'var(--other)',
    'red; background: url(x)',
    'red !important',
    'rgb(1,2,3',
    'rgb(1,2,3))',
    'expression(alert(1))',
    'x'.repeat(200),
    '',
    42,
  ]) {
    assert.equal(isSafeColor(bad, undefined), false, String(bad));
  }
});

test('when the browser is available, CSS.supports has the last word', () => {
  assert.equal(isSafeColor('rgb(1 2 3) rgb(4 5 6)', () => false), false);
  assert.equal(isSafeColor('#123', () => true), true);
});
