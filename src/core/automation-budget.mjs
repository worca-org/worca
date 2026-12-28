import { getDb } from './db.mjs';
import { fmtUsd } from '../shared/format.mjs';
import { DEFAULT_LIMITS } from './automations.mjs';

const LIVE_RUN_STATUSES = new Set(['starting', 'running', 'paused', 'resolving']);
const cents = (n) => Math.round(n * 100) / 100;
const usd = (n) => fmtUsd(n, { round: 'fixed' });

export const withBudget = (value) => (value === null ? {} : { monthlyBudgetUsd: value });

export function budgetActionError(action, limits) {
  const v = limits?.monthlyBudgetUsd;
  if (v === undefined || v === null || v === '') return null;
  return action === 'review' ? null : 'Monthly review budget is only for rules that review pull requests';
}

export function monthStartUtc(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

export function nextMonthStartUtc(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

export function monthSpend(rule, sinceMs) {
  const cap = rule.limits?.maxCostUsd ?? DEFAULT_LIMITS.maxCostUsd;
  const rows = getDb().prepare(`SELECT status, pipeline_id, cost_usd FROM automation_events WHERE rule_id = ?
      AND ((run_id IS NOT NULL AND COALESCE(started_at, created_at) >= ?) OR (status = 'starting' AND run_id IS NULL))`)
    .all(rule.id, new Date(sinceMs).toISOString());
  let spent = 0; let held = 0; let running = 0; let unknown = 0;
  for (const r of rows) {
    const cost = typeof r.cost_usd === 'number' && Number.isFinite(r.cost_usd) ? r.cost_usd : null;
    if (LIVE_RUN_STATUSES.has(r.status)) {
      const amount = Math.max(cost ?? 0, cap);
      spent += amount; held += amount; running += 1;
    } else if (cost !== null) spent += cost;
    else if (r.pipeline_id) { spent += cap; unknown += 1; }
  }
  return { spentUsd: cents(spent), heldUsd: cents(held), running, unknown };
}

export function budgetStatus(rule, { now = Date.now() } = {}) {
  const limitUsd = rule?.limits?.monthlyBudgetUsd;
  if (rule?.action !== 'review' || typeof limitUsd !== 'number') return null;
  const { spentUsd, heldUsd, running, unknown } = monthSpend(rule, monthStartUtc(now));
  return { spentUsd, heldUsd, running, limitUsd, unknown, reached: spentUsd >= limitUsd, resetsAt: new Date(nextMonthStartUtc(now)).toISOString() };
}

export function budgetWords(budget) {
  if (!budget) return 'Monthly review budget reached. It starts next month (UTC) or when the budget is raised';
  const recorded = cents(budget.spentUsd - (budget.heldUsd ?? 0));
  if (budget.reached && recorded < budget.limitUsd && budget.running > 0) {
    const n = budget.running;
    return `Monthly review budget held · ${usd(recorded)} spent · ${usd(budget.heldUsd)} held for ${n} running ${n === 1 ? 'review' : 'reviews'} · limit ${usd(budget.limitUsd)}. It starts when a review ends or when the budget is raised`;
  }
  return `Monthly review budget reached · ${usd(budget.spentUsd)} of ${usd(budget.limitUsd)}. It starts next month (UTC) or when the budget is raised`;
}
