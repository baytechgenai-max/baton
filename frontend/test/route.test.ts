import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_UI } from '../src/ui/config';
import { galleryQuery, parseRoute, routeQuery, sameRoute, withRoute } from '../src/ui/route';

test('an empty or default URL is an empty route', () => {
  assert.deepEqual(parseRoute(''), {});
  assert.deepEqual(parseRoute('?view=all&q=%20%20'), {});
  assert.equal(routeQuery({}), '');
});

test('valid route values are read; invalid ones are dropped, not fatal', () => {
  assert.deepEqual(parseRoute('?artifact=art_AbC123_-x&compare=3&view=inbox&q=bench'), {
    artifact: 'art_AbC123_-x',
    compare: 3,
    view: 'inbox',
    q: 'bench',
  });
  assert.deepEqual(parseRoute('?artifact=../../etc&compare=2'), {}, 'a bad id also drops its compare');
  assert.deepEqual(parseRoute('?compare=2'), {}, 'compare needs a selection');
  for (const bad of ['0', '-1', '1.5', 'abc', '99999999', '']) {
    assert.deepEqual(parseRoute(`?artifact=art_1&compare=${bad}`), { artifact: 'art_1' }, bad);
  }
  assert.deepEqual(parseRoute('?view=everything'), {});
  assert.equal(parseRoute(`?q=${'x'.repeat(500)}`).q?.length, 200);
});

test('routes round-trip through the query string', () => {
  const route = { artifact: 'art_1', compare: 2, view: 'inbox' as const, q: 'a b&c' };
  assert.deepEqual(parseRoute(routeQuery(route)), route);
  assert.equal(routeQuery({ compare: 4 }), '', 'compare alone is never written');
  assert.ok(sameRoute({ artifact: 'art_1' }, parseRoute('?artifact=art_1')));
  assert.ok(!sameRoute({ artifact: 'art_1' }, { artifact: 'art_1', compare: 2 }));
});

test('display choices come first and stay; route keys are replaced', () => {
  assert.equal(galleryQuery({ ...DEFAULT_UI, theme: 'dark' }, { artifact: 'art_1' }), 'theme=dark&artifact=art_1');
  assert.equal(withRoute('?theme=dark&artifact=art_old&compare=9', { artifact: 'art_new' }), 'theme=dark&artifact=art_new');
  assert.equal(withRoute('?layout=focus&q=x', {}), 'layout=focus');
  assert.equal(withRoute('', { view: 'inbox' }), 'view=inbox');
});
