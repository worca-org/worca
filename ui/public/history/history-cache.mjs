import { jsonFetch, jsonResult } from '../http.mjs';
import { testHookInt } from '../page-util.mjs';

const HISTORY_CACHE_KEY = 'worca-cc.history.cache.v1';
const HISTORY_CACHE_VER = 2;
const HISTORY_CACHE_MAX = 500;

export const HISTORY_PR_TIMEOUT_MS = 15000;

function applyWsMemberPrs(row, members) {
  if (!row || !Array.isArray(row.members) || !Array.isArray(members)) return;
  const byKey = new Map(members.filter((m) => m && m.memberKey).map((m) => [m.memberKey, m]));
  for (const m of row.members) {
    const got = byKey.get(m.memberKey);
    if (got) { m.pr = got.pr || null; setPrUnknown(m, got.prUnknown); }
  }
}

function setPrUnknown(x, unknown) {
  if (unknown === true) x.prUnknown = true; else delete x.prUnknown;
}

export function createHistoryCache({ host: el, deps }) {
  const {
    localStorage, state, inRunsView, paintHistory, rdRepaintOpenGlance, pokeAskRuns, reconcileLastRun,
    updateNavCounts, hdSyncPr, scheduleRunsPaint, paintRunsList, refreshHdFromRow, settleParkedFromHistory,
  } = deps;

  let historyAll = [];
  let historyArchived = null;
  let historyArchivedError = '';
  let historyError = '';

  function ensureHistoryLoaded() {
    if (firstHistoryAsk()) void loadHistoryView();
  }

  function readHistoryCache() {
    try {
      const raw = localStorage.getItem(HISTORY_CACHE_KEY);
      if (!raw) return null;
      // Why: A stored copy that does not parse must not throw: History would never load again in this browser.
      const c = JSON.parse(raw);
      if (!c || c.v !== HISTORY_CACHE_VER || !Array.isArray(c.pipelines)) {
        localStorage.removeItem(HISTORY_CACHE_KEY);
        return null;
      }
      return c;
    // Why: Unreadable JSON here would stop every History load until the storage is cleared.
    } catch { localStorage.removeItem(HISTORY_CACHE_KEY); return null; }
  }

  function writeHistoryCache(pipelines, ghAvailable, adoAvailable) {
    try {
      const slim = pipelines.slice(0, HISTORY_CACHE_MAX)
        .map(({ pr, prUnknown, retainedWork, ...rest }) => (Array.isArray(rest.members)
          ? { ...rest, members: rest.members.map(({ pr: _memberPr, prUnknown: _memberUnknown, ...m }) => m) }
          : rest));
      // Why: setItem throws when storage is full; uncaught, the load ends here and the list stays busy.
      localStorage.setItem(HISTORY_CACHE_KEY, JSON.stringify(
        { v: HISTORY_CACHE_VER, ts: Date.now(), ghAvailable: !!ghAvailable, adoAvailable: !!adoAvailable, pipelines: slim }));
    } catch {}
  }
  function clearHistoryCache() {
    try { localStorage.removeItem(HISTORY_CACHE_KEY); } catch {}
  }

  function historyRowsEdited() {
    historyAll = [...historyAll];
    if (historyArchived) historyArchived = [...historyArchived];
  }

  function dropHistoryRun(r) {
    historyAll = historyAll.filter((x) => !(x && x.id === r.id && x.projectKey === r.projectKey));
    if (historyArchived) dropArchivedRun(r);
    if (historyAll.length) writeHistoryCache(historyAll, state.ghAvailable, state.adoAvailable);
    else clearHistoryCache();
  }
  function dropArchivedRun(r) {
    historyArchived = (historyArchived || []).filter((x) => !(x && x.id === r.id && x.projectKey === r.projectKey));
  }

  function carryHistoryPr(next) {
    const prev = new Map();
    for (const r of historyAll || []) if (r && r.pr !== undefined) prev.set(`${r.projectKey}/${r.id}`, r);
    if (!prev.size) return next;
    for (const r of next) {
      if (!r || r.pr !== undefined) continue;
      const key = `${r.projectKey}/${r.id}`;
      const was = prev.get(key);
      if (was) { r.pr = was.pr; setPrUnknown(r, was.prUnknown); }
    }
    return next;
  }

  let historyLoadToken = 0;
  let historyInFlight = null;
  let historyBooted = false;
  function firstHistoryAsk() {
    const first = !historyBooted;
    historyBooted = true;
    return first;
  }
  let historyFresh = false;

  async function loadHistoryView({ force = false } = {}) {
    const token = ++historyLoadToken;
    // Why: Until the new answer, the rows in hand must not say a run is gone: its open page would close.
    historyFresh = false;
    if (historyInFlight) { try { historyInFlight.abort(); } catch {} }
    const ac = new AbortController();
    historyInFlight = ac;

    if (!force) {
      const cached = readHistoryCache();
      if (cached) {
        historyAll = carryHistoryPr(cached.pipelines);
        state.ghAvailable = cached.ghAvailable;
        state.adoAvailable = !!cached.adoAvailable;
        paintHistory();
      }
    }
    setHistoryLoading(true);

    let data;
    try {
      data = await jsonFetch('GET', '/api/history', null, { signal: ac.signal });
    } catch (e) {
      if (e.name === 'AbortError') return;
      if (token !== historyLoadToken) return;
      historyInFlight = null;
      if (!historyAll.length) renderHistoryError(e.message);
      setHistoryLoading(false);
      historySeen = true;
      return;
    }
    if (token !== historyLoadToken) return;
    historyInFlight = null;
    const listed = Array.isArray(data.pipelines);
    const pipelines = carryHistoryPr(listed ? data.pipelines : []);
    historyAll = pipelines;
    historyError = '';
    historyFresh = listed && !historyReloadOwed;
    historySeen = true;
    state.ghAvailable = !!data.ghAvailable;
    state.adoAvailable = !!(data.prHosts && (data.prHosts.azure || data.prHosts.bitbucket || data.prHosts['bitbucket-server']));
    paintHistory();
    reconcileLastRun();
    rdRepaintOpenGlance();
    pokeAskRuns(null, 'history');
    if (pipelines.length) writeHistoryCache(pipelines, data.ghAvailable, state.adoAvailable);
    else if (listed) clearHistoryCache();
    requestHistoryPr(token);
    if (listed) settleParkedFromHistory(pipelines);
  }

  let historyBusy = false;
  let archivedBusy = false;
  function paintRunsBusy() {
    if (el.runsList) el.runsList.setAttribute('aria-busy', historyBusy || archivedBusy ? 'true' : 'false');
  }
  function setHistoryLoading(on) { historyBusy = !!on; paintRunsBusy(); }
  function setArchivedLoading(on) { archivedBusy = !!on; paintRunsBusy(); }
  let historyPrWatchdog = null;

  function clearHistoryPrWatchdog() {
    if (historyPrWatchdog) { clearTimeout(historyPrWatchdog); historyPrWatchdog = null; }
  }

  function requestHistoryPr(token) {
    clearHistoryPrWatchdog();
    // Why: The final batch may never come (socket lost): without this, rows stay pending and the list busy.
    // Why: The final batch can be lost with the socket: without this timer, PR states stay pending for good.
    historyPrWatchdog = setTimeout(() => {
      if (token === historyLoadToken) { finalizeHistoryPr(); setHistoryLoading(false); }
      historyPrWatchdog = null;
    }, HISTORY_PR_TIMEOUT_MS);
    if (historyPrWatchdog && typeof historyPrWatchdog.unref === 'function') historyPrWatchdog.unref();

    void jsonResult('POST', '/api/history/pr', { token }).then(({ ok }) => {
      if (!ok && token === historyLoadToken) { finalizeHistoryPr(); setHistoryLoading(false); clearHistoryPrWatchdog(); }
    });
  }

  function onHistoryPr(msg) {
    if (!msg || msg.token !== historyLoadToken) return;
    const items = Array.isArray(msg.items) ? msg.items : [];
    for (const it of items) patchHistoryPr(it);
    if (items.length) updateNavCounts();
    if (msg.done) { finalizeHistoryPr(); setHistoryLoading(false); clearHistoryPrWatchdog(); }
  }

  function patchHistoryPr({ projectKey, id, pr, members, prUnknown }) {
    const row = historyAll.find((r) => r && r.id === id && r.projectKey === projectKey);
    if (row) { row.pr = pr || null; setPrUnknown(row, prUnknown); applyWsMemberPrs(row, members); historyRowsEdited(); }

    hdSyncPr(projectKey, id, row);

    scheduleRunsPaint();
  }

  function finalizeHistoryPr() {
    const settled = [];
    for (const row of historyAll) {
      if (!row) continue;
      // Why: A reload keeps the row's PR but not its members': left unset, they would hide Create PR.
      const members = Array.isArray(row.members) ? row.members : [];
      // Why: A workspace member no batch names would stay pending, and its run would never offer Create PR.
      const memberPending = members.some((m) => m && m.pr === undefined);
      if (row.pr !== undefined && !memberPending) continue;
      if (row.pr === undefined) row.pr = null;
      for (const m of members) if (m && m.pr === undefined) m.pr = null;
      settled.push(row);
    }
    if (settled.length) historyRowsEdited();
    for (const row of settled) hdSyncPr(row.projectKey, row.id, row);
    updateNavCounts();
    scheduleRunsPaint();
  }

  function renderHistoryError(message) {
    historyError = String(message || 'unknown error');
    if (inRunsView()) paintRunsList();
  }
  function reloadRunsHistory() {
    loadHistoryView({ force: true });
    if (historyArchived !== null) void loadHistoryArchived();
  }
  let historyReloadTimer = null;
  let historyReloadOwed = false;
  let parkedReloadOwed = false;
  function historyChanged({ outdated = false } = {}) {
    historyFresh = false;
    historyArchivedFresh = false;
    if (!inRunsView() && historyArchived !== null) historyArchived = null;
    if (historyReloadTimer) { historyReloadOwed = true; parkedReloadOwed ||= outdated; }
    if (!inRunsView()) { if (outdated) reloadParkedHistory(); return; }
    if (historyReloadTimer) return;
    reloadRunsHistory();
    openHistoryReloadWindow();
  }
  function reloadParkedHistory() {
    if (historyReloadTimer) { parkedReloadOwed = true; return; }
    loadHistoryView({ force: true });
    openHistoryReloadWindow();
  }
  function openHistoryReloadWindow() {
    historyReloadTimer = setTimeout(() => {
      const [owed, parkedOwed] = [historyReloadOwed, parkedReloadOwed];
      resetHistoryReload();
      if (!owed && !parkedOwed) return;
      if (inRunsView()) { reloadRunsHistory(); openHistoryReloadWindow(); return; }
      if (historyArchived !== null) historyArchived = null;
      if (parkedOwed) reloadParkedHistory();
    }, testHookInt('historyReloadDelayMs', inRunsView() ? 400 : 1000));
    if (historyReloadTimer && typeof historyReloadTimer.unref === 'function') historyReloadTimer.unref();
  }
  function resetHistoryReload() {
    clearTimeout(historyReloadTimer);
    historyReloadTimer = null;
    historyReloadOwed = false;
    parkedReloadOwed = false;
  }

  let historyArchivedLoading = false;
  let historyArchivedAgain = false;
  let historyArchivedFresh = false;
  async function loadHistoryArchived() {
    historyArchivedFresh = false;
    if (historyArchivedLoading) { historyArchivedAgain = true; return; }
    historyArchivedLoading = true;
    setArchivedLoading(true);
    try {
      const data = await jsonFetch('GET', '/api/history?archived=1');
      const listed = Array.isArray(data && data.pipelines);
      historyArchived = listed ? data.pipelines.filter(Boolean) : [];
      historyArchivedError = '';
      historyArchivedFresh = listed;
    } catch (e) {
      historyArchived = historyArchived || [];
      historyArchivedError = e.message;
    } finally {
      historyArchivedLoading = false;
      setArchivedLoading(false);
    }
    if (historyArchivedAgain) { historyArchivedAgain = false; void loadHistoryArchived(); return; }
    paintRunsList();
    reconcileLastRun();
    refreshHdFromRow();
  }
  let historySeen = false;
  function savedRunStanding(pipelineId, projectKey) {
    if (!historyFresh) return 'unknown';
    const same = (r) => !!r && r.id === pipelineId && (!projectKey || r.projectKey === projectKey);
    if ((historyAll || []).some(same)) return 'listed';
    if (!historyArchivedFresh) {
      if (historyArchived === null && !historyArchivedLoading) void loadHistoryArchived();
      return 'unknown';
    }
    return (historyArchived || []).some(same) ? 'listed' : 'gone';
  }

  return {
    ensureHistoryLoaded, historyRowsEdited, writeHistoryCache, dropHistoryRun, dropArchivedRun, firstHistoryAsk, loadHistoryView,
    onHistoryPr, patchHistoryPr, reloadRunsHistory, historyChanged, reloadParkedHistory, resetHistoryReload, loadHistoryArchived,
    savedRunStanding,
    get historyLoadToken() { return historyLoadToken; }, get historyLoading() { return !!historyInFlight; },
    get historyAll() { return historyAll; }, get historyArchived() { return historyArchived; },
    get historyArchivedError() { return historyArchivedError; }, get historyError() { return historyError; },
    get historyArchivedLoading() { return historyArchivedLoading; }, get historySeen() { return historySeen; },
  };
}
