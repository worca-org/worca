import { prepare } from './db.mjs';
import { DEMO_RUN_SQL } from './real-run.mjs';
import { fmtUsd } from '../shared/format.mjs';
import {
  pipelineCostLimitUsd, totalCostLimitUsd, costLimitResetPeriod,
  COST_RESET_PERIODS, DEFAULT_COST_RESET_PERIOD,
} from './settings.mjs';

export const REAL_RUN_HOURS = `CASE WHEN ${DEMO_RUN_SQL('p')} THEN 0 ELSE p.human_hours END`;

export { COST_RESET_PERIODS, DEFAULT_COST_RESET_PERIOD };

export function roundUsd(n) {
  return Math.round((n + Number.EPSILON) * 1e4) / 1e4;
}

export const overCapText = (spent, cap) => [spent, cap].map((usd) => fmtUsd(usd, { round: 'fixed' })).join(' >= ');

export function costWindowStart(now = new Date(), period = DEFAULT_COST_RESET_PERIOD) {
  if (period === 'weekly') {
    const sinceMonday = (now.getDay() + 6) % 7;
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - sinceMonday);
  }
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

export function costWindowEnd(now = new Date(), period = DEFAULT_COST_RESET_PERIOD) {
  const s = costWindowStart(now, period);
  return period === 'weekly'
    ? new Date(s.getFullYear(), s.getMonth(), s.getDate() + 7)
    : new Date(s.getFullYear(), s.getMonth() + 1, 1);
}

export function recordCostDelta({ pipelineId, stepKey = null, amountUsd, tsMs = Date.now() }) {
  if (!pipelineId || !Number.isFinite(amountUsd) || amountUsd <= 0) return;
  prepare('INSERT INTO cost_ledger (pipeline_id, step_key, amount_usd, ts) VALUES (?, ?, ?, ?)')
    .run(pipelineId, stepKey, amountUsd, tsMs);
}

export function windowedSpendUsd(windowStartMs) {
  const row = prepare('SELECT SUM(amount_usd) AS s FROM cost_ledger WHERE ts >= ?')
    .get(windowStartMs);
  return roundUsd(row?.s || 0);
}

export function recordAskCostDelta({ threadId, messageId = null, amountUsd,
                                     tokens = null, model = null, tsMs = Date.now() }) {
  if (!threadId || !Number.isFinite(amountUsd) || amountUsd <= 0) return;
  prepare(`INSERT INTO ask_cost_ledger (thread_id, message_id, amount_usd, tokens, model, ts)
    VALUES (?, ?, ?, ?, ?, ?)`).run(threadId, messageId, amountUsd, tokens, model, tsMs);
}

export function recordUtilityCost(kind, { costUsd, usage = null, model = null, tsMs = Date.now() } = {}) {
  if (!kind || !Number.isFinite(costUsd) || costUsd <= 0) return;
  prepare(`INSERT INTO utility_cost_ledger (kind, amount_usd, tokens_in, tokens_out, model, ts)
    VALUES (?, ?, ?, ?, ?, ?)`).run(kind, costUsd, usage?.input_tokens ?? null, usage?.output_tokens ?? null, model, tsMs);
}

export function utilityTotals(fromMs, toMs) {
  const rows = prepare(`SELECT kind, COALESCE(SUM(amount_usd), 0) AS s, COUNT(*) AS n
    FROM utility_cost_ledger WHERE ts >= ? AND ts < ? GROUP BY kind`).all(fromMs, toMs);
  const out = { naming: { usd: 0, count: 0 } };
  for (const r of rows) out[r.kind] = { usd: roundUsd(r.s || 0), count: r.n || 0 };
  return out;
}

export function askWindowedSpendUsd(fromMs, toMs = null) {
  const row = toMs == null
    ? prepare('SELECT SUM(amount_usd) AS s FROM ask_cost_ledger WHERE ts >= ?').get(fromMs)
    : prepare('SELECT SUM(amount_usd) AS s FROM ask_cost_ledger WHERE ts >= ? AND ts < ?').get(fromMs, toMs);
  return roundUsd(row?.s || 0);
}

