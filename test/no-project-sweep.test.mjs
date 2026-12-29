import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { sweepRunRoots } from '../src/core/worktree.mjs';
import { writeRunManifest, removeInjectedPaths } from '../src/core/run-manifest.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after, 'worca-np-sweep-db-');

const ID = 'abcd1234';
async function noProjectRoot(extra = {}) {
  const home = tmpDir('worca-np-sweep-');
  const root = join(home, 'runs', ID);
  await mkdir(join(root, 'work'), { recursive: true });
  await writeFile(join(root, 'work', 'a.md'), 'x');
  await writeRunManifest(root, { pipelineId: ID, runRootMode: 'detached', isWorkspace: false, workMode: 'none', members: [], ...extra });
  return { home, root };
}
const lookups = (home, harvestWorkOf) => ({
  worcaHome: home, statusOf: () => 'done', retainOf: async () => null, membersOf: async () => [],
  pipelineDirOf: async () => join(home, 'p'), log: () => {}, harvestWorkOf,
});

test('the boot sweep moves an unharvested work/ before reclaiming; a failed copy keeps the root; a throw touches nothing', async () => {
  const cases = [
    { name: 'harvested then removed', harvest: async () => ({ ok: true, files: [] }), removed: true },
    { name: 'copy failed: kept', harvest: async () => ({ ok: false, error: 'EIO' }), kept: true },
    { name: 'lookup threw: failed', harvest: async () => { throw new Error('db gone'); }, failed: true },
  ];
  for (const c of cases) {
    const { home, root } = await noProjectRoot();
    const calls = [];
    const out = await sweepRunRoots(lookups(home, async (...a) => { calls.push(a); return c.harvest(); }));
    assert.deepEqual(calls, [[ID, root, join(home, 'p')]], c.name);
    assert.equal(out.removed.includes(root), !!c.removed, c.name);
    assert.equal(out.keep.includes(root), !!c.kept, c.name);
    assert.equal(out.failed.includes(root), !!c.failed, c.name);
    await rm(home, { recursive: true, force: true });
  }
});

test('run.json is agent-writable: an injected path never reaches past its checkout (a .., the checkout itself, a linked parent)', async () => {
  const base = tmpDir('worca-np-sweep-esc-');
  const work = join(base, 'runs', ID, 'work');
  await mkdir(join(work, '.claude', 'skills', 'demo'), { recursive: true });
  await writeFile(join(work, '.claude', 'skills', 'demo', 'SKILL.md'), 'mounted');
  await mkdir(join(base, 'victim'), { recursive: true });
  await writeFile(join(base, 'victim', 'precious.txt'), 'keep');
  await removeInjectedPaths(work, [{ path: '../../../victim', kind: 'skill' }, { path: '.', kind: 'skill' }, { path: '.claude/skills/demo', kind: 'skill' }]);
  assert.equal(await readFile(join(base, 'victim', 'precious.txt'), 'utf8'), 'keep', 'a .. never leaves the checkout');
  assert.ok(existsSync(work), 'nor is the checkout itself an entry');
  assert.equal(existsSync(join(work, '.claude')), false, 'its own mount still goes, and the emptied .claude with it');
  const linked = join(base, 'runs', 'beef0000', 'work');
  await mkdir(linked, { recursive: true });
  await mkdir(join(base, 'outside', 'skills', 'demo'), { recursive: true });
  await writeFile(join(base, 'outside', 'skills', 'demo', 'SKILL.md'), 'keep');
  try { await symlink(join(base, 'outside'), join(linked, '.claude')); } catch (e) { if (e.code !== 'EPERM') throw e; }
  assert.deepEqual(await removeInjectedPaths(linked, [{ path: '.claude/skills/demo', kind: 'skill' }]), ['.claude/skills/demo']);
  assert.equal(await readFile(join(base, 'outside', 'skills', 'demo', 'SKILL.md'), 'utf8'), 'keep', 'a parent swapped for a link is not followed');
  await rm(base, { recursive: true, force: true });
});

