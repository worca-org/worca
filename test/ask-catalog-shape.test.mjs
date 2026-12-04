import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCatalog, shapeWorkflow } from '../src/core/ask/catalog.mjs';
import { GRAPH_SHAPE_WORKFLOW } from '../src/core/workflows.mjs';

const SHAPE_WORKFLOW_ID = 'wf_shape';

const deps = (extra) => ({
  listProjects: async () => [],
  listWorkspaces: async () => [],
  listWorkflows: async () => [],
  loadAgentRegistry: () => ({}),
  ...extra,
});
const ids = async (extra) => (await createCatalog(deps(extra)).buildCatalog()).workflows.map((w) => w.id);

test('the Ask catalog lists wf_shape after the other built-ins', async () => {
  const got = await ids({});
  assert.equal(GRAPH_SHAPE_WORKFLOW.id, SHAPE_WORKFLOW_ID);
  assert.deepEqual(got, ['wf_default', 'wf_lean_build', 'wf_memory_defrag', SHAPE_WORKFLOW_ID]);
});

test('a saved row cannot duplicate wf_shape', async () => {
  const saved = [{ ...GRAPH_SHAPE_WORKFLOW }];
  const got = await ids({ listWorkflows: async () => saved });
  assert.equal(got.filter((i) => i === SHAPE_WORKFLOW_ID).length, 1);
});

test('takesPlan rides only a workflow whose Task step seeds the plan store', async () => {
  const graph = (seed) => ({
    id: seed ? 'wf_takes' : 'wf_plain', name: seed ? 'Takes' : 'Plain', version: 2, domain: 'coding',
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 0, config: seed ? { planStoreSeed: true } : {} },
      { id: 'n_end', kind: 'end', x: 100, y: 0, config: {} },
    ],
    wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_end', port: 'result' } }],
  });
  assert.equal(shapeWorkflow(graph(true)).takesPlan, true);
  assert.equal('takesPlan' in shapeWorkflow(graph(false)), false, 'absent, never false, when it does not take a plan');
  // planStoreSeed on a non-task node, or a string flag, does not count (workflowTakesPlan reads the graph only).
  const off = graph(false);
  assert.equal('takesPlan' in shapeWorkflow({ ...off, nodes: [...off.nodes, { id: 'n_x', kind: 'end', x: 0, y: 0, config: { planStoreSeed: true } }] }), false);
  assert.equal('takesPlan' in shapeWorkflow({ ...off, nodes: [{ ...off.nodes[0], config: { planStoreSeed: 'true' } }, off.nodes[1]] }), false);
  // A v1 row (steps, no graph) never carries it.
  assert.equal('takesPlan' in shapeWorkflow({ id: 'wf_v1', name: 'Old', steps: [], feedbacks: [] }), false);

  const cat = await createCatalog(deps({ listWorkflows: async () => [graph(true), graph(false)] })).buildCatalog();
  const by = Object.fromEntries(cat.workflows.map((w) => [w.id, w]));
  assert.equal(by.wf_takes.takesPlan, true);
  for (const id of ['wf_default', 'wf_lean_build', 'wf_memory_defrag', SHAPE_WORKFLOW_ID, 'wf_plain']) {
    assert.equal('takesPlan' in by[id], false, id);
  }
});
