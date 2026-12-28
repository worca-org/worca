import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { mountDirs, mountMemory } from '../src/core/memory-sync.mjs';
import { writeMemory, GLOBAL_SCOPE, projectScope } from '../src/core/memory-store.mjs';
import { checkRows } from './helpers/rows.mjs';

const CAPS = { softBytesPerFile: 8192, hardBytesPerFile: 32768, maxFilesPerScope: 50, hookMaxChars: 160 };
const NOW = '2026-09-09T10:00:00.000Z';
const dirs = [];
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));
async function tmp(p = 'worca-mem-sync-') { const d = tmpDir(p); dirs.push(d); return d; }
const MEMBERS = [{ projectKey: 'beta-2222bbbb', projectName: 'Beta' }, { projectKey: 'alpha-1111aaaa', projectName: 'Alpha' }];

import { mkdir } from 'node:fs/promises';
import { syncBack } from '../src/core/memory-sync.mjs';
import { readMemory, listMemory } from '../src/core/memory-store.mjs';

async function fixture() {
  const root = await tmp('worca-mem-root-');
  const mount = join(await tmp(), 'memory');
  await writeMemory(root, GLOBAL_SCOPE, 'testing', 'T1', { source: 'user', now: NOW, caps: CAPS });
  await writeMemory(root, projectScope('beta-2222bbbb'), 'conv', 'C1', { source: 'user', now: NOW, caps: CAPS });
  const d = mountDirs({ members: [MEMBERS[0]], isWorkspace: false });
  const m = await mountMemory({ root, mount, dirs: d });
  const warns = [];
  const sync = (over = {}) => syncBack({ root, mount, dirs: d, baseline: m.baseline, source: 'run:p1', now: '2026-09-09T11:00:00.000Z', caps: CAPS, onWarn: (w) => warns.push(w), ...over });
  return { root, mount, d, m, warns, sync };
}
const refs = (list) => list.map((r) => `${r.scope}/${r.name}`);

test('syncBack: store changed since mount ⇒ run wins on a modified file (warned), a mount deletion is NOT mirrored (warned)', async () => {
  const { root, mount, warns, sync } = await fixture();
  await writeMemory(root, GLOBAL_SCOPE, 'testing', 'T-from-ask', { source: 'ask:t9', now: NOW, caps: CAPS });
  await writeMemory(root, projectScope('beta-2222bbbb'), 'conv', 'C-from-ask', { source: 'ask:t9', now: NOW, caps: CAPS });
  const cur = await readFile(join(mount, 'global', 'testing.md'), 'utf8');
  await writeFile(join(mount, 'global', 'testing.md'), cur.replace(/T1\n$/, 'T-from-run\n'));
  await rm(join(mount, 'project', 'conv.md'));
  const r = await sync();
  assert.match((await readMemory(root, GLOBAL_SCOPE, 'testing')).body, /T-from-run/, 'run wins');
  assert.match((await readMemory(root, projectScope('beta-2222bbbb'), 'conv')).body, /C-from-ask/, 'kept');
  assert.deepEqual(refs(r.deleted), []);
  assert.equal(warns.length, 2, warns.join('\n'));
  assert.equal('project/conv.md' in r.baseline, false, 'dropped from the baseline so it is not re-reported');
});

test('syncBack: a mount dir that no longer exists is skipped — never read as "every file deleted"', async () => {
  const { root, mount, m, warns, sync } = await fixture();
  await rm(join(mount, 'global'), { recursive: true, force: true });
  const r = await sync();
  assert.deepEqual(r.deleted, []);
  assert.deepEqual((await listMemory(root, GLOBAL_SCOPE)).map((e) => e.name), ['testing'], 'the store is untouched');
  assert.equal(r.baseline['global/testing.md'], m.baseline['global/testing.md'], 'the baseline is kept for the next sync');
  assert.equal(warns.length, 1, warns.join('\n'));
});

import { symlink } from 'node:fs/promises';

test('syncBack: a mount scope folder swapped for a link is skipped like a missing one: nothing imported, nothing deleted', async () => {
  if (process.platform === 'win32') return;
  const { root, mount, m, warns, sync } = await fixture();
  const elsewhere = await tmp('worca-mem-elsewhere-');
  await writeFile(join(elsewhere, 'x.md'), 'Planted outside the mount.\n');
  await rm(join(mount, 'project'), { recursive: true, force: true });
  await symlink(elsewhere, join(mount, 'project'));
  const r = await sync();
  assert.deepEqual([r.added, r.modified, r.deleted, r.rejected], [[], [], [], []]);
  assert.equal(await readMemory(root, projectScope('beta-2222bbbb'), 'x'), null, 'nothing imported through the link');
  assert.ok(await readMemory(root, projectScope('beta-2222bbbb'), 'conv'), 'nothing deleted');
  assert.equal(r.baseline['project/conv.md'], m.baseline['project/conv.md'], 'the baseline is kept for the next sync');
  assert.equal(warns.length, 1, warns.join('\n'));
});

import { rename, chmod } from 'node:fs/promises';
import { tmpDir } from './helpers/tmp.mjs';

const noLinks = process.platform === 'win32';
const noModes = process.platform === 'win32' || process.getuid?.() === 0;

test('syncBack: a note that is there but cannot be read is no deletion: the store keeps it, and the next sync that can read it takes the edit', async () => {
  const note = (mount) => join(mount, 'project', 'conv.md');
  const aside = (mount) => join(mount, '..', 'conv-aside.md');
  await checkRows([
    { name: 'no read permission', skip: noModes, hide: (m) => chmod(note(m), 0o000), back: (m) => chmod(note(m), 0o644) },
    { name: 'its folder cannot be listed', skip: noModes, hide: (m) => chmod(join(m, 'project'), 0o300), back: (m) => chmod(join(m, 'project'), 0o755) },
    { name: 'a folder at its name', hide: async (m) => { await rename(note(m), aside(m)); await mkdir(note(m)); },
      back: async (m) => { await rm(note(m), { recursive: true }); await rename(aside(m), note(m)); } },
    { name: 'a link at its name', skip: noLinks, hide: async (m) => { await rename(note(m), aside(m)); await symlink(aside(m), note(m)); },
      back: async (m) => { await rm(note(m)); await rename(aside(m), note(m)); } },
  ].filter((r) => !r.skip).map(({ name, hide, back }) => ({ name, run: async () => {
    const { root, mount, m, warns, sync } = await fixture();
    const SCOPE = projectScope('beta-2222bbbb');
    await writeFile(note(mount), (await readFile(note(mount), 'utf8')).replace(/C1\n$/, 'C2\n'));
    await writeFile(join(mount, 'project', 'new.md'), 'N1\n');
    let r;
    await hide(mount);
    try { r = await sync(); } finally { await back(mount); }
    assert.deepEqual([r.modified, r.deleted], [[], []]);
    assert.match((await readMemory(root, SCOPE, 'conv')).body, /C1/, 'the store keeps the note');
    assert.equal(r.baseline['project/conv.md'], m.baseline['project/conv.md'], 'and the baseline still names it');
    const again = await sync({ baseline: r.baseline });
    assert.deepEqual([refs(again.modified), again.deleted], [['project/conv'], []]);
    assert.match((await readMemory(root, SCOPE, 'conv')).body, /C2/);
    await rm(note(mount));
    assert.deepEqual(refs((await sync({ baseline: again.baseline })).deleted), ['project/conv'], 'a note that is gone is a deletion as ever');
  } })));
});

