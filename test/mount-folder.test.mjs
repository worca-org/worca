import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { removeWorktree } from '../src/core/worktree.mjs';
import { removeFolderTree, removeFolderTreeSync } from '../src/core/real-folder.mjs';
import { removeRunScratch } from '../src/core/run-manifest.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' };

function tree(files, base = realpathSync(tmpDir('worca-mount-folder-'))) {
  for (const [rel, v] of Object.entries(files)) {
    const p = join(base, rel);
    mkdirSync(dirname(p), { recursive: true });
    if (typeof v === 'string') writeFileSync(p, v); else symlinkSync(v.to, p);
  }
  return base;
}

test('removeWorktree: a checkout that is a link, or stands behind one, is refused; the link goes, what it leads to stays', POSIX, async () => {
  for (const swap of ['repos/key', 'repos']) {
    const base = tree({ 'project/f': 'x', 'victim/key/precious': 'keep', 'victim/precious': 'keep', 'runs/r1/f': '' });
    for (const a of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x']]) execFileSync('git', a, { cwd: join(base, 'project') });
    mkdirSync(join(base, 'runs', 'r1', dirname(swap)), { recursive: true });
    symlinkSync(join(base, 'victim'), join(base, 'runs', 'r1', swap));
    const r = await removeWorktree({ projectDir: join(base, 'project'), worktreeDir: join(base, 'runs', 'r1', 'repos', 'key'), force: true });
    assert.equal(r.ok, false, swap);
    assert.deepEqual([readdirSync(join(base, 'victim')).sort(), readdirSync(join(base, 'victim', 'key'))], [['key', 'precious'], ['precious']], swap);
    if (swap === 'repos/key') assert.equal(existsSync(join(base, 'runs', 'r1', 'repos', 'key')), false, 'the link itself is gone');
  }
});

async function withFs(mod, name, hook, act) {
  const fs = createRequire(import.meta.url)(mod);
  const real = fs[name];
  fs[name] = (...a) => hook(real, ...a);
  syncBuiltinESMExports();
  try { return await act(); } finally { fs[name] = real; syncBuiltinESMExports(); }
}

test('a folder an agent can write in is removed without following a link put there meanwhile, awaited or not', POSIX, async () => {
  const below = { 'runs/r1/.scratch/clone/a.js': 'x', 'runs/r1/.scratch/clone/b.js': 'x' };
  for (const [what, remove, mod] of [
    ['the scratch folder', (base) => removeRunScratch(join(base, 'runs', 'r1')), 'node:fs/promises'],
    ['a run\'s folder', (base) => removeFolderTree(join(base, 'runs'), join(base, 'runs', 'r1')).catch(() => {}), 'node:fs/promises'],
    ['a chat\'s folder', (base) => { try { removeFolderTreeSync(join(base, 'runs'), join(base, 'runs', 'r1')); } catch {} }, 'node:fs'],
  ]) {
    const plain = tree(below);
    await remove(plain);
    assert.equal(existsSync(join(plain, 'runs', 'r1', '.scratch')), false, what);
    await remove(plain);

    const base = tree({ ...below, 'victim/a.js': 'keep', 'victim/b.js': 'keep', 'victim/deep/c.js': 'keep' });
    const at = join(base, 'runs', 'r1', '.scratch', 'clone');
    const swap = () => { if (!existsSync(join(base, 'moved'))) { renameSync(at, join(base, 'moved')); symlinkSync(join(base, 'victim'), at); } };
    const [name, hook] = mod === 'node:fs' ? ['readdirSync', (real, p, ...a) => { const l = real(p, ...a); if (l.length === 2) swap(); return l; }]
      : ['readdir', async (real, p, ...a) => { const l = await real(p, ...a); if (l.length === 2) swap(); return l; }];
    await withFs(mod, name, hook, () => remove(base));
    assert.ok(existsSync(join(base, 'moved')), `${what}: swapped`);
    assert.deepEqual(readdirSync(join(base, 'victim')).sort(), ['a.js', 'b.js', 'deep'], what);

    if (mod === 'node:fs/promises') {
      const hollow = tree({ 'runs/r1/x': '', 'victim/x': '' });
      for (const p of ['runs/r1/.scratch/clone/empty', 'victim/empty']) mkdirSync(join(hollow, p), { recursive: true });
      const clone = join(hollow, 'runs', 'r1', '.scratch', 'clone');
      await withFs(mod, 'readdir', async (real, p, ...a) => { const l = await real(p, ...a); if (!l.length && !existsSync(join(hollow, 'moved'))) { renameSync(clone, join(hollow, 'moved')); symlinkSync(join(hollow, 'victim'), clone); } return l; }, () => remove(hollow));
      assert.ok(existsSync(join(hollow, 'moved')) && existsSync(join(hollow, 'victim', 'empty')), what);
    }

    const behind = tree({ 'victim/r1/.scratch/f': 'keep', 'home/x': '' });
    symlinkSync(join(behind, 'victim'), join(behind, 'home', 'runs'));
    if (mod === 'node:fs') assert.throws(() => removeFolderTreeSync(join(behind, 'home'), join(behind, 'home', 'runs', 'r1')), { code: 'ENOTDIR' });
    else await assert.rejects(removeFolderTree(join(behind, 'home'), join(behind, 'home', 'runs', 'r1')), { code: 'ENOTDIR' });
    assert.deepEqual(readdirSync(join(behind, 'victim', 'r1', '.scratch')), ['f']);
  }
});

