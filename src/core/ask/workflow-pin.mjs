// The chat's workflow pin on the server: which ids can be pinned, what a stored pin resolves to, and the pin a
// propose_run call is checked against. The rule itself is pure (src/shared/workflow-pin.mjs).
import * as store from './store.mjs';
import { isSurfaceMode } from './thread-modes.mjs';
import { AUTO_WORKFLOW_ID, GRAPH_DEFAULT_WORKFLOW, LEAN_WORKFLOW_ID, assertRunnableWorkflow, isReservedWorkflowId, isSafeWorkflowId } from '../workflows.mjs';
import { savedWorkflowIds } from '../../shared/workflow-pin.mjs';
import { designIdForThread } from '../design/chat-thread.mjs';

// Reserved ids themselves, so they are named before the reserved check.
const PINNABLE_BUILTINS = Object.freeze([AUTO_WORKFLOW_ID, GRAPH_DEFAULT_WORKFLOW.id, LEAN_WORKFLOW_ID]);

/** Auto, Default, Lean and saved workflows. Never Memory defragment, the Shaper family or another reserved id. */
export function isPinnableWorkflowId(id) {
  if (PINNABLE_BUILTINS.includes(id)) return true;
  return isSafeWorkflowId(id) && !isReservedWorkflowId(id);
}

/**
 * A stored pin as the thread payload and the context line show it. A pin that cannot be pinned or no longer resolves
 * (deleted, archived, its plugin disabled) is `missing`: the chat then behaves as unpinned. Never throws.
 * @returns {Promise<null|{id:string, name:string, missing:false}|{id:string, name:null, missing:true}>}
 */
export async function resolveWorkflowPin(id, { assertRunnable = assertRunnableWorkflow } = {}) {
  if (typeof id !== 'string' || !id) return null;
  const missing = { id, name: null, missing: true };
  if (!isPinnableWorkflowId(id)) return missing;
  try {
    const wf = await assertRunnable(id, { checkGraph: false });
    return wf ? { id, name: typeof wf.name === 'string' && wf.name ? wf.name : id, missing: false } : missing;
  } catch { return missing; }
}

/**
 * The pin a proposal of this thread is checked against, read fresh on every call: the pinned id and the workflows saved
 * from this thread's own cards (never refused). Null when the thread has no usable pin: a surface chat and a chat with
 * a design show no workflow pill, so a pin stored before the design was attached is not enforced.
 * @returns {{id:string, exempt:string[]}|null}
 */
export function threadWorkflowPin(threadId, { getThread = store.getThread, listMessages = store.listMessages, designOf = designIdForThread } = {}) {
  try {
    const thread = getThread(threadId);
    const id = thread && thread.workflowPin;
    if (typeof id !== 'string' || !id || !isPinnableWorkflowId(id) || isSurfaceMode(thread.mode) || designOf(threadId)) return null;
    return { id, exempt: savedWorkflowIds(listMessages(threadId)) };
  } catch { return null; }
}
