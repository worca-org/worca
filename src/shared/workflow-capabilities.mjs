export const AUTO_WORKFLOW_ID = 'wf_auto';
export const AUTO_WORKFLOW_NAME = 'Auto';
export const DEFAULT_WORKFLOW_ID = 'wf_default';
export const DEFAULT_WORKFLOW_NAME = 'Default';
export const LEAN_WORKFLOW_ID = 'wf_lean_build';
export const LEAN_WORKFLOW_NAME = 'Lean';
export const MEMORY_DEFRAG_WORKFLOW_ID = 'wf_memory_defrag';
export const MEMORY_DEFRAG_WORKFLOW_NAME = 'Memory defragment';

const caps = (on = {}) => Object.freeze({
  decidesTopology: false, needsWorkspace: false, takesMemoryScope: false, runsAlone: false, readOnlyBranches: false,
  startsFromStoredMap: false, takesRoleSteps: false, ...on,
});
const NONE = caps();
const SCAN = { needsWorkspace: true, runsAlone: true, readOnlyBranches: true };

export const WORKFLOW_CAPABILITIES = Object.freeze({
  [AUTO_WORKFLOW_ID]: caps({ decidesTopology: true }),
  [DEFAULT_WORKFLOW_ID]: caps({ takesRoleSteps: true }),
  [MEMORY_DEFRAG_WORKFLOW_ID]: caps({ takesMemoryScope: true, runsAlone: true }),
  wf_workspace_scan: caps(SCAN),
  wf_workspace_resynth: caps({ ...SCAN, startsFromStoredMap: true }),
});

export function capabilitiesOf(workflowId) {
  return typeof workflowId === 'string' && Object.hasOwn(WORKFLOW_CAPABILITIES, workflowId) ? WORKFLOW_CAPABILITIES[workflowId] : NONE;
}
