import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';

import { addProject, listProjects, getProjectByPath, ownsProjectFolder, removeProjectAndFolder } from '../src/core/projects.mjs';
import { createProject } from '../src/core/project-create.mjs';
import { checkRows } from './helpers/rows.mjs';
import { mkdirSync, symlinkSync, rmSync, writeFileSync, existsSync, lstatSync } from 'node:fs';
import { _resetForTests } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const homes = [];
async function freshHome() {
  const dir = tmpDir('worca-cc-projdb-');
  homes.push(dir);
  _resetForTests();
  process.env.WORCA_HOME = dir;
  return dir;
}
beforeEach(freshHome);
after(async () => {
  _resetForTests();
  delete process.env.WORCA_HOME;
  await Promise.all(homes.map((d) => rm(d, { recursive: true, force: true })));
});

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const LINK = process.platform === 'win32' ? 'junction' : 'dir';
const named = async (name) => (await listProjects()).find((p) => p.name === name);

test('removeProjectAndFolder: worca\'s own Folder projects go with their folder; every other folder stays', async () => {
  const home = homes[homes.length - 1];
  const pf = join(home, '.worca-cc', 'projects');
  mkdirSync(pf, { recursive: true });
  const dir = (n) => { const d = join(pf, n); mkdirSync(d); return d; };
  const outside = tmpDir('worca-cc-projdb-out-'); homes.push(outside);
  writeFileSync(join(outside, 'keep.txt'), 'k');
  await checkRows([
    { name: 'eligible: the folder and every file in it are deleted after the row; a symlink inside is unlinked, never followed', run: async () => {
      const site = dir('site');
      writeFileSync(join(site, 'a.txt'), 'x'); mkdirSync(join(site, 'sub')); writeFileSync(join(site, 'sub', 'b.txt'), 'y');
      symlinkSync(outside, join(site, 'out-link'), LINK);
      await addProject({ name: 'Site', path: site });
      assert.equal(ownsProjectFolder(await named('Site')), true);
      const out = await removeProjectAndFolder('site');
      assert.deepEqual(out.folder, { path: site, deleted: true });
      assert.equal(out.removed.name, 'Site');
      assert.equal(existsSync(site), false);
      assert.equal(existsSync(join(outside, 'keep.txt')), true, 'the link target is untouched');
      assert.equal((await listProjects()).some((p) => p.name === 'Site'), false);
    } },
    { name: 'the row is gone before the folder is touched; a failed delete is reported and the folder left on disk', run: async () => {
      const kept = dir('kept'); writeFileSync(join(kept, 'a.txt'), 'x');
      await addProject({ name: 'kept', path: kept });
      let registeredAtDelete = 'not called';
      const out = await removeProjectAndFolder('kept', { removeFolder: async (d) => {
        registeredAtDelete = getProjectByPath(d);
        throw new Error('EBUSY: resource busy or locked');
      } });
      assert.equal(registeredAtDelete, null, 'unregistered first');
      assert.deepEqual(out.folder, { path: kept, deleted: false, error: 'EBUSY: resource busy or locked' });
      assert.equal(existsSync(join(kept, 'a.txt')), true);
      assert.equal((await listProjects()).some((p) => p.name === 'kept'), false, 'still unregistered');
    } },
    { name: 'kept: a Git project in the projects folder, a Folder project outside it, a folder that got a .git since', run: async () => {
      await addProject({ name: 'cloned', path: dir('cloned'), vcs: 'git' });
      await addProject({ name: 'outside', path: outside });
      const later = dir('later');
      await addProject({ name: 'later', path: later });
      mkdirSync(join(later, '.git'));
      for (const name of ['cloned', 'outside', 'later']) {
        const p = await named(name);
        assert.equal(ownsProjectFolder(p), false, name);
        const out = await removeProjectAndFolder(name);
        assert.equal(out.folder, null, name);
        assert.equal(out.removed.name, name, `${name} is still unregistered`);
        assert.equal(existsSync(p.path), true, name);
      }
    } },
    { name: 'kept: a Folder project inside another project of the projects folder', run: async () => {
      const inner = join(dir('holder'), 'inner'); mkdirSync(inner);
      await addProject({ name: 'inner', path: inner });
      assert.equal(ownsProjectFolder(await named('inner')), false);
      assert.equal((await removeProjectAndFolder('inner')).folder, null);
      assert.equal(existsSync(inner), true);
    } },
    { name: 'kept: a symlink (or junction) in the projects folder is never followed out', run: async () => {
      const target = tmpDir('worca-cc-projdb-tgt-'); homes.push(target);
      writeFileSync(join(target, 'mine.txt'), 'm');
      const link = join(pf, 'linked');
      symlinkSync(target, link, LINK);
      await addProject({ name: 'linked', path: link, vcs: 'none' });
      assert.equal(ownsProjectFolder(await named('linked')), false);
      assert.equal((await removeProjectAndFolder('linked')).folder, null);
      assert.equal(existsSync(join(target, 'mine.txt')), true);
      assert.equal(lstatSync(link).isSymbolicLink(), true, 'the link itself stays too');
    } },
    { name: 'kept: a symlink (or junction) in the projects folder to a sibling folder there — real path a direct child, still a link', run: async () => {
      const real = dir('real'); writeFileSync(join(real, 'mine.txt'), 'm');
      const alias = join(pf, 'alias');
      symlinkSync(real, alias, LINK);
      await addProject({ name: 'alias', path: alias, vcs: 'none' });
      assert.equal(ownsProjectFolder(await named('alias')), false);
      assert.equal((await removeProjectAndFolder('alias')).folder, null);
      assert.equal(existsSync(join(real, 'mine.txt')), true);
      assert.equal(lstatSync(alias).isSymbolicLink(), true, 'the link itself stays too');
    } },
    { name: 'kept: the projects folder itself, the Worca home and the folder holding it', run: async () => {
      await addProject({ name: 'pf', path: pf, vcs: 'none' });
      await addProject({ name: 'wh', path: join(home, '.worca-cc'), vcs: 'none' });
      await addProject({ name: 'base', path: home, vcs: 'none' });
      for (const name of ['pf', 'wh', 'base']) {
        const p = await named(name);
        assert.equal(ownsProjectFolder(p), false, name);
        assert.equal((await removeProjectAndFolder(name)).folder, null, name);
        assert.equal(existsSync(p.path), true, name);
      }
    } },
    { name: 'kept: a project New made under a custom projects root (WORCA_PROJECTS_ROOT)', run: async () => {
      const custom = tmpDir('worca-cc-projdb-root-'); homes.push(custom);
      const prev = process.env.WORCA_PROJECTS_ROOT;
      process.env.WORCA_PROJECTS_ROOT = custom;
      try {
        const { project } = await createProject({ name: 'Custom' });
        assert.equal(dirname(project.path), custom);
        assert.equal(project.vcs, 'none');
        assert.equal(ownsProjectFolder(project), false);
        assert.equal((await removeProjectAndFolder('custom')).folder, null);
        assert.equal(existsSync(project.path), true);
      } finally {
        if (prev === undefined) delete process.env.WORCA_PROJECTS_ROOT; else process.env.WORCA_PROJECTS_ROOT = prev;
      }
    } },
  ]);
});

