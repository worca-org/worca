import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { monthSpend, budgetStatus, budgetWords, withBudget, monthStartUtc } from '../src/core/automation-budget.mjs';
import { createRule, normalizeLimits } from '../src/core/automations.mjs';

useTempHome(after, 'automation-budget-');

const T0 = Date.parse('2026-10-22T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

beforeEach(() => { getDb().exec('DELETE FROM automation_rules; DELETE FROM automation_events'); });

const REPO = 'o/r';
const reviewRule = (budget) => createRule({ projectKey: 'proj-1', projectDir: '/repo', repo: REPO, event: 'pr.opened', action: 'review', workflowId: null, now: T0,
  limits: normalizeLimits({ dailyRuns: 50, maxConcurrent: 5, maxCostUsd: 5, monthlyBudgetUsd: budget }) });
const putEvent = (r, n, over = {}) => {
  const base = { id: `ev-${n}`, via: 'poll', rule_id: r.id, project_key: r.projectKey, repo: REPO, kind: 'pr', number: n, subject: `pr:${REPO}#${n}`,
    status: 'done', run_id: `run-x${n}`, pipeline_id: `pipe-x${n}`, cost_usd: null, started_at: iso(T0), created_at: iso(T0), updated_at: iso(T0) };
  const row = { ...base, ...over };
  const cols = Object.keys(row);
  getDb().prepare(`INSERT INTO automation_events (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(row));
};

test('monthSpend: live rows add to heldUsd and running', () => {
  const r = reviewRule(100);
  putEvent(r, 1, { status: 'running', cost_usd: 1 });
  putEvent(r, 2, { status: 'running', cost_usd: 9 });
  putEvent(r, 3, { cost_usd: 2.5 });
  assert.deepEqual(monthSpend(r, monthStartUtc(T0)), { spentUsd: 5 + 9 + 2.5, heldUsd: 14, running: 2, unknown: 0 });
});

test('budgetStatus: carries heldUsd and running; reached keeps its meaning', () => {
  const r = reviewRule(10);
  putEvent(r, 1, { status: 'running', cost_usd: 0 });
  putEvent(r, 2, { cost_usd: 6 });
  assert.deepEqual(budgetStatus(r, { now: T0 }), { spentUsd: 11, heldUsd: 5, running: 1, limitUsd: 10, unknown: 0, reached: true, resetsAt: '2026-11-01T00:00:00.000Z' });
});

test('budgetWords: held by running reviews names spent, held, limit and "starts when a review ends"; reached by recorded cost stays as it is', () => {
  const base = { limitUsd: 35, unknown: 0, reached: true };
  assert.equal(budgetWords({ ...base, spentUsd: 40, heldUsd: 10, running: 2 }),
    'Monthly review budget held · $30.00 spent · $10.00 held for 2 running reviews · limit $35.00. It starts when a review ends or when the budget is raised');
  assert.match(budgetWords({ ...base, spentUsd: 38, heldUsd: 5, running: 1 }), /held for 1 running review ·/);
  assert.equal(budgetWords({ ...base, limitUsd: 50, spentUsd: 52.1, heldUsd: 0, running: 0 }),
    'Monthly review budget reached · $52.10 of $50.00. It starts next month (UTC) or when the budget is raised');
  assert.equal(budgetWords({ ...base, limitUsd: 50, spentUsd: 55, heldUsd: 5, running: 1 }),
    'Monthly review budget reached · $55.00 of $50.00. It starts next month (UTC) or when the budget is raised');
  assert.equal(budgetWords(null), 'Monthly review budget reached. It starts next month (UTC) or when the budget is raised');
});

test('withBudget: null adds nothing, a number adds the field', () => {
  assert.deepEqual(withBudget(null), {});
  assert.deepEqual(withBudget(12.5), { monthlyBudgetUsd: 12.5 });
  assert.equal('monthlyBudgetUsd' in normalizeLimits({}), false);
});

test('resolve attempts count in the month, and a resolving one holds the cap', async () => {
  const { createRule } = await import('../src/core/automations.mjs');
  const { getDb } = await import('../src/core/db.mjs');
  const { monthSpend } = await import('../src/core/automation-budget.mjs');
  const rule = createRule({ projectKey: 'pb', projectDir: '/repo', repo: 'o/r', event: 'pr.opened', action: 'review', workflowId: 'wf_review', now: Date.now() });
  const at = new Date().toISOString();
  const ins = (id, status, cost) => getDb().prepare(`INSERT INTO automation_events (id, rule_id, project_key, repo, subject, kind, number, action, via, status, started_at, run_id, cost_usd, created_at, updated_at)
      VALUES (?,?,?,?,?,'pr',1,'resolve','poll',?,?, 'run-x', ?, ?, ?)`).run(id, rule.id, rule.projectKey, 'o/r', `resolve:${id}`, status, at, cost, at, at);
  ins('aev_r1', 'done', 1.5);
  assert.equal(monthSpend(rule, Date.now() - 60_000).spentUsd, 1.5);
  ins('aev_r2', 'resolving', 0.5);
  const held = monthSpend(rule, Date.now() - 60_000);
  assert.equal(held.running, 1);
  assert.equal(held.heldUsd, 5);
});
