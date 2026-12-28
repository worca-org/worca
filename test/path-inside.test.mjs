import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, parse, resolve, sep } from 'node:path';
import { ownSpellingsOf, pathInside, realOnDisk, realOrNullSync, respelledOnDisk } from '../src/core/fs-scope.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const root = join(resolve(sep), 'srv', 'Work');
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

test('realOnDisk: a link is followed to where it leads, and one that leads nowhere is not there', { skip: process.platform === 'win32' && 'links' }, () => {
  const dir = realpathSync.native(tmpDir('real-links-'));
  for (const d of ['inside', 'outside']) mkdirSync(join(dir, d));
  writeFileSync(join(dir, 'outside', 'a.txt'), 'a\n');
  symlinkSync(join(dir, 'outside'), join(dir, 'inside', 'out'));
  symlinkSync(join(dir, 'nowhere'), join(dir, 'inside', 'dangling'));
  assert.equal(realOnDisk(join(dir, 'inside', 'out', 'a.txt')), join(dir, 'outside', 'a.txt'));
  assert.equal(realOnDisk(join(dir, 'inside', 'out', 'new', 'b.txt')), join(dir, 'outside', 'new', 'b.txt'), 'a file to be made behind the link is outside');
  assert.equal(realOrNullSync(join(dir, 'inside', 'dangling')), null, 'a check that must refuse it asks this one');
  for (const p of ['out', join('out', 'a.txt'), join('out', 'gone', 'x')]) assert.equal(respelledOnDisk(join(dir, 'inside', p)), null, `${p}: another folder, not another spelling`);
  assert.deepEqual(ownSpellingsOf(join(dir, 'inside', 'out')), [join(dir, 'inside', 'out')], 'only as given');
});

