import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { setCostLimitResetPeriod, setNightMode, setNightModeToggle, setPipelineCostLimitUsd, setTotalCostLimitUsd } from '../src/core/settings.mjs';
import { recordCostDelta, costWindowStart, setCostCapOverride, totalWindowSpendUsd } from '../src/core/cost-budget.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { projectKey } from '../src/core/store.mjs';
import { readPolicyState, setTotalAck } from '../src/core/policy/state.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let sandboxHome; const prevEnv = {};
before(async () => {
  sandboxHome = tmpDir('worca-policy-harness-');
  for (const k of ['HOME', 'USERPROFILE']) { prevEnv[k] = process.env[k]; process.env[k] = sandboxHome; }
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE']) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true });
});

const PROJ = '/tmp/proj-policy';
const clearLedger = () => getDb().exec('DELETE FROM cost_ledger');

async function orchWithPolicy(fields, { auto = false } = {}) {
  const orch = createOrchestrator({ projectDir: PROJ, auto });
  const { id, dir } = await seedPipeline(PROJ, { status: 'running' });
  orch.pipeline = { id, dir };
  orch.state.id = id; orch.state.status = 'running'; orch.state.phase = 'plan';
  orch.state.steps = [{ key: 'plan', costUsd: 0 }];
  orch.policyRun = { home: 'acme/gateway', homeDir: PROJ, sha: 'abc1234def', fields, deviations: ['model:x'], unattended: auto };
  orch._policyPersisted = false; orch._policyWarned = new Set();
  return { orch, id };
}
const soft = (value, extra = {}) => ({ kind: 'soft', declaredKind: 'soft', value, onBreach: 'pause', ...extra });

test('the limit of the project goes before the machine\'s, the tighter of it and the team\'s stops the run, and a yes to one is no yes to the other', async () => {
  await setPipelineCostLimitUsd(25);
  const { orch, id } = await orchWithPolicy({ 'cost.pipelineLimitUsd': soft(1) });
  orch.state.totalCostUsd = 0.5;
  assert.doesNotThrow(() => orch._checkCostLimits());
  const st0 = readPolicyState(id);
  assert.equal(st0.home, 'acme/gateway'); assert.deepEqual(st0.deviations, ['model:x']);
  orch.state.totalCostUsd = 1;
  assert.throws(() => orch._checkCostLimits(), (e) => e.name === 'PauseError');
  assert.equal(orch.pauseReason, 'cost_pipeline_policy');

  const OWN = 'cost_pipeline'; const TEAM = 'cost_pipeline_policy';
  const ROWS = [
    { machine: 50, project: 5, stopsAt: 5, reason: OWN },
    { machine: 5, project: 50, stopsAt: 50, reason: OWN },
    { project: 5, stopsAt: 5, reason: OWN },
    { machine: 5, stopsAt: 5, reason: OWN },
    { team: 5, stopsAt: 5, reason: TEAM },
    { machine: 50, project: 5, team: 20, stopsAt: 5, reason: OWN },
    { machine: 5, project: 50, team: 20, stopsAt: 20, reason: TEAM },
    { machine: 5, project: 50, team: 20, override: true, stopsAt: 20, reason: TEAM },
    { machine: 50, project: 5, team: 20, override: true, stopsAt: 20, reason: TEAM },
    { machine: 50, project: 5, override: true, stopsAt: null },
    { stopsAt: null },
  ];
  try {
    for (const row of ROWS) {
      const say = JSON.stringify(row);
      await setPipelineCostLimitUsd(row.machine ?? '');
      writeProjectSettings({ projectDir: PROJ }, { pipelineCostLimitUsd: row.project ?? null });
      const run = await orchWithPolicy(row.team ? { 'cost.pipelineLimitUsd': soft(row.team) } : {});
      if (row.override) setCostCapOverride(run.id);
      run.orch.state.totalCostUsd = (row.stopsAt ?? 1000) - 0.01;
      assert.doesNotThrow(() => run.orch._checkCostLimits(), say);
      const left = run.orch._remainingPipelineBudgetUsd();
      if (row.stopsAt === null) { assert.equal(left, null, `${say}: money left`); continue; }
      assert.ok(Math.abs(left - 0.01) < 1e-9, `${say}: money left ${left}`);
      run.orch.state.totalCostUsd = row.stopsAt;
      assert.throws(() => run.orch._checkCostLimits(), (e) => e.name === 'PauseError', say);
      assert.equal(run.orch.pauseReason, row.reason, say);
    }
  } finally {
    await setPipelineCostLimitUsd('');
    writeProjectSettings({ projectDir: PROJ }, { pipelineCostLimitUsd: null });
  }
});

