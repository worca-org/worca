// ui/public/team-metrics/metrics-page.mjs — the Team metrics page: the scope and what is shown of it, the runs timeline with its
// popover, and the cost report.
import { failedTitle } from '../action-errors.mjs';
import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { fmtDuration, fmtUsd, fmtUsd4 } from '../../../src/shared/format.mjs';
import { BUTTON_DONE_MS, notify, withButton } from '../feedback.mjs';
import { DEFAULT_FMT } from '../stats-view.mjs';
import { createCostReport } from '../cost-report.mjs';
import {
  renderHeatGrid, renderMissingTagsStrip, renderScopeOptions, renderSyncChip, renderTagFilterSelect, renderTeamMetricsBody,
  renderTmEmptyState, renderTmSkeleton, TM_FMT,
} from '../team-metrics-view.mjs';
import { aggregate, recordTags, toCsv } from '../../../src/shared/team-metrics/aggregate.mjs';
import { heatGrid, missingKeyTodos, recordFacts } from '../../../src/shared/team-metrics/cost-facts.mjs';
import { buildWorkItems, prLookupFor } from '../../../src/shared/team-metrics/timeline.mjs';
import { renderTimeline, renderTimelinePopover, shiftAnchor, timelineWindow, TL_MODES, TL_ZOOMS } from '../team-metrics-timeline.mjs';
import { $$, estTitle } from '../page-util.mjs';

const TM_EMPTY = () => ({ projects: [], workspaces: [], scopes: { projects: [], workspaces: [] }, anyEnabled: false });
// The last /scopes payload also lives in localStorage (the History skeleton-cache idiom): the
// Workspaces and Projects surfaces paint their metrics columns from it at once and revalidate.
// It is small (statuses, no records) and never authoritative — `at: 0` marks it stale.
const TM_SCOPES_CACHE_KEY = 'worca-cc.tm.scopes.v1';

// ---- Team metrics page ------------------------------------
/** First paint caps the run table for layout; "Show all" lifts it. Declared BEFORE
 *  tmState: tmState's initialiser reads it, and a const read above its declaration throws. */
const TM_RUN_PAGE = 50;
const TM_VIEW_KEY = 'worca.teamMetrics.view';
const TM_VIEW_CHIPS = ['overview', 'person', 'cost'];
const TM_COST_STATE_KEY = 'worca-cc.teamMetrics.cost.v1';
const TM_COST_VIEWS_KEY = 'worca-cc.teamMetrics.costViews.v1';
// Statistics' delta-chip wording (stats-view.mjs deltaChip) for a Team metrics range.
const TM_DELTA_RANGE = { 'this-month': 'month', 'last-month': 'lastMonth', quarter: 'custom', year: 'custom', custom: 'custom', all: 'all' };

// The chip while a load is out: hold Refresh and spin, keep the words. Cleared by the next
// renderSyncChip (which reads refresh.pending for the deferred fetch that may still be running).
function setTmChipBusy(on) {
  const inner = document.querySelector('#tm-sync .sync-chip-inner');
  if (!inner) return;
  inner.classList.toggle('is-busy', !!on);
  if (on) inner.setAttribute('aria-busy', 'true'); else inner.removeAttribute('aria-busy');
  const btn = inner.querySelector('.tm-refresh');
  if (btn) { btn.classList.toggle('busy', !!on); btn.disabled = !!on; }
}

/**
 * Loads take a sequence number and drop their own result once a newer load has started.
 * Without it, delaying scope A's response by 150 ms and switching to
 * B left the select on B while the body — and "Export CSV" — showed A's runs.
 */
/** POST a team-metrics action; null on success, else what went wrong. */
export async function tmPost(url, body) {
  const { ok, status, data } = await jsonResult('POST', url, body);
  return ok ? null : refusalText(status, data);
}

// ---- Team metrics → Timeline (docs/team-metrics.md "Timeline") -----------------------------
const TL_DAY = 86_400_000;
const TL_PR_LOOKBACK = 60 * TL_DAY;   // runs this far before the window can still have bars in it
const TL_PR_CHUNK = 500;

/** px the calendar can fill: the card's width minus the sticky label column (style.css --tl-lab). */
function tlFit(host) {
  const lab = window.matchMedia && window.matchMedia('(max-width:720px)').matches ? 176 : 300;
  return Math.max(0, (host.clientWidth || 0) - lab - 2);
}

