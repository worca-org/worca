import { deepFreeze } from './builtin-workflows.mjs';

export const BUILD_PLAN_WORKFLOW_ID = 'wf_build_plan';

export const GRAPH_BUILD_PLAN_WORKFLOW = deepFreeze({
  id: BUILD_PLAN_WORKFLOW_ID,
  name: 'Build a plan',
  version: 2,
  domain: 'coding',
  createdAt: '2026-12-03T00:00:00.000Z',
  updatedAt: '2026-12-03T00:00:00.000Z',
  nodes: [
    { id: 'n_task', kind: 'task', x: 40, y: 200, config: { planStoreSeed: true } },
    { id: 'n_decompose', kind: 'agent', key: 'decomposer', x: 320, y: 200, config: {} },
    { id: 'n_impl', kind: 'agent', key: 'implementer', x: 600, y: 200, config: {} },
    { id: 'n_review', kind: 'agent', key: 'reviewer', x: 880, y: 200, config: {} },
    { id: 'n_discard', kind: 'script', key: 'discardTests', x: 1160, y: 200, config: {} },
    { id: 'n_end', kind: 'end', x: 1440, y: 200, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_impl', port: 'plan' } },
    { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_review', port: 'plan' } },
    { id: 'w3', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_review', port: 'done' } },
    { id: 'w4', from: { node: 'n_review', port: 'review' }, to: { node: 'n_impl', port: 'fix' }, config: { maxCycles: 3 } },
    { id: 'w5', from: { node: 'n_review', port: 'pass' }, to: { node: 'n_discard', port: 'done' } },
    { id: 'w_discard', from: { node: 'n_discard', port: 'pass' }, to: { node: 'n_end', port: 'result' } },
    { id: 'w6', from: { node: 'n_task', port: 'task' }, to: { node: 'n_decompose', port: 'plan' } },
    { id: 'w7', from: { node: 'n_decompose', port: 'tasks' }, to: { node: 'n_impl', port: 'task' } },
  ],
});

export const BUILD_PLAN_SHIPPED_FINGERPRINTS = Object.freeze([]);
