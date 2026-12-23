// ui/public/workspace-map/map-tab.mjs — the Map tab of a workspace: the drawing, its filters, and the links a person adds, confirms or
// hides.
import { jsonResult, refusalText } from '../http.mjs';
import { emptyMapFilters, renderMapTab } from '../workspace-map-view.mjs';
import { cssEscape } from '../page-util.mjs';

// A selector that finds the focused control again in the repainted tab ('' = nothing to restore):
// an add-form field, a filter select, a row action, a graph pair, a coverage chip, or one of the
// tab's single buttons. A frame (another window, a finished scan) repaints under the keyboard.
function wdMapFocusSelector(el) {
  if (!el || !el.closest) return '';
  const q = (v) => `"${cssEscape(String(v || ''))}"`;
  if (el.closest('.wm-add-form') && el.name) return `.wm-add-form [name=${q(el.name)}]`;
  if (el.matches('select.wm-filter')) return `select.wm-filter[data-filter=${q(el.dataset.filter)}]`;
  const act = el.matches('.wm-actions button') && [...el.classList].find((c) => /^wm-(confirm|reject|clear|del)$/.test(c));
  if (act) return `.wm-row[data-edge=${q(el.dataset.edge)}] .${act}`;
  if (el.matches('.wm-pair')) return `.wm-pair[data-from=${q(el.dataset.from)}][data-to=${q(el.dataset.to)}]`;
  if (el.matches('.wm-chip')) return `.wm-chip[data-value=${q(el.dataset.value)}]`;
  if (el.matches('button.wm-filter[data-filter="all"]')) return 'button.wm-filter[data-filter="all"]';
  const one = ['wm-add', 'wm-regen', 'wm-rescan', 'wm-pair-chip'].find((c) => el.classList.contains(c));
  return one ? `.${one}` : '';
}

