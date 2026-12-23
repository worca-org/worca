// src/core/run-start-checks.mjs — the checks a run start and a resume ask before anything is created. Each one returns
// data only: the server and the CLI keep their own order, words, status codes and exit codes.
import { budgetStatus } from './cost-budget.mjs';
import { checkTeamTotalGate } from './policy/gate.mjs';
import { readGuardrailSet } from './guardrail-store.mjs';
import { applyTagRules } from './tag-dimensions.mjs';
import { inheritedTagsAtCreation } from './scheduler.mjs';

/**
 * The total cost limit. A schedule is never blocked: the budget window may reset before its run starts, and the start
 * asks again then. `atLimit` still tells it that the limit is reached right now.
 * @returns {{budget: object, atLimit: boolean, blocked: boolean}} `budget` is budgetStatus()
 */
export function checkBudget({ scheduling = false } = {}) {
  const budget = budgetStatus();
  return { budget, atLimit: budget.blocked, blocked: budget.blocked && !scheduling };
}

/**
 * The team's total cap. `pastTeamCap` writes down the choice to go on, once per window, and lets the run through.
 * Leave `discover` out to look for a policy nobody has read yet.
 * @param {{projectDir?: string, workspaceId?: string}} target
 * @returns {Promise<{blocked: false, caps: object, ack?: object, warned?: true}
 *   | {blocked: true, status: 400|403, code: string, error: string, policy: object, needsPolicyAck: boolean, caps: object}>}
 *   a missing reason is a bad request (400), a reached cap a refusal (403)
 */
export async function checkTeamTotal(target, { pastTeamCap = false, reason = null, by = null, unattended = false, discover } = {}) {
  const gate = await checkTeamTotalGate(target, { pastTeamCap, reason, by, unattended, ...(discover === undefined ? {} : { discover }) });
  const { caps, code, error, policy } = gate;
  if (gate.blocked) {
    return { blocked: true, status: code === 'reason_required' ? 400 : 403, code, error, policy, needsPolicyAck: code === 'team_total', caps };
  }
  return { blocked: false, caps, ...(gate.ack ? { ack: gate.ack } : {}), ...(gate.warned ? { warned: true } : {}) };
}

/** Whether a guardrail set exists: an unknown one would silently run on Permissive. */
export async function checkGuardrailSet(id) {
  return (await readGuardrailSet(id)) ? { ok: true } : { ok: false, id };
}

/**
 * The tags a team or the settings ask for. A run after another one (`after`) that names no tags takes that run's when
 * it starts: they are checked as they stand now, and never stored.
 * @returns {Promise<{error: string|null, inherits: boolean, tags: string[]|null}>} `tags` is the filled list to store,
 *   null when the caller keeps its own
 */
export async function checkStartTags({ projectDir = null, workspaceId = null, tags, after = null, person = null }) {
  const inherits = !!after && tags === undefined;
  const base = inherits ? inheritedTagsAtCreation(after) : (Array.isArray(tags) ? tags : []);
  const rules = await applyTagRules({ projectDir, workspaceId, tags: base, person });
  return { error: rules.error, inherits, tags: rules.enforced && !inherits && !rules.error ? rules.tags : null };
}