export function mergePrStatus(a, b) {
  if (!a) return b;
  if (!b) return a;
  return {
    ...b,
    gh: b.gh !== 'unused' ? b.gh : a.gh,
    ghDetail: b.ghDetail ?? a.ghDetail,
    ghError: b.ghError ?? a.ghError,
    azure: b.azure && b.azure !== 'unused' ? b.azure : (a.azure ?? b.azure),
    azureError: b.azureError ?? a.azureError ?? null,
    azureTruncated: [...new Set([...(a.azureTruncated || []), ...(b.azureTruncated || [])])],
    bitbucket: b.bitbucket && b.bitbucket !== 'unused' ? b.bitbucket : (a.bitbucket ?? b.bitbucket),
    bitbucketError: b.bitbucketError ?? a.bitbucketError ?? null,
    bitbucketTruncated: [...new Set([...(a.bitbucketTruncated || []), ...(b.bitbucketTruncated || [])])],
    worcaError: b.worcaError ?? a.worcaError ?? null,   // client-only: the request to Worca itself failed, no git host is to blame
    actionRepos: [...new Set([...(a.actionRepos || []), ...(b.actionRepos || [])])],
    unsupportedRepos: [...new Set([...(a.unsupportedRepos || []), ...(b.unsupportedRepos || [])])],
  };
}

export function closeTlPopover() { document.querySelectorAll('.tl-pop').forEach((p) => p.remove()); }
// The window is UTC (resolveRange), so the label is UTC too: TM_FMT.day prints "Oct 1" from an ISO string, as the
// rest of Team metrics does. (stats-view.mjs tipDate is private and prints LOCAL weekday dates.)
const tmDay = (ms) => TM_FMT.day(new Date(ms).toISOString());
const tmRangeLabel = (facts, range) => (range === 'all' ? 'All time' : `${tmDay(facts.windowStartMs)} – ${tmDay(facts.windowEndMs - 1)}`);

