import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { createDesign, getDesign } from '../src/core/design/store.mjs';
import { designWorkDir, distDir, versionDir } from '../src/core/design/paths.mjs';
import { KEEP_VERSIONS, listVersions, restoreVersion, snapshotVersion } from '../src/core/design/versions.mjs';

useTempHome(after);
const seed = () => { const d = createDesign({ kind: 'web', title: 'V' }, { by: 'local' }); const w = designWorkDir(d.id);
  mkdirSync(join(w, 'sections/hero'), { recursive: true }); mkdirSync(join(w, '.kit'), { recursive: true }); mkdirSync(join(w, '.asks'), { recursive: true });
  writeFileSync(join(w, 'plan.json'), JSON.stringify({ v: 1, kind: 'web', title: 'T', canvas: { w: 1440 }, notes: '', sections: [{ id: 'hero', job: 'Hero', brief: 'b', parts: ['html'], estHeight: 600 }] }));
  writeFileSync(join(w, 'shell.html'), '<!doctype html><html><head><!--worca:head--></head><body><!--worca:sections--><!--worca:foot--></body></html>');
  writeFileSync(join(w, 'sections/hero/index.html'), '<div data-section="hero">one</div>');
  writeFileSync(join(w, '.kit/CONTRACT.md'), 'kit'); writeFileSync(join(w, '.crew.json'), '[]'); writeFileSync(join(w, '.asks/a_00000000.json'), '{}');
  return { d, w }; };

test('restore brings the source back, clears stale questions, keeps the kit, and is itself a new version; past the limit only the oldest versions go', async () => {
  const { d, w } = seed();
  await snapshotVersion({ designId: d.id });
  writeFileSync(join(w, 'sections/hero/index.html'), '<div data-section="hero">two</div>');
  mkdirSync(join(w, 'sections/faq')); writeFileSync(join(w, 'sections/faq/index.html'), 'faq');
  await snapshotVersion({ designId: d.id });
  assert.deepEqual(await restoreVersion({ designId: d.id, n: 1 }), { version: 3, restoredFrom: 1 });
  assert.equal(readFileSync(join(w, 'sections/hero/index.html'), 'utf8'), '<div data-section="hero">one</div>');
  assert.equal(existsSync(join(w, 'sections/faq')), false);
  assert.equal(readFileSync(join(w, '.kit/CONTRACT.md'), 'utf8'), 'kit');
  assert.equal(existsSync(join(w, '.asks/a_00000000.json')), false);
  assert.equal(existsSync(join(w, '.crew.json')), false);
  assert.equal(getDesign(d.id).version, 3);
  assert.equal(getDesign(d.id).status, 'done');
  assert.match(readFileSync(join(distDir(d.id), 'index.html'), 'utf8'), /data-section="hero">one</, 'dist follows the restored source');

  const hero = 'sections/hero/index.html';
  const last = KEEP_VERSIONS + 5;
  for (let n = 4; n <= last; n += 1) {
    writeFileSync(join(w, hero), `<div data-section="hero">v${n}</div>`);
    assert.equal(await snapshotVersion({ designId: d.id }), n);
  }
  const newest = Array.from({ length: KEEP_VERSIONS }, (_, i) => last - KEEP_VERSIONS + 1 + i);
  assert.deepEqual(listVersions(d.id).map((v) => v.n), newest);
  for (const n of newest) assert.match(readFileSync(join(versionDir(d.id, n), hero), 'utf8'), new RegExp(`>v${n}<`));
  await assert.rejects(restoreVersion({ designId: d.id, n: 1 }), { status: 404 });
  assert.match(readFileSync(join(w, hero), 'utf8'), new RegExp(`>v${last}<`), 'going back to a version that is gone changes nothing');
  assert.deepEqual(await restoreVersion({ designId: d.id, n: newest[0] }), { version: last + 1, restoredFrom: newest[0] });
  assert.match(readFileSync(join(w, hero), 'utf8'), new RegExp(`>v${newest[0]}<`));
  assert.deepEqual(listVersions(d.id).map((v) => v.n), [...newest.slice(1), last + 1]);
});

