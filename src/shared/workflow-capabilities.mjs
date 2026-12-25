// src/shared/workflow-capabilities.mjs — the workflows the app knows by id and what each can do, for the browser, the
// server and the CLI.

/** The ids and names of the built-in workflows the browser knows too. Plain literals side by side: the house brief reads
 *  each pair from one file. Auto ("the engine decides the workflow") is no saved row: a run resolves it to a graph before
 *  anything starts. */
export const AUTO_WORKFLOW_ID = 'wf_auto';
export const AUTO_WORKFLOW_NAME = 'Auto';
/** The workflow a start runs when it names none. */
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

/**
 * What a built-in workflow does that no saved one does. Everything around a run asks this table and compares no id:
 *   decidesTopology   the run picks its own graph first, so there are no steps to show or tune before it starts
 *   needsWorkspace    it runs over a workspace only
 *   takesMemoryScope  the start names one memory scope, and no notes load beside it
 *   runsAlone         no MCP servers or skills from the team's sets, and no pull request at the end
 *   readOnlyBranches  it commits nothing, and the run branches go at the end
 *   startsFromStoredMap  a scan that rewrites the workspace's stored map, so it needs one and reads no member again
 *   takesRoleSteps    the project's older settings per agent role (config `steps`) tune it, beside the settings per node
 * Only the ids with a capability are listed. builtin-workflows.mjs (src/core) owns the graphs, and src/shared cannot
 * import it: a test keeps these ids inside its reserved list.
 */
export const WORKFLOW_CAPABILITIES = Object.freeze({
  [AUTO_WORKFLOW_ID]: caps({ decidesTopology: true }),
  [DEFAULT_WORKFLOW_ID]: caps({ takesRoleSteps: true }),
  [MEMORY_DEFRAG_WORKFLOW_ID]: caps({ takesMemoryScope: true, runsAlone: true }),
  wf_workspace_scan: caps(SCAN),
  wf_workspace_resynth: caps({ ...SCAN, startsFromStoredMap: true }),
});

/** The capabilities of a workflow id; all false for a saved workflow, an unknown id or none. A request body's value may
 *  be anything: only a string names a workflow, so a one-item list never reads as the id inside it. */
export function capabilitiesOf(workflowId) {
  return typeof workflowId === 'string' && Object.hasOwn(WORKFLOW_CAPABILITIES, workflowId) ? WORKFLOW_CAPABILITIES[workflowId] : NONE;
}
