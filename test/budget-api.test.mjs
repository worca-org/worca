import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { app, _testing } from '../ui/server.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { recordCostDelta } from '../src/core/cost-budget.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const { runs } = _testing.ctx;

let srv, base, home, sandboxHome, seededProjectDir;
const prevEnv = {};

function postJson(p, body) {
  return fetch(`${base}${p}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}
const postSettings = (body) => postJson('/api/settings', body);

before(async () => {
  home = tmpDir('worca-cc-budget-api-');
  sandboxHome = tmpDir('worca-cost-');
  for (const k of ['WORCA_HOME', 'HOME', 'USERPROFILE']) prevEnv[k] = process.env[k];
  process.env.WORCA_HOME = home;
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
  _resetForTests();
  seededProjectDir = tmpDir('worca-cc-budget-proj-');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  runs.clear();
  _resetForTests();
  for (const k of ['WORCA_HOME', 'HOME', 'USERPROFILE']) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await rm(home, { recursive: true, force: true });
  await rm(sandboxHome, { recursive: true, force: true });
  if (seededProjectDir) await rm(seededProjectDir, { recursive: true, force: true });
});

test('POST /api/resume: 409 archived; 403 total; 403 needsOverride; ignoreCostCap proceeds', async () => {
  const { id: archivedId } = await seedPipeline(seededProjectDir, { status: 'paused',
    resumePoint: { version: 2, kind: 'boundary' } });
  getDb().prepare('UPDATE pipelines SET archived_at = ? WHERE id = ?')
    .run(new Date().toISOString(), archivedId);
  let res = await postJson('/api/resume', { pipelineId: archivedId });
  assert.equal(res.status, 409);

  await postSettings({ pipelineCostLimitUsd: 1 });
  const { id: cappedId } = await seedPipeline(seededProjectDir, { status: 'paused', totalCostUsd: 2,
    resumePoint: { version: 2, kind: 'boundary', pauseReason: 'cost_pipeline' } });
  res = await postJson('/api/resume', { pipelineId: cappedId });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).needsOverride, true);

  res = await postJson('/api/resume', { pipelineId: cappedId, ignoreCostCap: true });
  assert.equal(res.status, 400);
  assert.equal(getDb().prepare('SELECT cost_cap_override FROM pipelines WHERE id = ?')
    .get(cappedId).cost_cap_override, 0);

  await postSettings({ totalCostLimitUsd: 1 });
  recordCostDelta({ pipelineId: 'y', amountUsd: 2, tsMs: Date.now() });
  res = await postJson('/api/resume', { pipelineId: cappedId, ignoreCostCap: true });
  assert.equal(res.status, 403);

  const { id: freshId } = await seedPipeline(seededProjectDir, { status: 'paused', totalCostUsd: 2,
    resumePoint: { version: 2, kind: 'boundary', pauseReason: 'cost_total' } });
  res = await postJson('/api/resume', { pipelineId: freshId, ignoreCostCap: true });
  assert.equal(res.status, 403);
  assert.equal(getDb().prepare('SELECT cost_cap_override FROM pipelines WHERE id = ?')
    .get(freshId).cost_cap_override, 0, 'a refused resume must not arm the override');

  await postSettings({ pipelineCostLimitUsd: '', totalCostLimitUsd: '' });
  getDb().exec('DELETE FROM cost_ledger');
});
