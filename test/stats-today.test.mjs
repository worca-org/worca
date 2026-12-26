import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { getStats } from '../src/core/stats.mjs';
import { recordCostDelta } from '../src/core/cost-budget.mjs';

useTempHome(after);

const NOW = new Date(2026, 7, 6, 15, 0);
const iso = (y, m, d, hh = 12, mm = 0) => new Date(y, m - 1, d, hh, mm).toISOString();
const setTimes = (id, startedIso, updatedIso) => getDb()
  .prepare('UPDATE pipelines SET started_at = ?, updated_at = ? WHERE id = ?')
  .run(startedIso, updatedIso, id);

let seeded = false;
async function seedDay() {
  if (seeded) return;
  seeded = true;
  const { id: f } = await seedPipeline('/tmp/p', { status: 'done', totalCostUsd: 1, totalActiveMs: 60000 });
  setTimes(f, iso(2026, 8, 6, 9, 0), iso(2026, 8, 6, 9, 30));
  const { id: g } = await seedPipeline('/tmp/p', { status: 'done' });
  setTimes(g, iso(2026, 8, 5, 23, 0), iso(2026, 8, 6, 0, 30));
  const { id: h } = await seedPipeline('/tmp/p', { status: 'running' });
  setTimes(h, iso(2026, 8, 6, 14, 0), iso(2026, 8, 6, 14, 5));
  const { id: i } = await seedPipeline('/tmp/p', { status: 'done' });
  setTimes(i, iso(2026, 8, 3, 8, 0), iso(2026, 8, 5, 10, 0));
  recordCostDelta({ pipelineId: f, amountUsd: 0.4, tsMs: +new Date(2026, 7, 6, 9, 15) });
  recordCostDelta({ pipelineId: g, amountUsd: 0.1, tsMs: +new Date(2026, 7, 6, 0, 10) });
  recordCostDelta({ pipelineId: i, amountUsd: 1,   tsMs: +new Date(2026, 7, 5, 10, 0) });
}

test('range=today: hour buckets through now, active attribution, yesterday prev', async () => {
  await seedDay();
  const s = getStats({ range: 'today', now: NOW });
  assert.equal(s.range, 'today');
  assert.equal(s.bucket, 'hour');
  assert.equal(s.windowStartMs, +new Date(2026, 7, 6));
  assert.equal(s.windowEndMs, +new Date(2026, 7, 7));

  assert.equal(s.totals.runs, 3);
  assert.equal(s.totals.finished, 2);
  assert.equal(s.totals.running, 1);
  assert.equal(s.totals.workedMs, 60000);
  assert.equal(s.totals.spentUsd, 0.5);

  assert.equal(s.prev.runs, 2);
  assert.equal(s.prev.finished, 2);
  assert.equal(s.prev.spentUsd, 1);

  assert.equal(s.series.length, 16);
  assert.equal(s.series[0].bucketStartMs, +new Date(2026, 7, 6, 0));
  assert.equal(s.series[15].bucketStartMs, +new Date(2026, 7, 6, 15));
  assert.equal(s.series[0].finished, 1);
  assert.equal(s.series[0].spentUsd, 0.1);
  assert.equal(s.series[9].finished, 1);
  assert.equal(s.series[9].spentUsd, 0.4);
  assert.equal(s.series[14].finished, 0);
  assert.equal(s.series.reduce((n, p) => n + p.finished, 0), s.totals.finished);
});