export function createMetricsView({ deps }) {
  const {
    localStorage, currentView, storedChoice, loadAllTagDims, downloadStatsCsv, paintPooledBudgetTile, storeChoice,
    bindChartTips,
  } = deps;

  // ---- Team metrics: shared status cache ---------------------------------------------------
  const tmCache = { data: null, at: 0, inflight: null, gen: 0 };
  function readTmScopesCache() {
    try {
      const c = JSON.parse(localStorage.getItem(TM_SCOPES_CACHE_KEY) || 'null');
      if (!c || c.v !== 1 || !c.data || !Array.isArray(c.data.projects) || !Array.isArray(c.data.workspaces)) { localStorage.removeItem(TM_SCOPES_CACHE_KEY); return null; }
      return c.data;
    } catch { try { localStorage.removeItem(TM_SCOPES_CACHE_KEY); } catch { /* private mode */ } return null; }
  }
  function writeTmScopesCache(data) {
    // Why: setItem throws when the browser's storage is full, and the page would then never load.
    try { localStorage.setItem(TM_SCOPES_CACHE_KEY, JSON.stringify({ v: 1, ts: Date.now(), data })); } catch { /* quota / private mode */ }
  }
  /** What is known right now without a request: this session's payload, else the persisted one (stale). */
  function peekTmScopes() {
    if (tmCache.data) return tmCache.data;
    const c = readTmScopesCache();
    if (c) { tmCache.data = c; tmCache.at = 0; }
    return c;
  }
  async function loadTmScopes({ force = false } = {}) {
    if (!force && tmCache.data && Date.now() - tmCache.at < 15_000) return tmCache.data;
    // Why: A forced load that joined an older request would show the state from before the change.
    if (!force && tmCache.inflight) return tmCache.inflight;
    // A forced load never joins a request that started before the change it is reacting to, and an
    // older response never overwrites a newer one.
    const gen = ++tmCache.gen;
    const p = jsonResult('GET', '/api/team-metrics/scopes')
      .then(({ status, data: d }) => {
        if (!status) return tmCache.data || TM_EMPTY();   // no answer: what was read last still stands
        const v = Array.isArray(d.projects) ? d : TM_EMPTY();
        if (gen === tmCache.gen) { tmCache.data = v; tmCache.at = Date.now(); if (Array.isArray(d.projects)) writeTmScopesCache(v); }
        return v;
      })
      .finally(() => { if (tmCache.inflight === p) tmCache.inflight = null; });
    tmCache.inflight = p;
    return p;
  }
  // 'tag' was the By cost tag chip; the Cost and value report replaced it.
  const storedTmView = () => { const v = storedChoice(TM_VIEW_KEY, [...TM_VIEW_CHIPS, 'tag'], 'overview'); return v === 'tag' ? 'cost' : v; };
  const tmState = {
    scopeId: localStorage.getItem('worca.teamMetrics.scope') || '',
    range: 'this-month', from: '', to: '', groupBy: 'workflow',
    filter: {}, sort: {}, data: null, loading: false, loadSeq: 0,
    tag: '', dims: [],                // run tags: the #tm-tag filter, and the configured dimensions (labels)
    runLimit: TM_RUN_PAGE,            // raised by "Show all N runs" (every record in range)
    cache: new Map(),                 // scopeId → last payload this session: switching back paints at once
    tab: 'overview',                  // 'overview' | 'timeline' — the hash param (#team-metrics/timeline)
    view: storedTmView(),             // the Overview tab's chip
    // Timeline: calendar position, grouping (kept per viewer) and the tile filter.
    tl: {
      zoom: 'month', anchor: Date.now(), filter: null,
      mode: TL_MODES.includes(localStorage.getItem('worca.teamMetrics.tlMode')) ? localStorage.getItem('worca.teamMetrics.tlMode') : 'items',
      outside: localStorage.getItem('worca.teamMetrics.tlOutside') !== '0',   // PRs with no Worca run behind them
    },
    // scopeId → { map: runId → PRs|null, asked:Set, status, inflight, loading, gen, events: PR events|null, eventsInflight }
    prs: new Map(),
  };
  async function loadTeamMetricsView({ refresh = false } = {}) {
    const body = document.getElementById('tm-body');
    const chip = document.getElementById('tm-sync');
    const scopeSel = document.getElementById('tm-scope');
    // All three are guarded together: a partially-rendered shell (or a test that mounts only part
    // of index.html) must not throw out of the loader the way an unguarded chip.hidden would.
    if (!body || !chip || !scopeSel) return;
    const seq = ++tmState.loadSeq;
    // Dimension labels for the tag group-by: repaint as soon as the list arrives, not only on the next render.
    loadAllTagDims().then((d) => { tmState.dims = d; if (tmState.data && tmState.tab === 'overview') renderTeamMetrics(); });
    body.classList.add('is-loading');
    body.setAttribute('aria-busy', 'true');
    setTmChipBusy(true);
    $$('#tm-range button').forEach((b) => b.classList.toggle('on', b.dataset.range === tmState.range));
    const custom = document.getElementById('tm-custom');
    if (custom) custom.hidden = tmState.range !== 'custom';
    const scopesData = await loadTmScopes({ force: true });
    // Why: An older load that goes on here can paint its empty state over the numbers of the newer one.
    if (seq !== tmState.loadSeq) return;                    // a newer load owns the page now
    const ids = [...scopesData.scopes.projects, ...scopesData.scopes.workspaces].map((x) => x.id);
    if (!ids.includes(tmState.scopeId)) tmState.scopeId = ids[0] || '';
    renderScopeOptions(scopeSel, scopesData.scopes, tmState.scopeId, { doc: document });
    if (!ids.length) {
      tmState.data = null;
      chip.hidden = true;
      body.classList.remove('is-loading');
      body.removeAttribute('aria-busy');
      body.replaceChildren(renderTmEmptyState({ doc: document }));
      applyTmTab();
      return;
    }
    // Instant paint (docs/team-metrics.md "Loading"): this scope's last payload of the session when
    // there is one, dimmed as stale; otherwise the page's skeleton — never the old scope's numbers,
    // and never a bare "Loading…" that makes the layout jump.
    const cached = tmState.cache.get(tmState.scopeId);
    if (!tmState.data && cached) {
      tmState.data = cached;
      renderTeamMetrics();
      body.classList.add('is-loading');
      body.setAttribute('aria-busy', 'true');
    } else if (!tmState.data) {
      body.replaceChildren(renderTmSkeleton({ doc: document, scopeKind: tmState.scopeId.startsWith('workspace:') ? 'workspace' : 'project' }));
    }
    applyTmTab();
    // aggregate=0: this page always re-aggregates the records itself (range/group/filter are local).
    // defer=1: the worktree answers now; a due fetch runs after the response and its `changed`
    // event reloads the page — the chip says "Checking origin…" meanwhile.
    const qs = new URLSearchParams({ scope: tmState.scopeId, range: 'all', aggregate: '0', defer: '1' });
    if (refresh) qs.set('refresh', '1');
    let data = null;
    try {
      data = await jsonFetch('GET', `/api/team-metrics?${qs}`);
      if (seq !== tmState.loadSeq) return;
    } catch (err) {
      // Why: An older load that fails late would otherwise wipe the numbers of the newer scope.
      if (seq !== tmState.loadSeq) return;                  // a stale failure must not blank a newer scope
      // Never keep the previous scope's records: a later range/group click would repaint scope A under scope B's name.
      tmState.data = null;
      tmState.lastAgg = null;
      tmState.cache.delete(tmState.scopeId);
      chip.hidden = true;
      body.classList.remove('is-loading');
      body.removeAttribute('aria-busy');
      body.replaceChildren(Object.assign(document.createElement('small'), { className: 'hint err', textContent: `Could not load team metrics: ${err.message}` }));
      applyTmTab();
      return;
    }
    tmState.data = data;
    tmState.cache.set(tmState.scopeId, data);
    chip.hidden = false;
    chip.replaceChildren(renderSyncChip(data, { doc: document, now: Date.now() }));
    if (refresh) {   // Refresh re-asks for the PRs too, and forgets what the lookups said: a warning outlives no successful Refresh
      const p = tmPrsFor(tmState.scopeId);
      p.asked.clear(); p.events = null; p.status = null; p.gen++;
    }
    renderTeamMetrics();
    body.removeAttribute('aria-busy');
    applyTmTab();
  }

  function tmPrsFor(scopeId) {
    if (!tmState.prs.has(scopeId)) tmState.prs.set(scopeId, { map: new Map(), asked: new Set(), status: null, inflight: false, loading: false, gen: 0, events: null, eventsInflight: false });
    return tmState.prs.get(scopeId);
  }

  /**
   * Every PR the merge-tracking Action recorded for the scope, once per scope per session (Refresh
   * asks again). The ones no run points at are drawn as work outside Worca. Without the Action
   * the list is empty and nothing changes.
   */
  async function ensureTmPrEvents() {
    const scopeId = tmState.scopeId;
    const pr = tmPrsFor(scopeId);
    if (pr.events || pr.eventsInflight || !tmState.data || tmState.tab !== 'timeline') return;
    pr.eventsInflight = true;
    try {
      const { ok, data: d } = await jsonResult('GET', `/api/team-metrics/pr-events?${new URLSearchParams({ scope: scopeId })}`);
      pr.events = ok && d && Array.isArray(d.prs) ? d.prs : [];
    } finally { pr.eventsInflight = false; }
    if (pr.events.length && tmState.scopeId === scopeId && tmState.tab === 'timeline' && currentView() === 'team-metrics') { tmState.tlKeepScroll = true; renderTmTimeline(); }
  }

  /** Tabs: Overview keeps the range/filter controls; the Timeline has its own calendar. */
  function applyTmTab() {
    const tl = tmState.tab === 'timeline';
    $$('#tm-tabs [data-tm-tab]').forEach((b) => {
      const on = b.dataset.tmTab === tmState.tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    const range = document.getElementById('tm-range');
    if (range) range.hidden = tl;
    const custom = document.getElementById('tm-custom');
    if (custom) custom.hidden = tl || tmState.range !== 'custom';
    const chips = document.getElementById('tm-filters');
    if (chips && tl) chips.hidden = true;
    const tagSel = document.getElementById('tm-tag');
    if (tagSel && tl) tagSel.hidden = true;
    // No data yet (skeleton, empty state, an error): #tm-body says so on either tab.
    const showTl = tl && !!tmState.data;
    const body = document.getElementById('tm-body');
    const host = document.getElementById('tm-timeline');
    if (body) body.hidden = showTl;
    if (host) host.hidden = !showTl;
    if (showTl) { renderTmTimeline(); tlScrollToNow(); }
  }

  function renderTmTimeline() {
    const host = document.getElementById('tm-timeline');
    const data = tmState.data;
    if (!host || !data) return;
    const pr = tmPrsFor(tmState.scopeId);
    const now = Date.now();
    tmState.tlItems = buildWorkItems(data.records || [], { prs: Object.fromEntries(pr.map), outside: pr.events || [], now });
    const scroll = host.querySelector('.tl-scroll');
    const keepScroll = scroll ? scroll.scrollLeft : 0;
    tmState.tlFit = tlFit(host);
    host.replaceChildren(renderTimeline({ ...tmState.tl, items: tmState.tlItems, now, prStatus: pr.status, prLoading: pr.loading, fit: tmState.tlFit }, { doc: document }));
    const next = host.querySelector('.tl-scroll');
    if (next && tmState.tlKeepScroll) next.scrollLeft = keepScroll;
    tmState.tlKeepScroll = false;
    void ensureTmPrs();
    void ensureTmPrEvents();
  }

  /**
   * Asks the server for the pull requests behind the runs the window can show (and a lookback
   * for work that started earlier), once per run per session. The page paints without them first;
   * "Checking pull requests…" shows meanwhile, and the answer repaints the timeline.
   */
  async function ensureTmPrs() {
    const scopeId = tmState.scopeId;
    const pr = tmPrsFor(scopeId);
    if (pr.inflight || !tmState.data || tmState.tab !== 'timeline') return;
    const win = timelineWindow(tmState.tl.zoom, tmState.tl.anchor);
    const lo = win.s - TL_PR_LOOKBACK;
    const need = (tmState.data.records || []).filter((r) => {
      const t = Date.parse(r.startedAt);
      return t >= lo && t < win.e && !pr.asked.has(r.id);
    });
    if (!need.length) return;
    await askTmPrs(scopeId, need, renderTmTimeline);
    repaintTmAfterPrs(scopeId);
  }

  /**
   * One lookup of the pull requests behind `need` (records), used by the Timeline. Asked once per run per session, answer or not: a failing lookup must not loop
   * (render → ask → fail → render). Refresh clears the set and tries again. `onStart` paints the
   * "checking" state once the records are marked asked. Callers repaint with repaintTmAfterPrs. A Refresh bumps
   * `pr.gen`: an answer (or failure) of a lookup that started before it is dropped.
   */
  async function askTmPrs(scopeId, need, onStart) {
    const pr = tmPrsFor(scopeId);
    const gen = pr.gen;
    pr.inflight = true; pr.loading = true;
    // Why: Marked before the answer: a failing lookup would otherwise repaint and ask again without end.
    for (const r of need) pr.asked.add(r.id);
    onStart();
    try {
      for (let i = 0; i < need.length; i += TL_PR_CHUNK) {
        const chunk = need.slice(i, i + TL_PR_CHUNK);
        const { ok, status, data: d } = await jsonResult('POST', '/api/team-metrics/prs', { scope: scopeId, runs: chunk.map(prLookupFor) });
        if (pr.gen !== gen) break;
        if (!ok) { pr.status = mergePrStatus(pr.status, { gh: 'unused', worcaError: refusalText(status, d, 'GET') }); break; }
        for (const [id, v] of Object.entries(d.prs || {})) pr.map.set(id, v);
        pr.status = mergePrStatus(pr.status, d.status);
      }
    } finally {
      pr.inflight = false; pr.loading = false;
    }
  }

  /** After a lookup: repaint the Timeline when it is on screen for that scope (the repaint asks for whatever is still unasked). */
  function repaintTmAfterPrs(scopeId) {
    if (tmState.scopeId !== scopeId || currentView() !== 'team-metrics') return;
    if (tmState.tab === 'timeline') { tmState.tlKeepScroll = true; renderTmTimeline(); }
  }

  function openTlPopover(hit) {
    closeTlPopover();
    const it = (tmState.tlItems || []).find((x) => x.key === hit.dataset.tlItem);
    if (!it) return;
    const pop = renderTimelinePopover(it, { doc: document, now: Date.now() });
    document.getElementById('tm-timeline').append(pop);
    const r = hit.getBoundingClientRect();
    const pw = pop.offsetWidth || 340; const ph = pop.offsetHeight || 300;
    const x = Math.min(Math.max(16, r.left + Math.min(r.width, 60)), window.innerWidth - pw - 16);
    let y = r.bottom + 8;
    if (y + ph > window.innerHeight - 16) y = Math.max(16, r.top - ph - 8);
    pop.style.left = `${x}px`; pop.style.top = `${y}px`;
    pop.querySelector('.tl-pop-x')?.focus();
  }

  function tlScrollToNow() {
    const sc = document.querySelector('#tm-timeline .tl-scroll');
    const win = timelineWindow(tmState.tl.zoom, tmState.tl.anchor, { fit: tmState.tlFit });
    const now = Date.now();
    if (!sc || now < win.s || now >= win.e) return;
    sc.scrollLeft = Math.max(0, ((now - win.s) / (win.e - win.s)) * win.W - sc.clientWidth / 2);
  }

  /** Delegated clicks inside #tm-timeline. Returns true when the click was the timeline's. */
  function onTimelineClick(e) {
    const t = e.target;
    if (t.closest('[data-tl-close]')) { closeTlPopover(); return true; }
    if (t.closest('.tl-pop')) return true;
    const hit = t.closest('[data-tl-item]');
    if (hit) { openTlPopover(hit); return true; }
    const tl = tmState.tl;
    const ctl = t.closest('[data-tl-filter],[data-tl-mode],[data-tl-shift],[data-tl-today],[data-tl-zoom],[data-tl-day],[data-tl-week]');
    closeTlPopover();
    if (!ctl) return false;
    const d = ctl.dataset;
    if (d.tlFilter) tl.filter = tl.filter === d.tlFilter ? null : d.tlFilter;
    // Why: setItem throws when the browser storage is full or blocked: the click would then change nothing.
    else if (d.tlMode) { tl.mode = d.tlMode; try { localStorage.setItem('worca.teamMetrics.tlMode', tl.mode); } catch { /* private mode */ } }
    else if (d.tlShift) tl.anchor = shiftAnchor(tl.zoom, tl.anchor, Number(d.tlShift));
    else if (d.tlToday) tl.anchor = Date.now();
    else if (d.tlZoom && TL_ZOOMS.includes(d.tlZoom)) tl.zoom = d.tlZoom;
    else if (d.tlDay) { tl.zoom = 'day'; tl.anchor = Number(d.tlDay) + 12 * 3_600_000; }
    else if (d.tlWeek) { tl.zoom = 'week'; tl.anchor = Number(d.tlWeek) + 12 * 3_600_000; }
    tmState.tlKeepScroll = !!(d.tlFilter || d.tlMode);
    renderTmTimeline();
    if (d.tlToday) tlScrollToNow();
    return true;
  }

  let tmCostReport = null;   // one instance, as Statistics keeps: a re-render morphs the same chart
  function tmCostReportFor() {
    if (tmCostReport) return tmCostReport;
    let reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* no matchMedia */ }
    tmCostReport = createCostReport({
      doc: document, fmt: { usd: fmtUsd, usd4: fmtUsd4, duration: fmtDuration, estTitle, hours: DEFAULT_FMT.hours },
      storage: localStorage, reducedMotion: reduced, stateKey: TM_COST_STATE_KEY, viewsKey: TM_COST_VIEWS_KEY,
      onOpenRuns: null,                                   // teammates' runs: most are not in this machine's Runs list
      onDownload: (csv, name) => downloadStatsCsv(csv, name),
      csvName: (_st, key) => `team-metrics-${tmState.scopeId.replace(/[^a-z0-9-]+/gi, '-')}-${tmState.range}-cost-${key.replace(/[^a-z0-9._-]+/gi, '-')}.csv`,
      extras: ({ runs, by, byLabel }) => ({
        lead: renderMissingTagsStrip(missingKeyTodos(runs, tmState.dims), { doc: document, fmt: { usd: fmtUsd }, dims: tmState.dims }),
        tail: [renderHeatGrid(heatGrid(runs, { by }), { doc: document, fmt: { usd: fmtUsd }, byLabel })],
      }),
    });
    return tmCostReport;
  }

  function renderTeamMetrics() {
    const body = document.getElementById('tm-body');
    const data = tmState.data;
    if (!body || !data) return;
    // Run tags: the keys and tags on the loaded records; a group-by or tag filter they no longer carry falls back.
    const loadedTags = [...new Set((data.records || []).flatMap(recordTags))];
    const tagKeys = [...new Set(loadedTags.map((t) => t.split(':')[0]))].sort();
    if (tmState.groupBy.startsWith('tag:') && !tagKeys.includes(tmState.groupBy.slice(4))) tmState.groupBy = 'workflow';
    if (tmState.tag && !loadedTags.includes(tmState.tag)) tmState.tag = '';
    const aggFilter = { ...tmState.filter, ...(tmState.tag ? { tags: [tmState.tag] } : {}) };
    let agg;
    try {
      agg = aggregate(data.records, { range: tmState.range, from: tmState.from || null, to: tmState.to || null, groupBy: tmState.groupBy, filter: aggFilter, now: Date.now(), humanRateUsd: data.humanRateUsd ?? 0 });
    } catch (err) {
      body.classList.remove('is-loading');
      body.replaceChildren(Object.assign(document.createElement('small'), { className: 'hint err', textContent: err.message }));
      return;
    }
    agg.homeSlug = data.scope?.home ?? null;
    let homeHint = null;
    if (data.scope?.kind === 'workspace') {
      homeHint = document.createElement('small');
      homeHint.className = 'hint tm-home-hint';
      homeHint.append('Metrics home ', Object.assign(document.createElement('code'), { className: 'mono', textContent: data.scope.home || '—' }),
        ` · records from ${(data.scope.sources || []).length} member repositor${(data.scope.sources || []).length === 1 ? 'y' : 'ies'}, grouped by workspace name`);
    }
    // View chips. Cost is the Cost and value report over the team records in the range; the page's
    // #tm-tag select and #tm-filters chips step aside there (the report has its own filter bar).
    const view = tmState.view;
    let costEl = null;
    if (view === 'cost') {
      const facts = recordFacts(data.records || [], { range: tmState.range, from: tmState.from || null, to: tmState.to || null, now: Date.now() });
      const r = tmCostReportFor();
      r.update({
        data: { bucket: facts.bucket, humanRateUsd: data.humanRateUsd ?? 0,
          report: { buckets: facts.buckets, runs: facts.runs, prevRuns: facts.prevRuns, ask: null } },
        dims: tmState.dims, rangeLabel: tmRangeLabel(facts, tmState.range), range: TM_DELTA_RANGE[tmState.range] || 'custom',
      });
      costEl = r.el;
    }
    body.classList.remove('is-loading');
    body.replaceChildren(renderTeamMetricsBody(agg, { doc: document, now: Date.now(), scopeKind: data.scope?.kind || 'project', sort: tmState.sort, filter: tmState.filter, homeHint, runLimit: tmState.runLimit, tagKeys, tagDims: tmState.dims, view, costEl }));
    tmState.lastAgg = agg;
    // The #tm-tag select, beside the range controls (replaced on every render; hidden with the flag off).
    const tagSel = renderTagFilterSelect(data.records || [], tmState.tag, { doc: document });
    if (tmState.tab === 'timeline' || view === 'cost') tagSel.hidden = true;
    const oldTag = document.getElementById('tm-tag');
    oldTag?.replaceWith(tagSel);
    void paintPooledBudgetTile(tmState.scopeId, data.records || []);   // team policy: advisory tile, when the scope's policy sets one
    const chips = document.getElementById('tm-filters');
    const active = Object.entries(tmState.filter).filter(([, v]) => v != null);
    chips.hidden = view === 'cost' || !(active.length || tmState.tag);
    chips.replaceChildren(...active.map(([dim, key]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip tm-filter-chip'; b.dataset.dim = dim;
      // Show the breakdown row's label (e.g. "Bugfix", "#412 Idempotency"), not the raw key (wf_bug, github-issues:#412).
      const row = (agg.breakdowns[dim === 'models' ? 'models' : dim] || []).find((r) => r.key === key);
      b.textContent = `${dim}: ${row ? row.label : key === '__none__' ? 'none' : key} ×`;
      return b;
    }));
    if (tmState.tag) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'chip tm-filter-chip'; b.dataset.dim = 'tag';
      b.textContent = `tag: ${tmState.tag} ×`;
      chips.append(b);
    }
  }

  // Delegated events on the view section.
  const tmSection = document.querySelector('section[data-view="team-metrics"]');

  const life = new window.AbortController();   // ends with destroy()
  let tlResizeTimer = null;

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    if (tmSection) {
      tmSection.addEventListener('change', (e) => {
        if (e.target.id === 'tl-outside') {
          tmState.tl.outside = e.target.checked;
          try { localStorage.setItem('worca.teamMetrics.tlOutside', tmState.tl.outside ? '1' : '0'); } catch { /* private mode */ }
          closeTlPopover();
          tmState.tlKeepScroll = true;
          renderTmTimeline();
          return;
        }
        if (e.target.id === 'tm-scope') {
          tmState.scopeId = e.target.value;
          tmState.filter = {};
          tmState.tag = '';
          tmState.sort = {};                                  // column sorts belong to the old scope's rows
          tmState.runLimit = TM_RUN_PAGE;                     // a new scope starts capped again
          tmState.data = null; tmState.lastAgg = null;        // never render the old scope under the new name
          // Group by carries over: every choice applies to both scope kinds (spend is never stacked by project).
          localStorage.setItem('worca.teamMetrics.scope', tmState.scopeId);
          loadTeamMetricsView();
        }
        else if (e.target.id === 'tm-group') { tmState.groupBy = e.target.value; renderTeamMetrics(); }
        else if (e.target.id === 'tm-tag') { tmState.tag = e.target.value; renderTeamMetrics(); }
        else if (e.target.id === 'tm-from' || e.target.id === 'tm-to') { tmState[e.target.id === 'tm-from' ? 'from' : 'to'] = e.target.value; if (tmState.from && tmState.to) renderTeamMetrics(); }
      });
      tmSection.addEventListener('click', async (e) => {
        const tabBtn = e.target.closest('[data-tm-tab]');
        if (tabBtn) {
          closeTlPopover();
          location.hash = tabBtn.dataset.tmTab === 'timeline' ? 'team-metrics/timeline' : 'team-metrics';
          return;
        }
        const viewBtn = e.target.closest('[data-tm-view]');
        if (viewBtn) {
          tmState.view = viewBtn.dataset.tmView;
          storeChoice(TM_VIEW_KEY, tmState.view);
          renderTeamMetrics();
          return;
        }
        if (e.target.closest('#tm-timeline')) { onTimelineClick(e); return; }
        closeTlPopover();
        const rangeBtn = e.target.closest('#tm-range button');
        if (rangeBtn) {
          tmState.range = rangeBtn.dataset.range;
          $$('#tm-range button').forEach((b) => b.classList.toggle('on', b === rangeBtn));
          document.getElementById('tm-custom').hidden = tmState.range !== 'custom';
          if (tmState.range !== 'custom' || (tmState.from && tmState.to)) renderTeamMetrics();
          return;
        }
        const sortTh = e.target.closest('table.tm-tbl th[data-sort]');
        if (sortTh) {
          const dim = sortTh.closest('table').dataset.dim;
          const cur = tmState.sort[dim];
          tmState.sort[dim] = { key: sortTh.dataset.sort, dir: cur && cur.key === sortTh.dataset.sort && cur.dir === 'desc' ? 'asc' : 'desc' };
          return renderTeamMetrics();
        }
        const row = e.target.closest('tr[data-filter-dim]');
        if (row) {
          const { filterDim, filterKey } = row.dataset;
          tmState.filter = { ...tmState.filter, [filterDim]: tmState.filter[filterDim] === filterKey ? null : filterKey };
          return renderTeamMetrics();
        }
        if (e.target.closest('.tm-show-all')) { tmState.runLimit = Infinity; return renderTeamMetrics(); }
        const chipBtn = e.target.closest('.tm-filter-chip');
        if (chipBtn) {
          if (chipBtn.dataset.dim === 'tag') tmState.tag = '';
          else tmState.filter = { ...tmState.filter, [chipBtn.dataset.dim]: null };
          return renderTeamMetrics();
        }
        if (e.target.closest('.tm-export')) {
          const csv = toCsv(tmState.lastAgg ? tmState.lastAgg.runs : []);
          const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
          const a = Object.assign(document.createElement('a'), { href: url, download: `team-metrics-${tmState.scopeId.replace(/[^a-z0-9-]+/gi, '-')}-${tmState.range}.csv` });
          document.body.append(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          return;
        }
        if (e.target.closest('.tm-refresh')) return loadTeamMetricsView({ refresh: true });
        if (e.target.closest('.tm-push-now')) {
          const b = e.target.closest('.tm-push-now');
          const res = await withButton(b, async () => { const m = await tmPost('/api/team-metrics/flush', { scope: tmState.scopeId }); return m ? { ok: false, error: m } : { ok: true }; },
            { busy: 'Pushing…', done: 'Pushed' });
          if (res.skipped) return;
          // loadTeamMetricsView re-renders the section and replaces this button, so reloading at
          // once would wipe "Pushed" before anyone sees it. Reload after the done state on success.
          if (res.ok) setTimeout(() => loadTeamMetricsView(), BUTTON_DONE_MS);
          else {
            await loadTeamMetricsView();
            notify({ tone: 'err', title: failedTitle(res.error, 'Push failed', 'It may not have been pushed'), detail: res.error, key: 'tm-push', action: { label: 'Retry', run: () => document.querySelector('.tm-push-now')?.click() } });
          }
          return;
        }
        if (e.target.closest('.tm-check-now')) {
          const b = e.target.closest('.tm-check-now');
          const res = await withButton(b, async () => { const m = await tmPost('/api/team-metrics/discover'); return m ? { ok: false, error: m } : { ok: true }; },
            { busy: 'Checking…', done: 'Checked' });
          if (res.skipped) return;
          if (res.ok) setTimeout(() => loadTeamMetricsView(), BUTTON_DONE_MS);
          else {
            await loadTeamMetricsView();
            notify({ tone: 'err', title: 'Check failed', detail: res.error, key: 'tm-check', action: { label: 'Retry', run: () => document.querySelector('.tm-check-now')?.click() } });
          }
          return;
        }
      });
      tmSection.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && document.querySelector('.tl-pop')) { closeTlPopover(); return; }
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const t = e.target.closest('tr[data-filter-dim], table.tm-tbl th[data-sort]');
        if (t) { e.preventDefault(); t.click(); }
      });
      // Chart tooltip: reuse the Stats pattern (pointerover/focusin on .ch-hit → #tm-tip).
      bindChartTips(tmSection, document.getElementById('tm-tip'));
      // The Timeline's calendar fills the card: repaint it at the new width (debounced). Watching the
      // host, not the window, also catches the page's scrollbar appearing when the rows grow.
      const tlOnResize = () => {
        clearTimeout(tlResizeTimer);
        tlResizeTimer = setTimeout(() => {
          const host = document.getElementById('tm-timeline');
          if (!host || host.hidden || currentView() !== 'team-metrics' || tmState.tab !== 'timeline' || !tmState.data) return;
          if (tlFit(host) === tmState.tlFit) return;
          closeTlPopover();
          tmState.tlKeepScroll = true;
          renderTmTimeline();
        }, 150);
      };
      const tlHost = document.getElementById('tm-timeline');
      if (tlHost && typeof window.ResizeObserver === 'function') {
        const watch = new window.ResizeObserver(tlOnResize);
        watch.observe(tlHost);
        life.signal.addEventListener('abort', () => watch.disconnect());
      } else window.addEventListener('resize', tlOnResize, { signal: life.signal });
    }
  }

  /** Stop what outlives the page: the width watch, its timer, and a load still on its way. */
  function destroy() {
    life.abort();
    clearTimeout(tlResizeTimer);
    tmState.loadSeq++;
  }

  return {
    tmCache, peekTmScopes, loadTmScopes, tmState, loadTeamMetricsView, applyTmTab, renderTeamMetrics, wire,
    load: loadTeamMetricsView, paint: renderTeamMetrics, destroy,
  };
}
