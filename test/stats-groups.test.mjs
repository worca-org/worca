import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { getStats } from '../src/core/stats.mjs';
import { recordCostDelta, recordAskCostDelta, roundUsd } from '../src/core/cost-budget.mjs';
import { insertRunTags } from '../src/core/run-tags-store.mjs';
import { createCostReport } from '../ui/public/cost-report.mjs';
import { DEFAULT_FMT } from '../ui/public/stats-view.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let sandboxHome; const prevEnv = {};
before(async () => {
  sandboxHome = tmpDir('worca-statsg-');
  for (const k of ['HOME', 'USERPROFILE']) { prevEnv[k] = process.env[k]; process.env[k] = sandboxHome; }
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE']) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true });
});

const NOW = new Date(2026, 8, 10, 12);
const at = (m, d, hh = 12) => +new Date(2026, m - 1, d, hh);
const iso = (m, d, hh = 12) => new Date(2026, m - 1, d, hh).toISOString();
const setRun = (id, startedIso, by = null) =>
  getDb().prepare('UPDATE pipelines SET started_at = ?, started_by = ? WHERE id = ?').run(startedIso, by, id);

let acme, globex, untagged, straddle;
before(async () => {
  ({ id: acme } = await seedPipeline('/tmp/p', { status: 'done' }));
  setRun(acme, iso(8, 3), 'alice'); insertRunTags(acme, ['client:acme', 'spike']);
  ({ id: globex } = await seedPipeline('/tmp/p', { status: 'error' }));
  setRun(globex, iso(8, 5), 'bob'); insertRunTags(globex, ['client:globex']);
  ({ id: untagged } = await seedPipeline('/tmp/p', { status: 'stopped' }));
  setRun(untagged, iso(8, 7), null);
  ({ id: straddle } = await seedPipeline('/tmp/p', { status: 'done' }));
  setRun(straddle, iso(8, 30), 'alice'); insertRunTags(straddle, ['client:acme']);

  recordCostDelta({ pipelineId: acme, amountUsd: 1.25, tsMs: at(8, 3) });
  recordCostDelta({ pipelineId: globex, amountUsd: 2, tsMs: at(8, 5) });
  recordCostDelta({ pipelineId: untagged, amountUsd: 0.5, tsMs: at(8, 7) });
  recordCostDelta({ pipelineId: straddle, amountUsd: 1, tsMs: at(8, 31, 22) });
  recordCostDelta({ pipelineId: straddle, amountUsd: 3, tsMs: at(9, 1, 2) });
  recordAskCostDelta({ threadId: 't1', messageId: 'm1', amountUsd: 0.75, tokens: 10, model: 'x', tsMs: at(8, 20) });
});

test('report facts: every run the window counts, none of a workflow test, money reconciles with the Spent tile; a tag filter counts its value only', async () => {
  const { id: tried } = await seedPipeline('/tmp/p', { status: 'done', totalCostUsd: 50 });
  setRun(tried, iso(8, 4), 'alice'); insertRunTags(tried, ['client:acme']);
  getDb().prepare('UPDATE pipelines SET is_test = 1 WHERE id = ?').run(tried);
  recordCostDelta({ pipelineId: tried, amountUsd: 50, tsMs: at(8, 4) });
  const totals = (filter) => { const { totals: t } = getStats({ range: 'lastMonth', now: NOW, filter }); return [t.runs, t.pipelineSpendUsd]; };
  assert.deepEqual([undefined, { tags: ['client:acme'] }, { tags: ['client'] }, { tags: ['client:acme', 'spike'] }, { person: 'bob' }].map(totals), [[4, 4.75], [2, 2.25], [3, 4.25], [1, 1.25], [1, 2]]);
  const s = getStats({ range: 'lastMonth', now: NOW, report: true });
  const f = s.report;
  assert.equal(f.buckets.length, 31);
  const byId = new Map(f.runs.map((x) => [x.id, x]));
  assert.deepEqual(byId.get(acme).tags, { client: 'acme', spike: '' });
  assert.equal(byId.get(acme).person, 'alice');
  assert.equal(byId.get(acme).project, 'p', 'no projects row: the key p-xxxxxxxx reads as its slug');
  assert.equal(byId.get(globex).status, 'failed');
  assert.equal(byId.get(untagged).person, null);
  assert.equal(roundUsd(f.runs.reduce((a, x) => a + x.usd, 0)), s.totals.pipelineSpendUsd);
  assert.deepEqual([acme, globex, untagged, straddle].map((id) => byId.get(id).usd), [1.25, 2, 0.5, 1]);
  assert.equal(roundUsd(s.totals.pipelineSpendUsd + f.ask.spentUsd), s.totals.spentUsd);
  assert.deepEqual(byId.get(straddle).spend, [[30, 1]], 'only the August part, in the 31 August bucket');

  const { el, update } = createCostReport({ doc: new JSDOM().window.document, storage: { getItem: () => '{"filters":[{"dim":"person","value":"alice"}]}' } });
  update({ data: { ...s, report: { ...f, requirements: f.ask, design: f.ask } }, range: 'lastMonth' });
  assert.deepEqual([el.querySelector('.stat-value'), ...el.querySelectorAll('.cr-row .cr-name')].map((n) => n.textContent), [DEFAULT_FMT.usd(2.25), 'acme'], 'a report of one person holds no money of a chat');
});

test('a long custom range that starts and ends inside a month counts no money from outside it', () => {
  recordCostDelta({ pipelineId: acme, amountUsd: 4, tsMs: at(1, 10) });
  recordCostDelta({ pipelineId: acme, amountUsd: 0.25, tsMs: at(1, 20) });
  const s = getStats({ range: 'custom', from: '2026-01-15', to: '2026-04-30', now: NOW });
  assert.deepEqual(s.series.map((b) => b.spentUsd), [0.25, 0, 0, 0]);
  const august = getStats({ range: 'custom', from: '2026-05-01', to: '2026-08-04', now: NOW });
  assert.equal(august.bucket, 'month');
  assert.equal(august.series.at(-1).spentUsd, 1.25, 'not the money of 5 August');
});

