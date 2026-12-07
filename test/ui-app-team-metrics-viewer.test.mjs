// test/ui-app-team-metrics-viewer.test.mjs — tmIsViewerLabel (ui/public/app.js): on a shared sign-in the viewer's own row is
// matched by name (isViewer) AND by the viewer's actorKey, so a `HASH@shared` record still reads as theirs.
// app.js exports nothing and a boot costs a whole JSDOM window, so the function's source is taken from the file and run with
// stubs for the three names it reads (viewer, isViewer, tmState).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../ui/public/app.js', import.meta.url), 'utf8');
const start = src.indexOf('function tmIsViewerLabel(label)');
assert.ok(start > 0, 'tmIsViewerLabel is in app.js');
const body = src.slice(start, src.indexOf('\n}\n', start) + 3);
const make = (viewer, tmState, isViewer) => new Function('viewer', 'tmState', 'isViewer', `${body}; return tmIsViewerLabel;`)(viewer, tmState, isViewer);

test('a shared viewer: matched by their own name, by a record carrying their key, and by that record\'s known name', () => {
  const K = 'aaaaaaaaaaaaaaaa';
  const data = {
    viewer: { names: ['ada@example.com'], actorKey: K },
    records: [{ actor: `${K}@shared`, actorKey: K, actorName: 'Ada Lovelace' }, { actor: 'bob', actorKey: 'bbbbbbbbbbbbbbbb' }],
  };
  const isViewer = (l) => l === 'ada@example.com';
  const fn = make({ shared: true }, { data }, isViewer);
  assert.equal(fn('ada@example.com'), true, 'by name');
  assert.equal(fn(`${K}@shared`), true, 'by the key the record carries');
  assert.equal(fn('Ada Lovelace'), true, 'by the label the server resolved');
  assert.equal(fn('bob'), false);
  assert.equal(fn(''), false);
});

test('a non-shared viewer keeps matching by the server\'s names', () => {
  const fn = make({ shared: false }, { data: { viewer: { names: ['m dev'], actorKey: null }, records: [] } }, () => false);
  assert.equal(fn('M Dev'), true);
  assert.equal(fn('other'), false);
});
