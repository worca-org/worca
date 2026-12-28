import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregate } from '../src/shared/team-metrics/aggregate.mjs';
import { makeRecord } from './fixtures/team-metrics/records.mjs';

const NOW = Date.parse('2026-09-16T12:00:00Z');

test('KPIs of a range, its first and last day counted in full: spend, split, success, median/P90, autonomy, review cycles, interventions, cost per run with a PR', () => {
  const recs = [
    makeRecord({ id: '1', usd: 2, result: 'done', wallMs: 100, activeMs: 80, review: 1, questions: 1, pr: { number: 5, url: 'u' } }),
    makeRecord({ id: '2', usd: 4, result: 'done', wallMs: 300, activeMs: 150, review: 2 }),
    makeRecord({ id: '3', usd: 6, result: 'failed', wallMs: 200, activeMs: 170, review: 3, pauses: 1 }),
    makeRecord({ id: '4', usd: 8, result: 'stopped', wallMs: null, activeMs: 10 }),
  ];
  const edges = ['2026-08-31T23:59:59Z', '2026-09-01T00:00:00Z', '2026-09-10T23:59:59Z', '2026-09-11T00:00:00Z'].map((startedAt, i) => makeRecord({ id: `e${i}`, startedAt, usd: 10 ** i }));
  const custom = aggregate(edges, { range: 'custom', from: '2026-09-01', to: '2026-09-10', now: NOW }).kpis;
  assert.deepEqual([custom.runs, custom.spendUsd], [2, 110]);
  assert.deepEqual(['this-month', 'last-month', 'year', 'all'].map((range) => aggregate(edges, { range, now: NOW }).kpis.spendUsd), [1110, 1, 1111, 1111]);
  const k = aggregate(recs, { range: 'all', now: NOW }).kpis;
  assert.equal(k.spendUsd, 20); assert.equal(k.runs, 4);
  assert.deepEqual([k.done, k.failed, k.stopped], [2, 1, 1]);
  assert.equal(k.successRate, 0.5);
  assert.equal(k.costPerRunUsd, 5); assert.equal(k.costPerRunMedianUsd, 4); assert.equal(k.costPerRunP90Usd, 8);
  assert.equal(k.durationMedianMs, 200);
  assert.equal(k.machineMs, 410);
  assert.equal(k.autonomy, 400 / 600);
  assert.equal(k.reviewCyclesMean, 2); assert.equal(k.convergeInOneRate, 1 / 3);
  assert.equal(k.interventionsPerRun, 0.5);
  assert.equal(k.runsWithPr, 1); assert.equal(k.costPerRunWithPrUsd, 2);
});
