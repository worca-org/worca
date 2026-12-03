// test/run-config.test.mjs
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  readConfig, setStep,
  readRunConfig, setNodeModel, setFeedbackCycles, setWireCycles, resolveRunConfig,
} from '../src/core/config.mjs';
import { getDb, _resetForTests } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';

// node:sqlite migration: run-config now lives in normalized DB tables. Each test
// isolates the DB under a throwaway WORCA_HOME and resets the singleton.
const homes = [];
const dirs = [];
async function freshHome() {
  const dir = await mkdtemp(join(tmpdir(), 'worca-cc-rc-home-'));
  homes.push(dir);
  _resetForTests();
  process.env.WORCA_HOME = dir;
  return dir;
}
async function freshProject() {
  const d = await mkdtemp(join(tmpdir(), 'worca-cc-proj-'));
  dirs.push(d);
  return d;
}
beforeEach(freshHome);
after(async () => {
  _resetForTests();
  delete process.env.WORCA_HOME;
  await Promise.all([...homes, ...dirs].map((d) => rm(d, { recursive: true, force: true })));
});

test('readRunConfig on a fresh project returns empty workflows and no active id', async () => {
  const p = await freshProject();
  const rc = await readRunConfig(p);
  assert.deepEqual(rc.workflows, {});
  assert.equal(rc.activeWorkflowId, 'wf_auto', 'D16: a fresh project starts on Auto');
  // Legacy keys still present and empty.
  assert.deepEqual(rc.steps, {});
  assert.deepEqual(rc.customModels, []);
});

test('setNodeModel persists model+effort keyed by workflowId -> nodeId', async () => {
  const p = await freshProject();
  await setNodeModel(p, 'wf_quickfix', 's1_0', { model: 'claude-opus-4-8', effort: 'high' });
  const rc = await readRunConfig(p);
  assert.deepEqual(rc.workflows.wf_quickfix.nodes.s1_0, { model: 'claude-opus-4-8', effort: 'high' });
  // Stored as a normalized row in config_workflow_nodes.
  const row = getDb().prepare(
    'SELECT effort FROM config_workflow_nodes WHERE project_key = ? AND workflow_id = ? AND node_id = ?'
  ).get(projectKey(p), 'wf_quickfix', 's1_0');
  assert.equal(row.effort, 'high');
});

test('run-config writes do NOT clobber legacy steps/customModels', async () => {
  const p = await freshProject();
  await setStep(p, 'planner', { model: 'claude-opus-4-8', effort: 'xhigh' });
  await setNodeModel(p, 'wf_x', 's0_0', { model: 'claude-sonnet-4-6', effort: 'high' });
  const cfg = await readConfig(p); // legacy reader is unchanged
  assert.deepEqual(cfg.steps.planner, { model: 'claude-opus-4-8', effort: 'xhigh' });
  const rc = await readRunConfig(p);
  assert.deepEqual(rc.steps.planner, { model: 'claude-opus-4-8', effort: 'xhigh' });
  assert.equal(rc.workflows.wf_x.nodes.s0_0.model, 'claude-sonnet-4-6');
});

test('resolveRunConfig returns the per-workflow nodes+feedbacks maps', async () => {
  const p = await freshProject();
  await setNodeModel(p, 'wf_x', 's0_0', { model: 'claude-opus-4-8', effort: 'max' });
  await setFeedbackCycles(p, 'wf_x', 'fb_0', 2);
  const resolved = await resolveRunConfig(p, 'wf_x');
  assert.deepEqual(resolved.nodes.s0_0, { model: 'claude-opus-4-8', effort: 'max' });
  assert.deepEqual(resolved.feedbacks.fb_0, { maxCycles: 2 });
  // An unconfigured workflow yields empty maps.
  assert.deepEqual(await resolveRunConfig(p, 'wf_never'), { nodes: {}, wires: {}, feedbacks: {} });
});

