import { HINDSIGHT_NAME, HINDSIGHT_WORKFLOW_ID } from './hindsight.mjs';

export const AUTO_WORKFLOW_ID = 'wf_auto';
export const AUTO_WORKFLOW_NAME = 'Auto';
export const DEFAULT_WORKFLOW_ID = 'wf_default';
export const DEFAULT_WORKFLOW_NAME = 'Default';
export const LEAN_WORKFLOW_ID = 'wf_lean_build';
export const LEAN_WORKFLOW_NAME = 'Lean';

const caps = (on = {}) => Object.freeze({
  decidesTopology: false, needsWorkspace: false, runsAlone: false, readOnlyBranches: false,
  startsFromStoredMap: false, takesRoleSteps: false, scansRuns: false, ...on,
});
const NONE = caps();
const SCAN = { needsWorkspace: true, runsAlone: true, readOnlyBranches: true };

export const WORKFLOW_CAPABILITIES = Object.freeze({
  [AUTO_WORKFLOW_ID]: caps({ decidesTopology: true }),
  [DEFAULT_WORKFLOW_ID]: caps({ takesRoleSteps: true }),
  [HINDSIGHT_WORKFLOW_ID]: caps({ scansRuns: true, runsAlone: true }),
  wf_workspace_scan: caps(SCAN),
  wf_workspace_resynth: caps({ ...SCAN, startsFromStoredMap: true }),
});

export function capabilitiesOf(workflowId) {
  return typeof workflowId === 'string' && Object.hasOwn(WORKFLOW_CAPABILITIES, workflowId) ? WORKFLOW_CAPABILITIES[workflowId] : NONE;
}

export const NOT_SHARED_TEXT = `${HINDSIGHT_NAME} is a part of Worca. It cannot be copied or exported.`;

export const GONE_WORKFLOWS = Object.freeze({ wf_memory_defrag: 'Memory defragment is gone. Hindsight does this now.' });
export const GONE_WORKFLOW_NAMES = Object.freeze({ wf_memory_defrag: 'Memory defragment' });

export function goneWorkflowText(id) {
  return typeof id === 'string' && Object.hasOwn(GONE_WORKFLOWS, id) ? GONE_WORKFLOWS[id] : null;
}

export const GONE_AGENT_KEY = 'memoryDefragmenter';

export function goneStepText(agentKey) {
  return agentKey === GONE_AGENT_KEY ? 'The step "Memory defragment" is gone. Take it out of this workflow.' : null;
}

export const DEFRAGMENT_GONE_KIND = 'memory_defragment_gone';

export const GONE_STEP_REASON = 'gone_step';
export const GONE_STEP_ROW = 'paused, a step of its workflow is gone';
export const GONE_STEP_TEXT = 'This workflow holds Memory defragment, which is gone. Take that step out of the workflow, then switch the schedule on.';
