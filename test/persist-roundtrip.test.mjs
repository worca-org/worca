import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { writeSeedGraph } from './helpers/graph-templates.mjs';
import { readPipeline, listArtifacts } from '../src/core/artifacts.mjs';
import { deletePipeline } from '../src/core/pipeline-delete.mjs';
import { projectKey } from '../src/core/store.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { posix } from './helpers/posix-path.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const PROMPT = 'add a login screen with email + password';

async function runMockToDone() {
  const home = tmpDir('worca-cc-persist-home-');
  const prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = home;
  _resetForTests();
  const tpl = await writeSeedGraph('wf_clarify-implement', 'wf_roundtrip');
  const projectDir = tmpDir('worca-cc-persist-proj-');
  const orch = createOrchestrator({
    projectDir, prompt: PROMPT, auto: true, claude: { mock: true }, workflowId: tpl.id,
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', 'mock pipeline converges to done');
  return { home, prevHome, projectDir, orch, id: orch.getState().id };
}

const cleanups = [];
after(async () => {
  for (const fn of cleanups.splice(0)) { try { await fn(); } catch {} }
});
function restoreHome(prevHome) {
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
}

test('A11: a completed mock run round-trips prompt/projectKey/status/cost through _persist() (no NULL-clobber)', async () => {
  const { prevHome, projectDir, orch, id } = await runMockToDone();
  cleanups.push(() => restoreHome(prevHome));
  const live = orch.getState();

  const saved = await readPipeline(projectDir, id);
  assert.ok(saved && saved.state, 'readPipeline returns the persisted run');
  const st = saved.state;

  assert.equal(st.prompt, PROMPT, 'prompt survived _persist() verbatim (C2 fix)');

  assert.equal(st.projectKey, projectKey(projectDir), 'projectKey survived (C1 fix)');

  assert.equal(st.status, 'done', 'terminal status persisted');

  const rawRow = getDb()
    .prepare('SELECT prompt, project_key, status, total_cost_usd, total_active_ms, elapsed_ms, elapsed_since FROM pipelines WHERE id = ?')
    .get(id);
  assert.notEqual(rawRow.prompt, null, 'prompt column is not NULL in the DB');
  assert.notEqual(rawRow.project_key, null, 'project_key column is not NULL in the DB');
  assert.equal(typeof rawRow.total_cost_usd, 'number', 'total_cost_usd is a real (non-NULL) number');
  assert.equal(rawRow.total_cost_usd, live.totalCostUsd, 'persisted cost equals the live terminal cost');
  assert.equal(typeof rawRow.total_active_ms, 'number', 'total_active_ms is a real (non-NULL) number');
  assert.equal(rawRow.total_active_ms, live.totalActiveMs, 'persisted active-ms equals the live terminal value');
  assert.ok(rawRow.total_active_ms > 0, 'active-ms accrued and persisted (mutated value survived)');
  assert.equal(rawRow.elapsed_ms, Math.round(live.elapsedMs), 'raw row elapsed_ms equals the live state');
  assert.ok(rawRow.elapsed_ms > 0, 'the run clock ran');
  assert.equal(rawRow.elapsed_since, null, 'a finished run keeps no running anchor');
  assert.equal(st.elapsedMs, rawRow.elapsed_ms, 'the saved state reads the same figure');
});

test('a step\'s skills round-trips through writeState -> readPipeline; absent reads back as []', async () => {
  const home = tmpDir('worca-cc-skill-rt-home-');
  const prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = home;
  _resetForTests();
  cleanups.push(() => restoreHome(prevHome));

  const projectDir = tmpDir('worca-cc-skill-rt-proj-');
  const { id } = await seedPipeline(projectDir, {
    title: 'Run', status: 'done',
    steps: [
      { key: '2:n1', nodeId: 'n1', cycle: 1, skills: ['skill:graphify'] },
      { key: '3:n2', nodeId: 'n2', cycle: 1 },
    ],
  });
  const saved = await readPipeline(projectDir, id);
  assert.ok(saved && saved.state, 'readPipeline returns the persisted run');
  const byKey = (k) => saved.state.steps.find((s) => s.key === k);
  assert.deepEqual(byKey('2:n1').skills, ['skill:graphify'], 'step skills survived the round-trip');
  assert.deepEqual(byKey('3:n2').skills, [], 'a step with no skills reads back as []');
});

test('A16: a completed mock run indexes the shared review md; deletePipeline unlinks it', async () => {
  const { prevHome, projectDir, id } = await runMockToDone();
  cleanups.push(() => restoreHome(prevHome));

  const arts = await listArtifacts(id);
  const review = arts.find((a) => a.kind === 'review');
  assert.ok(review, 'a review artifact row was indexed by the orchestrator (A16)');
  assert.match(posix(review.relPath), /^reviews\/.*-impl-review\.md$/, 'indexed shared review path is store-root-relative');

  const reviewAbs = join(process.env.WORCA_HOME, '.worca-cc', 'store', projectKey(projectDir), review.relPath);
  assert.equal(existsSync(reviewAbs), true, 'the shared review md is on disk before delete');
  assert.ok((await readFile(reviewAbs, 'utf8')).length > 0, 'review md is non-empty');

  const report = await deletePipeline({ projectDir, id });
  assert.ok(report && report.ok, 'deletePipeline succeeded');
  assert.equal(existsSync(reviewAbs), false, 'deletePipeline unlinked the shared review md (A16)');
  assert.ok(report.reviewFiles.includes(reviewAbs), 'report.reviewFiles records the removed shared review md');
  assert.equal((await listArtifacts(id)).length, 0, 'artifacts rows cascade-deleted with the pipeline');
});