export function createMapTab({ deps }) {
  const { workspaceById, refreshWorkspacesPage, setWdError } = deps;

  // ---- Map tab: the scan's interconnection map ----
  // GET /api/workspaces/:id/map when the tab is built and on a map / scan frame (WD_MAP_ACTIONS).
  // Filters live on wsDetail and die with the page.
  let wdMapToken = 0;
  function buildWdMap(sec, id) {
    sec.innerHTML = '';
    sec.classList.add('wd-sec-map');
    sec.appendChild(Object.assign(document.createElement('small'), { className: 'hint', textContent: 'Loading…' }));
    // (mapFocus: defensive — a reopened page is a new wsDetail; this covers a builder retry on the same page.)
    if (deps.wsDetail) { deps.wsDetail.map = null; deps.wsDetail.mapError = ''; deps.wsDetail.mapFilters = emptyMapFilters(); deps.wsDetail.mapFocus = null; }
    void loadWdMap(id);
  }
  // The newest request wins: an older answer that lands last is dropped (wdMapToken).
  async function loadWdMap(id) {
    const token = ++wdMapToken;
    const { ok, status, data } = await jsonResult('GET', `/api/workspaces/${encodeURIComponent(id)}/map`);
    if (token !== wdMapToken || !deps.wsDetail || deps.wsDetail.id !== id) return;
    if (ok) deps.wsDetail.map = data;
    deps.wsDetail.mapError = ok ? '' : refusalText(status, data, 'GET');
    paintWdMap();
    // An override's keyboard target (wdMapMutation) waits for the first paint of a map loaded after
    // its answer: its own reload, or a frame's newer one that overtook it. An older load that still
    // paints (it began before the answer) shows the old table and must not take it.
    const pending = deps.wsDetail.mapFocus;
    if (pending && token >= pending.from) { deps.wsDetail.mapFocus = null; focusWdMapRow(pending.edge, pending.action); }
  }
  // Reload the Map tab when it has been built; never builds it (a lazy tab stays lazy).
  function refreshWdMap() {
    const sec = deps.wsDetail && deps.wsDetail.screen && deps.wsDetail.screen.querySelector('.pd-sec[data-sec="map"]');
    if (!sec || sec.dataset.loaded !== '1') return Promise.resolve();
    return loadWdMap(deps.wsDetail.id);
  }
  // Repaint from wsDetail.map + filters. The add-form draft, the horizontal scroll of the graph and
  // of the edge table (its last column holds the actions) and the focused control survive the
  // repaint (a frame can land while the user types).
  function paintWdMap({ focus = '' } = {}) {
    const sec = deps.wsDetail && deps.wsDetail.screen && deps.wsDetail.screen.querySelector('.pd-sec[data-sec="map"]');
    if (!sec) return;
    const draft = {};
    for (const f of sec.querySelectorAll('.wm-add-form [name]')) draft[f.name] = f.value;
    const active = document.activeElement && sec.contains(document.activeElement) ? document.activeElement : null;
    const again = wdMapFocusSelector(active);
    const scroll = sec.querySelector('.wm-graph-scroll');
    const left = scroll ? scroll.scrollLeft : 0;
    const tableScroll = sec.querySelector('.wm-table-scroll');
    const tableLeft = tableScroll ? tableScroll.scrollLeft : 0;
    const data = { ...(deps.wsDetail.map || { map: null, edges: [] }), workspace: workspaceById(deps.wsDetail.id), error: deps.wsDetail.mapError || '' };
    sec.replaceChildren(renderMapTab(data, { doc: document, filters: deps.wsDetail.mapFilters || emptyMapFilters() }));
    for (const f of sec.querySelectorAll('.wm-add-form [name]')) {
      if (!(f.name in draft)) continue;
      if (f.tagName === 'SELECT' && ![...f.options].some((o) => o.value === draft[f.name])) continue;
      f.value = draft[f.name];
    }
    const next = sec.querySelector('.wm-graph-scroll');
    if (next && left) next.scrollLeft = left;
    const nextTable = sec.querySelector('.wm-table-scroll');
    if (nextTable && tableLeft) nextTable.scrollLeft = tableLeft;
    const target = (focus && sec.querySelector(focus)) || (again && sec.querySelector(again)) || null;
    if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
  }
  function setWdMapFilters(patch, focus = '') {
    if (!deps.wsDetail) return;
    deps.wsDetail.mapFilters = patch === null ? emptyMapFilters() : { ...emptyMapFilters(), ...(deps.wsDetail.mapFilters || {}), ...patch };
    paintWdMap({ focus });
  }
  // A pair in the graph (click, Enter or Space): filter the table to it; the same pair again clears.
  function toggleWdMapPair(from, to) {
    const cur = deps.wsDetail && deps.wsDetail.mapFilters && deps.wsDetail.mapFilters.pair;
    const same = cur && cur.from === from && cur.to === to;
    setWdMapFilters({ pair: same ? null : { from, to } }, `.wm-pair[data-from="${cssEscape(from)}"][data-to="${cssEscape(to)}"]`);
  }
  // A filter button: a coverage chip or a graph node (member, toggles), the pair chip, Clear filters.
  function clickWdMapFilter(node) {
    const key = node.dataset.filter;
    const value = node.dataset.value || '';
    if (key === 'all') return setWdMapFilters(null, 'select.wm-filter[data-filter="member"]');
    if (key === 'pair') return setWdMapFilters({ pair: null }, 'select.wm-filter[data-filter="member"]');
    if (key !== 'member') return;
    const cur = (deps.wsDetail && deps.wsDetail.mapFilters && deps.wsDetail.mapFilters.member) || '';
    setWdMapFilters({ member: cur === value ? '' : value }, node.classList.contains('wm-chip') ? `.wm-chip[data-value="${cssEscape(value)}"]` : '');
  }
  // One override call. The button is busy while it runs and a second press is ignored;
  // an error lands on the page header (or on `onError`), gives a button that held the keyboard its
  // focus back, and on a 404 (the edge or the workspace is gone) also reloads the tab; success
  // clears it, runs `onOk`, reloads the list (the description may have been re-rendered) and the
  // Map tab, and puts the keyboard back on the pressed row or button (`wsDetail.mapFocus`, taken
  // by the first newer paint in loadWdMap).
  async function wdMapMutation(btn, method, url, body, { onError = null, onOk = null } = {}) {
    const screen = deps.wsDetail && deps.wsDetail.screen;
    if (!screen || (btn && btn.disabled)) return false;
    const fail = (text) => (onError ? onError(text) : setWdError(screen, text));
    const edge = (btn && btn.dataset && btn.dataset.edge) || '';
    // The pressed control, for the keyboard: a row action (with its edge) or a single button.
    const action = (btn && btn.classList && [...btn.classList].find((c) => /^wm-(confirm|reject|clear|del|add|regen)$/.test(c))) || '';
    const hadFocus = Boolean(btn) && document.activeElement === btn;
    if (btn) btn.disabled = true;
    try {
      const { ok, status, data } = await jsonResult(method, url, body);
      if (!ok) {
        fail(refusalText(status, data));
        if (status === 404) void refreshWdMap();
        return false;
      }
      setWdError(screen, '');
      if (onOk) onOk(data);
      // The keyboard goes back to the row (or the pressed single button) in the first paint of a map
      // loaded AFTER this answer: our own reload, or a frame's newer reload that overtook it (newest
      // wins) — loadWdMap takes it.
      if (action && deps.wsDetail) deps.wsDetail.mapFocus = { edge, action, from: wdMapToken + 1 };
      await refreshWorkspacesPage();
      await refreshWdMap();
      return true;
    } finally {
      if (btn && btn.isConnected) {
        btn.disabled = false;
        // A refused press keeps its button: hand the keyboard back to it (Chrome drops the focus of a
        // button that turns disabled), unless the press did not hold the focus or the user moved on.
        const cur = document.activeElement;
        if (hadFocus && (!cur || cur === document.body || !cur.isConnected)) btn.focus({ preventScroll: true });
      }
    }
  }
  // After an override the tab is rebuilt: a keyboard user whose control went away stays where it was
  // — on the same row: the same action if the row still has it, else Clear (never the opposite
  // verdict, so a second Enter cannot flip what was just decided), else its first action; on the
  // same single button (Add edge); else on the tab panel (initDetailTabs gives it tabindex 0).
  function focusWdMapRow(edge, action = '') {
    const sec = deps.wsDetail && deps.wsDetail.screen && deps.wsDetail.screen.querySelector('.pd-sec[data-sec="map"]');
    const cur = document.activeElement;
    if (!sec || (cur && cur !== document.body && cur.isConnected)) return;
    const row = edge ? sec.querySelector(`.wm-row[data-edge="${cssEscape(edge)}"]`) : null;
    const pick = (sel) => (row ? row.querySelector(sel) : null);
    const target = (action && pick(`.wm-actions .${action}`)) || pick('.wm-actions .wm-clear') || pick('.wm-actions button')
      || (!edge && action ? sec.querySelector(`.${action}`) : null) || sec;
    target.focus({ preventScroll: true });
  }
  const wdMapUrl = (tail = '') => `/api/workspaces/${encodeURIComponent(deps.wsDetail.id)}/map${tail}`;
  function setWdEdgeState(btn, state) {
    return wdMapMutation(btn, 'PUT', wdMapUrl(`/edges/${encodeURIComponent(btn.dataset.edge || '')}`), { state });
  }
  function deleteWdManualEdge(btn) {
    return wdMapMutation(btn, 'DELETE', wdMapUrl(`/edges/${encodeURIComponent(btn.dataset.edge || '')}`));
  }
  function addWdManualEdge(btn) {
    const box = btn.closest('.wm-add-box');
    if (!box) return Promise.resolve(false);
    // The LIVE add box: a frame may repaint the tab while the request runs, so the answer (an error
    // to show, or a saved form to clear) goes to the box on screen, not to the one that was pressed.
    const liveBox = () => (deps.wsDetail && deps.wsDetail.screen && deps.wsDetail.screen.querySelector('.pd-sec[data-sec="map"] .wm-add-box')) || box;
    const val = (name) => ((box.querySelector(`[name="${name}"]`) || {}).value || '').trim();
    const say = (text) => { const msg = liveBox().querySelector('.wm-add-msg'); if (msg) { msg.textContent = text; msg.hidden = !text; } };
    const body = { from: val('wm-from'), to: val('wm-to'), kind: val('wm-kind'), display: val('wm-display'), detail: val('wm-detail') };
    if (!body.from || !body.to || body.from === body.to) { say('Pick two different projects'); return Promise.resolve(false); }
    if (!body.display) { say('Name the edge'); return Promise.resolve(false); }
    say('');
    return wdMapMutation(btn, 'POST', wdMapUrl('/edges'), body, {
      onError: say,
      onOk: () => {
        const live = liveBox();
        for (const n of ['wm-display', 'wm-detail']) { const f = live.querySelector(`[name="${n}"]`); if (f) f.value = ''; }
      },
    });
  }
  function regenerateWdDescription(btn) {
    return wdMapMutation(btn, 'POST', wdMapUrl('/render'), {});
  }

  return {
    buildWdMap, refreshWdMap, setWdMapFilters, toggleWdMapPair, clickWdMapFilter, setWdEdgeState, deleteWdManualEdge,
    addWdManualEdge, regenerateWdDescription,
  };
}
