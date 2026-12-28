import { ENDED_SET, PARKED_SET, endedByRow } from '../../../src/shared/run-status.mjs';

const NOT_RESUMABLE_RE = /^pipeline is "([a-z]+)", not resumable$/;
export function finishedResumeRefusal(data, status) {
  if (status !== 400 && status !== 409) return '';
  const m = NOT_RESUMABLE_RE.exec(String((data && data.error) || ''));
  return m && ENDED_SET.has(m[1]) ? m[1] : '';
}

const isParkedRow = (p) => !!p && PARKED_SET.has(p.status);

export function createParkedCopies({ deps }) {
  const { router, inRunsView, rdHash, alertRun, onDone, finishRun, pokeAskRuns, scheduleGroupPagePaint, rdHandOffOpen, loadHistoryView } = deps;

  function endParkedCopy(r, status, endedAtMs = 0, { reload = true } = {}) {
    deps.alerts.onResolved(alertRun(r));
    r.pauseReason = null;
    r.pauseDetail = null;
    r._finished = false;
    finishRun(r, status, undefined, { reload });
    if (endedAtMs > 0) r.finishedAtMs = endedAtMs;
  }

  function settleFinishedParkedCopy(r, status, { navigate = true } = {}) {
    deps.alerts.onResolved(alertRun(r));
    onDone(r, { status });
    if (!navigate || router.currentShownView === 'chat') return;
    if (deps.runDetailState.screen && deps.runDetailState.runId === r.runId) return;
    location.hash = rdHash(r.runId);
    loadHistoryView({ force: true });
  }

  const hasStaleParked = () => [...deps.runs.values()].some((r) => r.staleBoot && r.pipelineId && PARKED_SET.has(r.status));

  const parkedInHistory = (pipelineId) => deps.historyCache.historyAll.some((p) => isParkedRow(p) && p.id === pipelineId);

  function historyMayBeOutdated(gone = new Set()) {
    const { historyLoading, historyAll } = deps.historyCache;
    return historyLoading || hasStaleParked() || historyAll.some((p) => isParkedRow(p) || (!!p && gone.has(p.id)));
  }

  function settleParkedFromHistory(rows) {
    const byId = new Map(rows.filter(Boolean).map((p) => [p.id, p]));
    const ended = [];
    for (const r of deps.runs.values()) {
      const row = r.pipelineId && !r.resumePending ? byId.get(r.pipelineId) : null;
      const status = row ? endedByRow(r.status, row.status) : '';
      if (status) ended.push({ r, status, at: Number(row.mtime) || 0 });
    }
    for (const { r, status, at } of ended) {
      endParkedCopy(r, status, at, { reload: false });
      pokeAskRuns(r.runId, 'state');
    }
    if (ended.length) {
      scheduleGroupPagePaint();
      rdHandOffOpen();
      if (inRunsView()) loadHistoryView({ force: true });
    }
    return ended.length;
  }

  return { endParkedCopy, settleFinishedParkedCopy, parkedInHistory, historyMayBeOutdated, settleParkedFromHistory };
}
