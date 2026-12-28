import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { workspaceKey, readWorkspace, createWorkspace } from '../src/core/workspaces.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { seedWorkspacePipeline } from './helpers/db-seed.mjs';
import { getDb, _resetForTests } from '../src/core/db.mjs';
import { checkRows } from './helpers/rows.mjs';
import { templateRepo } from './helpers/git-dir.mjs';

const created = [];
async function freshHome() {
  const dir = tmpDir('worca-cc-wsdb-home-');
  created.push(dir);
  _resetForTests();
  process.env.WORCA_HOME = dir;
  return dir;
}
function freshRepo() {
  const dir = templateRepo('wsdb-repo', { branch: 'main', user: true, files: { 'README.md': '# hi\n' }, prefix: 'worca-cc-wsdb-repo-' });
  created.push(dir);
  return dir;
}
beforeEach(freshHome);
after(async () => {
  _resetForTests();
  delete process.env.WORCA_HOME;
  await Promise.all(created.map((d) => rm(d, { recursive: true, force: true })));
});

import { existsSync } from 'node:fs';
import { renameWorkspace, deleteWorkspace } from '../src/core/workspaces.mjs';
import { workspaceStorePath } from '../src/core/store.mjs';

test('renameWorkspace changes name but NEVER recomputes id', async () => {
  const a = await freshRepo();
  const b = await freshRepo();
  const ws = await createWorkspace({ name: 'Old Name', projectPaths: [a, b] });
  const renamed = await renameWorkspace(ws.id, 'New Name');
  assert.equal(renamed.id, ws.id, 'id frozen across rename');
  assert.equal(renamed.name, 'New Name');
  assert.notEqual(workspaceKey({ name: 'New Name', projectPaths: [a, b] }), ws.id, 'recompute would differ');
});

test('deleteWorkspace: an unknown id or a run that is checked out removes nothing; a real delete cascades member rows and removes the store dir', async () => {
  const a = await freshRepo();
  const b = await freshRepo();
  const ws = await createWorkspace({ name: 'Delete Me', projectPaths: [a, b] });
  await checkRows([
    { name: 'deleteWorkspace throws NOT_FOUND for an unknown well-formed id and removes nothing', run: async () => {
      await assert.rejects(() => deleteWorkspace('wks-ghost-00000000'), (e) => e.code === 'NOT_FOUND');
      assert.ok(await readWorkspace(ws.id), 'existing workspace untouched');
    } },
    { name: 'a run whose branch is checked out for a person', run: async () => {
      const storeDir = workspaceStorePath(ws.id);
      const run = await seedWorkspacePipeline(a, ws.id, { status: 'done' });
      const out = join(run.dir, 'out');
      await mkdir(out);
      const meta = (checkout) => getDb().prepare('UPDATE pipelines SET workspace_meta = ? WHERE id = ?')
        .run(JSON.stringify({ projects: [{ projectKey: 'k', projectDir: a }], branches: { k: { feature: 'feat/x', worktreeDir: out, worktreeRemoved: true, ...(checkout && { checkout }) } } }), run.id);
      meta({ at: '2026-12-01T00:00:00.000Z' });
      await assert.rejects(() => deleteWorkspace(ws.id), { code: 'RETAINED_WORKTREE' });
      assert.ok(await readWorkspace(ws.id));
      assert.deepEqual([existsSync(storeDir), existsSync(out)], [true, true]);
      meta(null);
    } },
    { name: 'deleteWorkspace removes the row, cascades member rows, and removes the store dir', run: async () => {
      const storeDir = workspaceStorePath(ws.id);
      const run = await seedWorkspacePipeline(a, ws.id, { status: 'done' });
      await writeFile(join(run.dir, 'checkout-discard-a-1.patch'), 'x');
      assert.ok(run.dir.startsWith(storeDir) && existsSync(run.dir));

      const res = await deleteWorkspace(ws.id);
      assert.equal(res.ok, true);
      const at = join(worcaHome(), 'actions', 'patches', run.id);
      assert.deepEqual([existsSync(join(at, 'checkout-discard-a-1.patch')), res.warnings], [true, [`the saved patches of run ${run.id} are kept in ${at}`]], 'a patch can be all that is left of work that was discarded');
      assert.equal(await readWorkspace(ws.id), null, 'registry row gone');
      assert.equal(existsSync(storeDir), false, 'store dir removed');
      const { n } = getDb().prepare('SELECT COUNT(*) AS n FROM workspace_projects WHERE workspace_id = ?').get(ws.id);
      assert.equal(n, 0, 'member rows cascaded');
    } },
  ]);
});

import { tmpDir } from './helpers/tmp.mjs';

