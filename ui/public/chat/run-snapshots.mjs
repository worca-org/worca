import { runCostKnown } from '../../../src/shared/engine-switch.mjs';
import { openQuestion } from '../../../src/shared/run-status.mjs';
import { activeAgents } from '../ask-run-card.mjs';
import { isGitRun, workModeOf } from '../run-kind.mjs';
import { isGraphRun, isLive, isPipelineRun, isTerminalStatus } from '../runs/step-model.mjs';

export function createRunSnapshots({ deps }) {
  const { runs, runDecorFor, rdElapsedMs, graphModelLabel } = deps;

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
      costUsd: runCostKnown(r.runEngine, r.runEngines) !== 'none' ? (r.totalCostUsd || 0) : null,
      progress: decor ? decor.progress : null, active: graph ? activeAgents(decor, r.stepper, { modelLabel: graphModelLabel }) : [],
      stageProgress: decor ? decor.stageProgress : null,
      stepper: graph ? r.stepper : null, decor,
      auto: (r.stepper && r.stepper.auto) || null,
      branch: r.branchFeature || (r.branch && typeof r.branch === 'object' && typeof r.branch.feature === 'string' ? r.branch.feature : ''),
      results: null, artifacts: null, moreArtifacts: false, pr: null,
      run: r,
    };
  }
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
  function pokeAskRuns(runId, type) {
    for (const fn of askRunListeners) { try { fn(runId, type); } catch {} }
  }

  return { askRunStore, latestPipelineRun, pokeAskRuns };
}
