// ui/public/history/history-cache.mjs — the finished runs this tab holds: the list, the Archived feed, the copy kept in the
// browser for the next start, the pull request states that arrive after it, and when a change asks for a new load.
import { jsonFetch, jsonResult } from '../http.mjs';
import { testHookInt } from '../page-util.mjs';

// ---------------------------------------------------------------------------
// History rows (the Runs list's finished runs, the Projects page, the saved pages)
//
// Driven entirely by GET /api/history (every project with pipelines on disk,
// onboarded or not). The Runs list groups these rows by project client-side;
// the started-by pills are a pure in-memory filter (no refetch).
// ---------------------------------------------------------------------------

// Versioned localStorage cache for instant (stale-while-revalidate) first paint.
// Only stable FS + local-git skeleton fields are persisted — never the live `pr`
// (a gh fact that goes stale); Phase-2 fills PR state over the WS. Bump the .vN
// suffix on any shape change (there is no migration helper).
const HISTORY_CACHE_KEY = 'worca-cc.history.cache.v1';
const HISTORY_CACHE_VER = 2;     // 2: a row says that its Folder changes were not applied (unappliedCopy)
const HISTORY_CACHE_MAX = 500;   // cap persisted rows (rows are newest-first)

// Phase-2 trigger + WS handler. The spinner stays on through PR enrichment and is
// cleared by the final batch, a failed/!ok POST, or the per-token watchdog — so it
// provably always clears even if the WS `done` batch is never delivered.
export const HISTORY_PR_TIMEOUT_MS = 15000;

// Apply a batch item's per-member PRs onto a workspace row (by memberKey).
function applyWsMemberPrs(row, members) {
  if (!row || !Array.isArray(row.members) || !Array.isArray(members)) return;
  const byKey = new Map(members.filter((m) => m && m.memberKey).map((m) => [m.memberKey, m]));
  for (const m of row.members) {
    const got = byKey.get(m.memberKey);
    if (got) { m.pr = got.pr || null; setPrUnknown(m, got.prUnknown); }
  }
}

// "PR status unknown" travels beside `pr: null` and is present only as true: any later answer clears it.
function setPrUnknown(x, unknown) {
  if (unknown === true) x.prUnknown = true; else delete x.prUnknown;
}

