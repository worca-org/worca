import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);

import { existsSync } from 'node:fs';
import { rm, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as macrotask } from 'node:timers/promises';
import { before } from 'node:test';
import { SEED_TEMPLATES } from '../src/core/graph/seed-templates.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { readPipelineForResume, artifactPaths, readPipelineExtras } from '../src/core/artifacts.mjs';
import { setPipelineCostLimitUsd, addGlobalModel } from '../src/core/settings.mjs';
import { BOOKEND_EXECUTION_IDS } from '../src/shared/graph/constants.mjs';
import { formatGateHeader } from '../src/cli/render.mjs';
import { runScratchDir } from '../src/core/run-manifest.mjs';
import { outsOf } from './helpers/orchestrator-runners.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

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

test('the graph default runs end to end: End bound, ledger keyed by executionId, bookend rows round-trip the DB, preflight stays open through setup, no phase events', { timeout: 120000 }, async () => {
  const dir = gitDir();
  const orch = createOrchestrator({
    projectDir: dir, workflowId: 'wf_default', prompt: 'demo task',
    claude: { mock: true }, auto: true,
  });
  const execs = [];
  orch.on('exec', (e) => execs.push(e));

  const events = [];
  for (const name of ['exec', 'phase']) orch.on(name, (p) => events.push({ name, ...p }));
  const seen = {};
  const spy = (name) => {
    const real = orch[name].bind(orch);
    orch[name] = async (...a) => {
      const out = await real(...a);
      const row = orch.state.steps.find((s) => s.key === 'x:preflight:1');
      seen[name] = { status: row?.status, ticking: row?.runningSince != null, stage: orch.state.setupStage };
      return out;
    };
  };
  for (const name of ['_setupRunRoot', '_buildWorktreeGraph', '_mountMemory']) spy(name);
  let firstNode = null;
  orch.on('exec', (e) => {
    if (firstNode || e.executionId === 'x:preflight:1' || e.status !== 'start') return;
    const row = orch.state.steps.find((s) => s.key === 'x:preflight:1');
    firstNode = { status: row?.status, stage: orch.state.setupStage };
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);

  await checkRows([
    { name: 'the graph default runs end to end under mock and reaches the End card', run: () => {
      const st = orch.getState();
      assert.equal(st.engine, 2);
      assert.equal(st.endReached, true, 'the End card was bound');
      assert.ok(st.result, 'state.result carries the End payload');
      assert.deepEqual(st.warnings, []);
      const rows = st.steps.filter((x) => String(x.key).startsWith('x:') && !BOOKEND_EXECUTION_IDS.includes(x.key));
      assert.ok(rows.length > 0);
      for (const s of rows) {
        assert.equal(s.key, s.executionId);
        assert.ok(/^x:[A-Za-z0-9_-]+:\d+(:[A-Za-z0-9_-]+)?$/.test(s.key), `bad executionId ${s.key}`);
        assert.equal(s.stepIndex, null);
        assert.ok(['done', 'error', 'paused', 'stopped'].includes(s.status), `${s.key} ended ${s.status}`);
      }
      const started = execs.filter((e) => e.status === 'start' && e.agentKey);
      assert.ok(started.length >= 7, `expected >= 7 agent executions, got ${started.length}`);
      assert.equal(orch.getState().status, 'done');
    } },
    { name: 'bookends are exec rows carrying an executionId, and no phase event is emitted', run: async () => {
      assert.equal(events.some((e) => e.name === 'phase'), false, 'the shim is gone');
      const pre = events.find((e) => e.executionId === 'x:preflight:1');
      const done = events.find((e) => e.executionId === 'x:done:1');
      assert.ok(pre && done, 'both bookends arrive as exec events');
      assert.deepEqual([pre.nodeId, pre.kind, pre.ordinal, pre.agentKey], ['preflight', 'cycle', 1, null]);
      assert.deepEqual(pre.trigger, { wireIds: [], freshPorts: [] });

      const live = orch.getState();
      for (const id of ['x:preflight:1', 'x:done:1']) {
        const row = live.steps.find((s) => s.key === id);
        assert.ok(row, `the ledger keeps ${id}`);
        assert.equal(row.executionId, id, `${id} carries its executionId`);
        assert.equal(row.kind, 'cycle');
        assert.equal(row.agentKey, null);
      }
      const rehydrated = readPipelineForResume(live.id).steps
        ?? (await import('../src/core/artifacts.mjs')).readPipeline(live.id).steps;
      for (const id of ['x:preflight:1', 'x:done:1']) {
        const row = (rehydrated || []).find((s) => s.key === id);
        assert.ok(row, `${id} round-tripped`);
        assert.equal(row.executionId, id, `${id} kept execution_id through the DB`);
      }
    } },
    { name: 'the preflight bookend stays open through the whole setup and names each stage', run: () => {
      assert.deepEqual(seen._setupRunRoot, { status: 'start', ticking: true, stage: 'Creating the worktree' });
      assert.deepEqual(seen._buildWorktreeGraph, { status: 'start', ticking: true, stage: 'Building the knowledge graph' });
      assert.deepEqual(seen._mountMemory, { status: 'start', ticking: true, stage: 'Preparing the agents' });
      assert.deepEqual(firstNode, { status: 'done', stage: null }, 'the first node starts after preflight closed');
    } },
  ]);
});

test('the ledger is one row per execution, and every loop closes at ordinal 2', { timeout: 120000 }, async () => {
  await seedGraphs();
  const dir = gitDir('ledger');
  const orch = createOrchestrator({
    projectDir: dir, workflowId: 'wf_full', prompt: 'demo', claude: { mock: true }, auto: true,
  });
  await orch.run();
  const st = orch.getState();
  const keys = st.steps.map((s) => s.key);
  assert.equal(new Set(keys).size, keys.length, 'no duplicate ledger keys');
  const byNode = new Map();
  for (const s of st.steps.filter((x) => x.kind === 'cycle' && x.agentKey)) {
    byNode.set(s.nodeId, Math.max(byNode.get(s.nodeId) || 0, s.ordinal));
  }
  assert.ok([...byNode.values()].some((n) => n >= 2), 'at least one node re-fired');
  assert.ok([...byNode.values()].every((n) => n <= 3), `a loop overran: ${JSON.stringify([...byNode])}`);
  const slices = st.steps.filter((x) => x.kind === 'task');
  assert.ok(slices.length >= 2, 'the decomposer fanned the implementer out');
  for (const s of slices) {
    assert.ok(s.parentExecutionId && s.taskId && s.key === `${s.parentExecutionId}:${s.taskId}`);
    assert.ok(Number.isInteger(s.taskIndex) && Number.isInteger(s.taskTotal));
  }
  const wires = new Map((st.stepper.graph.wires || []).map((w) => [w.id, w]));
  for (const [wireId, n] of Object.entries(st.wireDeliveries)) {
    const max = wires.get(wireId)?.maxCycles;
    if (max != null) assert.ok(n <= max, `${wireId} delivered ${n} > ${max}`);
    assert.ok(n <= 1, `${wireId} delivered ${n} times (loops close at ordinal 2)`);
  }
});

test('E9: _syncSchedulerState mirrors the scheduler\'s scope notices onto state, as copies', async () => {
  const { GraphOrchestrator } = await import('../src/core/orchestrator.mjs');
  const notices = [{ nodeId: 'n_impl', executionId: 'x', count: 1, expectedCount: 0, cross: false, notable: [{ path: '/etc/hosts', tool: 'Read' }] }];
  const fake = { state: { warnings: [], scopeNotices: [] }, _pickWarnings: [] };
  GraphOrchestrator.prototype._syncSchedulerState.call(fake, { getState: () => ({ warnings: [], scopeNotices: notices }) });
  assert.deepEqual(fake.state.scopeNotices, notices);
  assert.notEqual(fake.state.scopeNotices[0].notable, notices[0].notable, 'a copy, not the scheduler\'s own list');
});

test('progressFacts records the decomposition size and the latest review pass', { timeout: 120000 }, async () => {
  await seedGraphs();
  const orch = createOrchestrator({
    projectDir: gitDir('pfacts'), workflowId: 'wf_full', prompt: 'demo', claude: { mock: true }, auto: true,
  });
  await orch.run();
  const st = orch.getState();
  const facts = st.progressFacts;
  assert.ok(facts, 'state.progressFacts exists');
  const parents = new Map();
  for (const s of st.steps.filter((x) => x.kind === 'task')) {
    parents.set(s.parentExecutionId, (parents.get(s.parentExecutionId) || 0) + 1);
  }
  const totals = Object.values(facts.tasks);
  assert.ok(totals.length >= 1 && totals.every((n) => Number.isInteger(n) && n >= 2), JSON.stringify(facts.tasks));
  assert.equal(Math.max(...totals), Math.max(...parents.values()), 'the fact is the decomposition size');
  const reviews = Object.values(facts.reviews);
  assert.ok(reviews.length >= 1, JSON.stringify(facts.reviews));
  for (const r of reviews) {
    assert.ok(Number.isInteger(r.pass) && r.pass >= 1);
    assert.ok(Number.isInteger(r.blocking) && r.blocking >= 0);
  }
  assert.ok(reviews.some((r) => r.pass >= 2 && r.blocking === 0), `latest pass is clean: ${JSON.stringify(facts.reviews)}`);
  const stored = readPipelineExtras(orch.pipeline.id).reviews;
  const blockingOf = (v) => (v.issues || []).filter((i) => ['critical', 'major'].includes(String(i.severity).toLowerCase())).length;
  for (const r of reviews) {
    assert.ok(stored.some((v) => v.cycle === r.pass && blockingOf(v) === r.blocking),
      `fact ${JSON.stringify(r)} matches a stored verdict: ${JSON.stringify(stored.map((v) => [v.kind, v.cycle, blockingOf(v)]))}`);
  }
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
  assert.match(g.id, /^gate-[A-Za-z0-9_-]+-\d+$/, 'ask id is gate-<wireId>-<deliveryNo>');
  assert.equal(g.kind, 'gate');
  assert.equal(g.wireId, 'w5', 'the gate names its wire');
  assert.ok(g.nodeId, 'the gate names the SOURCE node');
  assert.ok(g.executionId, 'and the execution that produced the verdict');
  assert.ok(Array.isArray(g.issues) && g.issues.length > 0, 'the gate carries the blocking issues');
  const impl = orch.getState().steps.filter((s) => s.agentKey === 'implementer').map((s) => s.ordinal);
  assert.deepEqual(impl, [1, 2], '"another" bought exactly one more implementer cycle');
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

test('a stopped run waits for a step that still works until its engine is surely killed, however long that is set to take', { timeout: 60000 }, async (t) => {
  const tpl = SEED_TEMPLATES.find((x) => x.id === 'wf_quick-fix');
  const wires = tpl.wires.map((w) => (w.to.node === 'n_impl' && w.to.port === 'plan' ? { ...w, from: { node: 'n_task', port: 'task' } } : w));
  await writeGraphWorkflow({ ...tpl, id: 'wf_side_by_side', name: 'Side by side', wires });
  const working = Promise.withResolvers();
  const otherEnded = Promise.withResolvers();
  const turns = async () => { for (let i = 0; i < 20; i++) await macrotask(); };
  let waits = null;
  const producer = async (ctx) => {
    if (ctx.nodeId === 'n_plan') { await working.promise; orch.stop(); throw ctx.signal.reason; }
    working.resolve();
    await otherEnded.promise;
    await turns();
    t.mock.timers.tick(20000);
    await turns();
    waits = orch._scheduler !== null;
    t.mock.timers.reset();
    return { outputs: outsOf(ctx), verdict: null, summary: 'late' };
  };
  const orch = createOrchestrator({ projectDir: gitDir('stop-grace'), workflowId: 'wf_side_by_side', prompt: 'demo', claude: { mock: true }, auto: true, runners: { producer } });
  orch.on('exec', (e) => {
    if (e.nodeId !== 'n_plan' || e.status !== 'error') return;
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    otherEnded.resolve();
  });
  await withEnv({ WORCA_SIGKILL_GRACE_MS: '20000' }, async () => assert.equal((await orch.run()).status, 'stopped'));
  assert.equal(waits, true);
});

test('every step finds the temp folder it is told to use, even when the step before it removed it', { timeout: 60000 }, async () => {
  await seedGraphs();
  const found = [];
  const orch = createOrchestrator({
    projectDir: gitDir('scratch'), workflowId: 'wf_quick-fix', prompt: 'demo', claude: { mock: true }, auto: true,
    runners: { producer: async (ctx) => {
      found.push(existsSync(runScratchDir(ctx.runRoot)));
      await rm(runScratchDir(ctx.runRoot), { recursive: true });
      return { outputs: outsOf(ctx), verdict: null, summary: 'x' };
    } },
  });
  assert.equal((await orch.run()).status, 'done');
  assert.ok(found.length > 1);
  assert.ok(found.every(Boolean), JSON.stringify(found));
});

test('stop mid-run keeps the partial diff and leaves no resume point', { timeout: 120000 }, async () => {
  await seedGraphs();
  const dir = gitDir('gstop');
  let orch;
  orch = createOrchestrator({
    projectDir: dir, workflowId: 'wf_default', prompt: 'demo', auto: true, claude: { mock: true },
    runners: {
      producer: async (ctx) => {
        await writeFile(join(ctx.projectDir, 'touched.txt'), 'x');
        queueMicrotask(() => orch.stop());
        return new Promise((_r, rej) => {
          const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); };
          if (ctx.signal.aborted) onAbort(); else ctx.signal.addEventListener('abort', onAbort, { once: true });
        });
      },
      verifier: async (ctx) => ({ outputs: outsOf(ctx), verdict: { issues: [], summary: '' } }),
      clarifier: async (ctx) => ({ outputs: outsOf(ctx), verdict: null }),
    },
  });
  const res = await orch.run();
  assert.equal(res.status, 'stopped');
  assert.equal(orch.getState().resumePoint, null, 'a stopped run is not resumable');
  const saved = readPipelineForResume(orch.getState().id);
  assert.equal(saved.row.status, 'stopped');
  assert.equal(saved.resumePoint, null);
  assert.ok(saved.steps.some((s) => String(s.key).startsWith('x:') && (s.status === 'stopped' || s.status === 'error')));
});

test('the End-bound result is recorded as an artifact', { timeout: 120000 }, async () => {
  await seedGraphs();
  const dir = gitDir('gend');
  const orch = createOrchestrator({
    projectDir: dir, workflowId: 'wf_default', prompt: 'demo', claude: { mock: true }, auto: true,
  });
  const arts = [];
  orch.on('artifact', (a) => arts.push(a));
  await orch.run();
  const st = orch.getState();
  if (st.result?.path) {
    const hit = arts.find((a) => a.kind === 'result' && a.path === st.result.path);
    assert.ok(hit, 'the End-bound path was recorded');
    assert.ok(hit.nodeId && hit.executionId, 'the artifact event carries its node + execution attribution');
  } else {
    assert.equal(st.result.type, 'void', 'a void End binds no path (the graph default ends on reviewer.pass)');
  }
  const plans = arts.filter((a) => a.kind === 'plan');
  assert.ok(plans.length >= 2, 'planner + refiner plans');
  assert.ok(plans.every((a) => a.nodeId && a.executionId && a.port));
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
    assert.ok(orch.getState().steps.some((s) => s.status === 'paused'), 'the gated execution is a paused row');
  } finally {
    await setPipelineCostLimitUsd('');
  }
});

