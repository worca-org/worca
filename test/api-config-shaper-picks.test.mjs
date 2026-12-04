// PATCH /api/config: a node pick for any Shaper id is stored once, under wf_shape (the pick home).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let homeDir, projectDir, srv, base, prevHome, resolveRunConfig, GRAPH_SHAPE_UX_WORKFLOW;
const JSONH = { 'Content-Type': 'application/json' };
const RUN_IDS = ['wf_shape', 'wf_shape_req', 'wf_shape_slice_req', 'wf_shape_verify', 'wf_shape_ux', 'wf_shape_ux_req', 'wf_shape_ux_slice_req'];

before(async () => {
  homeDir = tmpDir('worca-cc-shpick-');
  projectDir = tmpDir('worca-cc-shpickproj-');
  await mkdir(join(projectDir, '.git'), { recursive: true });
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  const { app } = await import('../ui/server.mjs');
  ({ resolveRunConfig } = await import('../src/core/config.mjs'));
  ({ GRAPH_SHAPE_UX_WORKFLOW } = await import('../src/core/graph/builtin-workflows.mjs'));
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  await rm(homeDir, { recursive: true, force: true });
  await rm(projectDir, { recursive: true, force: true });
});

const patch = (body) => fetch(`${base}/api/config`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ projectDir, ...body }) });
const stored = async () => (await (await fetch(`${base}/api/config?projectDir=${encodeURIComponent(projectDir)}`)).json()).config.workflows || {};

test('a UX card save lands under wf_shape and every Shaper run id resolves it', async () => {
  const r = await patch({ workflowId: 'wf_shape_ux', nodes: { n_plan: { model: 'claude-opus-5-5', effort: 'high' } } });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.config.workflows.wf_shape.nodes.n_plan.model, 'claude-opus-5-5');
  assert.ok(!j.config.workflows.wf_shape_ux || !j.config.workflows.wf_shape_ux.nodes || !j.config.workflows.wf_shape_ux.nodes.n_plan);
  for (const id of RUN_IDS) assert.equal((await resolveRunConfig(projectDir, id)).nodes.n_plan.model, 'claude-opus-5-5', id);
});

test('a wf_shape save of the Verifier node reaches the Verifier run and both variants', async () => {
  assert.equal((await patch({ workflowId: 'wf_shape', nodes: { n_verify: { model: 'claude-opus-5-5' } } })).status, 200);
  for (const id of ['wf_shape_verify', 'wf_shape', 'wf_shape_ux']) assert.equal((await resolveRunConfig(projectDir, id)).nodes.n_verify.model, 'claude-opus-5-5', id);
});

test('a UX-only node saved from wf_shape_ux lands under wf_shape and resolves for wf_shape_ux_req', async () => {
  const uxOnly = GRAPH_SHAPE_UX_WORKFLOW.nodes.find((n) => n.key === 'manualWebUiTesting').id;
  assert.equal((await patch({ workflowId: 'wf_shape_ux', nodes: { [uxOnly]: { model: 'claude-opus-5-5' } } })).status, 200);
  assert.equal((await stored()).wf_shape.nodes[uxOnly].model, 'claude-opus-5-5');
  assert.equal((await resolveRunConfig(projectDir, 'wf_shape_ux_req')).nodes[uxOnly].model, 'claude-opus-5-5');
});

test('another writer (wf_shape_slice_req) lands under wf_shape; a later wf_shape save overrides it', async () => {
  assert.equal((await patch({ workflowId: 'wf_shape_slice_req', nodes: { n_impl: { model: 'claude-opus-5-5' } } })).status, 200);
  let w = await stored();
  assert.equal(w.wf_shape.nodes.n_impl.model, 'claude-opus-5-5');
  assert.ok(!(w.wf_shape_slice_req && w.wf_shape_slice_req.nodes && w.wf_shape_slice_req.nodes.n_impl));
  assert.equal((await patch({ workflowId: 'wf_shape', nodes: { n_impl: { model: 'claude-sonnet-5-5' } } })).status, 200);
  assert.equal((await resolveRunConfig(projectDir, 'wf_shape_slice_req')).nodes.n_impl.model, 'claude-sonnet-5-5');
});

test('feedbacks and wires keep the given id', async () => {
  assert.equal((await patch({ workflowId: 'wf_shape_ux', feedbacks: { w9: { maxCycles: 2 } }, wires: { w9: { maxCycles: 2 } } })).status, 200);
  const w = await stored();
  assert.ok(w.wf_shape_ux, 'kept under wf_shape_ux');
  assert.ok(!(w.wf_shape && w.wf_shape.feedbacks && w.wf_shape.feedbacks.w9));
});

test('ordinary ids store under their own id', async () => {
  for (const id of ['wf_default', 'wf_x']) {
    assert.equal((await patch({ workflowId: id, nodes: { n_plan: { model: 'claude-sonnet-5-5' } } })).status, 200);
    assert.equal((await stored())[id].nodes.n_plan.model, 'claude-sonnet-5-5', id);
    assert.equal((await resolveRunConfig(projectDir, id)).nodes.n_plan.model, 'claude-sonnet-5-5', id);
  }
});

test('refusals are unchanged and write nothing', async () => {
  const r = await patch({ workflowId: '__proto__', nodes: { n_plan: { model: 'claude-opus-5-5' } } });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, 'invalid workflowId');
  const before = JSON.stringify(await stored());
  const bad = await patch({ workflowId: 'wf_shape_ux', nodes: { n_review: { model: 'no-such-model' } } });
  assert.equal(bad.status, 400);
  assert.equal(JSON.stringify(await stored()), before);
});