test('setNodeModel clears a node when model and effort are both blank', async () => {
  const p = await freshProject();
  await setNodeModel(p, 'wf_x', 's0_0', { model: 'claude-opus-4-8', effort: 'high' });
  await setNodeModel(p, 'wf_x', 's0_0', { model: '', effort: '' });
  const rc = await readRunConfig(p);
  assert.equal(rc.workflows.wf_x?.nodes?.s0_0, undefined);
});

test('setFeedbackCycles coerces to an integer >= 1 (spec §6.6 maxCycles rule)', async () => {
  const p = await freshProject();
  const cyc = async (v) => {
    await setFeedbackCycles(p, 'wf_x', 'fb_0', v);
    return (await readRunConfig(p)).workflows.wf_x.feedbacks.fb_0.maxCycles;
  };
  assert.equal(await cyc(0), 1, '0 -> 1');
  assert.equal(await cyc(-3), 1, 'negative -> 1');
  assert.equal(await cyc(2.7), 2, 'non-integer floored');
  assert.equal(await cyc(5), 5, 'a valid count is kept');
});

test('setNodeModel stores fanOut and preserves it across a model-only change', async () => {
  const p = await freshProject();
  await setNodeModel(p, 'wf_x', 's0_0', { fanOut: true });
  let rc = await resolveRunConfig(p, 'wf_x');
  assert.equal(rc.nodes.s0_0.fanOut, true);
  // model change omits fanOut -> preserved; effort reset to '' as today.
  await setNodeModel(p, 'wf_x', 's0_0', { model: 'claude-opus-4-8', effort: '' });
  rc = await resolveRunConfig(p, 'wf_x');
  assert.deepEqual(rc.nodes.s0_0, { model: 'claude-opus-4-8', fanOut: true });
  // explicit false overrides.
  await setNodeModel(p, 'wf_x', 's0_0', { fanOut: false });
  rc = await resolveRunConfig(p, 'wf_x');
  assert.equal(rc.nodes.s0_0.fanOut, false);
  // only fanOut=false keeps the node entry.
  await setNodeModel(p, 'wf_x', 's2_0', { fanOut: false });
  rc = await resolveRunConfig(p, 'wf_x');
  assert.deepEqual(rc.nodes.s2_0, { fanOut: false });
});

test('a legacy setStep does NOT wipe the run-config layer or webUiTesting (integrity)', async () => {
  const p = await freshProject();
  const key = projectKey(p);
  await setNodeModel(p, 'wf_x', 's1_0', { model: 'claude-opus-4-8', effort: 'high' });
  // seed an unknown top-level key into project_config.extra
  getDb().prepare(
    `INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra)
     VALUES (?, '{}', '[]', NULL, ?)
     ON CONFLICT(project_key) DO UPDATE SET extra = excluded.extra`
  ).run(key, JSON.stringify({ webUiTesting: { startCommand: 'npm run dev', baseUrl: 'http://localhost:5173' } }));
  await setStep(p, 'reviewer', { model: 'claude-sonnet-4-6', effort: 'high' }); // LEGACY write

  const rc = await readRunConfig(p);
  assert.deepEqual(rc.workflows.wf_x.nodes.s1_0, { model: 'claude-opus-4-8', effort: 'high' }, 'run-config survived setStep');
  assert.equal(rc.webUiTesting.startCommand, 'npm run dev', 'webUiTesting (extra) survived setStep');
  assert.deepEqual(rc.steps.reviewer, { model: 'claude-sonnet-4-6', effort: 'high' }, 'the legacy step itself was written');
});

const SHAPER_RUN_IDS = ['wf_shape', 'wf_shape_req', 'wf_shape_slice_req', 'wf_shape_verify', 'wf_shape_slice', 'wf_shape_ux', 'wf_shape_ux_req', 'wf_shape_ux_slice_req'];
const UX_IDS = ['wf_shape_ux', 'wf_shape_ux_req', 'wf_shape_ux_slice_req'];

