import { ENDED_SET, PARKED_SET } from '../../../src/shared/run-status.mjs';

function nowHMS() {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

export const ACK_RUNS_KEY = 'worca-cc.ackRuns';
const LINGER_RUNS_KEY = 'worca-cc.lingerRuns';

export function createRunStore({ deps }) {
  const {
    state, parseHash, localStorage, inRunsView, applyServerStatus, alertRun, renderPipelineTabs, updateNavCounts,
    replaceRoute, runDetailParts, rdHash, scheduleRunsPaint,
  } = deps;

  const runs = new Map();
  let runOrderSeq = 0;
  // Why: A late frame can bring a dropped run back; a new key would rank it above the run that replaced it.
  const runOrderKeys = new Map();

  function orderKeyFor(runId) {
    let key = runOrderKeys.get(runId);
    if (key === undefined) { key = ++runOrderSeq; runOrderKeys.set(runId, key); }
    return key;
  }
  const runStartedAts = new Map();

  function makeRun({
    runId, title, projectDir, status = 'running', startedAt, local = false,
    pendingQuestion = null, kind = 'run', pipelineId = null, pauseReason = null,
    pauseDetail = null, limitEngine = null, limitResetAt = null, modelConfirm = null, limitScope = null, limitModel = null, runEngine = undefined, runEngines = undefined,
    execEnv = undefined, execEnvWaiting = false, execEnvPreparing = undefined, execEnvWaitUntil = undefined, execEnvReview = undefined, startedBy = null, lastAction = null,
    workspaceId = undefined, workspaceName = undefined, projectNames = null, night = undefined, tags = [], labels = [],
    networkWait = null, workMode = undefined, settled = undefined,
  }) {
    return {
      runId,
      title: title || '(untitled)',
      projectDir: projectDir || '',
      settled,
      projectNames,
      status,
      startedAt: startedAt || runStartedAts.get(runId) || nowHMS(),
      local,
      kind,
      pipelineId,
      pauseReason,
      pauseDetail,
      limitEngine,
      limitResetAt,
      modelConfirm,
      limitScope,
      limitModel,
      runEngine,
      runEngines,
      execEnv,
      execEnvWaiting,
      execEnvPreparing,
      execEnvWaitUntil,
      execEnvReview,
      startedBy,
      lastAction,
      workspaceId,
      workspaceName,
      night,
      networkWait,
      tags,
      labels: Array.isArray(labels) ? labels : [],
      workMode,
      orderKey: orderKeyFor(runId),
      stepper: null,
      nodeStatus: {},
      nodeCycle: {},
      maxCellIdx: -1,
      cycle: 0,
      phaseStatus: '',
      costByNode: {},
      totalCostUsd: 0,
      elapsedMs: null,
      elapsedSince: null,
      steps: [],
      pendingQuestion,
      logLines: [],
      logFilter: { source: '', level: '', step: '', node: '', execution: '', cycle: '', search: '' },
      autoscroll: true,
      subAgents: [],
      artifacts: [],
      stepSkills: {},
      stepGraphify: {},
      active: [], endReached: undefined, result: null, warnings: [], scopeNotices: [], wireDeliveries: {}, tokens: {}, gate: null,
      el: null,
      _finished: false,
      staleBoot: false,
    };
  }

  function upsertRun(partial) {
    let r = runs.get(partial.runId);
    if (!r) {
      r = makeRun(partial);
      runs.set(partial.runId, r);
    } else {
      for (const k of Object.keys(partial)) {
        if (k === 'status') applyServerStatus(r, partial.status);
        else if (partial[k] !== undefined) r[k] = partial[k];
      }
      r.staleBoot = false;
    }
    runStartedAts.set(r.runId, r.startedAt);
    dropSupersededPaused(r);
    return r;
  }

  function dropSupersededPaused(r) {
    if (!r || !r.pipelineId || !r.status) return;
    for (const [id, e] of runs) {
      if (id === r.runId || e.pipelineId !== r.pipelineId || (e.status !== 'paused' && e.status !== 'interrupted')) continue;
      if ((e.orderKey || 0) > (r.orderKey || 0)) continue;
      if (!r.local) followSupersedingRun(id, r);
      deps.alerts.onResolved(alertRun(e));
      runs.delete(id);
      if (state.selectedRunId === id) state.selectedRunId = '';
    }
  }

  function dropParkedRuns(drop, { anyStatus = false } = {}) {
    let n = 0;
    for (const [id, e] of runs) {
      if (!(anyStatus || PARKED_SET.has(e.status) || ENDED_SET.has(e.status)) || !drop(e)) continue;
      deps.alerts.onResolved(alertRun(e));
      runs.delete(id);
      if (state.selectedRunId === id) state.selectedRunId = '';
      n++;
    }
    if (n) { renderPipelineTabs(); updateNavCounts(); }
    return n;
  }

  function followSupersedingRun(fromId, r) {
    if (!deps.runDetailState.screen || deps.runDetailState.runId !== fromId) return;
    const [view, param] = parseHash();
    const { runId, mode, tab } = runDetailParts(param);
    if (view !== 'running' || runId !== fromId) return;
    replaceRoute(rdHash(r.runId, mode, tab));
  }

  function supersedesParkedCopy(runId, pipelineId) {
    if (!pipelineId) return false;
    const key = orderKeyFor(runId);
    for (const e of runs.values()) {
      if (e.runId !== runId && e.pipelineId === pipelineId && (e.status === 'paused' || e.status === 'interrupted')
        && (e.orderKey || 0) < key) return true;
    }
    return false;
  }

  function loadIdSet(key) {
    try {
      const v = JSON.parse(localStorage.getItem(key) || '[]');
      return new Set(Array.isArray(v) ? v : []);
    } catch { return new Set(); }
  }
  const acknowledged = loadIdSet(ACK_RUNS_KEY);
  const lingering = loadIdSet(LINGER_RUNS_KEY);

  // Why: setItem throws when storage is full or blocked; uncaught, a run could not finish on the page.
  function persistIdSet(key, set) {
    try { localStorage.setItem(key, JSON.stringify([...set])); } catch {}
  }

  let helloSeeded = false;

  function markLingering(runId) {
    if (!runId || acknowledged.has(runId) || lingering.has(runId)) return;
    lingering.add(runId);
    persistIdSet(LINGER_RUNS_KEY, lingering);
  }

  function acknowledgeRun(runId) {
    if (!runId || acknowledged.has(runId)) return;
    acknowledged.add(runId);
    persistIdSet(ACK_RUNS_KEY, acknowledged);
    if (lingering.delete(runId)) persistIdSet(LINGER_RUNS_KEY, lingering);
    renderPipelineTabs();
    updateNavCounts();
    if (inRunsView()) scheduleRunsPaint();
  }

  return {
    runs, runStartedAts, makeRun, upsertRun, dropSupersededPaused, dropParkedRuns, supersedesParkedCopy, loadIdSet,
    acknowledged, lingering, persistIdSet, markLingering, acknowledgeRun,
    get helloSeeded() { return helloSeeded; }, set helloSeeded(v) { helloSeeded = v; },
  };
}
