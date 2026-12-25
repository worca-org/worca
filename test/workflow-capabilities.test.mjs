// test/workflow-capabilities.test.mjs
// What a workflow can do is one table (src/shared/workflow-capabilities.mjs), read by the browser, the server and the
// engine. The table cannot import the built-in graphs, so this file keeps the two in step.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import * as shared from '../src/shared/workflow-capabilities.mjs';
import * as builtin from '../src/core/graph/builtin-workflows.mjs';

const home = useTempHome(after);
const { capabilitiesOf } = shared;
const NONE = { decidesTopology: false, needsWorkspace: false, takesMemoryScope: false, runsAlone: false, readOnlyBranches: false,
  startsFromStoredMap: false, takesRoleSteps: false };
const SCAN = { ...NONE, needsWorkspace: true, runsAlone: true, readOnlyBranches: true };

test('each built-in workflow has the capabilities its run needs, and every other id has none', () => {
  const expected = {
    [builtin.GRAPH_DEFAULT_WORKFLOW.id]: { ...NONE, takesRoleSteps: true },
    [builtin.LEAN_WORKFLOW_ID]: NONE,
    [builtin.PR_FIX_WORKFLOW_ID]: NONE,
    [builtin.AUTO_WORKFLOW_ID]: { ...NONE, decidesTopology: true },
    [builtin.MEMORY_DEFRAG_WORKFLOW_ID]: { ...NONE, takesMemoryScope: true, runsAlone: true },
    [builtin.WORKSPACE_SCAN_WORKFLOW_ID]: SCAN,
    [builtin.WORKSPACE_RESYNTH_WORKFLOW_ID]: { ...SCAN, startsFromStoredMap: true },
  };
  assert.deepEqual(Object.keys(expected).sort(), [...builtin.RESERVED_WORKFLOW_IDS].sort(), 'a new built-in workflow says here what it can do');
  for (const [id, caps] of Object.entries(expected)) assert.deepEqual({ ...capabilitiesOf(id) }, caps, id);
  // A saved workflow, no id at all, and names every object carries.
  for (const id of ['wf_mine', '', undefined, null, 'constructor', '__proto__', 'toString']) assert.deepEqual({ ...capabilitiesOf(id) }, NONE, String(id));
});

test('only a string names a workflow: a request body can hold anything', () => {
  // A list of one id reads as that id where a property name is wanted, and an object without a usable toString throws there.
  for (const id of [['wf_memory_defrag'], ['wf_auto'], { toString: 0 }, 0, true]) assert.deepEqual({ ...capabilitiesOf(id) }, NONE);
});

test('the table names reserved ids only, and no caller can change it', () => {
  const ids = Object.keys(shared.WORKFLOW_CAPABILITIES);
  assert.ok(ids.length, 'the table is not empty');
  for (const id of ids) assert.ok(builtin.RESERVED_WORKFLOW_IDS.includes(id), `${id} is a built-in workflow`);
  for (const id of ['wf_auto', 'wf_mine']) {
    assert.throws(() => { capabilitiesOf(id).runsAlone = true; }, TypeError, id);
    assert.equal(capabilitiesOf(id).runsAlone, false, id);
  }
});

test('the engine reads the same table, and each id and name the browser holds is the one of its graph', () => {
  assert.equal(builtin.capabilitiesOf, capabilitiesOf);
  for (const [graph, id, name] of [
    [builtin.AUTO_WORKFLOW_STUB, shared.AUTO_WORKFLOW_ID, shared.AUTO_WORKFLOW_NAME],
    [builtin.GRAPH_DEFAULT_WORKFLOW, shared.DEFAULT_WORKFLOW_ID, shared.DEFAULT_WORKFLOW_NAME],
    [builtin.GRAPH_LEAN_WORKFLOW, shared.LEAN_WORKFLOW_ID, shared.LEAN_WORKFLOW_NAME],
    [builtin.GRAPH_MEMORY_DEFRAG_WORKFLOW, shared.MEMORY_DEFRAG_WORKFLOW_ID, shared.MEMORY_DEFRAG_WORKFLOW_NAME],
  ]) assert.deepEqual([graph.id, graph.name], [id, name]);
});

test('a capability never becomes a field of a graph the API sends', () => {
  for (const [name, graph] of Object.entries(builtin)) {
    if (!/^(GRAPH_|AUTO_WORKFLOW_STUB)/.test(name)) continue;
    for (const key of Object.keys(NONE)) assert.ok(!(key in graph), `${name}.${key}`);
  }
});

test('a preset of a workflow that decides its own steps keeps no step picks, and refuses the ones it is sent', async () => {
  const prev = Object.fromEntries(['HOME', 'USERPROFILE'].map((k) => [k, process.env[k]]));
  process.env.HOME = home; process.env.USERPROFILE = home;
  const { server } = await import('../ui/server.mjs');
  try {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const save = async (setup) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/presets`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Any', setup, basis: {} }) });
      return { status: res.status, ...(await res.json()) };
    };
    const auto = await save({ workflowId: 'wf_auto' });
    assert.equal(auto.status, 201, JSON.stringify(auto));
    assert.equal(auto.preset.setup.workflowId, 'wf_auto');
    assert.equal('overlay' in auto.preset.setup, false);
    const picked = await save({ workflowId: 'wf_auto', overlay: { nodes: { n_plan: { model: 'claude-sonnet-5' } } } });
    assert.equal(picked.status, 400);
    assert.match(picked.error, /Auto picks its agents and their models when the run starts/);
  } finally {
    await new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