test('resolveRunConfig: a pick under wf_shape reaches every Shaper run id', async () => {
  const p = await freshProject();
  await setNodeModel(p, 'wf_shape', 'n_plan', { model: 'claude-opus-5-5', effort: 'high' });
  await setNodeModel(p, 'wf_shape', 'n_verify', { model: 'claude-haiku-4-5' });
  for (const id of SHAPER_RUN_IDS) {
    const rc = await resolveRunConfig(p, id);
    assert.equal(rc.nodes.n_plan.model, 'claude-opus-5-5', id);
    assert.equal(rc.nodes.n_verify.model, 'claude-haiku-4-5', id);
  }
});

test('resolveRunConfig: a UX-only pick under wf_shape_ux reaches the UX ids only', async () => {
  const p = await freshProject();
  await setNodeModel(p, 'wf_shape_ux', 'n_plan', { model: 'claude-haiku-4-5' });
  for (const id of SHAPER_RUN_IDS) {
    const rc = await resolveRunConfig(p, id);
    if (UX_IDS.includes(id)) assert.equal(rc.nodes.n_plan?.model, 'claude-haiku-4-5', id);
    else assert.equal(rc.nodes.n_plan, undefined, id);
  }
});

test('resolveRunConfig: wf_shape_ux replaces a wf_shape node whole, node by node', async () => {
  const p = await freshProject();
  await setNodeModel(p, 'wf_shape', 'n_plan', { model: 'claude-opus-5-5', effort: 'max' });
  await setNodeModel(p, 'wf_shape', 'n_impl', { model: 'claude-sonnet-4-6' });
  await setNodeModel(p, 'wf_shape_ux', 'n_plan', { model: 'claude-haiku-4-5' });
  const rc = await resolveRunConfig(p, 'wf_shape_ux_req');
  assert.equal(rc.nodes.n_plan.model, 'claude-haiku-4-5');
  assert.equal(rc.nodes.n_plan.effort, undefined);
  assert.equal(rc.nodes.n_impl.model, 'claude-sonnet-4-6');
});

test('resolveRunConfig: an ordinary workflow id ignores the Shaper entry', async () => {
  const p = await freshProject();
  await setNodeModel(p, 'wf_shape', 'n_plan', { model: 'claude-opus-5-5' });
  await setNodeModel(p, 'wf_x', 'n_impl', { model: 'claude-haiku-4-5' });
  const rc = await resolveRunConfig(p, 'wf_x');
  assert.deepEqual(rc.nodes, (await readRunConfig(p)).workflows.wf_x.nodes);
  assert.equal(rc.nodes.n_plan, undefined);
});

test('resolveRunConfig: a row under the run\'s exact Shaper id stays on top; wires stay exact id', async () => {
  const p = await freshProject();
  await setNodeModel(p, 'wf_shape', 'n_impl', { model: 'claude-opus-5-5' });
  await setNodeModel(p, 'wf_shape_slice_req', 'n_impl', { model: 'claude-haiku-4-5' });
  await setWireCycles(p, 'wf_shape', 'w9', 7);
  const rc = await resolveRunConfig(p, 'wf_shape_slice_req');
  assert.equal(rc.nodes.n_impl.model, 'claude-haiku-4-5');
  assert.deepEqual(rc.wires, {});
});

test('resolveRunConfig: resolving a Shaper id writes nothing', async () => {
  const p = await freshProject();
  await setNodeModel(p, 'wf_shape', 'n_plan', { model: 'claude-opus-5-5' });
  const before = JSON.stringify((await readRunConfig(p)).workflows);
  await resolveRunConfig(p, 'wf_shape_req');
  assert.equal(JSON.stringify((await readRunConfig(p)).workflows), before);
  assert.equal((await readRunConfig(p)).workflows.wf_shape_req, undefined);
});
