// Place when switching between Product docs and the rest of the app.
//   node --import ./checks/register.mjs --test checks/view_place_test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { docsFrameSrc, parsePagePlaceMessage, pathAfterPrefix, safeHash, safePagePath, PAGE_PLACE_SOURCE } from '../src/state/viewPlaceCore.ts';

test('a stored-page path stays relative and never keeps a view token', () => {
  assert.equal(safePagePath('guides/intro.html'), 'guides/intro.html');
  assert.equal(safePagePath('/guides/intro.html'), 'guides/intro.html');
  assert.equal(safePagePath('../secret'), '');
  assert.equal(safePagePath('foo/../bar'), '');
  assert.equal(safePagePath('/studio/page-view/tok/index.html'), '');
  assert.equal(safePagePath('studio/page-view/tok/index.html'), '');
  assert.equal(safePagePath(1), '');
});

test('the path after a page-view prefix drops the prefix (and so the token)', () => {
  const prefix = '/studio/page-view/viewtoken';
  assert.equal(pathAfterPrefix(`${prefix}/guides/intro.html`, prefix), 'guides/intro.html');
  assert.equal(pathAfterPrefix(prefix, prefix), '');
  assert.equal(pathAfterPrefix(`${prefix}/`, prefix), '');
  assert.equal(pathAfterPrefix('/other/guides/intro.html', prefix), '');
});

test('a hash is kept only when it is a fragment', () => {
  assert.equal(safeHash('#section'), '#section');
  assert.equal(safeHash('section'), '');
  assert.equal(safeHash('#../x'), '');
});

test('the Product docs frame reopens the saved page under a fresh view address', () => {
  const viewing = { docs: { id: 'docs-1', url: '/studio/page-view/newtoken/index.html', root: '/studio/page-view/newtoken/' } };
  assert.equal(
    docsFrameSrc(viewing, { docsId: 'docs-1', path: 'guides/intro.html', hash: '#s' }),
    '/studio/page-view/newtoken/guides/intro.html#s',
  );
  assert.equal(docsFrameSrc(viewing, { docsId: 'other', path: 'guides/intro.html', hash: '' }), viewing.docs.url);
  assert.equal(docsFrameSrc(viewing, null), viewing.docs.url);
  // A path that looks like a view address is not written into the src.
  assert.equal(docsFrameSrc(viewing, { docsId: 'docs-1', path: 'studio/page-view/oldtoken/x.html', hash: '' }), viewing.docs.url);
});

test('place messages from the frame are accepted; anything else is ignored', () => {
  assert.deepEqual(parsePagePlaceMessage({ source: PAGE_PLACE_SOURCE, path: 'guides/intro.html', hash: '#s', x: 0, y: 80 }), {
    path: 'guides/intro.html', hash: '#s', scroll: { x: 0, y: 80 },
  });
  assert.equal(parsePagePlaceMessage({ source: 'other', path: 'guides/intro.html', y: 80 }), null);
  assert.equal(parsePagePlaceMessage({ source: PAGE_PLACE_SOURCE, path: '../x', y: 80 }).path, '');
  assert.equal(parsePagePlaceMessage({ source: PAGE_PLACE_SOURCE, path: 'studio/page-view/tok/x', y: 80 }).path, '');
});
