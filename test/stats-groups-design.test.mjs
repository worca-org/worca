import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { getStats } from '../src/core/stats.mjs';
import { recordCostDelta, recordAskCostDelta, recordRequirementsCostDelta, recordDesignCostDelta, roundUsd } from '../src/core/cost-budget.mjs';
import { insertRunTags } from '../src/core/run-tags-store.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let sandboxHome; const prevEnv = {};
before(async () => {
  sandboxHome = tmpDir('worca-statsgd-');
  for (const k of ['HOME', 'USERPROFILE']) { prevEnv[k] = process.env[k]; process.env[k] = sandboxHome; }
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE']) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true });
});

const NOW = new Date(2026, 8, 10, 12);
const at = (m, d, hh = 12) => +new Date(2026, m - 1, d, hh);
const iso = (m, d, hh = 12) => new Date(2026, m - 1, d, hh).toISOString();
const sum = (rows) => roundUsd(rows.reduce((a, r) => a + r.spentUsd, 0));

before(async () => {
  const { id } = await seedPipeline('/tmp/p', { status: 'done' });
  getDb().prepare('UPDATE pipelines SET started_at = ?, started_by = ? WHERE id = ?').run(iso(8, 3), 'alice', id);
  insertRunTags(id, ['client:acme']);
  recordCostDelta({ pipelineId: id, amountUsd: 2, tsMs: at(8, 3) });
  recordAskCostDelta({ threadId: 't1', messageId: 'm1', amountUsd: 0.75, tokens: 10, model: 'x', tsMs: at(8, 20) });
  recordRequirementsCostDelta({ featureSeq: 1, turnId: 1, amountUsd: 0.5, tsMs: at(8, 10) });
  recordRequirementsCostDelta({ featureSeq: 2, turnId: 2, amountUsd: 0.25, tsMs: at(8, 11) });
  recordDesignCostDelta({ designId: 'd_a', amountUsd: 0.25, tsMs: at(8, 10) });
  recordDesignCostDelta({ designId: 'd_a', amountUsd: 0.25, tsMs: at(8, 10, 13) });
  recordDesignCostDelta({ designId: 'd_b', amountUsd: 0.25, tsMs: at(8, 11) });
});

const ON = { designEnabled: true, requirementsEnabled: true };

test('unfiltered: Spent carries Design spend; every group table has a Design row last that reconciles', () => {
  const s = getStats({ ...ON, range: 'lastMonth', now: NOW, groupBy: 'tag:client', tagKeys: ['client'] });
  assert.deepEqual(s.totals.design, { spendUsd: 0.75, designs: 2 });
  assert.equal(s.totals.spentUsd, 4.25);
  const row = s.groups.rows.at(-1);
  assert.deepEqual([row.kind, row.label, row.spentUsd, row.designs, row.runs], ['design', 'Design', 0.75, 2, 0]);
  assert.equal(sum(s.groups.rows), s.totals.spentUsd);
  assert.equal(s.groups.rows.find((r) => r.kind === 'value').spentUsd, 2);
  for (const t of s.tagGroups) assert.equal(sum(t.rows), s.totals.spentUsd, t.key);
  assert.equal(roundUsd(s.series.reduce((a, b) => a + b.spentUsd, 0)), s.totals.spentUsd);
});