const TWO_REVIEWERS = {
  id: 'wf_tworev', name: 'Two reviewers', domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
    { id: 'n_plan', kind: 'agent', key: 'planner', x: 340, y: 200, config: {} },
    { id: 'n_impl', kind: 'agent', key: 'implementer', x: 640, y: 200, config: {} },
    { id: 'n_rev1', kind: 'agent', key: 'reviewer', x: 940, y: 100, config: {} },
    { id: 'n_rev2', kind: 'agent', key: 'reviewer', x: 940, y: 320, config: {} },
    { id: 'n_end', kind: 'end', x: 1240, y: 200, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
    { id: 'w2', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_impl', port: 'plan' } },
    { id: 'w3', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_rev1', port: 'plan' } },
    { id: 'w4', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_rev2', port: 'plan' } },
    { id: 'w5', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_rev1', port: 'done' } },
    { id: 'w6', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_rev2', port: 'done' } },
    { id: 'w7', from: { node: 'n_rev1', port: 'pass' }, to: { node: 'n_end', port: 'result' } },
  ],
};

test('two cards on one agent key keep their project-store reviews apart', { timeout: 120000 }, async () => {
  await writeGraphWorkflow(TWO_REVIEWERS);
  const dir = gitDir('tworev');
  const orch = createOrchestrator({
    projectDir: dir, workflowId: 'wf_tworev', prompt: 'demo', claude: { mock: true }, auto: true,
  });
  const arts = [];
  orch.on('artifact', (a) => arts.push(a));
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  const stepIds = orch.getState().steps.filter((s) => s.agentKey === 'reviewer').map((s) => s.nodeId).sort();
  assert.deepEqual(stepIds, ['n_rev1', 'n_rev2']);
  const reviewed = arts.filter((a) => a.kind === 'review').map((a) => a.path);
  assert.equal(reviewed.length, 2, 'two review artifacts were published');
  assert.equal(new Set(reviewed).size, 2, `the two tokens must name different files: ${JSON.stringify(reviewed)}`);
  const files = (await readdir(artifactPaths(dir).reviews)).sort();
  assert.equal(files.length, 2, `both persisted reviews must survive; got ${JSON.stringify(files)}`);
  assert.ok(files.some((f) => f.endsWith('-n_rev1-impl-review.md')), JSON.stringify(files));
  assert.ok(files.some((f) => f.endsWith('-n_rev2-impl-review.md')), JSON.stringify(files));
});

async function seedStubbornFull(id) {
  const full = SEED_TEMPLATES.find((t) => t.id === 'wf_full');
  const wires = full.wires.map((w) => (w.id === 'w12' ? { ...w, config: { ...(w.config || {}), maxCycles: 1 } } : w));
  await writeGraphWorkflow({ id, name: 'Full stubborn', domain: full.domain, nodes: full.nodes, wires });
}
let blockerNo = 0;
const STUBBORN_RUNNERS = {
  producer: async (ctx) => ({ summary: `${ctx.node.id} ok`, outputs: outsOf(ctx), verdict: null }),
  clarifier: async (ctx) => ({ summary: 'clarified', outputs: outsOf(ctx), questions: [], answers: [] }),
  verifier: async (ctx) => ({
    summary: `${ctx.node.id} blocked`,
    outputs: outsOf(ctx),
    verdict: { issues: [{ severity: 'critical', title: `blocker #${++blockerNo} from ${ctx.node.id}` }], summary: '' },
  }),
};

test('every hold on one wire mints its OWN ask id; the delivery number rides the payload', { timeout: 120000 }, async () => {
  await seedStubbornFull('wf_stubborn_ids');
  const orch = createOrchestrator({
    projectDir: gitDir('gateids'), workflowId: 'wf_stubborn_ids', prompt: 'demo', claude: { mock: true }, auto: true,
    runners: STUBBORN_RUNNERS,
  });
  const asks = [];
  orch.on('question', (q) => { if (q.kind === 'gate') asks.push(q); });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  const w12 = asks.filter((a) => a.wireId === 'w12');
  assert.equal(w12.length, 3, 'the spent wire held three times');
  assert.equal(new Set(w12.map((a) => a.id)).size, 3, `three holds, three ids: ${w12.map((a) => a.id).join(' ')}`);
  assert.deepEqual(w12.map((a) => a.id), ['gate-w12-1', 'gate-w12-1-h2', 'gate-w12-1-h3']);
  assert.deepEqual(w12.map((a) => a.holdNo), [1, 2, 3]);
  assert.deepEqual(w12.map((a) => a.deliveryNo), [1, 1, 1], 'the CYCLE number is the same for all three');
  assert.equal(new Set(w12.map((a) => a.executionId)).size, 3, 'three distinct source executions');
  const man = orch.getState().stepper;
  for (const a of w12) {
    assert.equal(formatGateHeader(a, man), '? Loop gate · Review Implementation → OR  1/1 cycles used');
  }
});

test('a replayed previous-hold id no longer resolves the CURRENT hold', { timeout: 120000 }, async () => {
  await seedStubbornFull('wf_stubborn_stale');
  const orch = createOrchestrator({
    projectDir: gitDir('gatestale'), workflowId: 'wf_stubborn_stale', prompt: 'demo', claude: { mock: true }, auto: false,
    runners: STUBBORN_RUNNERS,
  });
  const replays = [];
  let prev = null;
  orch.on('question', (q) => {
    setImmediate(() => {
      if (prev) replays.push({ at: q.id, stale: prev.id, accepted: orch.answer(prev.id, prev.payload) });
      prev = { id: q.id, payload: q.kind === 'gate' ? { decision: 'continue' } : { answers: [] } };
      orch.answer(q.id, prev.payload);
    });
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  const gateReplays = replays.filter((r) => /^gate-w12-/.test(r.at) && /^gate-w12-/.test(r.stale));
  assert.ok(gateReplays.length >= 2, `two later holds on w12: ${JSON.stringify(replays)}`);
  assert.deepEqual(gateReplays.map((r) => r.accepted), gateReplays.map(() => false),
    'a stale id must never resolve a hold the user has not seen');
});

test('a verdict that was never written leaves NO reviews row', { timeout: 120000 }, async () => {
  const mkRunners = (missing) => ({
    producer: async (ctx) => ({ summary: `${ctx.node.id} ok`, outputs: outsOf(ctx), verdict: null }),
    clarifier: async (ctx) => ({ summary: 'clarified', outputs: outsOf(ctx), questions: [], answers: [] }),
    verifier: async (ctx) => ({
      summary: `${ctx.node.id} looked`,
      outputs: outsOf(ctx),
      verdict: missing ? { issues: [], summary: '', missing: true } : { issues: [], summary: 'all good' },
    }),
  });
  const run = async (missing, tag) => {
    const orch = createOrchestrator({
      projectDir: gitDir(tag), workflowId: 'wf_quick-fix', prompt: 'demo', claude: { mock: true },
      auto: true, runners: mkRunners(missing),
    });
    const res = await orch.run();
    assert.equal(res.status, 'done', res.error);
    return readPipelineExtras(orch.pipeline.id).reviews;
  };
  const written = await run(false, 'revrow');
  assert.ok(written.length >= 1, `a real verdict IS persisted: ${JSON.stringify(written)}`);
  const phantom = await run(true, 'revnorow');
  assert.deepEqual(phantom, [], 'a verdict nobody wrote must not render as a clean review');
});

test('dispatch stamps endpointRouted from the effective model (global fallback included)', { timeout: 120000 }, async () => {
  await seedGraphs();
  await addGlobalModel({ id: 'ds-stable', env: { ANTHROPIC_BASE_URL: 'https://gw.example' } });
  const seen = [];
  const grab = (ctx) => { seen.push([ctx.node.key, ctx.node.endpointRouted]); };
  const runners = {
    producer: async (ctx) => { grab(ctx); return { outputs: outsOf(ctx), verdict: null }; },
    verifier: async (ctx) => { grab(ctx); return { outputs: outsOf(ctx), verdict: { issues: [], summary: '' } }; },
    clarifier: async (ctx) => { grab(ctx); return { outputs: outsOf(ctx), verdict: null }; },
  };
  const routed = createOrchestrator({
    projectDir: gitDir('grouted'), workflowId: 'wf_default', prompt: 'demo', auto: true,
    claude: { mock: true, model: 'ds-stable' }, runners,
  });
  const res = await routed.run();
  assert.equal(res.status, 'done', res.error);
  assert.ok(seen.length > 0, 'agents ran');
  assert.ok(seen.every(([, r]) => r === true), `every node routed: ${JSON.stringify(seen)}`);

  seen.length = 0;
  const plain = createOrchestrator({
    projectDir: gitDir('gplain'), workflowId: 'wf_default', prompt: 'demo', auto: true,
    claude: { mock: true }, runners,
  });
  assert.equal((await plain.run()).status, 'done');
  assert.ok(seen.length > 0 && seen.every(([, r]) => r === false), 'no model configured -> not routed');
});
