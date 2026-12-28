import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';

useTempHome(after);

import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { getDb } from '../src/core/db.mjs';
import { before } from 'node:test';
import { SEED_TEMPLATES } from '../src/core/graph/seed-templates.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { setPipelineCostLimitUsd } from '../src/core/settings.mjs';
import { outsOf } from './helpers/orchestrator-runners.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let sandboxHome;
const prevEnv = {};
before(async () => {
  sandboxHome = tmpDir('worca-graph-home-');
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await rm(sandboxHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function seedGraphs() {
  for (const t of SEED_TEMPLATES) {
    await writeGraphWorkflow({ id: t.id, name: t.name, domain: t.domain, nodes: t.nodes, wires: t.wires });
  }
}

test('the default workflow runs to its End card with a result, the saved steps are the ones the run showed, and a stop, pause or answer that comes too late changes nothing', { timeout: 120000 }, async () => {
  const orch = createOrchestrator({
    projectDir: gitDir(), workflowId: 'wf_default', prompt: 'demo task',
    claude: { mock: true }, auto: true,
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  const st = orch.getState();
  assert.equal(st.endReached, true);
  assert.ok(st.result, 'the End card got a result');
  assert.deepEqual(st.warnings, []);
  const rowsOf = (steps) => steps.map((s) => [s.key, s.executionId, s.nodeId, s.agentKey ?? null, s.status]).sort();
  assert.ok(st.steps.length > 3 && st.steps.every((s) => s.status === 'done'), JSON.stringify(rowsOf(st.steps)));
  const saved = readPipelineForResume(st.id);
  assert.deepEqual(rowsOf(saved.steps), rowsOf(st.steps));

  const recorded = () => [
    { ...getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(st.id) },
    getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ? ORDER BY rowid').all(st.id).map((e) => e.text),
    orch.getState().status,
  ];
  const ended = recorded();
  orch.stop('ada');
  orch.pause('ada');
  orch.answer('plan-1', { answers: [] });
  await new Promise((r) => { setImmediate(r); });
  assert.deepEqual(recorded(), ended);
  assert.equal(ended[2], 'done');
});

const oneRoundOnly = async (tag) => {
  await seedGraphs();
  return { projectDir: gitDir(tag), workflowId: 'wf_quick-fix', prompt: 'demo', claude: { mock: true }, auto: false, overlay: { wires: { w5: { maxCycles: 1 } } } };
};

test('a loop gate asks at the limit set for this run, with the POST /api/answer shape, and "another" buys one more cycle', { timeout: 120000 }, async () => {
  const orch = createOrchestrator(await oneRoundOnly('gate'));
  const gates = [];
  const mistyped = [];
  orch.on('question', (q) => {
    if (q.kind !== 'gate') return setImmediate(() => orch.answer(q.id, { answers: [] }));
    gates.push(q);
    setImmediate(() => {
      mistyped.push(orch.answer(q.id, { decision: 'anther' }));
      orch.answer(q.id, { decision: gates.length === 1 ? 'another' : 'continue' });
    });
  });
  const res = await orch.run();
  assert.deepEqual(mistyped, [false], 'a mistyped answer is refused and the question stays open');
  assert.equal(res.status, 'done', res.error);
  assert.equal(orch.getState().endReached, true);
  assert.equal(gates.length, 1, 'the gate fired once; the second cycle was clean');
  const g = gates[0];
  assert.equal(g.wireId, 'w5', 'the gate names its wire');
  assert.ok(Array.isArray(g.issues) && g.issues.length > 0, 'the gate carries the blocking issues');
  const impl = orch.getState().steps.filter((s) => s.agentKey === 'implementer').map((s) => s.ordinal);
  assert.deepEqual(impl, [1, 2], '"another" bought exactly one more implementer cycle');
  const { summary, keyThingsToCheck } = JSON.parse(readFileSync(join(res.pipelineDir, 'results.json'), 'utf8'));
  assert.deepEqual([summary.blockingIssues, keyThingsToCheck], [0, []], 'the results show the last review, not the one that was fixed');
});

test('a pause while a loop gate is open pauses the run, and the resume asks again', { timeout: 120000 }, async () => {
  const opts = await oneRoundOnly('gate-pause');
  const first = createOrchestrator(opts);
  first.on('question', (q) => setImmediate(() => (q.kind === 'gate' ? first.pause() : first.answer(q.id, { answers: [] }))));
  assert.equal((await first.run()).status, 'paused');
  const second = createOrchestrator({ ...opts, resume: readPipelineForResume(first.getState().id) });
  const asked = [];
  second.on('question', (q) => { asked.push(q.kind); setImmediate(() => second.answer(q.id, { decision: 'continue' })); });
  const res = await second.resume();
  assert.equal(res.status, 'done', res.error);
  assert.deepEqual(asked, ['gate']);
});

test('the pipeline cost cap is enforced at EVERY agent launch, not per step', { timeout: 120000 }, async () => {
  await seedGraphs();
  const dir = gitDir('gcost');
  await setPipelineCostLimitUsd(0.05);
  try {
    let launches = 0;
    const spend = (ctx) => ctx.onEvent({ type: 'result', costUsd: 0.04, raw: { type: 'result', total_cost_usd: 0.04 } });
    const orch = createOrchestrator({
      projectDir: dir, workflowId: 'wf_default', prompt: 'demo', auto: true, claude: { mock: true },
      runners: {
        producer: async (ctx) => { launches += 1; spend(ctx); return { outputs: outsOf(ctx), verdict: null }; },
        verifier: async (ctx) => { launches += 1; spend(ctx); return { outputs: outsOf(ctx), verdict: { issues: [], summary: '' } }; },
        clarifier: async (ctx) => { launches += 1; return { outputs: outsOf(ctx), verdict: null }; },
      },
    });
    const res = await orch.run();
    assert.equal(res.status, 'paused');
    assert.equal(orch.pauseReason, 'cost_pipeline');
    assert.ok(launches >= 3 && launches <= 4, `capped after the spend crossed 0.05, saw ${launches} launches`);
  } finally {
    await setPipelineCostLimitUsd('');
  }
});
