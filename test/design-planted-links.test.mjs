import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
import { newBuild, newDesign, useDesignEnv } from './helpers/design-fixture.mjs';
import { designWorkDir, sectionDir } from '../src/core/design/paths.mjs';
import { removeReadBundle, stageReadBundle } from '../src/core/design/read-bundle.mjs';
import { getDesign } from '../src/core/design/store.mjs';
import { restoreVersion, snapshotVersion } from '../src/core/design/versions.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useDesignEnv(after);
const POSIX = { skip: process.platform === 'win32' ? 'POSIX: folder links and FIFOs' : false };
const fs = createRequire(import.meta.url)('node:fs');
function patchSync(name, wrap) {
  const orig = fs[name];
  fs[name] = wrap(orig);
  syncBuiltinESMExports();
  return () => { fs[name] = orig; syncBuiltinESMExports(); };
}

function outside(...names) {
  const dir = realpathSync(tmpDir('dpl-outside-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  for (const n of names) {
    mkdirSync(join(dir, n));
    writeFileSync(join(dir, n, 'keep.txt'), `keep ${n}`);
  }
  return dir;
}
const untouched = (dir, names) => names.map((n) => existsSync(join(dir, n, 'keep.txt')) && readFileSync(join(dir, n, 'keep.txt'), 'utf8'));
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
async function firstBuild(brief = 'MOCK_SECTIONS=2', fields = {}) {
  const d = newDesign(fields);
  const { build } = newBuild(d, { brief });
  assert.deepEqual(await build.run(), { status: 'done', reason: null });
  return getDesign(d.id);
}

test('the read bundle never stages or removes through a planted section link or sections link', POSIX, () => {
  const d = newDesign();
  const work = designWorkDir(d.id);
  const hero = sectionDir(d.id, 'hero');
  writeFileSync(join(work, 'tokens.css'), ':root{}');
  const out = outside('.ctx');
  symlinkSync(out, hero, 'dir');
  const r = stageReadBundle({ designId: d.id, sectionId: 'hero' });
  assert.equal(isLink(hero), false, 'the section link is gone');
  assert.deepEqual(r.files, ['tokens.css']);
  assert.ok(lstatSync(r.dir).isDirectory());
  assert.deepEqual(untouched(out, ['.ctx']), ['keep .ctx'], 'nothing removed from the target');
  assert.deepEqual(readdirSync(join(out, '.ctx')), ['keep.txt'], 'nothing written into it');
  rmSync(hero, { recursive: true });
  symlinkSync(out, hero, 'dir');
  removeReadBundle({ designId: d.id, sectionId: 'hero' });
  assert.deepEqual(untouched(out, ['.ctx']), ['keep .ctx']);
  assert.equal(isLink(hero), false);

  const parent = outside('hero');
  mkdirSync(join(parent, 'hero', '.ctx'));
  writeFileSync(join(parent, 'hero', '.ctx', 'keep.txt'), 'keep ctx');
  rmSync(join(work, 'sections'), { recursive: true });
  symlinkSync(parent, join(work, 'sections'), 'dir');
  removeReadBundle({ designId: d.id, sectionId: 'hero' });
  assert.deepEqual(readdirSync(join(parent, 'hero', '.ctx')), ['keep.txt']);
  assert.equal(isLink(join(work, 'sections')), false, 'the sections link is gone');
  symlinkSync(parent, join(work, 'sections'), 'dir');
  stageReadBundle({ designId: d.id, sectionId: 'hero' });
  assert.deepEqual(readdirSync(join(parent, 'hero', '.ctx')), ['keep.txt'], 'staging never reaches it either');
  assert.deepEqual(readdirSync(join(parent, 'hero')), ['.ctx', 'keep.txt']);
  assert.ok(lstatSync(join(work, 'sections')).isDirectory() && !isLink(join(work, 'sections')));
  assert.ok(lstatSync(join(hero, '.ctx')).isDirectory(), 'staged into a real folder');
});

test('a restore removes work/ through folders held open: sections swapped for a link while it is removed loses nothing outside, and nothing is copied through it', POSIX, async () => {
  const d = await firstBuild();
  assert.equal(await snapshotVersion({ designId: d.id }), 1, 'the version to restore');
  const sections = join(designWorkDir(d.id), 'sections');
  const out = outside('store');
  let swaps = 0;
  const restore = patchSync('rmSync', (rm) => (p, o) => {
    const reached = basename(String(p)) === 'sections' || (basename(String(p)).startsWith('.trash-') && existsSync(join(p, 'sections')));
    if (swaps === 0 && reached) {
      swaps += 1;
      if (existsSync(sections)) renameSync(sections, `${sections}-real`);
      symlinkSync(out, sections, 'dir');
    }
    return rm(p, o);
  });
  try {
    await restoreVersion({ designId: d.id, n: 1 });
  } finally {
    restore();
  }
  assert.equal(swaps, 1, 'the restore removed sections with rmSync, never fs.promises rm');
  assert.deepEqual(untouched(out, ['store']), ['keep store'], 'nothing removed from the link\'s target');
  assert.deepEqual(readdirSync(out), ['store'], 'nothing copied into it');
  assert.equal(isLink(sections), false);
  assert.ok(existsSync(join(sections, 'hero', 'index.html')), 'the version\'s sections are back');
});

