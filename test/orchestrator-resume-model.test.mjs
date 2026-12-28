import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { setNodeModel } from '../src/core/config.mjs';
import { getDb } from '../src/core/db.mjs';
import { SEED_TEMPLATES } from '../src/core/graph/seed-templates.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { projectKey } from '../src/core/store.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { okClarifier, outsOf, pausingOnce } from './helpers/orchestrator-runners.mjs';

useTempHome(after);

function recording(getOrch, seen) {
  const note = (ctx) => seen.models.push(ctx.claudeOpts?.model ?? null);
  const producer = pausingOnce(getOrch, seen, { session: false });
  return {
    clarifier: async (ctx) => { note(ctx); return okClarifier(ctx); },
    verifier: async (ctx) => { note(ctx); return { outputs: outsOf(ctx), verdict: { issues: [], summary: '' }, summary: '' }; },
    producer: async (ctx) => { note(ctx); return producer(ctx); },
  };
}

async function pausedRun(name, claude) {
  const dir = gitDir(name);
  const seen = { models: [] };
  let orch;
  orch = createOrchestrator({ projectDir: dir, workflowId: 'wf_default', prompt: 'demo', auto: true, claude: { mock: true, ...claude }, runners: recording(() => orch, seen) });
  const first = await orch.run();
  assert.equal(first.status, 'paused', first.error);
  return { dir, saved: readPipelineForResume(orch.getState().id) };
}

async function resumeWith(dir, saved, claude = {}) {
  const seen = { models: [], paused: true };
  let orch;
  orch = createOrchestrator({ projectDir: dir, workflowId: 'wf_default', auto: true, claude: { mock: true, ...claude }, resume: saved, runners: recording(() => orch, seen) });
  const res = await orch.resume();
  assert.equal(res.status, 'done', res.error);
  return { models: seen.models, orch };
}

test('the run-level model and effort ride the resume point, a bare resume spawns with them, and a second resume at the same time is turned away', { timeout: 120000 }, async () => {
  const { dir, saved } = await pausedRun('rmodel-keep', { model: 'claude-sonnet-5', effort: 'high' });
  assert.deepEqual(saved.resumePoint.claude, { model: 'claude-sonnet-5', effort: 'high' });
  const both = await Promise.allSettled([resumeWith(dir, saved), resumeWith(dir, saved)]);
  assert.deepEqual(both.filter((r) => r.status === 'rejected').map((r) => [r.reason.code, r.reason.rowStatus]), [['RESUME_CLAIM_LOST', 'running']]);
  const { models, orch } = both.find((r) => r.status === 'fulfilled').value;
  assert.ok(models.length > 0);
  assert.ok(models.every((m) => m === 'claude-sonnet-5'), JSON.stringify(models));
  assert.equal(orch.claude.effort, 'high');
});

test('a mock run rides the resume point, and a resume that passes no mock flag stays mock', { timeout: 120000 }, async () => {
  const { dir, saved } = await pausedRun('rmock-keep', {});
  assert.equal(saved.resumePoint.mock, true);
  const orch = createOrchestrator({ projectDir: dir, workflowId: 'wf_default', auto: true, claude: {}, resume: saved });
  assert.equal(orch.claude.mock, true, 'restored from the resume point');
  const res = await orch.resume();
  assert.equal(res.status, 'done', res.error);
});

const withPlanStep = (config) => {
  const { nodes, wires } = SEED_TEMPLATES.find((t) => t.id === 'wf_quick-fix');
  return { id: 'wf_told', name: 'Told', domain: 'coding', wires, nodes: nodes.map((n) => (n.id === 'n_plan' ? { ...n, config } : n)) };
};

