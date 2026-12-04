// src/core/graph/build-plan-workflow.mjs
// The shipped Build a plan workflow (plan 03 C8, README S15). Seeded by schema V113 as a v2 row (INSERT OR IGNORE), so
// a user who edits or deletes it keeps their choice; refreshed on later bumps only while the stored shape is one worca
// shipped (BUILD_PLAN_SHIPPED_FINGERPRINTS), exactly like the Presentation seed.
//
//   Task (seeds the plan store) ─plan─▶ implementer ─done─▶ reviewer ─pass─▶ End
//        └──────────────────────────plan──────────────────────▲   └─review (≤3)─▶ implementer.fix
//
// The Task step's `planStoreSeed` is what makes it take a plan (src/shared/graph/takes-plan.mjs): the task document IS
// the plan, so there is no planner. The wires are wf_pr_fix's. No code outside this file and its seed lines names it.
import { deepFreeze } from './builtin-workflows.mjs';
import { presentationGraphFingerprint } from './presentation-workflow.mjs';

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
    { id: 'n_impl', kind: 'agent', key: 'implementer', x: 320, y: 200, config: {} },
    { id: 'n_review', kind: 'agent', key: 'reviewer', x: 600, y: 200, config: {} },
    { id: 'n_end', kind: 'end', x: 880, y: 200, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_impl', port: 'plan' } },
    { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_review', port: 'plan' } },
    { id: 'w3', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_review', port: 'done' } },
    { id: 'w4', from: { node: 'n_review', port: 'review' }, to: { node: 'n_impl', port: 'fix' }, config: { maxCycles: 3 } },
    { id: 'w5', from: { node: 'n_review', port: 'pass' }, to: { node: 'n_end', port: 'result' } },
  ],
});

/** Same structural fingerprint as the Presentation seed: sorted node ids + sorted wire ids. */
export const buildPlanGraphFingerprint = presentationGraphFingerprint;

/** Every shape this workflow has been SHIPPED as before the current one, newest last. Empty: the first shape is the
 *  constant above. When the shape changes, append the OUTGOING fingerprint here and bump SCHEMA_VERSION (the procedure
 *  is the one presentation-workflow.mjs documents). */
export const BUILD_PLAN_SHIPPED_FINGERPRINTS = Object.freeze([]);