export function recordRequirementsCostDelta({ featureSeq = 0, briefId = null, turnId = null, attachmentId = null, helperMessageId = null, amountUsd,
  model = null, tsMs = Date.now(), engine = null, step = null, costKind = 'billed', inputTokens = null, outputTokens = null }) {
  if (!featureSeq && !briefId) return;
  const unknown = costKind === 'unknown';
  if (unknown) amountUsd = 0;
  else if (!Number.isFinite(amountUsd) || amountUsd <= 0) return;
  prepare(`INSERT INTO req_cost_ledger (feature_seq, brief_id, turn_id, attachment_id, helper_message_id, amount_usd, model, ts,
      engine, step, cost_kind, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(featureSeq || 0, briefId || null, turnId, attachmentId || null, helperMessageId == null ? null : Number(helperMessageId), amountUsd, model, tsMs,
      engine || null, step || null, costKind || 'billed', Number.isFinite(inputTokens) ? inputTokens : null, Number.isFinite(outputTokens) ? outputTokens : null);
}

export function requirementsWindowedSpendUsd(fromMs, toMs = null) {
  const row = toMs == null
    ? prepare('SELECT SUM(amount_usd) AS s FROM req_cost_ledger WHERE ts >= ?').get(fromMs)
    : prepare('SELECT SUM(amount_usd) AS s FROM req_cost_ledger WHERE ts >= ? AND ts < ?').get(fromMs, toMs);
  return roundUsd(row?.s || 0);
}

export function recordDesignCostDelta({ designId, buildId = null, agentId = null, amountUsd, model = null, tsMs = Date.now() }) {
  if (!designId || !Number.isFinite(amountUsd) || amountUsd <= 0) return;
  prepare(`INSERT INTO design_cost_ledger (design_id, build_id, agent_id, amount_usd, model, ts)
    VALUES (?, ?, ?, ?, ?, ?)`).run(designId, buildId, agentId, amountUsd, model, tsMs);
}

export function designWindowedSpendUsd(fromMs, toMs = null) {
  const row = toMs == null
    ? prepare('SELECT SUM(amount_usd) AS s FROM design_cost_ledger WHERE ts >= ?').get(fromMs)
    : prepare('SELECT SUM(amount_usd) AS s FROM design_cost_ledger WHERE ts >= ? AND ts < ?').get(fromMs, toMs);
  return roundUsd(row?.s || 0);
}

export function recordTestJudgeCost({ workflowId, exampleId = null, testRunId = null, roundId = null, purpose, model = null, engine = 'claude',
  amountUsd, costKind = 'billed', tsMs = Date.now() }) {
  if (!workflowId || !purpose || !Number.isFinite(amountUsd) || amountUsd < 0) return;
  if (amountUsd === 0 && costKind !== 'unknown') return;
  prepare(`INSERT INTO wf_test_judge_ledger (workflow_id, example_id, test_run_id, round_id, purpose, model, engine, amount_usd, cost_kind, ts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(workflowId, exampleId == null ? null : Number(exampleId), testRunId == null ? null : Number(testRunId),
    roundId == null ? null : Number(roundId), purpose, model, engine || 'claude', amountUsd, costKind || 'billed', tsMs);
}

export function testJudgeWindowedSpendUsd(fromMs, toMs = null) {
  const row = toMs == null
    ? prepare('SELECT SUM(amount_usd) AS s FROM wf_test_judge_ledger WHERE ts >= ?').get(fromMs)
    : prepare('SELECT SUM(amount_usd) AS s FROM wf_test_judge_ledger WHERE ts >= ? AND ts < ?').get(fromMs, toMs);
  return roundUsd(row?.s || 0);
}

export function totalWindowSpendUsd(windowStartMs) {
  return roundUsd(windowedSpendUsd(windowStartMs) + askWindowedSpendUsd(windowStartMs)
    + requirementsWindowedSpendUsd(windowStartMs) + designWindowedSpendUsd(windowStartMs)
    + testJudgeWindowedSpendUsd(windowStartMs));
}

export function allTimeTotals() {
  const row = prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN p.total_cost_usd  > 0 THEN p.total_cost_usd  ELSE COALESCE(s.sc, 0) END), 0) AS spend,
      COALESCE(SUM(CASE WHEN p.total_active_ms > 0 THEN p.total_active_ms ELSE COALESCE(s.sa, 0) END), 0) AS active,
      COALESCE(SUM(${REAL_RUN_HOURS}), 0) AS humanHours
    FROM pipelines p
    LEFT JOIN (SELECT pipeline_id, SUM(cost_usd) sc, SUM(active_ms) sa
               FROM pipeline_steps GROUP BY pipeline_id) s ON s.pipeline_id = p.id
  `).get();
  return { spendUsd: roundUsd(row?.spend || 0), activeMs: Number(row?.active || 0), humanHours: Math.round(Number(row?.humanHours || 0) * 100) / 100 };
}

export function readCostCapOverride(pipelineId) {
  const row = prepare('SELECT cost_cap_override FROM pipelines WHERE id = ?').get(pipelineId);
  return !!row?.cost_cap_override;
}

export function setCostCapOverride(pipelineId) {
  prepare('UPDATE pipelines SET cost_cap_override = 1 WHERE id = ?').run(pipelineId);
}

export function budgetStatus(now = new Date(), { scope = null } = {}) {
  const resetPeriod = costLimitResetPeriod();
  const pipelineLimitUsd = pipelineCostLimitUsd(scope);
  const totalLimitUsd = totalCostLimitUsd();
  const windowStartMs = costWindowStart(now, resetPeriod).getTime();
  const windowEndMs = costWindowEnd(now, resetPeriod).getTime();
  const windowSpendUsd = totalWindowSpendUsd(windowStartMs);
  const blocked = totalLimitUsd != null && windowSpendUsd >= totalLimitUsd;
  return {
    pipelineLimitUsd,
    totalLimitUsd,
    resetPeriod,
    windowStartMs,
    windowEndMs,
    msUntilReset: windowEndMs - now.getTime(),
    windowSpendUsd,
    allTimeSpendUsd: roundUsd(allTimeTotals().spendUsd + askWindowedSpendUsd(0) + requirementsWindowedSpendUsd(0)
      + designWindowedSpendUsd(0) + testJudgeWindowedSpendUsd(0)),
    remainingUsd: totalLimitUsd == null ? null : Math.max(0, roundUsd(totalLimitUsd - windowSpendUsd)),
    blocked,
  };
}
