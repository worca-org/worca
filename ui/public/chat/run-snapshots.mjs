// ui/public/chat/run-snapshots.mjs — the runs of this tab as the chat reads them: one snapshot per run, which run of a pipeline is
// the current one, and who is told when a run moved.
import { runCostKnown } from '../../../src/shared/engine-switch.mjs';
import { openQuestion } from '../../../src/shared/run-status.mjs';
import { activeAgents } from '../ask-run-card.mjs';
import { isGitRun, workModeOf } from '../run-kind.mjs';
import { isGraphRun, isLive, isPipelineRun, isTerminalStatus } from '../runs/step-model.mjs';

export function createRunSnapshots({ deps }) {
  const { runs, runDecorFor, rdElapsedMs, graphModelLabel } = deps;
  // ---- Ask Worca run store (spec seam 2): the chat's progress cards read the SAME run models the Running list
  // paints, through one snapshot shape (ui/public/ask-run-card.mjs). Snapshots are plain data built on demand;
  // `decor` is the memoised static bag, so a card can skip the graph pass on an unchanged generation. ----
  const askRunListeners = new Set();
  function askRunSnapshot(r) {
    const graph = isGraphRun(r);
    const decor = graph ? runDecorFor(r, 'static') : null;
    return {
      source: 'live', runId: r.runId, pipelineId: r.pipelineId || null, kind: r.kind || 'run',
      title: r.title || '', projectKey: null, workspaceId: r.workspaceId || null, projectDir: r.projectDir || '',
      projectNames: Array.isArray(r.projectNames) ? r.projectNames : null,
      status: r.status, pauseReason: r.pauseReason || null, pendingQuestion: openQuestion(r),
      ...(r.resumePending ? { resumePending: true } : {}),
      labels: Array.isArray(r.labels) ? r.labels : [],
      ...(isGitRun(r) ? {} : { workMode: workModeOf(r), changes: null }),
      live: isLive(r), terminal: !!r._finished || isTerminalStatus(r.status),
      startedAt: r.startedAt || null, elapsedMs: rdElapsedMs(r),
      costUsd: runCostKnown(r.runEngine, r.runEngines) !== 'none' ? (r.totalCostUsd || 0) : null,   // null: cost unknown (Cursor), never $0.00
      // Chat P3 (U10): activeNodes' model + effort, named through the catalog, plus the execution's cycle.
      progress: decor ? decor.progress : null, active: graph ? activeAgents(decor, r.stepper, { modelLabel: graphModelLabel }) : [],
      stageProgress: decor ? decor.stageProgress : null,
      stepper: graph ? r.stepper : null, decor,
      // Chat P3 (CONTRACT §5): the chat run card's extra facts. A live run model holds no results.json numbers,
      // artifact rows or PR — the card reads those over REST once the run is over (GET /api/ask/runs/:id `extras`).
      auto: (r.stepper && r.stepper.auto) || null,
      branch: r.branchFeature || (r.branch && typeof r.branch === 'object' && typeof r.branch.feature === 'string' ? r.branch.feature : ''),
      results: null, artifacts: null, moreArtifacts: false, pr: null,
      // Runs redesign slice 4 (D9): the raw run the one model reads; chat flow C7: with what each step does now
      // (`r.activity`, noteRunActivity) and why it failed (`r.error`, onError), which the run cards beside a chat read.
      run: r,
    };
  }
  // A pipeline's current run in this tab's runs Map. D23: a resumed pipeline can leave its superseded lineage in
  // this Map — another tab's paused entry (only the acting tab deletes it, resumeRunFromCard/resumePipeline), a
  // scheduled "Resume at…", a History resume whose paused run had no log lines to match — and Map order lists that
  // dead entry FIRST. The lineage still live wins; among settled ones the newest (orderKey, minted once per runId)
  // does. Shared by Ask's progress cards and the saved run's bar (hdPipelineRun), which passes `currentBoot` to
  // skip the runs a restarted server no longer knows (staleBoot).
  function latestPipelineRun(pipelineId, { currentBoot = false } = {}) {
    if (!pipelineId) return null;
    let best = null;
    for (const r of runs.values()) {
      if (!isPipelineRun(r) || r.pipelineId !== pipelineId || (currentBoot && r.staleBoot)) continue;
      if (!best || (isLive(r) && !isLive(best)) || (isLive(r) === isLive(best) && (r.orderKey || 0) > (best.orderKey || 0))) best = r;
    }
    return best;
  }
  const askRunStore = Object.freeze({
    get(runId) { const r = runId ? runs.get(runId) : null; return r && isPipelineRun(r) ? askRunSnapshot(r) : null; },
    byPipeline(pipelineId) {
      const best = latestPipelineRun(pipelineId);
      return best ? askRunSnapshot(best) : null;
    },
    subscribe(fn) { askRunListeners.add(fn); return () => { askRunListeners.delete(fn); }; },
  });
  /** Every per-run frame ends here (the dispatcher tail, run-created, the hello merge): the chat's cards decide what to repaint. */
  function pokeAskRuns(runId, type) {
    for (const fn of askRunListeners) { try { fn(runId, type); } catch { /* a chat listener never breaks a frame */ } }
  }

  return { askRunStore, latestPipelineRun, pokeAskRuns };
}
