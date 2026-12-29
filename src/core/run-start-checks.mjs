import { capabilitiesOf } from '../shared/workflow-capabilities.mjs';
import { budgetStatus } from './cost-budget.mjs';
import { checkTeamTotalGate } from './policy/gate.mjs';
import { readGuardrailSet } from './guardrail-store.mjs';
import { applyTagRules } from './tag-dimensions.mjs';
import { inheritedTagsAtCreation } from './scheduler.mjs';

export function checkBudget({ scheduling = false } = {}) {
  const budget = budgetStatus();
  return { budget, atLimit: budget.blocked, blocked: budget.blocked && !scheduling };
}

export async function checkTeamTotal(target, { pastTeamCap = false, reason = null, by = null, unattended = false, discover } = {}) {
  const gate = await checkTeamTotalGate(target, { pastTeamCap, reason, by, unattended, ...(discover === undefined ? {} : { discover }) });
  const { caps, code, error, policy } = gate;
  if (gate.blocked) {
    return { blocked: true, status: code === 'reason_required' ? 400 : 403, code, error, policy, needsPolicyAck: code === 'team_total', caps };
  }
  return { blocked: false, caps, ...(gate.ack ? { ack: gate.ack } : {}), ...(gate.warned ? { warned: true } : {}) };
}

export async function checkGuardrailSet(id) {
  return (await readGuardrailSet(id)) ? { ok: true } : { ok: false, id };
}

export async function checkStartTags({ projectDir = null, workspaceId = null, workflowId = null, tags, after = null, person = null }) {
  const inherits = !!after && tags === undefined;
  if (capabilitiesOf(workflowId).scansRuns) return { error: null, inherits, tags: null };
  const base = inherits ? inheritedTagsAtCreation(after) : (Array.isArray(tags) ? tags : []);
  const rules = await applyTagRules({ projectDir, workspaceId, tags: base, person });
  return { error: rules.error, inherits, tags: rules.enforced && !inherits && !rules.error ? rules.tags : null };
}
