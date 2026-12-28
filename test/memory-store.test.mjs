import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { GLOBAL_SCOPE, projectScope } from '../src/core/memory-store.mjs';

import { rm, readFile, writeFile, mkdir, readdir, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { after } from 'node:test';
import { listMemory, readMemory, writeMemory, removeMemory, snapshotScope, listSnapshots, restoreSnapshot, hashText } from '../src/core/memory-store.mjs';

const CAPS = { softBytesPerFile: 8192, hardBytesPerFile: 200, maxFilesPerScope: 50, hookMaxChars: 160 };
const roots = [];
after(() => Promise.all(roots.map((d) => rm(d, { recursive: true, force: true }))));
async function root() { const d = tmpDir('worca-mem-store-'); roots.push(d); return d; }
const NOW = '2026-09-09T10:00:00.000Z';

test('snapshots: ring keeps the newest `keep`, same-second labels get a zero-padded suffix, restore replaces the scope', async () => {
  const r = await root();
  await writeMemory(r, GLOBAL_SCOPE, 'a', 'A1', { source: 'user', now: NOW, caps: CAPS });
  await writeMemory(r, GLOBAL_SCOPE, 'b', 'B1', { source: 'user', now: NOW, caps: CAPS });
  for (let i = 0; i < 3; i++) await snapshotScope(r, GLOBAL_SCOPE, { source: 'user', now: NOW, keep: 2 });
  const ids = (await listSnapshots(r, GLOBAL_SCOPE)).map((s) => s.id);
  assert.deepEqual(ids, ['20260909-100000-user-03', '20260909-100000-user-04'], 'the ring keeps the NEWEST two; suffixes climb past the highest existing one and are zero-padded');
  const snapId = ids[ids.length - 1];
  await writeMemory(r, GLOBAL_SCOPE, 'a', 'A2', { source: 'user', now: NOW, caps: CAPS });
  await writeMemory(r, GLOBAL_SCOPE, 'c', 'C1', { source: 'user', now: NOW, caps: CAPS });
  await restoreSnapshot(r, GLOBAL_SCOPE, snapId, { source: 'user', now: '2026-09-09T13:00:00.000Z' });
  assert.deepEqual((await listMemory(r, GLOBAL_SCOPE)).map((e) => e.name), ['a', 'b'], 'c (absent in the snapshot) is gone');
  assert.match((await readMemory(r, GLOBAL_SCOPE, 'a')).body, /A1/);
  assert.ok((await listSnapshots(r, GLOBAL_SCOPE)).some((s) => s.id === '20260909-130000-user'), 'restore snapshots first');
  await assert.rejects(() => restoreSnapshot(r, GLOBAL_SCOPE, '../../etc', { source: 'user', now: NOW }), (e) => e.code === 'ENAME');
});

test('writers refuse a scope dir whose realpath leaves the store root (EESCAPE); nothing lands at the link target', async () => {
  const r = await root();
  const outside = tmpDir('worca-mem-outside-');
  roots.push(outside);
  await mkdir(join(r, 'projects'), { recursive: true });
  await symlink(outside, join(r, 'projects', 'evil-00000001'), process.platform === 'win32' ? 'junction' : 'dir');
  const scope = projectScope('evil-00000001');
  await assert.rejects(() => writeMemory(r, scope, 'x', 'X.\n', { source: 'user', now: NOW }), (e) => e.code === 'EESCAPE');
  assert.deepEqual(await readdir(outside), [], 'no temp file, no target file at the link target');
  await writeFile(join(outside, 'x.md'), 'planted\n');
  await assert.rejects(() => removeMemory(r, scope, 'x', { source: 'user', now: NOW }), (e) => e.code === 'EESCAPE');
  assert.ok(existsSync(join(outside, 'x.md')), 'removeMemory never unlinked through the link');
  const snapDir = join(r, '.history', 'projects', 'evil-00000001', '20260909-100000-user');
  await mkdir(snapDir, { recursive: true });
  await writeFile(join(snapDir, 'x.md'), 'snap\n');
  await assert.rejects(() => restoreSnapshot(r, scope, '20260909-100000-user', { source: 'user', now: NOW }), (e) => e.code === 'EESCAPE');
  assert.equal(await readFile(join(outside, 'x.md'), 'utf8'), 'planted\n', 'the link target was not restored over');
  assert.equal((await listSnapshots(r, scope)).length, 1, 'the guard runs BEFORE the pre-restore snapshot: nothing was copied OUT of the link target either');
  const ok = await writeMemory(r, GLOBAL_SCOPE, 'fine', 'F.\n', { source: 'user', now: NOW });
  assert.equal(ok.created, true);
});

test('writeMemory / removeMemory expectHash: a compare-and-swap checked after the snapshot — an edit landed meanwhile is ESTALE and stays', async () => {
  const r = await root();
  const scope = projectScope('demo-00000002');
  await writeMemory(r, scope, 'cas', 'v1\n', { source: 'user', now: NOW, caps: CAPS });
  const read = await readMemory(r, scope, 'cas');
  const edit = () => writeMemory(r, scope, 'cas', 'their edit\n', { source: 'user', now: NOW, caps: CAPS, snapshot: false });
  await assert.rejects(writeMemory(r, scope, 'cas', 'follow\n', { source: 'team', now: NOW, caps: CAPS, snapshot: edit, expectHash: hashText(read.text) }), { code: 'ESTALE' });
  assert.match((await readMemory(r, scope, 'cas')).body, /their edit/);
  const cur = await readMemory(r, scope, 'cas');
  await assert.rejects(removeMemory(r, scope, 'cas', { source: 'team', now: NOW, snapshot: edit, expectHash: hashText(read.text) }), { code: 'ESTALE' });
  assert.ok(await readMemory(r, scope, 'cas'), 'the removal left the edit alone');
  assert.equal((await writeMemory(r, scope, 'cas', 'follow\n', { source: 'team', now: NOW, caps: CAPS, snapshot: false, expectHash: hashText(cur.text) })).changed, true, 'unchanged: written');
  const now = await readMemory(r, scope, 'cas');
  assert.equal(await removeMemory(r, scope, 'cas', { source: 'team', now: NOW, snapshot: false, expectHash: hashText(now.text) }), true);
});

import { tmpDir } from './helpers/tmp.mjs';

