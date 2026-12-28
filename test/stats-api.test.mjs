import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { budgetWindowSavings, getStats } from '../src/core/stats.mjs';
import { recordCostDelta, recordAskCostDelta } from '../src/core/cost-budget.mjs';
import { app, _testing } from '../ui/server.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const { runs } = _testing.ctx;

useTempHome(after);

let sandboxHome;
const prevEnv = {};
before(async () => {
  sandboxHome = tmpDir('worca-cost-');
  for (const k of ['HOME', 'USERPROFILE']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE']) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await rm(sandboxHome, { recursive: true, force: true });
});

let srv, base;
before(async () => {
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  runs.clear();
});

const NOW = new Date(2026, 7, 6, 15, 0);
const iso = (y, m, d, hh = 12) => new Date(y, m - 1, d, hh).toISOString();
const setStarted = (id, isoTs) =>
  getDb().prepare('UPDATE pipelines SET started_at = ? WHERE id = ?').run(isoTs, id);
const setPr = (id, state) => getDb().prepare(
  "UPDATE pipelines SET pr_url = 'https://github.com/o/r/pull/1', pr_state = ? WHERE id = ?")
  .run(state, id);
const archive = (id) => getDb().prepare(
  'UPDATE pipelines SET archived_at = ? WHERE id = ?').run(new Date().toISOString(), id);

async function seedWorld() {
  const { id: a } = await seedPipeline('/tmp/p', { status: 'done', totalCostUsd: 1, totalActiveMs: 60000, humanHours: 12.5 });
  setStarted(a, iso(2026, 8, 3)); setPr(a, 'MERGED'); archive(a);
  const { id: b } = await seedPipeline('/tmp/p', { status: 'stopped' }); setStarted(b, iso(2026, 8, 4));
  const { id: c } = await seedPipeline('/tmp/p', { status: 'error' });   setStarted(c, iso(2026, 8, 5));
  const { id: d } = await seedPipeline('/tmp/p', { status: 'done', totalCostUsd: 2, humanHours: 4 });
  setStarted(d, iso(2026, 7, 28)); setPr(d, 'OPEN');
  const { id: e } = await seedPipeline('/tmp/p', { status: 'interrupted' }); setStarted(e, iso(2026, 8, 3));
  recordCostDelta({ pipelineId: a, amountUsd: 0.5,  tsMs: +new Date(2026, 7, 3, 10) });
  recordCostDelta({ pipelineId: b, amountUsd: 0.25, tsMs: +new Date(2026, 7, 5, 10) });
  recordCostDelta({ pipelineId: d, amountUsd: 2,    tsMs: +new Date(2026, 6, 28, 10) });
  recordAskCostDelta({ threadId: 'ask_aaaaaaaa', messageId: 'askm_00000001', amountUsd: 0.10,
    tokens: 1000, model: 'claude-opus-5-5', tsMs: +new Date(2026, 7, 3, 11) });
  recordAskCostDelta({ threadId: 'ask_aaaaaaaa', messageId: 'askm_00000002', amountUsd: 0.05,
    tokens: 500, model: 'claude-opus-5-5', tsMs: +new Date(2026, 7, 5, 11) });
  recordAskCostDelta({ threadId: 'ask_bbbbbbbb', messageId: 'askm_00000003', amountUsd: 0.25,
    tokens: 2000, model: 'claude-haiku-4-5', tsMs: +new Date(2026, 7, 4, 11) });
  recordAskCostDelta({ threadId: 'ask_aaaaaaaa', messageId: 'askm_00000004', amountUsd: 0.20,
    tokens: 800, model: 'claude-opus-5-5', tsMs: +new Date(2026, 6, 30, 11) });
  recordAskCostDelta({ threadId: 'ask_cccccccc', messageId: 'askm_00000005', amountUsd: 1,
    tokens: 900, model: 'claude-opus-5-5', tsMs: +new Date(2026, 6, 28, 11) });
  const { id: f } = await seedPipeline('/tmp/p', { status: 'done', totalCostUsd: 5 });
  setStarted(f, iso(2026, 9, 15));
}

test('range=week: cohort totals incl. archived; ledger money; prev window; daily zero-filled series; a workflow test counts for the limit only', async () => {
  await seedWorld();
  const s = getStats({ range: 'week', now: NOW });
  assert.equal(s.bucket, 'day');
  assert.equal(s.windowStartMs, +new Date(2026, 7, 3));
  assert.equal(s.totals.runs, 4);
  assert.equal(s.totals.finished, 1);
  assert.equal(s.totals.stopped, 1);
  assert.equal(s.totals.failed, 1);
  assert.equal(s.totals.paused, 1);
  assert.equal(s.totals.prsOpened, 1);
  assert.equal(s.totals.prsMerged, 1);
  assert.equal(s.totals.spentUsd, 1.15);
  assert.equal(s.totals.pipelineSpendUsd, 0.75);
  assert.deepEqual(s.totals.ask, { spendUsd: 0.4, sessions: 2, turns: 3 });
  assert.equal(s.prev.runs, 1);
  assert.equal(s.prev.spentUsd, 3.2);
  assert.equal(s.prev.pipelineSpendUsd, 2);
  assert.deepEqual(s.prev.ask, { spendUsd: 1.2, sessions: 2, turns: 2 });
  assert.equal(s.prev.prsOpened, 1);
  assert.equal(s.series.length, 4);
  assert.equal(s.series[0].bucketStartMs, +new Date(2026, 7, 3));
  assert.equal(s.series[0].spentUsd, 0.6);
  assert.equal(s.series[0].finished, 1);
  assert.equal(s.series[1].spentUsd, 0.25);
  assert.equal(s.series[1].finished, 0);
  assert.equal(s.series[1].stopped, 1);
  assert.equal(s.series[2].spentUsd, 0.3);
  assert.ok('budget' in s);

  const saved = (windowSpendUsd) => budgetWindowSavings({ windowStartMs: +new Date(2026, 7, 1), windowEndMs: +new Date(2026, 8, 1), windowSpendUsd });
  const [savings, { budget, ...stats }] = [saved(1.35), getStats({ range: 'week', now: NOW })];
  const { id: tried } = await seedPipeline('/tmp/p', { status: 'done', totalCostUsd: 3, totalActiveMs: 60000, humanHours: 9 });
  setStarted(tried, iso(2026, 8, 4));
  getDb().prepare('UPDATE pipelines SET is_test = 1 WHERE id = ?').run(tried);
  recordCostDelta({ pipelineId: tried, amountUsd: 3, tsMs: +new Date(2026, 7, 4, 10) });
  assert.ok(savings.windowSavedUsd > 0);
  assert.deepEqual(saved(4.35), savings);
  const { budget: later, ...same } = getStats({ range: 'week', now: NOW });
  assert.deepEqual(same, stats);
});