test('what a person set for a run is in its saved point at each step, and still there after a second pause', { timeout: 120000 }, async () => {
  const dir = gitDir('rmodel-told');
  await writeGraphWorkflow(withPlanStep({ timeLimitMinutes: 60 }));
  await setNodeModel(dir, 'wf_told', 'n_plan', { model: 'claude-opus-5-5', effort: 'max' });
  const points = [];
  const pauseAt = async (key, opts) => {
    let orch;
    const seen = {};
    const stop = pausingOnce(() => orch, seen, { session: false });
    const step = async (ctx) => {
      if (ctx.node.key === key) { points.push(readPipelineForResume(orch.getState().id).resumePoint); return stop(ctx); }
      return { outputs: outsOf(ctx), verdict: ctx.verdict ? { issues: [], summary: '' } : null, summary: '' };
    };
    orch = createOrchestrator({ projectDir: dir, auto: true, runners: { producer: step, verifier: step, clarifier: step }, ...opts });
    const res = await (opts.resume ? orch.resume() : orch.run());
    assert.equal(res.status, 'paused', res.error);
    const saved = readPipelineForResume(orch.getState().id);
    points.push(saved.resumePoint);
    return saved;
  };
  const first = await pauseAt('implementer', {
    workflowId: 'wf_told', prompt: 'demo', claude: { mock: true, model: 'claude-sonnet-5', effort: 'high' }, overlay: { nodes: { n_plan: { model: 'claude-sonnet-5' } } },
    guardrailsId: 'normal', mcpOptOut: ['figma'], noMemory: true, nightMode: true, attachedRequirements: [{ seq: 7, title: 'Login', agreed: true }],
    prAuto: { open: 'draft' }, runSetup: '{"tags":["t1"]}', rerunOf: 'aaaa0001', startedBy: 'ada@example.com', startedBySource: 'header', tags: ['t1'],
  });
  const { project_key, prompt, guardrails_id, pr_auto, run_setup, rerun_of, started_by, started_by_source } = getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(first.row.id);
  assert.deepEqual({ project_key, prompt, guardrails_id, pr_auto, run_setup, rerun_of, started_by, started_by_source }, {
    project_key: projectKey(dir), prompt: 'demo', guardrails_id: 'normal', pr_auto: '{"open":"draft"}', run_setup: '{"tags":["t1"],"workflowId":"wf_told"}', rerun_of: 'aaaa0001', started_by: 'ada@example.com', started_by_source: 'header',
  });
  assert.deepEqual(getDb().prepare('SELECT key FROM run_tags WHERE pipeline_id = ?').all(first.row.id).map((t) => t.key), ['t1']);

  const told = {
    version: 2, workflowId: 'wf_told', claude: { model: 'claude-sonnet-5', effort: 'high' }, mock: true, runAuto: true, auto: null, night: { optIn: true, override: 'auto' },
    guardrailsId: 'normal', mcpOptOut: ['figma'], noMemory: true, memoryScope: null, attachedRequirements: [{ seq: 7, title: 'Login', agreed: true }], planVersion: 1, workspace: null,
  };
  const setOf = (point) => Object.fromEntries(Object.keys({ ...told, confirmedModels: 0 }).filter((k) => k in point).map((k) => [k, point[k]]));
  const planStep = (point) => { const { model, effort, config } = point.manifest.graph.nodes.find((n) => n.id === 'n_plan'); return { model, effort: effort || null, config }; };
  assert.deepEqual(points.map(setOf), [told, told]);
  assert.deepEqual(planStep(first.resumePoint), { model: 'claude-sonnet-5', effort: null, config: { timeLimitMinutes: 60 } }, 'no effort that was meant for the model of the project');

  points.length = 0;
  await writeGraphWorkflow(withPlanStep({ timeLimitMinutes: 90 }));
  await pauseAt('reviewer', { claude: {}, confirmModel: 'claude-fable-5-2', resume: first });
  assert.deepEqual(points.map(setOf), Array(2).fill({ ...told, confirmedModels: ['claude-fable-5-2'] }));
  assert.deepEqual(points.map(planStep), Array(2).fill({ model: 'claude-sonnet-5', effort: null, config: { timeLimitMinutes: 90 } }), 'a limit raised while the run is paused counts');
  const unchanged = ({ stepModels, checkpointRef, checkpointRefs, toolInstruction, pipelineDir }) => ({ stepModels, checkpointRef, checkpointRefs, toolInstruction, pipelineDir });
  assert.deepEqual(points.map(unchanged), Array(2).fill(unchanged(first.resumePoint)));
});
