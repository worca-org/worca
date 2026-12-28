import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { resetWorkflowConfig, setNodeModel, setWireCycles } from '../src/core/config.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { writeGraphWorkflow, resolveGraph } from '../src/core/workflows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const projectDir = tmpDir('worca-cc-rg-');
const REG = () => loadAgentRegistry(undefined, { userAgentsDir: null });
const GRAPH = (over = {}) => ({
  name: 'RG', domain: 'coding',
  nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_plan', kind: 'agent', key: 'planner', x: 300, y: 0, config: { model: 'tpl-model', effort: 'high' } },
    { id: 'n_impl', kind: 'agent', key: 'implementer', x: 600, y: 0, config: {} },
    { id: 'n_rev', kind: 'agent', key: 'reviewer', x: 900, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 1200, y: 0, config: {} }],
  wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
    { id: 'w2', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_impl', port: 'plan' } },
    { id: 'w3', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_rev', port: 'plan' } },
    { id: 'w4', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_rev', port: 'done' } },
    { id: 'w5', from: { node: 'n_rev', port: 'review' }, to: { node: 'n_impl', port: 'fix' }, config: { maxCycles: 4 } },
    { id: 'w6', from: { node: 'n_rev', port: 'pass' }, to: { node: 'n_end', port: 'result' } }],
  ...over,
});

test('what is picked for one run wins over the project, the project over the workflow, for every setting of a step and for the limit of a loop; an effort never goes over to another model', async () => {
  const picks = [{ model: 'claude-opus-5-5', effort: 'high', fanOut: false, askQuestions: false, subagentModel: 'opus' }, { model: 'claude-sonnet-5-5', effort: 'medium', fanOut: true, askQuestions: true, subagentModel: 'sonnet' }];
  const { id } = await writeGraphWorkflow({ ...GRAPH(), id: 'wf_levels' });
  const seen = async (opts) => {
    const { nodes: { n_plan: n }, wires } = await resolveGraph(projectDir, id, REG(), undefined, opts);
    return { model: n.model, effort: n.effort, fanOut: n.fanOut, askQuestions: n.askQuestions, subagentModel: n.subagentModel, maxCycles: wires.w5.maxCycles };
  };
  for (const [low, high] of [picks, [...picks].reverse()]) {
    const base = GRAPH();
    await writeGraphWorkflow({ ...base, id, nodes: base.nodes.map((n) => (n.id === 'n_plan' ? { ...n, config: low } : n)) });
    await resetWorkflowConfig(projectDir, id);
    assert.deepEqual(await seen(), { ...low, maxCycles: 4 });
    await setNodeModel(projectDir, id, 'n_plan', high);
    await setWireCycles(projectDir, id, 'w5', 2);
    assert.deepEqual(await seen(), { ...high, maxCycles: 2 });
    assert.deepEqual(await seen({ overlay: { nodes: { n_plan: low }, wires: { w5: { maxCycles: 7 } } } }), { ...low, maxCycles: 7 });
  }

  const { id: other } = await writeGraphWorkflow({ ...GRAPH(), id: 'wf_rg2' });
  await setNodeModel(projectDir, other, 'n_plan', { model: 'claude-opus-5-5' });
  const g = await resolveGraph(projectDir, other, REG());
  assert.equal(g.nodes.n_plan.model, 'claude-opus-5-5');
  assert.equal(g.nodes.n_plan.effort, undefined, 'the template effort belonged to the template model');
  await setNodeModel(projectDir, other, 'n_plan', { model: 'claude-opus-5-5', effort: 'max' });
  assert.equal((await resolveGraph(projectDir, other, REG())).nodes.n_plan.effort, 'max');
});