test('team total cap: pauses on cost_total_policy; an acknowledgement for the window records the override; the week or month a person set goes before the team\'s; only a warn policy, an unattended run or an Away mode that may do so goes past a team cap', async (t) => {
  clearLedger();
  const { orch, id } = await orchWithPolicy({ 'cost.totalLimitUsd': soft(2000) });
  recordCostDelta({ pipelineId: id, amountUsd: 2500.5, tsMs: Date.now() });
  assert.throws(() => orch._checkCostLimits(), (e) => e.name === 'PauseError');
  assert.equal(orch.pauseReason, 'cost_total_policy');
  orch._clearPauseReason(); orch.pauseRequested = false;
  setTotalAck(projectKey(PROJ), 'acme/gateway', costWindowStart(new Date(), 'monthly').getTime(), { reason: 'sprint end' });
  assert.doesNotThrow(() => orch._checkCostLimits());
  const s = readPolicyState(id);
  assert.deepEqual(s.overrides, ['total']); assert.equal(s.reason, 'sprint end');
  await setTotalCostLimitUsd(1000);
  assert.throws(() => orch._checkCostLimits(), (e) => e.name === 'PauseError');
  assert.equal(orch.pauseReason, 'cost_total');
  await setTotalCostLimitUsd('');

  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 8, 24, 12) });
  clearLedger();
  recordCostDelta({ pipelineId: id, amountUsd: 30, tsMs: new Date(2026, 8, 2, 12).getTime() });
  await checkRows([
    { person: '', stops: true }, { person: '', team: 'monthly', stops: true }, { person: '', team: 'weekly', stops: false },
    { person: 'monthly', team: 'weekly', stops: true }, { person: 'weekly', team: 'monthly', stops: false },
  ].map(({ person, team, stops }) => ({ name: `person ${person || 'none'}, team ${team || 'none'}`, run: async () => {
    await setCostLimitResetPeriod(person);
    const next = (await orchWithPolicy({ 'cost.totalLimitUsd': soft(20), ...(team ? { 'cost.resetPeriod': soft(team) } : {}) })).orch;
    if (stops) assert.throws(() => next._checkCostLimits(), (e) => e.name === 'PauseError');
    else assert.doesNotThrow(() => next._checkCostLimits());
  } })));
  await setCostLimitResetPeriod('');

  const HOLDS = [{}, { away: true }, { allowed: true }];
  const GOES_ON = [{ onBreach: 'warn' }, { auto: true }, { away: true, allowed: true }];
  try {
    for (const [rows, stops] of [[HOLDS, true], [GOES_ON, false]]) {
      for (const { onBreach = 'pause', auto = false, away = false, allowed = false } of rows) {
        await setNightMode({ enabled: true, allowCostCapOverride: allowed });
        await setNightModeToggle(away ? 'on' : 'off');
        for (const which of ['pipeline', 'total']) {
          const say = JSON.stringify({ onBreach, auto, away, allowed, which });
          const run = await orchWithPolicy({ [`cost.${which}LimitUsd`]: soft(2, { onBreach }) }, { auto });
          run.orch.policyRun.home = 'acme/no-yes-given';
          run.orch.state.totalCostUsd = 3;
          if (stops) {
            assert.throws(() => run.orch._checkCostLimits(), (e) => e.name === 'PauseError', say);
            assert.equal(run.orch.pauseReason, `cost_${which}_policy`, say);
          } else {
            assert.doesNotThrow(() => run.orch._checkCostLimits(), say);
            assert.deepEqual(readPolicyState(run.id).exceeded, [which], `${say}: the run keeps that it went past the cap`);
          }
        }
      }
    }
  } finally { await setNightMode(null); await setNightModeToggle('auto'); }

  clearLedger();
  const spent = () => totalWindowSpendUsd(costWindowStart(new Date(), 'monthly').getTime());
  const over = await orchWithPolicy({});
  over.orch._recordCost(0.5, 'plan');
  over.orch._pausedHandoff = true;
  over.orch._pauseToken = 'pause-1';
  over.orch._recordCost(0.25, 'plan');
  assert.deepEqual([spent(), over.orch.state.totalCostUsd], [0.75, 0.5], 'the last turn of a run that another process resumed still counts as spent');
  clearLedger();
});
