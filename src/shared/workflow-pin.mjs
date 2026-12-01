// The chat's workflow pin: the pure rules shared by the server (thread route, validateProposal) and the Chat composer's
// workflow pill. A pin is optional: a chat without one behaves as before, and the assistant picks the workflow.

const PIN_ID_RE = /^[A-Za-z0-9_-]+$/;   // the server's isSafeWorkflowId pattern
const AUTO_ID = 'wf_auto';
const SAVING_CARD_TYPES = Object.freeze(['workflow', 'workflow-build']);

/** A `workflowPin` body value: null clears, a safe id pins, anything else is invalid (undefined). No length cap: a saved
 *  workflow's id is a slug of its name. */
export function pinIdShape(v) {
  if (v === null) return null;
  return typeof v === 'string' && PIN_ID_RE.test(v) ? v : undefined;
}

/** The workflows saved from a card of this thread, each once. The id sits on the block, beside the card's state. */
export function savedWorkflowIds(messages) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    const blocks = m && typeof m === 'object' && Array.isArray(m.blocks) ? m.blocks : [];
    for (const b of blocks) {
      if (!b || typeof b !== 'object' || b.kind !== 'card' || b.state !== 'saved') continue;
      if (!b.card || !SAVING_CARD_TYPES.includes(b.card.type)) continue;
      if (typeof b.workflowId === 'string' && b.workflowId && !out.includes(b.workflowId)) out.push(b.workflowId);
    }
  }
  return out;
}

/**
 * What a usable pin means for one run proposal. `requested` is the workflow the proposal names ('' = none).
 * Read top to bottom: a Shaper proposal, a Memory defragment proposal and a workflow saved from a card of this thread
 * are left alone; no named workflow takes the pin; the pin itself is accepted; any other one is a mismatch.
 * @returns {{apply:false}|{apply:true, fill:boolean}|{apply:true, mismatch:true}}
 */
export function pinDecision({ pinId, requested = '', shaped = false, defrag = false, exempt = [] } = {}) {
  if (!pinId || shaped || defrag) return { apply: false };
  if (requested && Array.isArray(exempt) && exempt.includes(requested)) return { apply: false };
  if (!requested) return { apply: true, fill: true };
  if (requested === pinId) return { apply: true, fill: false };
  return { apply: true, mismatch: true };
}

const named = (pin) => `"${pin.name}" (${pin.id})`;

/** propose_run's refusals in a pinned chat. `pin` is { id, name }. */
export const PIN_ERRORS = Object.freeze({
  mismatch: (pin, requested) => `this chat is pinned to the workflow ${named(pin)}: call propose_run with workflowId "${pin.id}" or leave workflowId out. To run "${requested}" instead, the user must change or clear the workflow pill in the composer`,
  preset: (pin, presetName, presetWorkflowId) => `the run preset "${presetName}" uses the workflow "${presetWorkflowId}", but this chat is pinned to ${named(pin)}. Tell the user to change or clear the workflow pill, or to use another preset`,
  unusable: (pin, reason) => `the workflow pinned to this chat, ${named(pin)}, cannot be used for this run: ${reason}. Tell the user to change or clear the workflow pill in the composer`,
});

/**
 * The pill's menu. `workflows` is GET /api/workflows (each row says `pinnable`); `labelOf(w)` is the caller's label.
 * @returns {Array<{kind:'caption', text:string}|{kind:'divider'}|{kind:'item', id:string|null, name:string|null, label:string, checked:boolean, disabled?:true, missing?:true}>}
 */
export function pinMenuRows(workflows, pinId, labelOf) {
  const pin = typeof pinId === 'string' && pinId ? pinId : null;
  const label = (w) => (typeof labelOf === 'function' && labelOf(w)) || w.name || w.id;
  const rows = [
    { kind: 'caption', text: 'Workflow for this chat' },
    { kind: 'item', id: null, name: null, label: 'Any workflow', checked: !pin },
    { kind: 'divider' },
    { kind: 'item', id: AUTO_ID, name: 'Auto', label: 'Auto: picks the workflow when the run starts', checked: pin === AUTO_ID },
  ];
  for (const w of Array.isArray(workflows) ? workflows : []) {
    if (!w || typeof w.id !== 'string' || !w.id || w.pinnable !== true || w.id === AUTO_ID) continue;
    rows.push({ kind: 'item', id: w.id, name: w.name || w.id, label: label(w), checked: pin === w.id });
  }
  if (pin && !rows.some((r) => r.kind === 'item' && r.id === pin)) {
    rows.push({ kind: 'item', id: pin, name: pin, label: `${pin} (missing)`, checked: true, disabled: true, missing: true });
  }
  return rows;
}

/** The pill's label from a thread payload's `workflow` ({ id, name, missing } or null). */
export function pinLabel(workflow) {
  if (!workflow || typeof workflow !== 'object' || !workflow.id) return { text: 'Any workflow', state: 'none' };
  if (workflow.missing) return { text: 'Missing workflow', state: 'missing' };
  return { text: workflow.name || workflow.id, state: 'ok' };
}
