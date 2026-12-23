// src/shared/workflow-capabilities.mjs — the workflows the app knows by id and what each can do, for the browser, the
// server and the CLI.

/** The reserved id "the engine decides the workflow", and its name. The id is no saved row: a run resolves it to a graph
 *  before anything starts. Two plain literals side by side: the house brief reads the pair from one file. */
export const AUTO_WORKFLOW_ID = 'wf_auto';
export const AUTO_WORKFLOW_NAME = 'Auto';

const caps = (on = {}) => Object.freeze({
  decidesTopology: false, needsWorkspace: false, takesMemoryScope: false, runsAlone: false, readOnlyBranches: false, ...on,
});
const NONE = caps();
const SCAN = caps({ needsWorkspace: true, runsAlone: true, readOnlyBranches: true });

/**
 * What a built-in workflow does that no saved one does. Everything around a run asks this table and compares no id:
 *   decidesTopology   the run picks its own graph first, so there are no steps to show or tune before it starts
 *   needsWorkspace    it runs over a workspace only
 *   takesMemoryScope  the start names one memory scope, and no notes load beside it
 *   runsAlone         no MCP servers or skills from the team's sets, and no pull request at the end
 *   readOnlyBranches  it commits nothing, and the run branches go at the end
 * Only the ids with a capability are listed. builtin-workflows.mjs (src/core) owns the graphs, and src/shared cannot
 * import it: a test keeps these ids inside its reserved list.
 */
export const WORKFLOW_CAPABILITIES = Object.freeze({
  [AUTO_WORKFLOW_ID]: caps({ decidesTopology: true }),
  wf_memory_defrag: caps({ takesMemoryScope: true, runsAlone: true }),
  wf_workspace_scan: SCAN,
  wf_workspace_resynth: SCAN,
});

/** The capabilities of a workflow id; all false for a saved workflow, an unknown id or none. A request body's value may
 *  be anything: only a string names a workflow, so a one-item list never reads as the id inside it. */
export function capabilitiesOf(workflowId) {
  return typeof workflowId === 'string' && Object.hasOwn(WORKFLOW_CAPABILITIES, workflowId) ? WORKFLOW_CAPABILITIES[workflowId] : NONE;
}
