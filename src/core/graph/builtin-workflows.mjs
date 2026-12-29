import { HINDSIGHT_NAME, HINDSIGHT_WORKFLOW_ID } from '../../shared/hindsight.mjs';
import {
  AUTO_WORKFLOW_ID, AUTO_WORKFLOW_NAME, DEFAULT_WORKFLOW_ID, DEFAULT_WORKFLOW_NAME, LEAN_WORKFLOW_ID, LEAN_WORKFLOW_NAME,
  GONE_WORKFLOWS,
} from '../../shared/workflow-capabilities.mjs';
export {
  DEFAULT_WORKFLOW_ID, LEAN_WORKFLOW_ID, LEAN_WORKFLOW_NAME, capabilitiesOf,
} from '../../shared/workflow-capabilities.mjs';
export { WORKSPACE_SCAN_DEFAULT_MODELS } from '../factory-models.mjs';

export function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

export const GRAPH_DEFAULT_WORKFLOW = deepFreeze({
  id: DEFAULT_WORKFLOW_ID,
  name: DEFAULT_WORKFLOW_NAME,
  version: 2,
  domain: 'coding',
  createdAt: '1970-01-01T00:00:00.000Z',
  updatedAt: '1970-01-01T00:00:00.000Z',
  nodes: [
    { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
    { id: 'n_clarify', kind: 'agent', key: 'clarify', x: 320, y: 200, config: {} },
    { id: 'n_plan', kind: 'agent', key: 'planner', x: 600, y: 200, config: {} },
    { id: 'n_refine', kind: 'agent', key: 'refiner', x: 880, y: 200, config: {} },
    { id: 'n_impl', kind: 'agent', key: 'implementer', x: 1160, y: 200, config: {} },
    { id: 'n_review', kind: 'agent', key: 'reviewer', x: 1440, y: 200, config: {} },
    { id: 'n_discard', kind: 'script', key: 'discardTests', x: 1720, y: 200, config: {} },
    { id: 'n_end', kind: 'end', x: 2000, y: 200, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_clarify', port: 'task' } },
    { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
    { id: 'w3', from: { node: 'n_clarify', port: 'answers' }, to: { node: 'n_plan', port: 'answers' } },
    { id: 'w4', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_refine', port: 'plan' } },
    { id: 'w5', from: { node: 'n_refine', port: 'revise' }, to: { node: 'n_refine', port: 'revise' }, config: { maxCycles: 1, onExhausted: 'clean' } },
    { id: 'w6', from: { node: 'n_refine', port: 'plan' }, to: { node: 'n_impl', port: 'plan' } },
    { id: 'w7', from: { node: 'n_refine', port: 'plan' }, to: { node: 'n_review', port: 'plan' } },
    { id: 'w8', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_review', port: 'done' } },
    { id: 'w9', from: { node: 'n_review', port: 'review' }, to: { node: 'n_impl', port: 'fix' }, config: { maxCycles: 3 } },
    { id: 'w10', from: { node: 'n_review', port: 'pass' }, to: { node: 'n_discard', port: 'done' } },
    { id: 'w_discard', from: { node: 'n_discard', port: 'pass' }, to: { node: 'n_end', port: 'result' } },
  ],
});

export const GRAPH_LEAN_WORKFLOW = deepFreeze({
  id: LEAN_WORKFLOW_ID,
  name: LEAN_WORKFLOW_NAME,
  version: 2,
  domain: 'coding',
  createdAt: '1970-01-01T00:00:00.000Z',
  updatedAt: '1970-01-01T00:00:00.000Z',
  nodes: [
    { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
    { id: 'n_clarify', kind: 'agent', key: 'clarify', x: 320, y: 200, config: {} },
    { id: 'n_plan', kind: 'agent', key: 'planner', x: 600, y: 200, config: { subagentModel: 'sonnet' } },
    { id: 'n_impl', kind: 'agent', key: 'implementer', x: 880, y: 200, config: {} },
    { id: 'n_review', kind: 'agent', key: 'reviewer', x: 1160, y: 200, config: {} },
    { id: 'n_discard', kind: 'script', key: 'discardTests', x: 1440, y: 200, config: {} },
    { id: 'n_end', kind: 'end', x: 1720, y: 200, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_clarify', port: 'task' } },
    { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
    { id: 'w3', from: { node: 'n_clarify', port: 'answers' }, to: { node: 'n_plan', port: 'answers' } },
    { id: 'w6', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_impl', port: 'plan' } },
    { id: 'w7', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_review', port: 'plan' } },
    { id: 'w8', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_review', port: 'done' } },
    { id: 'w9', from: { node: 'n_review', port: 'review' }, to: { node: 'n_impl', port: 'fix' }, config: { maxCycles: 2 } },
    { id: 'w10', from: { node: 'n_review', port: 'pass' }, to: { node: 'n_discard', port: 'done' } },
    { id: 'w_discard', from: { node: 'n_discard', port: 'pass' }, to: { node: 'n_end', port: 'result' } },
  ],
});

export { AUTO_WORKFLOW_ID, AUTO_WORKFLOW_NAME };

export const AUTO_WORKFLOW_STUB = deepFreeze({
  id: AUTO_WORKFLOW_ID,
  name: AUTO_WORKFLOW_NAME,
  version: 2,
  domain: 'coding',
  auto: true,
  createdAt: '1970-01-01T00:00:00.000Z',
  updatedAt: '1970-01-01T00:00:00.000Z',
});

export const GRAPH_HINDSIGHT_WORKFLOW = deepFreeze({
  id: HINDSIGHT_WORKFLOW_ID,
  name: HINDSIGHT_NAME,
  version: 2,
  domain: 'shared',
  codeGraph: false,
  createdAt: '1970-01-01T00:00:00.000Z',
  updatedAt: '1970-01-01T00:00:00.000Z',
  nodes: [
    { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
    { id: 'n_judge', kind: 'agent', key: 'hindsight', x: 320, y: 200, config: {} },
    { id: 'n_end', kind: 'end', x: 600, y: 200, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_judge', port: 'task' } },
    { id: 'w2', from: { node: 'n_judge', port: 'report' }, to: { node: 'n_end', port: 'result' } },
  ],
});

export const WORKSPACE_SCAN_WORKFLOW_ID = 'wf_workspace_scan';
export const WORKSPACE_SCAN_WORKFLOW_NAME = 'Workspace scan';
export const GRAPH_WORKSPACE_SCAN_WORKFLOW = deepFreeze({
  id: WORKSPACE_SCAN_WORKFLOW_ID,
  name: WORKSPACE_SCAN_WORKFLOW_NAME,
  version: 2,
  domain: 'shared',
  createdAt: '1970-01-01T00:00:00.000Z',
  updatedAt: '1970-01-01T00:00:00.000Z',
  nodes: [
    { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
    { id: 'n_extract', kind: 'script', key: 'workspaceMapExtract', x: 280, y: 200, config: {} },
    { id: 'n_scan', kind: 'agent', key: 'workspaceScanner', x: 520, y: 80, config: {} },
    { id: 'n_catalog', kind: 'script', key: 'workspaceMapCatalog', x: 760, y: 200, config: { awaitAll: true } },
    { id: 'n_usage', kind: 'agent', key: 'workspaceUsageMapper', x: 1000, y: 80, config: {} },
    { id: 'n_join', kind: 'script', key: 'workspaceMapJoin', x: 1240, y: 200, config: { awaitAll: true } },
    { id: 'n_synth', kind: 'agent', key: 'workspaceSynthesizer', x: 1480, y: 80, config: {} },
    { id: 'n_render', kind: 'script', key: 'workspaceMapRender', x: 1720, y: 200, config: { awaitAll: true } },
    { id: 'n_end', kind: 'end', x: 1960, y: 200, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_extract', port: 'task' } },
    { id: 'w2', from: { node: 'n_extract', port: 'brief' }, to: { node: 'n_scan', port: 'brief' } },
    { id: 'w3', from: { node: 'n_extract', port: 'extract' }, to: { node: 'n_catalog', port: 'extract' } },
    { id: 'w4', from: { node: 'n_scan', port: 'survey' }, to: { node: 'n_catalog', port: 'survey' } },
    { id: 'w5', from: { node: 'n_catalog', port: 'brief' }, to: { node: 'n_usage', port: 'brief' } },
    { id: 'w6', from: { node: 'n_catalog', port: 'catalog' }, to: { node: 'n_join', port: 'catalog' } },
    { id: 'w7', from: { node: 'n_usage', port: 'usage' }, to: { node: 'n_join', port: 'usage' } },
    { id: 'w8', from: { node: 'n_join', port: 'brief' }, to: { node: 'n_synth', port: 'brief' } },
    { id: 'w9', from: { node: 'n_join', port: 'map' }, to: { node: 'n_render', port: 'map' } },
    { id: 'w10', from: { node: 'n_synth', port: 'synthesis' }, to: { node: 'n_render', port: 'synthesis' } },
    { id: 'w11', from: { node: 'n_render', port: 'workspace' }, to: { node: 'n_end', port: 'result' } },
  ],
});

export const WORKSPACE_RESYNTH_WORKFLOW_ID = 'wf_workspace_resynth';
export const WORKSPACE_RESYNTH_WORKFLOW_NAME = 'Workspace re-synthesis';
export const GRAPH_WORKSPACE_RESYNTH_WORKFLOW = deepFreeze({
  id: WORKSPACE_RESYNTH_WORKFLOW_ID,
  name: WORKSPACE_RESYNTH_WORKFLOW_NAME,
  version: 2,
  domain: 'shared',
  codeGraph: false,
  createdAt: '1970-01-01T00:00:00.000Z',
  updatedAt: '1970-01-01T00:00:00.000Z',
  nodes: [
    { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
    { id: 'n_seed', kind: 'script', key: 'workspaceMapResynth', x: 280, y: 200, config: {} },
    { id: 'n_synth', kind: 'agent', key: 'workspaceSynthesizer', x: 520, y: 80, config: {} },
    { id: 'n_render', kind: 'script', key: 'workspaceMapRender', x: 760, y: 200, config: { awaitAll: true } },
    { id: 'n_end', kind: 'end', x: 1000, y: 200, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_seed', port: 'task' } },
    { id: 'w2', from: { node: 'n_seed', port: 'brief' }, to: { node: 'n_synth', port: 'brief' } },
    { id: 'w3', from: { node: 'n_seed', port: 'map' }, to: { node: 'n_render', port: 'map' } },
    { id: 'w4', from: { node: 'n_synth', port: 'synthesis' }, to: { node: 'n_render', port: 'synthesis' } },
    { id: 'w5', from: { node: 'n_render', port: 'workspace' }, to: { node: 'n_end', port: 'result' } },
  ],
});

export const PR_FIX_WORKFLOW_ID = 'wf_pr_fix';
export const PR_FIX_WORKFLOW_NAME = 'PR fix';
export const GRAPH_PR_FIX_WORKFLOW = deepFreeze({
  id: PR_FIX_WORKFLOW_ID,
  name: PR_FIX_WORKFLOW_NAME,
  version: 2,
  domain: 'coding',
  codeGraph: false,
  createdAt: '1970-01-01T00:00:00.000Z',
  updatedAt: '1970-01-01T00:00:00.000Z',
  nodes: [
    { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
    { id: 'n_impl', kind: 'agent', key: 'implementer', x: 320, y: 200, config: {} },
    { id: 'n_review', kind: 'agent', key: 'reviewer', x: 600, y: 200, config: {} },
    { id: 'n_discard', kind: 'script', key: 'discardTests', x: 880, y: 200, config: {} },
    { id: 'n_end', kind: 'end', x: 1160, y: 200, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_impl', port: 'plan' } },
    { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_review', port: 'plan' } },
    { id: 'w3', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_review', port: 'done' } },
    { id: 'w4', from: { node: 'n_review', port: 'review' }, to: { node: 'n_impl', port: 'fix' }, config: { maxCycles: 3 } },
    { id: 'w5', from: { node: 'n_review', port: 'pass' }, to: { node: 'n_discard', port: 'done' } },
    { id: 'w_discard', from: { node: 'n_discard', port: 'pass' }, to: { node: 'n_end', port: 'result' } },
  ],
});

export const RESERVED_WORKFLOW_IDS = Object.freeze([GRAPH_DEFAULT_WORKFLOW.id, LEAN_WORKFLOW_ID, AUTO_WORKFLOW_ID, HINDSIGHT_WORKFLOW_ID, WORKSPACE_SCAN_WORKFLOW_ID, PR_FIX_WORKFLOW_ID, WORKSPACE_RESYNTH_WORKFLOW_ID, ...Object.keys(GONE_WORKFLOWS)]);
export function isReservedWorkflowId(id) { return RESERVED_WORKFLOW_IDS.includes(id); }
