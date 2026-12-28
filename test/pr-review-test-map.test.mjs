import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapHits, notCoveredOf } from '../plugins/pr-review/gate/test-map.mjs';

const areas = [
  { id: 'ci', paths: ['.github/**'] },
  { id: 'tests', paths: ['test/**'] },
  { id: 'docs', paths: ['docs/**', '**/*.md'] },
];
const entry = (id, when, unless = []) => ({ id, name: id, when, unless, script: 'a.mjs', compare: false });

test('mapHits: when and unless per path', () => {
  const checks = [entry('a', ['src/**'], ['src/skip/**']), entry('b', ['ui/**']), entry('c', ['none/**'])];
  const r = mapHits(['ui/x.js', 'src/skip/y.js', 'src/z.js', 'src/skip/q.js'], checks);
  assert.deepEqual(r.ids, ['a', 'b']);
  assert.deepEqual(r.paths, ['ui/x.js', 'src/z.js']);
  assert.deepEqual(mapHits(['src/skip/y.js'], checks), { ids: [], paths: [] });
});

test('notCoveredOf: docs, tests and .github are not counted', () => {
  const checks = [entry('a', ['src/a/**'])];
  const paths = ['src/b.mjs', 'docs/x.md', 'test/t.mjs', '.github/w.yml', 'README.md'];
  assert.deepEqual(notCoveredOf(paths, checks, areas), ['src/b.mjs']);
});

test('notCoveredOf: a path hit by an entry is covered', () => {
  const checks = [entry('a', ['src/**'], ['src/skip/**'])];
  assert.deepEqual(notCoveredOf(['src/a.mjs', 'src/skip/b.mjs', 'lib/c.mjs'], checks, areas), ['src/skip/b.mjs', 'lib/c.mjs']);
});
