import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { forgetMissingArtifacts, newestPlanPath, recordArtifact, listRunArtifacts, resolveIndexedArtifactForRow, findPipelineRowById } from '../src/core/artifacts.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

test('a file of a run stays in its list while it is in the run folder or the store, the newest plan is the plan, and nothing is served or sized through a planted link', async () => {
  const { symlink, rm } = await import('node:fs/promises');
  const { id, dir } = await seedPipeline(tmpDir('worca-g11-'), { title: 'G11', status: 'done' });
  const storeRoot = dirname(dirname(dir));
  const secretDir = tmpDir('worca-g11-secret-');
  await writeFile(join(secretDir, 'settings.json'), '{"secret":"s3cr3t!"}', 'utf8');
  await mkdir(join(storeRoot, 'plans'), { recursive: true });
  for (const name of ['a-first.md', 'plan.md']) await writeFile(join(storeRoot, 'plans', name), '# plan\n', 'utf8');
  await mkdir(join(dir, 'extras'), { recursive: true });
  await writeFile(join(dir, 'extras', 'a.md'), 'mine', 'utf8');
  await writeFile(join(dir, 'note.md'), 'note', 'utf8');
  recordArtifact(id, 'plan', 'plans/a-first.md');
  recordArtifact(id, 'plan', 'plans/z-second.md');
  recordArtifact(id, 'plan', 'plans/plan.md');
  const at = getDb().prepare('UPDATE artifacts SET created_at = ? WHERE pipeline_id = ? AND rel_path = ?');
  ['plans/a-first.md', 'plans/z-second.md', 'plans/plan.md'].forEach((rel, i) => at.run(`2026-06-0${i + 1}T00:00:00.000Z`, id, rel));
  const newest = await newestPlanPath(id, storeRoot);
  assert.equal(newest, join(storeRoot, 'plans', 'plan.md'));
  assert.deepEqual(forgetMissingArtifacts(id, 'plans', new Set(), dir), ['plans/z-second.md'], 'not a plan that is only in the store');
  recordArtifact(id, 'extra', 'extras/a.md');
  recordArtifact(id, 'note', 'note.md');
  const row = findPipelineRowById(id);
  assert.equal((await resolveIndexedArtifactForRow(row, 'plans/plan.md')).text, '# plan\n');
  assert.equal((await resolveIndexedArtifactForRow(row, 'extras/a.md')).text, 'mine');
  assert.equal((await resolveIndexedArtifactForRow(row, 'note.md')).text, 'note');

  await rm(join(storeRoot, 'plans', 'plan.md'));
  await rm(join(dir, 'extras'), { recursive: true });
  await rm(join(dir, 'note.md'));
  try {
    await symlink(join(secretDir, 'settings.json'), join(storeRoot, 'plans', 'plan.md'));
    await symlink(secretDir, join(dir, 'extras'), 'junction');
    await writeFile(join(secretDir, 'a.md'), 'not yours', 'utf8');
    await symlink(join(secretDir, 'settings.json'), join(dir, 'note.md'));
  } catch (e) { if (e.code === 'EPERM') return; throw e; }
  assert.equal(await resolveIndexedArtifactForRow(row, 'plans/plan.md'), null, 'a store-root plan swapped for a link');
  assert.equal(await resolveIndexedArtifactForRow(row, 'extras/a.md'), null, 'a run folder swapped for a link');
  assert.equal(await resolveIndexedArtifactForRow(row, 'note.md'), null, 'a run file swapped for a link');
  const bytes = Object.fromEntries((await listRunArtifacts(id)).map((a) => [a.relPath, a.bytes]));
  assert.deepEqual([bytes['plans/plan.md'], bytes['extras/a.md'], bytes['note.md']], [0, 0, 0], 'nothing behind a link is sized');
});
