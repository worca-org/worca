// ui/public/runs/run-store.mjs — the runs this tab knows: one entry per run id, the order they are listed in, and which finished
// ones a person has already seen. The frames of the socket write here; the pages read.
import { ENDED_SET, PARKED_SET } from '../../../src/shared/run-status.mjs';

function nowHMS() {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

// --- Pipeline-tab lifecycle state (client-only) ---
export const ACK_RUNS_KEY = 'worca-cc.ackRuns';        // runIds the user has seen post-finish
const LINGER_RUNS_KEY = 'worca-cc.lingerRuns';  // runIds that finished LIVE and are not yet acknowledged

export function createRunStore({ deps }) {
  const {
    state, parseHash, localStorage, inRunsView, applyServerStatus, alertRun, renderPipelineTabs, updateNavCounts,
    replaceRoute, runDetailParts, rdHash, scheduleRunsPaint,
  } = deps;

  // ---------------------------------------------------------------------------
  // Multi-run engine: per-run model + Map. Each run renders into one card in the
  // Running view; events are fanned out by handleServerMessage.
  // ---------------------------------------------------------------------------
  const runs = new Map();
  let runOrderSeq = 0;   // monotonic per-tab creation order; drives stable card/tab ordering
  // runId -> orderKey, kept even after the run leaves the runs map (resume drops
  // the superseded paused run). A trailing tagged frame for a dropped runId
  // re-materializes it through upsertRun -> makeRun; without this memo it would
  // mint a FRESH (highest) key and outrank the run that just superseded it.
  // Why: A late frame can bring a dropped run back; a new key would rank it above the run that replaced it.
  const runOrderKeys = new Map();

  function orderKeyFor(runId) {
    let key = runOrderKeys.get(runId);
    if (key === undefined) { key = ++runOrderSeq; runOrderKeys.set(runId, key); }
    return key;
  }
  // runId -> the start time the run last carried, the orderKey memo's twin: a re-materialized run keeps it. The Runs
  // list orders live rows by start time (runs-list.mjs byDispatch), so a dropped run stamped "now" when a trailing
  // frame brings it back would read as the newest and outrank the run that superseded it.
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
      settled,              // false while the server still finishes the run (no base check yet); undefined = unknown, reads settled
      projectNames,         // string[] for workspace runs (all member names); null otherwise
      status,
      startedAt: startedAt || runStartedAts.get(runId) || nowHMS(),
      local,
      kind,                 // 'run' | 'workspace-run' | 'agentgen' (only first two get tabs)
      pipelineId,           // matches a History row id once persisted; used to hide lingerers from History
      pauseReason,          // why it paused, or null — ANY orchestrator pause code rides here
                            // (e.g. 'usage_limit'); only the cost pair renders a cost banner
      pauseDetail,          // the human-readable cause behind an 'error' pause, or null
      limitEngine,          // 'usage_limit': the engine whose own limit it is, or null (engine-switch.mjs)
      limitResetAt,         // 'usage_limit': ISO when the limit resets, or null
      modelConfirm,         // 'model_confirm': { model, at, … } the run waits to confirm, or null
      limitScope,           // 'usage_limit': 'model' (a Fable limit) | 'connection', or null
      limitModel,           // 'usage_limit': the model the limit was spent on, or null
      runEngine,            // the engine the run runs on (state frames carry it too); undefined = not known yet
      runEngines,           // every harness its steps use, only on a run that uses more than one
      execEnv,              // the backend name ('e2b') when its agents run in a remote sandbox (docs/e2b.md); undefined = local
      execEnvWaiting,       // remote: still queued for a sandbox slot
      execEnvPreparing,     // remote: 'image-build' while the backend builds its sandbox image on first use
      execEnvWaitUntil,     // remote: ISO when the parked sandbox is released if the open question stays unanswered
      execEnvReview,        // remote: [{path, why}] files from the sandbox only a person runs later (review before running)
      startedBy,            // who started it (identity.mjs), or null; 'local' is never shown
      lastAction,           // who last stopped / paused / resumed it: { kind, by, at } or null
      workspaceId,
      workspaceName,
      night,                // Away mode on this run: {optIn, override, decisions, flagged, openedAt} (hello / state)
      networkWait,          // waiting for the network: {node, host, since, until} or null
      tags,                 // run tags: normalised 'key:value' / 'key' strings (hello / run-created)
      labels: Array.isArray(labels) ? labels : [],   // run labels: free words (hello / run-created)
      workMode, // 'git' | 'folder' | 'none' (hello / run-created / state); undefined = not said yet (a git run)
      // Stable ordering key: assigned once per runId, never bumped by activity
      // and never re-minted if the run is dropped and re-materialized.
      // hello seeds runs in server registration order, so this tracks true
      // creation order across reloads too (newest = highest).
      orderKey: orderKeyFor(runId),
      stepper: null,        // run's own stepper manifest (from 'state'); null => legacy default
      nodeStatus: {},       // { nodeId|bookendId: 'done'|'now'|'pause'|'stop' } live cell state
      nodeCycle: {},        // { nodeId: max cycle observed } -> drives loop badges
      maxCellIdx: -1,       // highest reached cell index (drives "earlier cells = done")
      cycle: 0,
      phaseStatus: '',
      costByNode: {},       // { nodeId|uiPhase: usd } for the live stepper
      totalCostUsd: 0,   // pipeline total for the card meta line
      elapsedMs: null,   // the engine's run clock, folded (from 'state'); null => no figure, the summed step time stands in
      elapsedSince: null, // epoch ms the run clock has been running since; null while parked
      steps: [],         // raw steps[] from the latest state snapshot (for live timers)
      pendingQuestion,
      logLines: [],
      logFilter: { source: '', level: '', step: '', node: '', execution: '', cycle: '', search: '' }, // '' === all; render-time only (logLines keeps everything)
      autoscroll: true,   // Auto-scroll toggle state (source of truth; template default is ON)
      subAgents: [],     // Array<record> — sub-agent lifecycle for this run (see onSubagent/onState)
      artifacts: [],     // Array<{kind, path}> — what the run has written so far.
                         // The detail's worktree notice needs it to offer the
                         // recovery-patch link (paintWorktreeNotice).
      stepSkills: {},   // {`${nodeId}|${cycle}`: string[]} — MAIN-agent skills per dropdown group
      stepGraphify: {}, // {`${nodeId}|${cycle}`: number} — MAIN-agent graphify-use count per group
      // v2 (graph-engine) run-level outcome fields; a v1 run never sends them.
      active: [], endReached: undefined, result: null, warnings: [], scopeNotices: [], wireDeliveries: {}, tokens: {}, gate: null,
      el: null,
      _finished: false,
      staleBoot: false,  // a restarted server never re-listed it (onHello): the run died with the old process
    };
  }

  // Upsert a run model. Only assigns DEFINED keys from the partial, and callers
  // must never pass logLines/el in a partial — those heavy/DOM
  // fields are owned locally and must not be clobbered by a hello/tagged event.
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
      r.staleBoot = false;   // every caller relays the current server: it knows this runId
    }
    runStartedAts.set(r.runId, r.startedAt);
    dropSupersededPaused(r);
    return r;
  }

  // A resume runs under a NEW runId. resumeRunFromCard drops the old paused copy when THIS tab resumed it; a resume
  // from elsewhere (the usage-limit auto-resume, another tab, the feature page) only shows up as a newer copy of the
  // pipeline, so drop the older paused/interrupted copies of its pipeline here — the server evicts the same lineage
  // (ui/server.mjs, /api/resume). Without this the copy lingers as a phantom "Paused" row under Needs you.
  // The newer copy may already be FINISHED (or paused again): a tab that slept or lost its socket through the resumed
  // run first meets it in the reconnect hello, already done. So any status supersedes; only the orderKey says
  // which copy is newer — a resurrected stale frame never evicts a newer copy.
  function dropSupersededPaused(r) {
    if (!r || !r.pipelineId || !r.status) return;
    for (const [id, e] of runs) {
      if (id === r.runId || e.pipelineId !== r.pipelineId || (e.status !== 'paused' && e.status !== 'interrupted')) continue;
      if ((e.orderKey || 0) > (r.orderKey || 0)) continue;   // a resurrected stale frame never evicts a newer copy
      if (!r.local) followSupersedingRun(id, r);             // a resume THIS tab started lands on its run itself
      deps.alerts.onResolved(alertRun(e));
      runs.delete(id);
      if (state.selectedRunId === id) state.selectedRunId = '';
    }
  }

  // An archived or deleted run's live copies leave this tab's runs Map, as the server's parked ones leave its
  // (dropParkedEntries, ui/routes/runs/runs.mjs): buildRunsModel lists every live row, so one left behind stays in the
  // list as a ghost card. Parked (paused / interrupted) copies and ended ones, which a finish or a settle from History
  // leaves lingering (#1659); never a copy that is still working, unless `anyStatus` (a withdrawn resume's `starting`
  // card). `drop(e)` picks the entries; the caller repaints.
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

  // A resume started elsewhere (the scheduled usage-limit resume, another tab, the CLI) superseded the run whose page
  // is open: follow it to the new run, as a manual Resume does (landOnResumedRun), instead of renderRunningView
  // bouncing the dead id away. Only THAT run's open screen moves; a tab on any other view stays where it is. The page
  // keeps its glance/Details mode and tab and REPLACES the dead address, so Back never lands on it (replaceRoute
  // rewrites the hash at once, so the bounce check in renderRunningView already sees the new id). The Chat run
  // panel follows in place, on a microtask: never remount it in the middle of upsertRun / onHello.
  function followSupersedingRun(fromId, r) {
    if (!deps.runDetailState.screen || deps.runDetailState.runId !== fromId) return;
    const [view, param] = parseHash();
    const { runId, mode, tab } = runDetailParts(param);
    if (view !== 'running' || runId !== fromId) return;
    replaceRoute(rdHash(r.runId, mode, tab));
  }

  // A run this tab is about to learn of supersedes an older paused/interrupted copy of its pipeline that the tab
  // still holds. orderKeyFor mints the same key makeRun would, so the comparison matches dropSupersededPaused's.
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
    try { localStorage.setItem(key, JSON.stringify([...set])); } catch { /* private mode */ }
  }

  // First `hello` of THIS session guard. Not reset on reconnect.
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
    // Drop the now-acknowledged row from the tabs; its History row now stands for it.
    renderPipelineTabs();
    updateNavCounts();                           // an acknowledged failure leaves Needs you at once
    if (inRunsView()) scheduleRunsPaint();       // its live row turns into its History row
  }

  return {
    runs, runStartedAts, makeRun, upsertRun, dropSupersededPaused, dropParkedRuns, supersedesParkedCopy, loadIdSet,
    acknowledged, lingering, persistIdSet, markLingering, acknowledgeRun,
    get helloSeeded() { return helloSeeded; }, set helloSeeded(v) { helloSeeded = v; },
  };
}
