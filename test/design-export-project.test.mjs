import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, symlinkSync, rmSync, writeSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { copyDistToProject, ExportRefusal } from '../src/core/design/export.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const made = [];
const scratch = (prefix) => { const dir = tmpDir(prefix); made.push(dir); return dir; };
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

const code = (c) => (e) => e instanceof ExportRefusal && e.code === c;
function world() {
  const root = scratch('dcp-'); const dist = join(root, 'dist'); const projectDir = join(root, 'proj');
  for (const [rel, text] of [['index.html', 'H'], ['assets/a.png', 'A'], ['sections/hero/assets/b.svg', 'B']]) { mkdirSync(dirname(join(dist, rel)), { recursive: true }); writeFileSync(join(dist, rel), text); }
  mkdirSync(join(projectDir, '.git'), { recursive: true });
  return { root, dist, projectDir };
}
async function keyOf(opts) {
  let key = null;
  await assert.rejects(copyDistToProject(opts), (e) => { key = e?.data?.collisionsKey; return code('exists')(e); });
  return key;
}
const writeAll = async (src, fd) => { writeSync(fd, readFileSync(src)); };
const afterWrite = (plant, at = 2) => { let n = 0; return async (src, fd) => { await writeAll(src, fd); n += 1; if (n === at) plant(); }; };
const partFiles = (dir) => readdirSync(dir, { recursive: true }).filter((n) => n.endsWith('.part'));
test('overwrite replaces only the collisions its key was given for: a list that changed is a new 409 and writes nothing', async () => {
  const w = world(); const t = join(w.projectDir, 'd');
  mkdirSync(join(t, 'assets'), { recursive: true }); writeFileSync(join(t, 'assets/a.png'), 'OLD');
  const shown = await keyOf({ ...w, subdir: 'd' });
  await assert.rejects(copyDistToProject({ ...w, subdir: 'd', overwrite: true }), (e) => code('exists')(e) && e.data.collisionsKey === shown, 'overwrite with no key replaces nothing');
  writeFileSync(join(t, 'index.html'), 'MINE');
  let grown = null;
  await assert.rejects(copyDistToProject({ ...w, subdir: 'd', overwrite: true, expect: shown }), (e) => {
    grown = e.data?.collisionsKey;
    return code('exists')(e) && e.status === 409 && e.data.total === 2 && e.data.collisions.join() === 'assets/a.png,index.html';
  });
  assert.notEqual(grown, shown);
  assert.deepEqual([readFileSync(join(t, 'assets/a.png'), 'utf8'), readFileSync(join(t, 'index.html'), 'utf8'), existsSync(join(t, 'sections'))], ['OLD', 'MINE', false], 'nothing was written');
  rmSync(join(t, 'index.html'));
  await assert.rejects(copyDistToProject({ ...w, subdir: 'd', overwrite: true, expect: grown }), (e) => code('exists')(e) && e.data.collisionsKey === shown, 'a list that shrank is a new list too');
  mkdirSync(join(w.projectDir, 'd2', 'assets'), { recursive: true }); writeFileSync(join(w.projectDir, 'd2', 'assets/a.png'), 'OLD');
  assert.notEqual(await keyOf({ ...w, subdir: 'd2' }), shown, 'the same names in another folder are another list');
  const late = afterWrite(() => writeFileSync(join(t, 'index.html'), 'LATE'), 1);
  await assert.rejects(copyDistToProject({ ...w, subdir: 'd', overwrite: true, expect: shown, write: late }), (e) => code('partial')(e));
  assert.deepEqual([readFileSync(join(t, 'assets/a.png'), 'utf8'), readFileSync(join(t, 'index.html'), 'utf8')], ['A', 'LATE']);
  assert.deepEqual(partFiles(t), []);
});
test('a copy never goes out of the project or into .git through a link', { skip: process.platform === 'win32' ? 'POSIX' : false }, async () => {
  const w = world(); const out = scratch('dcp-out-');
  symlinkSync(out, join(w.projectDir, 'out'));
  await assert.rejects(copyDistToProject({ ...w, subdir: 'out/x' }), code('outside-project'));
  symlinkSync(join(w.projectDir, '.git'), join(w.projectDir, 'g'));
  await assert.rejects(copyDistToProject({ ...w, subdir: 'g/x' }), code('git-folder'));
  mkdirSync(join(w.projectDir, 'd')); symlinkSync(join(out, 'victim'), join(w.projectDir, 'd', 'index.html'));
  await assert.rejects(copyDistToProject({ ...w, subdir: 'd', overwrite: true }), code('link'));
  symlinkSync(out, join(w.projectDir, 'd', 'assets'));
  await assert.rejects(copyDistToProject({ ...w, subdir: 'd' }), code('link'));
  assert.deepEqual(readdirSync(out), []);
});

