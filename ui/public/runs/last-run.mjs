// ui/public/runs/last-run.mjs — the run a person had open: kept per browser, opened again when they come back to Runs, and let go
// when that run is gone.

// ── The remembered run: a bare #runs reopens the run the pane showed last ──
const RUNS_LAST_KEY = 'worca-cc.runs.last';   // {runId, pipelineId, projectKey} or {group: 'group/ID'}: what the pane showed last

export function createLastRun({ deps }) {
  const { localStorage, savedRunStanding, parseHistDetailParam, replaceRoute, historyKeyForRun } = deps;

  function rememberRun(v) {
    // Why: setItem throws when browser storage is full: uncaught, the group page would open empty.
    try { localStorage.setItem(RUNS_LAST_KEY, JSON.stringify(v)); } catch { /* private mode */ }
  }
  function readLastRun() {
    try {
      const v = JSON.parse(localStorage.getItem(RUNS_LAST_KEY) || 'null');
      return v && typeof v === 'object' ? v : null;
    } catch { return null; }
  }
  function forgetLastRun() {
    try { localStorage.removeItem(RUNS_LAST_KEY); } catch { /* private mode */ }
  }
  // A bulk Archive / Delete removed these pipelines: forget the memory when it holds one of them (a saved or live
  // memory; a group memory is reconciled by loadRunGroups). By pipeline id only: the bulk answer carries no project key.
  function forgetRemovedRuns(pipelineIds) {
    const m = readLastRun();
    if (m && m.pipelineId && new Set(pipelineIds).has(m.pipelineId)) forgetLastRun();
  }
  // A saved-run memory whose run is gone (deleted elsewhere: another tab, the CLI). False whenever undecided, and for a
  // live run this tab still knows (or before `hello`).
  function savedMemoryGone(m) {
    if (!m || !m.pipelineId) return false;
    if (m.runId && !(deps.runStore.helloSeeded && !deps.runs.has(m.runId))) return false;
    return savedRunStanding(m.pipelineId, m.projectKey) === 'gone';
  }
  // After a History (or Archived feed) answer: forget a gone saved memory, and leave the saved-run page the restore
  // opened once ITS run is gone. The memory does not decide the bounce (another tab shares it, and a failed load empties
  // it); a live or group page has its own handling; a route the person typed or clicked is never bounced. Replaces.
  function reconcileLastRun() {
    if (savedMemoryGone(readLastRun())) forgetLastRun();
    const want = deps.runsUi.restored;
    const here = location.hash.slice(1);
    if (!want || (here !== want && !here.startsWith(want + '/'))) return;
    const run = want.startsWith('history/') ? parseHistDetailParam(want.slice('history/'.length)) : null;
    if (!run || savedRunStanding(run.id, run.projectKey) !== 'gone') return;
    deps.runsUi.restored = '';
    deps.runsUi.skipRestore = true;
    replaceRoute('runs');
  }
  // The hash that reopens the remembered run: its live page while this tab knows the run
  // (or before `hello` could say otherwise), else its saved page, else nothing.
  function rememberedRunHash() {
    const m = readLastRun();
    if (!m) return '';
    if (typeof m.group === 'string' && /^group\/[^/]+$/.test(m.group)) return m.group;
    if (m.runId && (deps.runs.has(m.runId) || !deps.runStore.helloSeeded)) return `running/${m.runId}`;
    if (savedMemoryGone(m)) { forgetLastRun(); return ''; }   // neither fresh list holds it
    if (m.pipelineId && m.projectKey) return `history/${m.projectKey}/${m.pipelineId}`;
    forgetLastRun();
    return '';
  }
  // The pane opened live run `runId`. Before `hello` (a reload onto #runs or #running/<id>) the
  // run is not in `runs` yet: keep the pipeline and project the memory already holds for it, or
  // bounceUnknownRun has no saved page to fall back to once `hello` says the run is gone.
  function rememberOpenRun(runId) {
    const r = deps.runs.get(runId);
    const m = readLastRun();
    const same = m && m.runId === runId ? m : null;
    rememberRun({
      runId,
      pipelineId: (r && r.pipelineId) || (same && same.pipelineId) || '',
      projectKey: (r && historyKeyForRun(r)) || (same && same.projectKey) || '',
    });
  }
  // Keep the memory's pipeline and project current: a run learns them after it opened.
  function noteLastRun(r) {
    const m = readLastRun();
    if (!m || m.runId !== r.runId) return;
    const key = historyKeyForRun(r) || m.projectKey || '';
    if ((r.pipelineId || '') === (m.pipelineId || '') && key === (m.projectKey || '')) return;
    rememberRun({ runId: r.runId, pipelineId: r.pipelineId || '', projectKey: key });
  }

  return {
    rememberRun, readLastRun, forgetLastRun, forgetRemovedRuns, reconcileLastRun, rememberedRunHash, rememberOpenRun,
    noteLastRun,
  };
}
