// ui/public/shape/planning-step.mjs — a marked planning run's open step before its feature exists (R-po-4): the Start,
// Requirements, Prototype or Split ask as the Runs list row's `next` ({ kind: 'stop', key: 'planning', title }), the
// shape a feature row's `next` has. The title is the shared description's (describeStop), built from the same counts
// the step card paints, so the row and the card say one thing. Pure: no DOM, no fetch, no flag (the caller gates it).
import { careStepStop, requirementsStepStop, prototypeStepStop, splitStepStop } from '../../../src/shared/shape/step-stops.mjs';
import { describeStop } from '../../../src/shared/shape/stop-description.mjs';
import { applyOutlineEdits } from '../../../src/shared/shape/slices.mjs';
import { isRequirementsAsk, splitRefused, splitOpenedEdits } from './step-card.mjs';
import { agreedModel } from './requirements-body.mjs';

/** The Split as the card opens it: the asked outline plus the edits a re-ask carries (splitOpenedEdits). */
function openedOutline(plan) {
  const edits = splitOpenedEdits(plan);
  return edits.length ? applyOutlineEdits(plan.outline, edits).outline : plan.outline;
}

/** The step's stop for a marked ask, else null (an unmarked, Clarify, gate or recovery ask; a run stop belongs to a
 *  feature member, which its group row speaks for). */
function stepStop(pq) {
  if (!pq || typeof pq !== 'object' || pq.stop) return null;
  if (pq.kind === 'care') return careStepStop(pq);
  if (pq.kind === 'prototype') return pq.prototype ? prototypeStepStop(pq.prototype) : null;
  const plan = pq.plan;
  if (!plan || plan.smallRuns !== true) return null;
  if (isRequirementsAsk(pq)) {
    if (plan.error) return null;
    const { agreed, failing } = agreedModel(plan.criteria);
    return requirementsStepStop({ agreed, failing, revisable: plan.revisable === true });
  }
  if (plan.outline && Array.isArray(plan.outline.slices)) {
    const outline = openedOutline(plan);
    return splitStepStop({ n: outline.slices.length, refused: splitRefused(outline, plan.care),
      objections: (plan.challenge && plan.challenge.open) || 0, revisable: plan.revisable === true });
  }
  return null;
}

/** `{ kind: 'stop', key: 'planning', title }` for a marked planning ask, in the reader's wording; null otherwise. */
export function planningStepNext(pq, { plain = false } = {}) {
  let desc = null;
  try {
    const stop = stepStop(pq);
    desc = stop ? describeStop(stop, { plain: plain === true }) : null;
  } catch {
    return null;
  }
  return desc && typeof desc.title === 'string' && desc.title ? { kind: 'stop', key: 'planning', title: desc.title } : null;
}
