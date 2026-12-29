import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { readPipelineByKey } from '../src/core/artifacts.mjs';
import { archivePipeline, restorePipeline } from '../src/core/pipeline-delete.mjs';
import { projectKey } from '../src/core/store.mjs';
import { addProject } from '../src/core/projects.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let home, prevHome, projectDir, key;

before(async () => {
  home = tmpDir('worca-cc-archived-core-');
  prevHome = process.env.WORCA_HOME; process.env.WORCA_HOME = home;
  _resetForTests();
  projectDir = tmpDir('worca-cc-archived-proj-');
  key = projectKey(projectDir);
  await addProject({ name: 'archived-proj', path: projectDir });
});
after(async () => {
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(home, { recursive: true, force: true });
  await rm(projectDir, { recursive: true, force: true });
});

test('readPipelineByKey: archivedAt rides the detail state; resumable dies with the run dir', async () => {
  const { id } = await seedPipeline(projectDir, {
    title: 'paused then archived', status: 'paused', resumePoint: { pauseReason: 'cost_pipeline' },
  });
  await archivePipeline({ projectDir, id });

  const st = (await readPipelineByKey(key, id)).state;
  assert.ok(st.archivedAt, 'the archive stamp reaches the detail payload');
  assert.equal(st.resumable, false, 'an archived run has no run dir to resume from');

  assert.deepEqual(await restorePipeline({ projectDir, id }),
    { ok: true, id, restored: true, wasPaused: true, warnings: [] }, 'the report says it came back unparked');
  const restored = (await readPipelineByKey(key, id)).state;
  assert.equal(restored.archivedAt, null, 'restored: the stamp is cleared');
  assert.equal(restored.resumable, false, 'the run dir was reclaimed: a restored run is not resumable');
  const row = getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get(id);
  assert.equal(row.status, 'interrupted', 'a paused row is unparked');
  assert.equal(row.resume_point, null, 'the dead resume point is dropped');

  const intact = await seedPipeline(projectDir, { title: 'intact', status: 'paused', resumePoint: {} });
  const live = (await readPipelineByKey(key, intact.id)).state;
  assert.equal(live.resumable, true);
  assert.equal(live.archivedAt, null);
  await rm(intact.dir, { recursive: true, force: true });
  const vanished = (await readPipelineByKey(key, intact.id)).state;
  assert.equal(vanished.resumable, false, 'no run dir, no resume — archive or not');
});