export function createHistoryCache({ host: el, deps }) {
  const {
    localStorage, state, inRunsView, paintHistory, rdRepaintOpenGlance, pokeAskRuns, reconcileLastRun,
    updateNavCounts, hdSyncPr, scheduleRunsPaint, paintRunsList, refreshHdFromRow, settleParkedFromHistory,
  } = deps;

  let historyAll = [];   // full /api/history dataset; client-side filter cache
  let historyArchived = null;   // GET /api/history?archived=1 rows, lazy per Archived-chip activation (null = never loaded)
  let historyArchivedError = '';   // the last archived-feed load error, shown in the Runs list while it has no rows
  let historyError = '';   // the last /api/history load error, shown in the Runs list while it has no rows

  // A deep link into a project page can land before the socket's `hello` background-loads History;
  // load it once here so the counts are real, not a permanent "0 runs". The hello that follows is no longer
  // the first to ask, so it skips its own load.
  function ensureHistoryLoaded() {
    if (firstHistoryAsk()) void loadHistoryView();
  }

  function readHistoryCache() {
    try {
      const raw = localStorage.getItem(HISTORY_CACHE_KEY);
      if (!raw) return null;
      // Why: A stored copy that does not parse must not throw: History would never load again in this browser.
      const c = JSON.parse(raw);                              // try/catch mirrors the ws parse guard
      if (!c || c.v !== HISTORY_CACHE_VER || !Array.isArray(c.pipelines)) {
        localStorage.removeItem(HISTORY_CACHE_KEY);           // version/shape bust -> forget the bad blob
        return null;
      }
      return c;
    // Why: Unreadable JSON here would stop every History load until the storage is cleared.
    } catch { localStorage.removeItem(HISTORY_CACHE_KEY); return null; }  // parse bust
  }

  function writeHistoryCache(pipelines, ghAvailable, adoAvailable) {
    try {
      const slim = pipelines.slice(0, HISTORY_CACHE_MAX)
        .map(({ pr, prUnknown, retainedWork, ...rest }) => (Array.isArray(rest.members)
          ? { ...rest, members: rest.members.map(({ pr: _memberPr, prUnknown: _memberUnknown, ...m }) => m) }   // live per-member PRs too
          : rest)); // never persist live PR or retention facts
      // Why: setItem throws when storage is full; uncaught, the load ends here and the list stays busy.
      localStorage.setItem(HISTORY_CACHE_KEY, JSON.stringify(
        { v: HISTORY_CACHE_VER, ts: Date.now(), ghAvailable: !!ghAvailable, adoAvailable: !!adoAvailable, pipelines: slim }));
    } catch { /* quota / serialization: skip cache, never throw */ }
  }
  // A successful EMPTY History removes the cache rather than persisting `{pipelines: []}`: the deleted rows must not
  // paint on the next boot, and a boot without a cache paints nothing until the network answers (like a first boot).
  function clearHistoryCache() {
    try { localStorage.removeItem(HISTORY_CACHE_KEY); } catch { /* private mode: never throw */ }
  }

  /** A row was changed in place: both lists become new arrays of the same rows. What is worked out from a whole list (the
   *  Runs list's items, the Needs you rows, the Chat home's pickers) is kept until the list is another array, so a change
   *  that is not told here does not show. Tell it before anything repaints. */
  function historyRowsEdited() {
    historyAll = [...historyAll];
    if (historyArchived) historyArchived = [...historyArchived];
  }

  /** A run that was archived leaves the list, the Archived feed (a revisit must not show it as still archived) and the cache. */
  function dropHistoryRun(r) {
    historyAll = historyAll.filter((x) => !(x && x.id === r.id && x.projectKey === r.projectKey));
    if (historyArchived) dropArchivedRun(r);
    // The same guard loadHistoryView uses ("never cache empty/error"): archiving the LAST pipeline clears the cache
    // instead of persisting `{pipelines: []}`, so the next boot paints neither an empty History nor the archived row
    // from cache before the network answers.
    if (historyAll.length) writeHistoryCache(historyAll, state.ghAvailable, state.adoAvailable);
    else clearHistoryCache();
  }
  /** A restored run leaves the Archived feed. */
  function dropArchivedRun(r) {
    historyArchived = (historyArchived || []).filter((x) => !(x && x.id === r.id && x.projectKey === r.projectKey));
  }

  // A reload's rows carry no `pr` (Phase 2 pushes it over the WS; the cache strips it). Keep the
  // last known state per row until that lands, so the Runs list's "Merged" / "In review" /
  // "Ready to ship" words do not drop to "Finished" and back on every reload. Returns `next`.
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

  let historyLoadToken = 0;                 // monotonically increasing; newest wins (per-tab)
  let historyInFlight = null;               // AbortController for the current skeleton fetch
  let historyBooted = false;                // first-connect guard: background-load history once
  /** Whether nothing has asked for History before; from now on something has. */
  function firstHistoryAsk() {
    const first = !historyBooted;
    historyBooted = true;
    return first;
  }
  // historyAll holds the last /api/history answer, that answer was a run list, no newer load has started,
  // and no change has arrived that this tab did not reload (not the cache paint, not an error's leftovers). Unlike
  // historySeen (an error sets it too), only this may decide that a remembered run is gone.
  let historyFresh = false;

  async function loadHistoryView({ force = false } = {}) {
    const token = ++historyLoadToken;       // any earlier resolved fetch/push is now stale
    // Why: Until the new answer, the rows in hand must not say a run is gone: its open page would close.
    historyFresh = false;                   // a load is on its way: the rows in hand decide nothing until it answers
    if (historyInFlight) { try { historyInFlight.abort(); } catch {} }
    const ac = new AbortController();
    historyInFlight = ac;

    // Instant paint from cache — UNLESS this is a force-refresh.
    if (!force) {
      const cached = readHistoryCache();
      if (cached) {
        historyAll = carryHistoryPr(cached.pipelines);
        state.ghAvailable = cached.ghAvailable;
        state.adoAvailable = !!cached.adoAvailable;
        paintHistory();                    // instant; rows read their last known PR until Phase 2
      }
    }
    setHistoryLoading(true);                // the list is aria-busy until Phase 2 settles

    let data;
    try {
      data = await jsonFetch('GET', '/api/history', null, { signal: ac.signal });
    } catch (e) {
      if (e.name === 'AbortError') return;                 // superseded; newer load owns the spinner
      if (token !== historyLoadToken) return;
      historyInFlight = null;
      if (!historyAll.length) renderHistoryError(e.message);  // else keep the stale paint
      setHistoryLoading(false);
      historySeen = true;                                  // History answered (with an error): the list says so
      return;
    }
    if (token !== historyLoadToken) return;                // a newer load won the race -> drop
    historyInFlight = null;                                // answered: no load is on its way
    // A 200 without a `pipelines` array (a proxy's page) paints as an empty History, as it always did, and decides nothing.
    const listed = Array.isArray(data.pipelines);
    const pipelines = carryHistoryPr(listed ? data.pipelines : []);
    historyAll = pipelines;
    historyError = '';
    // Only a run list may decide a remembered run is gone, and not one a later change already made stale
    historyFresh = listed && !historyReloadOwed;
    historySeen = true;       // History answered: an empty list now reads as no runs, never as loading
    state.ghAvailable = !!data.ghAvailable;
    state.adoAvailable = !!(data.prHosts && (data.prHosts.azure || data.prHosts.bitbucket || data.prHosts['bitbucket-server']));
    paintHistory();                                        // fresh skeleton repaint
    reconcileLastRun();                                    // a remembered run History no longer lists is gone
    rdRepaintOpenGlance();                                 // an open finished run reads its PR from these rows
    pokeAskRuns(null, 'history');                          // a finished run card's Create pull request reads prHostAvailable()
    // Never cache empty or error: an empty answer clears the cache, so the last run's deleted rows never paint again.
    if (pipelines.length) writeHistoryCache(pipelines, data.ghAvailable, state.adoAvailable);
    else if (listed) clearHistoryCache();
    requestHistoryPr(token);                               // Phase 2: ask server to push gh enrichment
    // NOTE: the spinner intentionally stays ON here; onHistoryPr (or the watchdog) clears it.
    // Last: a fresh run list ends the parked copies whose saved row has ended (#1659). The cache paint never does.
    if (listed) settleParkedFromHistory(pipelines);
  }

  // Loading affordance: the Runs list is aria-busy while History (re)loads.
  // The list is aria-busy while EITHER feed loads: the active history (setHistoryLoading,
  // through Phase 2) or the Archived toggle's (setArchivedLoading) — one finishing must not
  // clear the other's busy state.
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
    historyPrWatchdog = setTimeout(() => {                       // terminal fallback
      if (token === historyLoadToken) { finalizeHistoryPr(); setHistoryLoading(false); }
      historyPrWatchdog = null;
    }, HISTORY_PR_TIMEOUT_MS);
    // In Node-backed test runners the timer would keep the event loop alive; unref it
    // there. In a real browser setTimeout returns a number, so this is a no-op.
    if (historyPrWatchdog && typeof historyPrWatchdog.unref === 'function') historyPrWatchdog.unref();

    void jsonResult('POST', '/api/history/pr', { token }).then(({ ok }) => {
      if (!ok && token === historyLoadToken) { finalizeHistoryPr(); setHistoryLoading(false); clearHistoryPrWatchdog(); }
    });
  }

  // Dispatched from handleServerMessage for {type:'history-pr'} frames.
  function onHistoryPr(msg) {
    if (!msg || msg.token !== historyLoadToken) return;        // stale batch from a superseded load -> drop
    const items = Array.isArray(msg.items) ? msg.items : [];
    for (const it of items) patchHistoryPr(it);                // model + DOM, in place
    if (items.length) updateNavCounts();                       // a Checks failing / Conflicts verdict needs you
    if (msg.done) { finalizeHistoryPr(); setHistoryLoading(false); clearHistoryPrWatchdog(); }  // final batch clears the spinner
  }

  function patchHistoryPr({ projectKey, id, pr, members, prUnknown }) {
    // 1) Update the in-memory model (by id AND projectKey): the Runs row's word and a
    //    later repaint read it from here. A workspace item also carries its per-member PRs.
    const row = historyAll.find((r) => r && r.id === id && r.projectKey === projectKey);
    if (row) { row.pr = pr || null; setPrUnknown(row, prUnknown); applyWsMemberPrs(row, members); historyRowsEdited(); }

    // 2) Keep an OPEN detail screen for this run in step.
    hdSyncPr(projectKey, id, row);

    // 3) The row's word ("Merged", "In review") comes from `pr`. NEVER call paintHistory()
    //    here: scheduleRunsPaint is a coalesced, signature-diffed repaint, not a rebuild.
    scheduleRunsPaint();
  }

  // Enrichment terminated (final WS batch, failed POST, or the watchdog): any entry
  // still unresolved (pr === undefined) is treated as "no PR" so its word settles.
  // Without this an eligible entry the server never sent a batch for — or a load where
  // enrichment failed entirely — would stay pending forever. Callers already gate on
  // the load token. Workspace rows' members are resolved the same way, independently of
  // the row: a row whose rollup landed can still have a member no batch named.
  function finalizeHistoryPr() {
    const settled = [];
    for (const row of historyAll) {
      if (!row) continue;
      // Why: A reload keeps the row's PR but not its members': left unset, they would hide Create PR.
      const members = Array.isArray(row.members) ? row.members : [];
      // Why: A workspace member no batch names would stay pending, and its run would never offer Create PR.
      const memberPending = members.some((m) => m && m.pr === undefined);
      if (row.pr !== undefined && !memberPending) continue;  // already resolved (object or null)
      if (row.pr === undefined) row.pr = null;                // resolved: no open/merged PR
      for (const m of members) if (m && m.pr === undefined) m.pr = null;
      settled.push(row);
    }
    if (settled.length) historyRowsEdited();
    // A deep-linked eligible run must not keep `pr === undefined` and never offer Create PR.
    for (const row of settled) hdSyncPr(row.projectKey, row.id, row);
    updateNavCounts();
    scheduleRunsPaint();
  }

  function renderHistoryError(message) {
    historyError = String(message || 'unknown error');
    if (inRunsView()) paintRunsList();
  }
  /** What the pipelines-changed frame does: the History feed, and the Archived feed once it was loaded. */
  function reloadRunsHistory() {
    loadHistoryView({ force: true });
    if (historyArchived !== null) void loadHistoryArchived();
  }
  // pipelines-changed comes in bursts (a run's end writes several rows), and each History read lists every run. The first
  // change reloads at once and opens a short window; changes inside it only mark a reload owed, and the window's end does
  // that one reload, which opens the next window. The lists in hand are stale from each change on.
  // Off the Runs page a change reloads only when it can have outdated a row the badge, Activity and the Chats column count
  // there too (`outdated`: runs/parked-copies.mjs historyMayBeOutdated, #1659), and its window is longer.
  let historyReloadTimer = null;
  let historyReloadOwed = false;
  let parkedReloadOwed = false;
  function historyChanged({ outdated = false } = {}) {
    historyFresh = false;
    historyArchivedFresh = false;
    // Off the Runs page nothing reloads the Archived feed: drop it, so its next paint fetches afresh.
    if (!inRunsView() && historyArchived !== null) historyArchived = null;
    // A window can end on another page than it opened on, so an outdating change is owed as one on the Runs page too.
    if (historyReloadTimer) { historyReloadOwed = true; parkedReloadOwed ||= outdated; }
    if (!inRunsView()) { if (outdated) reloadParkedHistory(); return; }
    if (historyReloadTimer) return;
    reloadRunsHistory();
    openHistoryReloadWindow();
  }
  /** Read History again off the Runs page: at once, or when the open window ends. */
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
    // A Node test runner would wait on it; a browser's timer id has no unref.
    if (historyReloadTimer && typeof historyReloadTimer.unref === 'function') historyReloadTimer.unref();
  }
  // Tests that share one app between cases drop a window a case left open, so it never reloads into the next one.
  function resetHistoryReload() {
    clearTimeout(historyReloadTimer);
    historyReloadTimer = null;
    historyReloadOwed = false;
    parkedReloadOwed = false;
  }

  // The Archived toggle's feed: fetched lazily on activation, and again on
  // every pipelines-changed once loaded (an archive or restore here, in another tab or from
  // the CLI). Deliberately NOT the Phase-2 PR enrichment: an archived run's branch is gone,
  // so there is nothing to enrich. One fetch at a time; a call that lands mid-flight queues
  // exactly one re-fetch, so the last change is never dropped.
  let historyArchivedLoading = false;
  let historyArchivedAgain = false;
  // historyArchived holds the feed's last answer, that answer was a run list, and no newer load has started.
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
    reconcileLastRun();                                    // an archived memory is decided once both lists are fresh
    // An archived run opened by deep link (before the feed loaded) carries a stub
    // record — no projectDir, no title. Now that the feed landed, repair it.
    refreshHdFromRow();
  }
  // History has answered once (its list or an error): the list's empty note then says so, never "Loading". Declared
  // here, so it is initialised before anything that could paint the list runs.
  let historySeen = false;
  // Where a saved run stands: 'listed' (History or the Archived feed holds it), 'gone' (both lists are fresh and neither
  // holds it: deleted), or 'unknown' while a list cannot say (the cache paint, a load on its way, a failed or unreadable
  // answer, a change this tab did not reload). Asks for the Archived feed when only it can tell, whatever Show is.
  // Never call it from a painter: it can start a request.
  function savedRunStanding(pipelineId, projectKey) {
    if (!historyFresh) return 'unknown';
    const same = (r) => !!r && r.id === pipelineId && (!projectKey || r.projectKey === projectKey);
    if ((historyAll || []).some(same)) return 'listed';
    if (!historyArchivedFresh) {
      // null: never loaded, or dropped as stale. A feed that failed stays as it is until the next change reloads it.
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
