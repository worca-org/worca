// test/path-inside.test.mjs — is a path in a folder (src/core/fs-scope.mjs pathInside)? The one rule behind every
// containment check of the server: a wrong yes here reads or writes a file outside.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, parse, relative, resolve, sep } from 'node:path';
import { pathInside } from '../src/core/fs-scope.mjs';

const root = join(resolve(sep), 'srv', 'Work');
// [path, inside, inside when strict, inside when folded, the row]
const ROWS = [
  [root, true, false, true, 'the folder itself'],
  [root + sep, true, false, true, 'the folder itself, a separator at its end'],
  [join(root, 'a', 'b.txt'), true, true, true, 'a file below it'],
  [join(root, '..env'), true, true, true, 'a name that only starts with two dots'],
  [join(root, '.git'), true, true, true, 'a hidden name'],
  [`${root}house${sep}a.txt`, false, false, false, 'a folder beside it whose name starts the same'],
  [`${root}${sep}..${sep}x`, false, false, false, 'two dots out of it'],
  [`${root}${sep}a${sep}..${sep}..${sep}x`, false, false, false, 'in, and out again'],
  [`${root}${sep}..${sep}Work${sep}x`, true, true, true, 'out, and in again'],
  [`${root}${sep}.${sep}a${sep}..`, true, false, true, 'dots that end at the folder itself'],
  [resolve(root, '..'), false, false, false, 'the folder above it'],
  [parse(root).root, false, false, false, 'the root of the disk'],
  [join(resolve(sep), 'srv', 'work', 'a.txt'), false, false, true, 'the same letters in another case'],
];

test('pathInside: at the folder or below it, `..` resolved first; strict leaves the folder itself out; fold ignores case', () => {
  for (const [p, inside, strict, folded, what] of ROWS) {
    assert.equal(pathInside(root, p), inside, what);
    assert.equal(pathInside(root + sep, p), inside, `${what} (the folder given with a separator at its end)`);
    assert.equal(pathInside(root, p, { strict: true }), strict, `strict: ${what}`);
    assert.equal(pathInside(root, p, { fold: true }), folded, `fold: ${what}`);
    assert.equal(pathInside(root, p, { fold: true, strict: true }), folded && resolve(p) !== root, `fold and strict: ${what}`);
  }
});

test('pathInside: relative paths are read from the current folder, and everything is in the root of the disk', () => {
  assert.equal(pathInside('.', join(process.cwd(), 'a')), true);
  assert.equal(pathInside(process.cwd(), 'a'), true);
  assert.equal(pathInside(process.cwd(), relative(process.cwd(), resolve('..', 'a'))), false);
  const disk = parse(root).root;
  assert.equal(pathInside(disk, root), true);
  assert.equal(pathInside(disk, disk), true);
  assert.equal(pathInside(disk, disk, { strict: true }), false);
});

test('pathInside: an empty or missing side is never inside, not even in the current folder', () => {
  for (const none of ['', null, undefined, 0, {}, ['/'], false]) {
    assert.equal(pathInside(none, process.cwd()), false, `folder ${JSON.stringify(none)}`);
    assert.equal(pathInside(process.cwd(), none), false, `path ${JSON.stringify(none)}`);
    assert.equal(pathInside(none, none), false, `both ${JSON.stringify(none)}`);
  }
});
