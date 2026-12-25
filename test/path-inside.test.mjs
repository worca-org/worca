// test/path-inside.test.mjs — is a path in a folder (src/core/fs-scope.mjs pathInside)? The one rule behind every
// containment check of the server: a wrong yes here reads or writes a file outside. And the real path of a folder, spelled as
// on the disk, which is what such a check is asked about when somebody typed the path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, realpathSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, parse, relative, resolve, sep } from 'node:path';
import { asGitWrites, ownSpellingsOf, pathInside, realOnDisk, realOrNullSync, respelledOnDisk, spellingsOf } from '../src/core/fs-scope.mjs';
import { patchFs } from './helpers/fs-gate.mjs';
import { respelledTmpDir, tmpDir } from './helpers/tmp.mjs';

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

test('realOnDisk, realOrNullSync: a folder typed in another spelling is the folder on the disk, with what is not there yet below it', () => {
  const { disk, typed } = respelledTmpDir('real-on-disk-');
  mkdirSync(join(disk, 'Runs'));
  for (const { how, path } of [{ how: 'as on the disk', path: disk }, ...typed]) {
    assert.equal(realOnDisk(path), disk, how);
    assert.equal(realOrNullSync(path), disk, how);
    assert.equal(realOnDisk(join(path, 'Runs', 'New', 'a.txt')), join(disk, 'Runs', 'New', 'a.txt'), `${how}: what is missing keeps its spelling`);
    assert.equal(realOnDisk(`${path}${sep}Runs${sep}..${sep}x`), join(disk, 'x'), `${how}: two dots`);
    assert.equal(realOrNullSync(join(path, 'New')), null, `${how}: missing`);
    for (const p of ['Runs', join('Runs', 'New')]) assert.equal(respelledOnDisk(join(path, p)), join(disk, p), how);
    assert.equal(pathInside(realOnDisk(join(path, 'Runs')), join(disk, 'Runs', 'a')), true, how);
    assert.equal(pathInside(realOnDisk(join(path, 'Runs')), realOnDisk(join(path, 'Runs 2'))), false, `${how}: the folder beside it`);
    for (const spellings of [spellingsOf, ownSpellingsOf]) assert.deepEqual(spellings(path), [...new Set([path, disk, asGitWrites(disk)])], how);
  }
  assert.equal(realOnDisk(parse(disk).root), parse(disk).root);
  assert.equal(realOnDisk(`${sep}no-such-folder-here${sep}a`), resolve(`${sep}no-such-folder-here${sep}a`));
});

test('realOnDisk: two folders whose names differ only in letter case are two folders where the disk says so', (t) => {
  const dir = realpathSync.native(tmpDir('real-two-cases-'));
  mkdirSync(join(dir, 'Work'));
  try { mkdirSync(join(dir, 'work')); } catch { t.skip('this disk ignores letter case'); return; }
  assert.equal(realOnDisk(join(dir, 'Work')), join(dir, 'Work'));
  assert.equal(realOnDisk(join(dir, 'work', 'a')), join(dir, 'work', 'a'));
  assert.equal(pathInside(realOnDisk(join(dir, 'Work')), realOnDisk(join(dir, 'work', 'a'))), false);
  rmdirSync(join(dir, 'work')); symlinkSync(join(dir, 'Work'), join(dir, 'work'));
  assert.equal(respelledOnDisk(join(dir, 'work', 'a')), null, 'a link to the other one is no other spelling of it');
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

test('ownSpellingsOf: a link put in place of the folder right after it was looked at never brings in the folder it leads to', { skip: process.platform === 'win32' && 'links' }, () => {
  const dir = realpathSync.native(tmpDir('own-spellings-'));
  const [mine, theirs] = ['mine', 'theirs'].map((name) => join(dir, name));
  for (const d of [mine, theirs]) mkdirSync(d);
  let swapped = false;
  const swap = () => { swapped = true; rmdirSync(mine); symlinkSync(theirs, mine); };
  const restore = patchFs('realpathSync', (orig) => Object.assign((p, ...a) => {
    const at = orig(p, ...a);
    if (p === mine && !swapped) swap();
    return at;
  }, { native: orig.native }), fs);
  try { assert.deepEqual(ownSpellingsOf(mine), [mine]); } finally { restore(); }
  assert.equal(swapped, true);
});
