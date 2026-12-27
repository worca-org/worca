import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { writeSeedGraph } from './helpers/graph-templates.mjs';
import { readPipeline } from '../src/core/artifacts.mjs';
import { projectKey } from '../src/core/store.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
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

test('a completed mock run round-trips prompt/projectKey/status/cost through _persist() (no NULL-clobber)', async () => {
  const { prevHome, projectDir, orch, id } = await runMockToDone();
  cleanups.push(() => restoreHome(prevHome));
  const live = orch.getState();

  const saved = await readPipeline(projectDir, id);
  assert.ok(saved && saved.state, 'readPipeline returns the persisted run');
  const st = saved.state;

  assert.equal(st.prompt, PROMPT, 'prompt survived _persist() verbatim');

  assert.equal(st.projectKey, projectKey(projectDir), 'projectKey survived');

  assert.equal(st.status, 'done', 'terminal status persisted');

  const rawRow = getDb()
    .prepare('SELECT total_cost_usd, total_active_ms, elapsed_ms, elapsed_since FROM pipelines WHERE id = ?')
    .get(id);
  assert.equal(rawRow.total_cost_usd, live.totalCostUsd, 'persisted cost equals the live terminal cost');
  assert.equal(rawRow.total_active_ms, live.totalActiveMs, 'persisted active-ms equals the live terminal value');
  assert.ok(rawRow.total_active_ms > 0, 'active-ms accrued and persisted (mutated value survived)');
  assert.equal(rawRow.elapsed_ms, Math.round(live.elapsedMs), 'raw row elapsed_ms equals the live state');
  assert.ok(rawRow.elapsed_ms > 0, 'the run clock ran');
  assert.equal(rawRow.elapsed_since, null, 'a finished run keeps no running anchor');
  assert.equal(st.elapsedMs, rawRow.elapsed_ms, 'the saved state reads the same figure');
});

