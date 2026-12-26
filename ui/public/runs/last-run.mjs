const RUNS_LAST_KEY = 'worca-cc.runs.last';

export function createLastRun({ deps }) {
  const { localStorage, savedRunStanding, parseHistDetailParam, replaceRoute, historyKeyForRun } = deps;

  function rememberRun(v) {
    // Why: setItem throws when browser storage is full: uncaught, the group page would open empty.
    try { localStorage.setItem(RUNS_LAST_KEY, JSON.stringify(v)); } catch {}
  }
  function readLastRun() {
    try {
      const v = JSON.parse(localStorage.getItem(RUNS_LAST_KEY) || 'null');
      return v && typeof v === 'object' ? v : null;
    } catch { return null; }
  }
  function forgetLastRun() {
    try { localStorage.removeItem(RUNS_LAST_KEY); } catch {}
  }
  function forgetRemovedRuns(pipelineIds) {
    const m = readLastRun();
    if (m && m.pipelineId && new Set(pipelineIds).has(m.pipelineId)) forgetLastRun();
  }
  function savedMemoryGone(m) {
    if (!m || !m.pipelineId) return false;
    if (m.runId && !(deps.runStore.helloSeeded && !deps.runs.has(m.runId))) return false;
    return savedRunStanding(m.pipelineId, m.projectKey) === 'gone';
  }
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
  function rememberedRunHash() {
    const m = readLastRun();
    if (!m) return '';
    if (typeof m.group === 'string' && /^group\/[^/]+$/.test(m.group)) return m.group;
    if (m.runId && (deps.runs.has(m.runId) || !deps.runStore.helloSeeded)) return `running/${m.runId}`;
    if (savedMemoryGone(m)) { forgetLastRun(); return ''; }
    if (m.pipelineId && m.projectKey) return `history/${m.projectKey}/${m.pipelineId}`;
    forgetLastRun();
    return '';
  }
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
