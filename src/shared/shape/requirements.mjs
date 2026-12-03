// src/shared/shape/requirements.mjs — Shaper's requirements stage: the perspective a criterion id belongs to, a slice
// run's roles, when a run takes the stage and how many review rounds Care asks for. Pure and browser-safe.
import { perspectivesFor } from './perspectives.mjs';
import { CARE_DEFAULT, CARE_POSITIONS } from './feature-record.mjs';
import { CRITERION_ID_RE } from '../review/coverage.mjs';
import { requirementPrefixes } from '../review/role-review.mjs';

// The prefixes, the asks and the provider moved to src/shared/review/role-review.mjs (plan 08, 08-1).
export { requirementPrefixes };
export { REQUIREMENT_PREFIX, REQUIREMENT_MAX_PER_PERSPECTIVE, requirementsAsks, REQUIREMENTS_ROLE_CHECKLIST } from '../review/role-review.mjs';

/** The perspective a criterion id belongs to (`R-sec-2` is `security`); null for an unknown prefix or a malformed id.
 *  `R-comp-n` is Compliance's only under small runs. */
export function criterionPerspective(id, { smallRuns = false } = {}) {
  if (typeof id !== 'string' || !CRITERION_ID_RE.test(id)) return null;
  const prefix = id.split('-')[1];
  const prefixes = requirementPrefixes({ smallRuns });
  return Object.keys(prefixes).find((key) => prefixes[key] === prefix) || null;
}

/** Small runs C2 (D2): a slice run's roles, Product plus the perspective of each requirement id it owns, deduplicated,
 *  in perspective order (Compliance after DevOps, as under small runs). Unknown ids add nothing. */
export function runRolesOf(ids) {
  const owned = new Set(['product']);
  for (const id of Array.isArray(ids) ? ids : []) {
    const key = criterionPerspective(id, { smallRuns: true });
    if (key) owned.add(key);
  }
  return perspectivesFor({ smallRuns: true }).map((p) => p.key).filter((k) => owned.has(k));
}

/** A run takes the requirements stage only for a medium or large task, and never as a slice ticket.
 *  s3 (D13): a Changes run after ship (`requirementsFirst`) takes it too, a follow-up slice included. */
export function shapeRequirementsEligible(shape) {
  if (!shape) return false;
  if (shape.requirementsFirst === true) return true;
  return (shape.size === 'medium' || shape.size === 'large') && shape.slice === undefined;
}

/** The most requirement review rounds Care can ask for (Thorough). */
export const REQUIREMENT_ROUNDS_MAX = 3;

/** How many requirement review rounds a Care position runs, and by which roles (perspective keys). Lean: one round by
 *  the lead's role plus Product; Balanced: one round by every picked role; Thorough: up to REQUIREMENT_ROUNDS_MAX
 *  rounds by every picked role, stopping early on a clean round. An unknown position reads as the default (Balanced).
 *  @param {string} position @param {{picked?:string[], lead?:string|null}} [opts]
 *  @returns {{rounds:number, roles:string[]}} */
export function requirementRoundPlan(position, { picked = [], lead = null } = {}) {
  const pos = CARE_POSITIONS.includes(position) ? position : CARE_DEFAULT.position;
  const all = Array.isArray(picked) ? [...picked] : [];
  if (pos === 'lean') return { rounds: 1, roles: [...new Set([lead || 'product', 'product'])] };
  if (pos === 'thorough') return { rounds: REQUIREMENT_ROUNDS_MAX, roles: all };
  return { rounds: 1, roles: all };
}
