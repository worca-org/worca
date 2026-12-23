// ui/public/runs/parked-copies.mjs — a run this tab holds as paused or interrupted that has ended elsewhere (#1659): a stop
// from another tab, the CLI or after a server restart reaches only its saved History row. When the rows in hand can be
// outdated, and how a parked copy ends.
import { ENDED_SET, PARKED_SET, endedByRow } from '../../../src/shared/run-status.mjs';

// The /api/resume refusal for a row that is no longer parked (ui/server/resume.mjs resumeRun: 400, and the 409 race twin)
// carries only its text. The status it names when the run has FINISHED ('done' | 'stopped' | 'error'), else ''.
const NOT_RESUMABLE_RE = /^pipeline is "([a-z]+)", not resumable$/;
export function finishedResumeRefusal(data, status) {
  if (status !== 400 && status !== 409) return '';
  const m = NOT_RESUMABLE_RE.exec(String((data && data.error) || ''));
  return m && ENDED_SET.has(m[1]) ? m[1] : '';
}

// A History row read as parked. The badge, Activity and the Chats column count these on every page, with or without a
// copy of the run in this tab.
const isParkedRow = (p) => !!p && PARKED_SET.has(p.status);

export function createParkedCopies({ deps }) {
  const { router, inRunsView, rdHash, alertRun, onDone, finishRun, pokeAskRuns, scheduleGroupPagePaint, rdHandOffOpen, loadHistoryView } = deps;

  /** End a parked copy no frame of this server reaches (this tab's own stop, or a saved ended row). `endedAtMs`: the
   *  row's own end time, so an older stop never reads as finished now. */
  function endParkedCopy(r, status, endedAtMs = 0, { reload = true } = {}) {
    deps.alerts.onResolved(alertRun(r));   // the pause no longer waits on anyone
    r.pauseReason = null;
    r.pauseDetail = null;
    r._finished = false;
    finishRun(r, status, undefined, { reload });
    if (endedAtMs > 0) r.finishedAtMs = endedAtMs;
  }

  /** A paused copy whose run finished elsewhere, found out by a Resume: settle it as the server's settleStaleParked would
   *  (a done with the row's real status). onDone re-arms a copy that finished as paused; finishRun marks it
   *  finished-unread, repaints, and refreshes History, and an open run page hands off to the saved run once History lists
   *  it (rdHandOffOpen). Otherwise open it, unless the caller resumes in place (the Runs row / chat card: navigate:false). */
  function settleFinishedParkedCopy(r, status, { navigate = true } = {}) {
    deps.alerts.onResolved(alertRun(r));   // the pause no longer waits on anyone (onDone only resolves a re-armed copy)
    onDone(r, { status });
    if (!navigate || router.currentShownView === 'chat') return;
    if (deps.runDetailState.screen && deps.runDetailState.runId === r.runId) return;   // its page is open: it hands off itself
    location.hash = rdHash(r.runId);
    loadHistoryView({ force: true });   // the saved row the run page hands off to
  }

  /** A run held from before a server restart, still parked: the new server sends no frame for it. */
  const hasStaleParked = () => [...deps.runs.values()].some((r) => r.staleBoot && r.pipelineId && PARKED_SET.has(r.status));

  /** Whether History still lists this run as parked: with its copy gone, that row would count again. */
  const parkedInHistory = (pipelineId) => deps.historyCache.historyAll.some((p) => isParkedRow(p) && p.id === pipelineId);

  /** Whether a change can have outdated the History rows in hand: a parked row (only a new read says whether its run has
   *  since ended), a row of a removed pipeline (`gone`), a stale parked copy, or a load still on its way, whose answer may
   *  predate the change. */
  function historyMayBeOutdated(gone = new Set()) {
    const { historyLoading, historyAll } = deps.historyCache;
    return historyLoading || hasStaleParked() || historyAll.some((p) => isParkedRow(p) || (!!p && gone.has(p.id)));
  }

  /** Settle the parked copies of the runs a fresh History list reads as ended. A run the list does not name settles
   *  nothing: absence proves nothing. Returns how many copies were settled. */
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
      pokeAskRuns(r.runId, 'state');   // the chat's run lines and cards read the copy
    }
    if (ended.length) {
      scheduleGroupPagePaint();
      rdHandOffOpen();                 // an open #running page moves to the saved run
      if (inRunsView()) loadHistoryView({ force: true });   // as any finish does, once for the batch
    }
    return ended.length;
  }

  return { endParkedCopy, settleFinishedParkedCopy, parkedInHistory, historyMayBeOutdated, settleParkedFromHistory };
}
