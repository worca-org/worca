import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { setCostLimitResetPeriod, setPipelineCostLimitUsd, setTotalCostLimitUsd } from '../src/core/settings.mjs';
import { budgetStatus, recordAskCostDelta, recordCostDelta, recordDesignCostDelta, recordRequirementsCostDelta, recordTestJudgeCost, recordUtilityCost, setCostCapOverride } from '../src/core/cost-budget.mjs';
import { tmpDir } from './helpers/tmp.mjs';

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

const clearLedger = () => getDb().exec('DELETE FROM cost_ledger');

const makeOrch = () => createOrchestrator({ projectDir: '/tmp/proj' });

async function makeOrchWithPipeline(state = { status: 'running' }) {
  const orch = makeOrch();
  const { id, dir } = await seedPipeline('/tmp/proj-a', state);
  orch.pipeline = { id, dir };
  orch.state.id = id;
  orch.state.status = 'running';
  orch.state.phase = 'plan';
  orch.state.steps = [{ key: 'plan', costUsd: 0 }];
  return { orch, id };
}

test('the pipeline-cap gate sums rehydrated steps, not just a stale state total', async () => {
  await setPipelineCostLimitUsd(1);
  const { orch } = await makeOrchWithPipeline({ status: 'running' });
  orch.state.totalCostUsd = 0;
  orch.state.steps = [{ key: 'plan', costUsd: 0.6 }, { key: 'code', costUsd: 0.5 }];
  assert.throws(() => orch._checkCostLimits(), (e) => e.name === 'PauseError');
  assert.equal(orch.pauseReason, 'cost_pipeline');
  await setPipelineCostLimitUsd('');
});

test('total cap trips from the seeded ledger even with the override set', async () => {
  clearLedger();
  await setTotalCostLimitUsd(2);
  const { orch, id } = await makeOrchWithPipeline({ status: 'running' });
  setCostCapOverride(id);
  recordCostDelta({ pipelineId: 'other', amountUsd: 2.5, tsMs: Date.now() });
  assert.throws(() => orch._checkCostLimits(), (e) => e.name === 'PauseError');
  assert.equal(orch.pauseReason, 'cost_total');
  await setTotalCostLimitUsd('');
  clearLedger();
});


test('the total limit counts the money of runs, chat, requirements, designs and workflow checks in the current week or month, on its edges and in every time zone', async () => {
  const BOOK = {
    cost_ledger: (amountUsd, tsMs) => recordCostDelta({ pipelineId: 'p', amountUsd, tsMs }),
    ask_cost_ledger: (amountUsd, tsMs) => recordAskCostDelta({ threadId: 't', amountUsd, tsMs }),
    req_cost_ledger: (amountUsd, tsMs) => recordRequirementsCostDelta({ featureSeq: 1, amountUsd, tsMs }),
    design_cost_ledger: (amountUsd, tsMs) => recordDesignCostDelta({ designId: 'd', amountUsd, tsMs }),
    wf_test_judge_ledger: (amountUsd, tsMs) => recordTestJudgeCost({ workflowId: 'w', purpose: 'judge', amountUsd, tsMs }),
  };
  const NOT_COUNTED = ['utility_cost_ledger'];
  const ledgers = getDb().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%ledger' ORDER BY name").all().map((r) => r.name);
  assert.deepEqual(ledgers, [...Object.keys(BOOK), ...NOT_COUNTED].sort());
  const empty = () => { for (const l of ledgers) getDb().exec(`DELETE FROM ${l}`); };

  const WINDOWS = [
    ['America/New_York', 'weekly', '2026-10-15T16:00Z', '2026-10-12T04:00Z', '2026-10-19T04:00Z'],
    ['America/New_York', 'weekly', '2026-10-19T03:59Z', '2026-10-12T04:00Z', '2026-10-19T04:00Z'],
    ['America/New_York', 'weekly', '2026-10-19T04:00Z', '2026-10-19T04:00Z', '2026-10-26T04:00Z'],
    ['Pacific/Auckland', 'weekly', '2026-10-17T12:00Z', '2026-10-11T11:00Z', '2026-10-18T11:00Z'],
    ['Pacific/Auckland', 'weekly', '2027-01-03T01:00Z', '2026-12-27T11:00Z', '2027-01-03T11:00Z'],
    ['Europe/Berlin', 'weekly', '2026-10-25T20:00Z', '2026-10-18T22:00Z', '2026-10-25T23:00Z'],
    ['America/New_York', 'monthly', '2026-11-01T03:59Z', '2026-10-01T04:00Z', '2026-11-01T04:00Z'],
    ['Pacific/Auckland', 'monthly', '2026-12-31T11:00Z', '2026-12-31T11:00Z', '2027-01-31T11:00Z'],
    ['Europe/Berlin', 'monthly', '2026-12-31T22:59Z', '2026-11-30T23:00Z', '2026-12-31T23:00Z'],
  ];
  const zoneBefore = process.env.TZ;
  try {
    for (const [zone, period, at, from, to] of WINDOWS) {
      const [now, start, end] = [at, from, to].map((iso) => new Date(iso));
      const where = `${zone}, ${period}, ${at}`;
      process.env.TZ = zone;
      await setCostLimitResetPeriod(period);
      await setTotalCostLimitUsd('');
      empty();
      for (const [ledger, book] of Object.entries(BOOK)) {
        const before = budgetStatus(now).windowSpendUsd;
        book(100, start.getTime() - 1);
        book(1.25, start.getTime());
        assert.equal(budgetStatus(now).windowSpendUsd - before, 1.25, `${where}: ${ledger}`);
      }
      recordUtilityCost('naming', { costUsd: 7, tsMs: now.getTime() });
      for (const [limit, blocked] of [['', false], [6.26, false], [6.25, true]]) {
        await setTotalCostLimitUsd(limit);
        const s = budgetStatus(now);
        assert.deepEqual([s.windowSpendUsd, s.blocked, s.windowEndMs, s.msUntilReset], [6.25, blocked, end.getTime(), end - now], `${where}, limit ${limit || 'none'}`);
      }
    }
  } finally {
    if (zoneBefore === undefined) delete process.env.TZ; else process.env.TZ = zoneBefore;
    await setTotalCostLimitUsd('');
    await setCostLimitResetPeriod('');
    empty();
  }
});
