import { pipelineCostLimitUsd, totalCostLimitUsd, costLimitResetPeriod, readSettings } from '../settings.mjs';
import { totalWindowSpendUsd, costWindowStart, overCapText } from '../cost-budget.mjs';
import { projectKey } from '../store.mjs';
import { resolveProjectPolicy, resolveWorkspacePolicy } from './sync.mjs';
import { fieldsForRun, effectiveCap } from './effective.mjs';
import { readTotalAck, setTotalAck, hasPipelineOverride, writePolicyState, cleanReason } from './state.mjs';

export async function teamCapsForTarget({ projectDir = null, workspaceId = null } = {}, { discover = 'if-missing' } = {}) {
  const scope = workspaceId ? null : projectDir;
  let r = null;
  try {
    r = workspaceId ? await resolveWorkspacePolicy(workspaceId, { discover }) : projectDir ? await resolveProjectPolicy(projectDir, { discover }) : null;
  } catch { r = null; }
  if (!r || !r.ok) return { policy: null, fields: {}, pipeline: effectiveCap({ local: pipelineCostLimitUsd(scope) }), total: effectiveCap({ local: totalCostLimitUsd() }), period: costLimitResetPeriod() };
  const fields = fieldsForRun(r.doc, { workspaceRun: !!workspaceId });
  const stored = readSettings().costLimitResetPeriod;
  const teamPeriod = fields['cost.resetPeriod']?.value;
  const period = stored === 'weekly' || stored === 'monthly' ? stored : (teamPeriod === 'weekly' || teamPeriod === 'monthly' ? teamPeriod : costLimitResetPeriod());
  return {
    policy: { home: r.home, homeDir: r.homeDir, sha: r.sha, delegated: r.delegated, from: r.from },
    fields,
    pipeline: effectiveCap({ local: pipelineCostLimitUsd(scope), team: fields['cost.pipelineLimitUsd'] || null }),
    total: effectiveCap({ local: totalCostLimitUsd(), team: fields['cost.totalLimitUsd'] || null }),
    period,
  };
}

const personOf = (by) => (typeof by === 'string' && by.trim() && by !== 'local' ? by.trim() : null);

export async function checkTeamTotalGate(target, { pastTeamCap = false, reason = null, unattended = false, now = new Date(), by = null, discover = 'if-missing' } = {}) {
  const caps = await teamCapsForTarget(target, { discover });
  const { total, policy, period } = caps;
  if (!policy || total.binding !== 'team' || total.cap == null) return { blocked: false, caps };
  const windowStartMs = costWindowStart(now, period).getTime();
  const spent = totalWindowSpendUsd(windowStartMs);
  if (spent < total.cap) return { blocked: false, caps };
  const team = total.team;
  const ackKey = projectKey(policy.homeDir);
  const w = period === 'weekly' ? 'week' : 'month';
  const detail = { home: policy.home, cap: total.cap, spent, period, window: w, windowStartMs, requireReason: !!team.requireReason, onBreach: team.onBreach || 'pause' };
  if (readTotalAck(ackKey, policy.home, windowStartMs)) return { blocked: false, caps, acked: true };
  if ((team.onBreach || 'pause') === 'warn' || unattended) return { blocked: false, caps, warned: true };
  if (pastTeamCap) {
    const clean = cleanReason(reason);
    if (team.requireReason && !clean) return { blocked: true, caps, code: 'reason_required', error: `the team policy on ${policy.home} requires a reason to continue past its total cap`, policy: detail };
    const ack = setTotalAck(ackKey, policy.home, windowStartMs, { reason: clean, ...(personOf(by) ? { by: personOf(by) } : {}) });
    return { blocked: false, caps, ack };
  }
  return { blocked: true, caps, code: 'team_total', error: `team total cap reached (${overCapText(spent, total.cap)} this ${w}, ${policy.home})`, policy: detail };
}

export function checkTeamPipelineGate(caps, { pipelineId, spentSoFar = 0, pastTeamCap = false, reason = null, unattended = false, by = null } = {}) {
  const { pipeline, policy } = caps;
  // Why: Checked also when the local cap is tighter: continuing past that one must not skip the team cap.
  const team = pipeline?.team && pipeline.team.kind === 'soft' ? pipeline.team : null;
  if (!policy || !team) return { blocked: false };
  if (spentSoFar < team.value) return { blocked: false };
  if (hasPipelineOverride(pipelineId)) return { blocked: false, overridden: true };
  const detail = { home: policy.home, cap: team.value, spent: spentSoFar, requireReason: !!team.requireReason, onBreach: team.onBreach || 'pause' };
  if ((team.onBreach || 'pause') === 'warn' || unattended) return { blocked: false, warned: true };
  if (pastTeamCap) {
    const clean = cleanReason(reason);
    if (team.requireReason && !clean) return { blocked: true, code: 'reason_required', error: `the team policy on ${policy.home} requires a reason to continue past its cost cap`, policy: detail };
    writePolicyState(pipelineId, { home: policy.home, sha: policy.sha, overrides: ['pipeline'], ...(clean ? { reason: clean } : {}), ...(personOf(by) ? { overriddenBy: personOf(by) } : {}) });
    return { blocked: false, overridden: true, fresh: true, reason: clean || null };
  }
  return { blocked: true, code: 'team_pipeline', error: `team cost cap reached (${overCapText(spentSoFar, team.value)}, ${policy.home})`, policy: detail };
}
