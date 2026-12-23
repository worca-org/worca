// ui/public/settings/run-cards.mjs — the cards of Settings that hold a few plain values each: cost limits, scheduled runs, sync,
// waiting for the network, machine load, spawn diagnostics and pull requests.
import { fmtDuration, fmtUsd, fmtUsd4 } from '../../../src/shared/format.mjs';
import { fieldError } from '../feedback.mjs';
import { renderBudgetReadout } from '../stats-view.mjs';
import { ensureOption, setHintMsg } from './cards.mjs';
import { estTitle } from '../page-util.mjs';

// '' -> null (no limit). NaN is the validation-failure marker: anything that is
// not a finite number of at least one cent.
function readBudgetField(input) {
  const v = input.value.trim();
  if (v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0.01) return NaN;
  return n;
}

export function createRunCards({ host: el, deps }) {
  const { settingsCardPainted, mountSettingsCard, refreshBudget } = deps;

  // ---------------------------------------------------------------------------
  // Settings: budget & cost limits card. Reads the three limit keys off the same
  // /api/settings payload the root card uses, and renders the live spend readout
  // from the /api/budget snapshot paintBudget() already keeps fresh.
  // ---------------------------------------------------------------------------
  function paintBudgetSettings(data) {
    el.budgetPerPipeline.value = data.pipelineCostLimitUsd ?? '';
    el.budgetTotal.value = data.totalCostLimitUsd ?? '';
    el.budgetResetPeriod.value = data.costLimitResetPeriod || 'monthly';
    el.budgetHumanRate.value = data.humanRateUsdPerHour ?? '';
    if (el.budgetLimitResume) el.budgetLimitResume.checked = !!data.resumeAfterUsageLimit;
    settingsCardPainted('budgetSave');
  }

  function paintBudgetReadout() {
    const b = deps.budgetState.budget;
    if (!b || !el.budgetReadout) return;
    el.budgetReadout.replaceChildren(renderBudgetReadout(b,
      { fmt: { usd: fmtUsd, usd4: fmtUsd4, duration: fmtDuration, estTitle } }));
  }
  function readBudgetSettings() {
    const fields = [el.budgetPerPipeline, el.budgetTotal, el.budgetHumanRate];
    const vals = fields.map(readBudgetField);
    const bad = fields.filter((_, i) => Number.isNaN(vals[i]));
    const [per, total, rate] = vals;
    if (bad.length) {
      bad.forEach((n, i) => fieldError(n, 'Enter at least $0.01, or leave it blank.', { focus: i === 0 }));
      return null;
    }
    return {
      pipelineCostLimitUsd: per, totalCostLimitUsd: total,
      costLimitResetPeriod: el.budgetResetPeriod.value,
      humanRateUsdPerHour: rate,
      resumeAfterUsageLimit: !!(el.budgetLimitResume && el.budgetLimitResume.checked),
    };
  }
  // Clears both limits and leaves the reset period alone: POSTing `null` deletes
  // the key server-side (the REST arm passes `body.x ?? ''` to the setter).
  // The inputs are emptied without an event: after a failed post postSettingsCard's
  // refresh shows the card as dirty; after a success paintBudgetSettings re-cleans it.
  function clearBudgetLimits() {
    el.budgetPerPipeline.value = '';
    el.budgetTotal.value = '';
    return { pipelineCostLimitUsd: null, totalCostLimitUsd: null };
  }

  // Settings › Runs › Scheduled runs: the defaults a new schedule inherits.
  function paintScheduleSettings(data) {
    const d = data && data.schedule;
    const missed = document.getElementById('schedIfMissed');
    const grace = document.getElementById('schedGraceMin');
    const fails = document.getElementById('schedMaxFailures');
    if (!d || !missed || !grace || !fails) return;
    missed.value = d.ifMissed;
    ensureOption(grace, d.graceMin, `${d.graceMin} minutes`);
    grace.disabled = d.ifMissed !== 'run';
    fails.value = String(d.maxFailures);
    settingsCardPainted('schedDefaultsSave');
  }
  function readScheduleDefaults() {
    const failsEl = document.getElementById('schedMaxFailures');
    const raw = failsEl.value.trim();
    const n = raw === '' ? '' : Number(raw);
    if (n !== '' && (!Number.isInteger(n) || n < 0 || n > 100)) { fieldError(failsEl, 'Enter a whole number from 0 to 100.'); return null; }
    return {
      schedule: { ifMissed: document.getElementById('schedIfMissed').value, graceMin: Number(document.getElementById('schedGraceMin').value), maxFailures: n },
    };
  }

  // Settings › Runs › Sync before run: the instance defaults every project inherits.
  function paintSyncSettings(data) {
    const d = data && data.sync;
    const before = document.getElementById('syncDefBeforeRun');
    const diverged = document.getElementById('syncDefOnDiverged');
    const remote = document.getElementById('syncDefRemote');
    const refresh = document.getElementById('syncDefRefresh');
    if (!d || !before || !diverged || !remote || !refresh) return;
    before.checked = d.beforeRun !== false;
    diverged.value = d.onDiverged;
    remote.value = d.remote || '';
    ensureOption(refresh, d.refreshMinutes, `Every ${d.refreshMinutes} minutes`);
    settingsCardPainted('syncDefaultsSave');
  }
  function readSyncDefaults() {
    const remote = document.getElementById('syncDefRemote').value.trim();
    return {
      sync: {
        beforeRun: document.getElementById('syncDefBeforeRun').checked,
        onDiverged: document.getElementById('syncDefOnDiverged').value,
        remote: remote || null,                            // empty = back to the default remote
        refreshMinutes: Number(document.getElementById('syncDefRefresh').value),
      },
    };
  }

  // Settings › General › Wait for the network (network-wait.mjs).
  function paintNetworkWaitSettings(data) {
    const d = data && data.networkWait;
    const on = document.getElementById('networkWaitEnabled');
    const max = document.getElementById('networkWaitMaxMin');
    if (!d || !on || !max) return;
    on.checked = d.enabled !== false;
    ensureOption(max, d.maxWaitMin, `${d.maxWaitMin} minutes`);
    settingsCardPainted('networkWaitSave');
  }
  const readNetworkWait = () => ({ networkWait: {
    enabled: document.getElementById('networkWaitEnabled').checked,
    maxWaitMin: Number(document.getElementById('networkWaitMaxMin').value),
  } });

  // Settings › Runs › Machine load (runLimits: run-slots.mjs, the agents' WORCA_TEST_CONCURRENCY, run-retention.mjs).
  function paintRunLimitsSettings(data) {
    const d = data && data.runLimits;
    const sel = { maxConcurrentRuns: 'runLimitsMaxRuns', testWorkers: 'runLimitsTestWorkers', keepRunsDays: 'runLimitsKeepDays' };
    if (!d || !document.getElementById(sel.maxConcurrentRuns)) return;
    for (const [k, id] of Object.entries(sel)) {
      const v = d[k] == null ? '' : String(d[k]);
      ensureOption(document.getElementById(id), v, k === 'keepRunsDays' ? `${v} days` : v);
    }
    const auto = document.querySelector('#runLimitsTestWorkers option[value=""]');
    if (auto && data.testWorkersAuto) auto.textContent = `Half the cores (${data.testWorkersAuto})`;
    settingsCardPainted('runLimitsSave');
  }
  function readRunLimits() {
    const num = (id) => { const v = document.getElementById(id).value; return v === '' ? null : Number(v); };
    return { runLimits: {
      maxConcurrentRuns: num('runLimitsMaxRuns'),
      testWorkers: num('runLimitsTestWorkers'),
      keepRunsDays: num('runLimitsKeepDays'),
    } };
  }

  // ---- Spawn-debug diagnostics card ----
  // The checkbox is the STORED preference; the note says when the environment
  // overrides it (a non-empty WORCA_DEBUG_SPAWN at launch), so an operator never
  // sees an unchecked box while diagnostics are flowing — or the reverse.
  function paintDebugSpawnSettings(data) {
    const cb = document.getElementById('debugSpawnEnabled');
    if (!cb) return;
    cb.checked = !!data.debugSpawnEnabled;
    const eff = data.debugSpawnEffective;
    const envOverride = !!eff && eff.source === 'env';
    setHintMsg('debugSpawnEnvNote', envOverride
      ? `WORCA_DEBUG_SPAWN is set in the environment: diagnostics are ${eff.enabled ? 'ON' : 'OFF'} regardless of this setting.`
      : '', envOverride ? 'warn' : '');
    settingsCardPainted('debugSpawnSave');
  }

  // ---- Pull requests card: the Create PR dialog drafts its description on open (autoGeneratePrDescription) ----
  function paintPrSettings(data) {
    const cb = document.getElementById('prAutoDescribe');
    if (!cb) return;
    cb.checked = data.autoGeneratePrDescription === true;
    settingsCardPainted('prSettingsSave');
  }

  /** The cards' listeners, put on once. */
  function wire() {
    mountSettingsCard({ card: 'budget-settings-card', save: 'budgetSave', reset: 'budgetReset',
      read: readBudgetSettings, clear: clearBudgetLimits, paint: paintBudgetSettings, saved: refreshBudget });   // sidebar + readout repaint immediately
    mountSettingsCard({ card: 'schedule-settings-card', save: 'schedDefaultsSave', reset: 'schedDefaultsReset',
      read: readScheduleDefaults, clear: () => ({ schedule: { ifMissed: '', graceMin: '', maxFailures: '' } }), paint: paintScheduleSettings });
    document.getElementById('schedIfMissed')?.addEventListener('change', (e) => {
      const grace = document.getElementById('schedGraceMin');
      if (grace) grace.disabled = e.target.value !== 'run';
    });
    mountSettingsCard({ card: 'sync-settings-card', save: 'syncDefaultsSave', reset: 'syncDefaultsReset',
      read: readSyncDefaults, clear: () => ({ sync: null }), paint: paintSyncSettings });
    mountSettingsCard({ card: 'network-wait-settings-card', save: 'networkWaitSave', reset: 'networkWaitReset',
      read: readNetworkWait, clear: () => ({ networkWait: null }), paint: paintNetworkWaitSettings });
    mountSettingsCard({ card: 'run-limits-settings-card', save: 'runLimitsSave', reset: 'runLimitsReset',
      read: readRunLimits, clear: () => ({ runLimits: null }), paint: paintRunLimitsSettings });
    mountSettingsCard({ card: 'debug-spawn-settings-card', save: 'debugSpawnSave', reset: 'debugSpawnReset',
      read: () => ({ debugSpawnEnabled: document.getElementById('debugSpawnEnabled').checked }), clear: () => ({ debugSpawnEnabled: false }),
      paint: paintDebugSpawnSettings, appliesWhen: 'Applies to the next spawn. No restart needed.' });
    mountSettingsCard({ card: 'pr-settings-card', save: 'prSettingsSave',
      read: () => ({ autoGeneratePrDescription: !!document.getElementById('prAutoDescribe')?.checked }), paint: paintPrSettings });
  }

  return {
    paintBudgetSettings, paintBudgetReadout, paintScheduleSettings, paintSyncSettings, paintNetworkWaitSettings,
    paintRunLimitsSettings, paintDebugSpawnSettings, paintPrSettings, wire,
  };
}
