// ui/public/workspace-map/workspaces-page.mjs — the Workspaces page: the list, and the page of one workspace with its tabs.
import { jsonResult, refusalText } from '../http.mjs';
import { createSlideDetail } from '../detail-shell.mjs';
import { engineChoiceLabel } from '../../../src/shared/engine-switch.mjs';
import { renderWsSummary } from '../team-metrics-surfaces.mjs';
import { openWorkspaceGuide, shouldAutoOpenWorkspaceGuide } from '../workspace-guide.mjs';
import { gitOn } from '../git-gate.mjs';
import { createWorkspaceOverview } from './overview-tab.mjs';
import { closeWsEdit, createWorkspaceRescan, setWdError, WS_RESCAN_ENDED } from './rescan.mjs';
import { createMapTab } from './map-tab.mjs';
import { createWorkspaceWizard } from './wizard.mjs';
import { createScanModels } from './scan-models.mjs';
import { CHEVRON_RIGHT_SVG } from '../projects/projects-page.mjs';
import { PD_TAB_ICONS, scheduleDependentsNote } from '../projects/project-page.mjs';
import { $, cssEscape, histEmpty, holdAnim, reportStatus } from '../page-util.mjs';
import { LAST_WORKSPACE_KEY } from '../new-run/run-target.mjs';

export function buildWorkspaceRow(w, known) {
  const item = document.createElement('div');
  item.className = 'ws-item';
  item.dataset.workspaceId = w.id || '';
  const row = document.createElement('div');
  row.className = 'ws-row';
  row.setAttribute('role', 'button');
  row.tabIndex = 0;
  row.setAttribute('aria-label', `Open ${w.name || w.id}`);
  const main = document.createElement('div');
  main.className = 'ws-main';
  const name = document.createElement('div');
  name.className = 'ws-name';
  name.textContent = w.name || w.id || '(unnamed)';
  if (Array.isArray(w.exists) && w.exists.some((e) => !e)) {
    const stale = document.createElement('span');
    stale.className = 'ws-stale badge red';
    stale.textContent = 'missing projects';
    name.append(' ', stale);
  }
  // Collapsed: the name and one sentence with the counts, then a strip
  // with an icon per project and the metrics summary. paintSyncChips fills the sync parts;
  // paintWsMetricsRows rewrites .ws-projects on every team-metrics frame.
  const roll = document.createElement('span');
  roll.className = 'ws-rollup tone-muted';
  const rollDot = document.createElement('span'); rollDot.className = 'ws-rollup-dot'; rollDot.setAttribute('aria-hidden', 'true');
  const rollTxt = document.createElement('span'); rollTxt.className = 'ws-rollup-txt'; rollTxt.textContent = 'Checking…';
  roll.append(rollDot, rollTxt);
  const head = document.createElement('div');
  head.className = 'ws-head-line';
  head.append(name, roll);
  const strip = document.createElement('div');
  strip.className = 'ws-strip';
  const members = document.createElement('span');
  members.className = 'ws-strip-members';
  const sep = document.createElement('span');
  sep.className = 'ws-strip-sep'; sep.setAttribute('aria-hidden', 'true'); sep.textContent = '|';
  const sum = document.createElement('small');
  sum.className = 'ws-projects';
  sum.replaceChildren(known ? renderWsSummary(known, { doc: document }) : renderWsSummary(w, { doc: document, pending: true }));
  strip.append(members, sep, sum);
  main.append(head, strip);
  const actions = document.createElement('div');
  actions.className = 'ws-actions';
  const syncAll = document.createElement('button');
  syncAll.type = 'button'; syncAll.className = 'btn btn-quiet btn-sm ws-sync-all'; syncAll.hidden = true;
  const n = Array.isArray(w.projectPaths) ? w.projectPaths.length : 0;
  const toggle = document.createElement('button');
  toggle.type = 'button'; toggle.className = 'btn btn-sm ws-toggle';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.textContent = `Show ${n} project${n === 1 ? '' : 's'}`;
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'btn btn-sm btn-quiet btn-icon proj-open ws-open';
  open.setAttribute('aria-label', 'Open workspace details');
  open.innerHTML = CHEVRON_RIGHT_SVG;   // static markup
  actions.append(syncAll, toggle, open);
  row.append(main, actions);
  // The project table sits outside the row, so its buttons never open the workspace page.
  const table = document.createElement('div');
  table.className = 'table-wrap ws-table';
  table.hidden = true;
  table.id = `ws-table-${w.id}`;
  toggle.setAttribute('aria-controls', table.id);
  // The member strip stays while git is off: paintWsSyncItem paints names + kind chips there.
  for (const x of [roll, syncAll, toggle, table]) x.dataset.needsGit = '';
  item.append(row, table);
  if (!known) item.setAttribute('aria-busy', 'true');
  return item;
}

// ---------------------------------------------------------------------------
// Workspace page (#workspaces/<id>[/map|/team]) — the project page's twin: the same two-screen
// slide, the same header card, pills and stat cards (it rides the pd- classes), and all
// editing — description, re-scan, delete, metrics home, policy home, routing, the map's overrides —
// lives here.
// ---------------------------------------------------------------------------
const WS_TABS = ['overview', 'map', 'team', 'actions', 'automations'];
// workspaces-changed actions that can change the Map tab: an override or a scan's save.
const WD_MAP_ACTIONS = new Set(['map', 'scan-created', 'scan-updated', 'members']);   // members: a removal prunes the map
export function parseWsParam(param = '') {
  const s = String(param || '');
  if (!s) return null;
  const i = s.indexOf('/');
  const id = i === -1 ? s : s.slice(0, i);
  const tab = i === -1 ? '' : s.slice(i + 1);
  return { id, tab: WS_TABS.includes(tab) && tab !== 'overview' ? tab : 'overview' };
}
export const wsParamFor = (id, tab = 'overview') => (WS_TABS.includes(tab) && tab !== 'overview' ? `${id}/${tab}` : id);

/** Sends a workspace's waiting records home (`policy-route`, `metrics-route`): the server's list, or why there is none. */
async function postRoute(id, route) {
  const { ok, status, data } = await jsonResult('POST', `/api/workspaces/${encodeURIComponent(id)}/${route}`);
  return ok ? data : { error: status ? data.error || 'routing failed' : refusalText(status) };
}

export function createWorkspacesView({ host: el, deps }) {
  const {
    state, hdMarkdown, localStorage, router, parseHash, showView, currentView, bindMarkdown, bindMarkdownReady,
    projectByKey, paintPdBranchCards, refreshSyncChips, paintWsPolicyLines, loadTmScopes, pluginModal,
    cancelPluginModal, closePluginModal, openTmEnableDialog, addProjectFlow, scanEngineAsk, confirmModal,
    openFolderBrowser, loadProjects, renderProjectOptions, showClaudeSignedOut, beginRun, setRunTarget,
    paintSyncChips, syncCheckedNodes, peekTmScopes, buildWdActions, buildWdAutomations, initDetailTabs, detailTabsOf,
    openWsPolicyHomeSheet, loadOnboarding, startGuide,
  } = deps;

  const workspaceOverview = createWorkspaceOverview({
    deps: {
      state, hdMarkdown,
      loadTmScopes: (...a) => loadTmScopes(...a), pluginModal: (...a) => pluginModal(...a), cancelPluginModal: (...a) => cancelPluginModal(...a),
      closePluginModal: (...a) => closePluginModal(...a), openTmEnableDialog: (...a) => openTmEnableDialog(...a),
      paintWsMetricsRows: (...a) => paintWsMetricsRows(...a), bindMarkdown: (...a) => bindMarkdown(...a),
      bindMarkdownReady: (...a) => bindMarkdownReady(...a), renderWsRescan: (...a) => renderWsRescan(...a), projectByKey: (...a) => projectByKey(...a),
      paintPdBranchCards: (...a) => paintPdBranchCards(...a), refreshSyncChips: (...a) => refreshSyncChips(...a),
      paintWsPolicyLines: (...a) => paintWsPolicyLines(...a), wsParamFor: (...a) => wsParamFor(...a), workspaceById: (...a) => workspaceById(...a),
      get wsRouteResults() { return wsRouteResults; }, get wsDetail() { return wsDetail; }, get wsRescans() { return wsRescans; },
    },
  });
  const { paintWdMetrics, openWsHomeSheet, buildWdOverview, refreshWdOverview, buildWdTeam } = workspaceOverview;

  const workspaceRescan = createWorkspaceRescan({
    host: el,
    deps: {
      state,
      scanEngineAsk: (...a) => scanEngineAsk(...a), scanModelPrompt: (...a) => scanModelPrompt(...a),
      putWorkspaceScanModels: (...a) => putWorkspaceScanModels(...a), paintWsPolicyLines: (...a) => paintWsPolicyLines(...a),
      paintWsMetricsRows: (...a) => paintWsMetricsRows(...a), workspaceById: (...a) => workspaceById(...a),
      refreshWdOverview: (...a) => refreshWdOverview(...a), addProjectFlow: (...a) => addProjectFlow(...a), pluginModal: (...a) => pluginModal(...a),
      cancelPluginModal: (...a) => cancelPluginModal(...a), closePluginModal: (...a) => closePluginModal(...a),
      confirmModal: (...a) => confirmModal(...a), bindMarkdown: (...a) => bindMarkdown(...a), bindMarkdownReady: (...a) => bindMarkdownReady(...a),
      refreshWdMap: (...a) => refreshWdMap(...a), beginScanRun: (...a) => beginScanRun(...a),
      get runs() { return deps.runs; }, get wsDetail() { return wsDetail; }, get tpCache() { return deps.tpCache; },
    },
  });
  const {
    wsRescans, subscribeRescan, trackWsRescan, pokeWsRescanRun, resumeWsRescan, endWsRescan, renderWsRescan, openWsAddMembers, removeWsMember,
    openWsEdit, setMdEditMode, saveWsDescription, rescanWorkspace,
  } = workspaceRescan;

  const mapTab = createMapTab({
    deps: {
      workspaceById: (...a) => workspaceById(...a), refreshWorkspacesPage: (...a) => refreshWorkspacesPage(...a),
      setWdError: (...a) => setWdError(...a),
      get wsDetail() { return wsDetail; },
    },
  });
  const {
    buildWdMap, refreshWdMap, setWdMapFilters, toggleWdMapPair, clickWdMapFilter, setWdEdgeState, deleteWdManualEdge, addWdManualEdge,
    regenerateWdDescription,
  } = mapTab;

  const workspaceWizard = createWorkspaceWizard({
    host: el,
    deps: {
      state, localStorage,
      loadProjects: (...a) => loadProjects(...a), openFolderBrowser: (...a) => openFolderBrowser(...a),
      renderProjectOptions: (...a) => renderProjectOptions(...a), scanEngineAsk: (...a) => scanEngineAsk(...a),
      showClaudeSignedOut: (...a) => showClaudeSignedOut(...a), beginRun: (...a) => beginRun(...a),
      get claudeSignedOutHints() { return deps.claudeSignedOutHints; },
    },
  });
  const { resetWizard, enterWizard, renderWizardImports, importWizardPaths, renderWizardProjects, startWizardScan, beginScanRun } = workspaceWizard;

  const scanModels = createScanModels({
    host: el,
    deps: {
      state,
      workspaceById: (...a) => workspaceById(...a), paintWsHeader: (...a) => paintWsHeader(...a), setWdError: (...a) => setWdError(...a),
      get wsDetail() { return wsDetail; },
    },
  });
  const { scanModelPrompt, putWorkspaceScanModels, changeWsScanModel } = scanModels;

  // ---- Workspaces data load --------------------------------------------------

  // Fetch /api/workspaces into state.workspaces. Clears a stale remembered
  // selection (and falls back to project target) when its id is gone. Degrades
  // gracefully to [] when the route 404s / errors.
  async function loadWorkspaces() {
    const { ok, data } = await jsonResult('GET', '/api/workspaces');
    state.workspaces = ok && Array.isArray(data.workspaces) ? data.workspaces : [];
    deps.askPanel?.pageChanged?.();   // Ask worca beside the page: a workspace page's chip and scope name the workspace now
    // A re-scan still running (a reload, another tab's change): follow it on the page.
    for (const w of state.workspaces) if (w && w.rescan && w.rescan.runId) trackWsRescan(w.id, w.rescan);
    // Stale selection guard: a remembered workspace id not in the fetched list is
    // cleared, and we fall back to project target.
    const remembered = localStorage.getItem(LAST_WORKSPACE_KEY) || '';
    if (remembered && !state.workspaces.some((w) => w && w.id === remembered)) {
      localStorage.removeItem(LAST_WORKSPACE_KEY);
      if (state.selectedWorkspaceId === remembered) state.selectedWorkspaceId = '';
      if (state.runTarget === 'workspace') setRunTarget('project');
    }
    return state.workspaces;
  }

  // ---- Workspaces management view --------------------------------------------

  function setWsMsg(text, kind) {
    reportStatus(el.wsMsg, 'form-msg', text, kind);
  }

  // ---- Workspaces list ----------------------------------------------------------------------
  // The Projects page's shape: one card headed "Workspaces · N", one row per workspace — name,
  // a one-line summary (size, metrics home, what needs attention), the stale badge, a chevron —
  // and the whole row opens the workspace page. Nothing on the row edits anything.
  function renderWorkspaces() {
    const host = el.wsList;
    if (!host) return;
    host.innerHTML = '';
    if (!state.workspaces.length) {
      host.appendChild(histEmpty('No workspaces yet. Create one to scan a set of projects.'));
      return;
    }
    const card = document.createElement('section');
    card.className = 'card saved-card';
    const head = document.createElement('div');
    head.className = 'saved-head';
    const b = document.createElement('b');
    b.textContent = 'Workspaces';
    const cnt = document.createElement('span');
    cnt.className = 'cnt';
    cnt.textContent = String(state.workspaces.length);
    head.append(b, cnt, syncCheckedNodes());
    const list = document.createElement('div');
    list.className = 'saved-list';
    // What is known before /scopes answers: this session's payload or the persisted copy paints the
    // summary at once; a workspace neither knows reads "checking metrics…" rather than a summary
    // that reads as final.
    const known = peekTmScopes();
    const knownById = new Map(((known && known.workspaces) || []).map((w) => [w.id, w]));
    for (const w of state.workspaces) list.appendChild(buildWorkspaceRow(w, knownById.get(w.id)));
    card.append(head, list);
    host.appendChild(card);
    paintWsMetricsRows();
    paintWsPolicyLines();                     // team policy: the policy home line on the page
    paintSyncChips();
    void refreshSyncChips();
  }
  // workspaceId → open (true) / closed (false), once someone pressed Show/Hide. Untouched: open
  // only when a member has diverged, the one state that wants a look before the next run.
  const wsTableOpen = new Map();

  // workspaceId → last "Route all members" payload. Routing emits one team-metrics-changed per
  // member, and each repaint rebuilds the metrics block — the per-member result list (the only
  // place push failures are named) must survive those repaints.
  const wsRouteResults = new Map();

  // The metrics side of every open workspace surface: the row summaries, and the open page's
  // Team block + Overview card. Called on render and on every team-metrics-changed frame.
  async function paintWsMetricsRows(force = false) {
    const data = await loadTmScopes({ force });
    const byId = new Map(data.workspaces.map((w) => [w.id, w]));
    for (const item of document.querySelectorAll('#ws-list .ws-item')) {
      const w = byId.get(item.dataset.workspaceId);
      const sum = item.querySelector('.ws-projects');
      const own = state.workspaces.find((x) => x && x.id === item.dataset.workspaceId);
      // Not in the payload (nothing enabled anywhere, or the call failed): the plain summary.
      if (sum) sum.replaceChildren(renderWsSummary(w || { projectPaths: (own && own.projectPaths) || [], home: { state: 'unset' }, members: [] }, { doc: document }));
      item.removeAttribute('aria-busy');
    }
    paintWdMetrics(byId.get(wsDetail?.id));
  }
  const workspaceById = (id) => state.workspaces.find((x) => x && x.id === id) || null;

  let wsDetail = null;        // { id, screen } while a page is open
  let wsReturnFocus = '';     // the id of the row that opened the page; closeWsDetail hands focus back

  // #workspaces entry: refetch the list, paint it, then route the page half of the hash. In-view
  // hops (list <-> page, tab <-> tab) skip the fetch — showView calls routeWsDetail directly.
  let workspacesLoadToken = 0;
  async function loadWorkspacesView() {
    const token = ++workspacesLoadToken;
    await loadWorkspaces();
    if (token !== workspacesLoadToken || router.currentShownView !== 'workspaces') return;
    renderWorkspaces();
    const [view, param] = parseHash();
    if (view === 'workspaces') routeWsDetail(param, { instant: true });
  }
  // A workspaces-changed frame while the page is open: rebuild the list under the user and keep the
  // open page — unless its workspace went away, which closes it with a note. `action` is the frame's
  // action: a map override or a finished scan also reloads a built Map tab (WD_MAP_ACTIONS).
  async function refreshWorkspacesPage(action = null) {
    await loadWorkspaces();
    if (router.currentShownView !== 'workspaces') return;
    renderWorkspaces();
    if (!wsDetail) return;
    const w = workspaceById(wsDetail.id);
    if (w) {
      paintWsHeader(wsDetail.screen, w);
      refreshWdOverview();
      if (WD_MAP_ACTIONS.has(action)) await refreshWdMap();
      return;
    }
    const name = wsDetail.name;
    showView('workspaces', '');
    setWsMsg(`workspace "${name}" was removed`, 'err');
  }

  function routeWsDetail(param, { instant = false } = {}) {
    const parsed = parseWsParam(param);
    if (!parsed) { closeWsDetail({ instant }); return; }
    const w = workspaceById(parsed.id);
    if (!w) {
      closeWsDetail({ instant });
      setWsMsg(`workspace "${parsed.id}" is not registered here`, 'err');
      return;
    }
    if (wsDetail && wsDetail.id === parsed.id) { activateWsTab(parsed.tab); return; }
    openWsDetail(w, parsed, { instant });
  }

  const wsSlide = createSlideDetail({
    shell: () => el.wsShell, host: () => el.wsDetail, slider: () => el.wsDetail, list: () => el.wsShell.querySelector('.ws-screen-list'),
    backSel: '.pd-back', isOpen: () => !!wsDetail, hold: () => holdAnim(el.wsShell),
  });
  function openWsDetail(w, parsed, { instant = false } = {}) {
    const host = el.wsDetail;
    const shell = el.wsShell;
    if (!host || !shell) return;
    wsDetail = null;
    host.innerHTML = '';
    host.scrollTop = 0;
    // A re-scan box the user already saw end is not shown again.
    const rescan = wsRescans.get(w.id);
    if (rescan && rescan.seen && WS_RESCAN_ENDED.has(rescan.state)) wsRescans.delete(w.id);
    const screen = $('#ws-detail-tpl').content.firstElementChild.cloneNode(true);
    host.appendChild(screen);
    wsDetail = { id: w.id, name: w.name, screen };
    screen.querySelector('.pd-back').addEventListener('click', () => { location.hash = 'workspaces'; });
    screen.querySelector('.ws-rescan').addEventListener('click', () => { void rescanWorkspace(workspaceById(w.id)); });
    screen.querySelector('.ws-scan-model').addEventListener('click', () => { void changeWsScanModel(workspaceById(w.id)); });
    screen.querySelector('.ws-delete').addEventListener('click', () => { void deleteWorkspaceFromPage(w.id); });
    paintWsHeader(screen, w);
    initWdTabs(screen, w);
    activateWsTab(parsed.tab);
    wsSlide.open(screen, { instant });
  }

  function paintWsHeader(screen, w) {
    screen.querySelector('.pd-title').textContent = w.name || w.id || '(unnamed)';
    const stale = screen.querySelector('.pd-row1 .ws-stale');
    if (stale) stale.hidden = !(Array.isArray(w.exists) && w.exists.some((e) => !e));
    const label = screen.querySelector('.ws-scan-model-label');
    const sp = w.scanModels;
    if (label) label.textContent = sp ? `Scan: ${sp.scanModel}${sp.engine && sp.engine !== 'claude' ? ` · ${engineChoiceLabel(sp.engine)}` : ''}` : 'Set scan model';
    const meta = screen.querySelector('.pd-meta .ws-projects');
    if (meta) {
      const known = (peekTmScopes()?.workspaces || []).find((x) => x.id === w.id);
      meta.replaceChildren(known ? renderWsSummary(known, { doc: document }) : renderWsSummary(w, { doc: document, pending: true }));
    }
  }

  function closeWsDetail({ instant = false } = {}) {
    const shell = el.wsShell;
    if (!shell || !el.wsDetail) return;
    const back = wsReturnFocus;
    wsReturnFocus = '';
    wsDetail = null;
    if (!shell.classList.contains('detail-open')) return;
    wsSlide.close({ instant, focusBack: () => {
      const row = back && el.wsList && el.wsList.querySelector(`.ws-item[data-workspace-id="${cssEscape(back)}"] .ws-row`);
      if (row) row.focus({ preventScroll: true });
    } });
  }

  // ---- tabs ----
  const WD_TABS = [
    { key: 'overview', label: 'Overview', level: 'simple', badge: () => null, visible: () => true, build: (sec, id) => buildWdOverview(sec, id) },
    { key: 'map', label: 'Map', level: 'advanced', badge: () => null, visible: () => true, build: (sec, id) => buildWdMap(sec, id) },
    { key: 'team', label: 'Team', level: 'expert', badge: () => null, visible: () => true, build: (sec, id) => buildWdTeam(sec, id) },
    { key: 'actions', needsGit: true, label: 'Actions', level: 'advanced', badge: () => null, visible: () => true, build: (sec, id) => buildWdActions(sec, id) },
    // Workspace Git event automations: every member's repository, always shown (Advanced level, needs Git).
    { key: 'automations', needsGit: true, label: 'Automations', level: 'advanced', badge: () => null, visible: () => true, build: (sec, id) => buildWdAutomations(sec, id) },
  ];
  function initWdTabs(screen, w) {
    initDetailTabs(screen, WD_TABS.map((t) => ({ ...t, icon: PD_TAB_ICONS[t.key] })), w, {
      tabsSel: '.pd-tabs', secsSel: '.pd-sections',
      tabClass: 'pd-tab', secClass: 'pd-sec', badgeClass: 'pd-tab-badge',
      idPrefix: 'wd',
      buildArgs: () => [w.id],
      initial: () => 'overview',
    });
    // Hash-first pills, the project page's idiom: the tab goes into the URL so Back and deep links
    // agree with the screen; the hashchange echo lands in routeWsDetail -> activateWsTab.
    screen.querySelector('.pd-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('button[data-sec]');
      if (!btn || !wsDetail) return;
      const target = `workspaces/${wsParamFor(wsDetail.id, btn.dataset.sec)}`;
      if (location.hash.slice(1) !== target) location.hash = target;
    });
  }
  function activateWsTab(tab) {
    const tabs = detailTabsOf(wsDetail && wsDetail.screen);
    if (!tabs) return;
    tabs.activate(tabs.cells.has(tab) && (gitOn() || !tabs.cells.get(tab).tab.needsGit) ? tab : 'overview');
  }

  // Delete, from the page: confirm, then DELETE. 200 closes the page and removes the row;
  // 409 (live run/scan) keeps the page and shows data.error on its header.
  async function deleteWorkspaceFromPage(id) {
    const w = workspaceById(id);
    if (!w || !wsDetail) return;
    const screen = wsDetail.screen;
    const schedNote = await scheduleDependentsNote(`workspaceId=${encodeURIComponent(w.id)}`, 'Deleting the workspace cancels them.');
    const ok = await confirmModal({
      title: 'Delete workspace', danger: true, confirmLabel: 'Delete',
      message: `Delete workspace "${w.name || w.id}"?\n\nThis removes its history store and best-effort branch cleanup. This cannot be undone.${schedNote}`,
    });
    if (!ok || !wsDetail) return;
    const btn = screen.querySelector('.ws-delete');
    if (btn) btn.disabled = true;
    try {
      const res = await jsonResult('DELETE', `/api/workspaces/${encodeURIComponent(w.id)}`);
      const { data } = res;
      if (res.status === 409) { setWdError(screen, data.error || 'Workspace has a live run or scan.'); return; }
      if (!res.ok) { setWdError(screen, refusalText(res.status, data)); return; }
      state.workspaces = state.workspaces.filter((x) => !(x && x.id === w.id));
      // The server clears workspaceGuideSeen when the last workspace goes;
      // mirror it now, so a Create pressed before the onboarding refetch lands already sees it.
      // The explainer map keeps Workspaces seen (the server's rule): only the legacy flag is cleared.
      if (!state.workspaces.length && deps.gs.status) {
        const wasSeen = deps.gs.status.workspaceGuideSeen === true || deps.gs.status.guidesSeen?.workspaces === true;
        deps.gs.status = { ...deps.gs.status, workspaceGuideSeen: false, ...(wasSeen ? { guidesSeen: { ...deps.gs.status.guidesSeen, workspaces: true } } : {}) };
      }
      if (state.selectedWorkspaceId === w.id) state.selectedWorkspaceId = '';
      if (localStorage.getItem(LAST_WORKSPACE_KEY) === w.id) localStorage.removeItem(LAST_WORKSPACE_KEY);
      const warnings = Array.isArray(data.warnings) ? data.warnings : [];
      renderWorkspaces();
      // The list entry (showView) clears the message line on the way in: route first, note after.
      showView('workspaces', '');
      setWsMsg(warnings.length ? `Deleted. Warnings: ${warnings.join('; ')}` : 'Workspace deleted.', warnings.length ? 'warn' : 'ok');
    } finally {
      if (btn && btn.isConnected) btn.disabled = false;
    }
  }

  // ---- How workspaces work -----------------------------------------------------------
  // The walkthrough opens OVER the list, before any route change, so nothing is ever entered or lost
  // behind it; only Finish/Skip from Create workspace routes on to the wizard. The `#workspace-create`
  // hash itself (deep links, Back/Forward) is never gated. "Seen" is the server's
  // onboarding flag (gs.status.workspaceGuideSeen; gs and loadOnboarding are the Getting-started block's,
  // read at click time only), set on every open and cleared by the server when the last workspace is
  // deleted.
  const wsGuide = { handle: null, checking: false };
  function knownWorkspaceGuideSeen() {
    const v = deps.gs.status && deps.gs.status.workspaceGuideSeen;
    return typeof v === 'boolean' ? v : null;
  }
  async function readWorkspaceGuideSeen() {
    if (knownWorkspaceGuideSeen() === null) await loadOnboarding();
    return knownWorkspaceGuideSeen();
  }
  function openWsGuide(mode) {
    if (wsGuide.handle) return;
    wsGuide.handle = openWorkspaceGuide({ doc: document, mode, tour: { label: 'Show me in the product' }, onClose: (how) => {
      wsGuide.handle = null;
      if (how === 'tour') { startGuide('workspace').catch((err) => console.error('how-it-works: could not start the workspace guide', err)); return; }
      if (mode === 'create' && (how === 'finish' || how === 'skip') && currentView() === 'workspaces') location.hash = 'workspace-create';
    } });
    void deps.howItWorks.markSeen('workspaces');
    deps.howItWorks.paintMarks();
  }
  async function onCreateWorkspace() {
    if (wsGuide.handle || wsGuide.checking) return;         // a double click opens one walkthrough
    wsGuide.checking = true;
    try {
      const seen = await readWorkspaceGuideSeen();
      if (currentView() !== 'workspaces') return;            // the user moved on while we asked
      if (shouldAutoOpenWorkspaceGuide({ seen, workspaceCount: state.workspaces.length })) openWsGuide('create');
      else location.hash = 'workspace-create';
    } finally {
      wsGuide.checking = false;
    }
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    // Delegated actions on the workspaces list: a row (or its chevron) opens the page.
    if (el.wsList) {
      const openWsRow = (row) => {
        const item = row.closest('.ws-item');
        if (!item || !item.dataset.workspaceId) return;
        wsReturnFocus = item.dataset.workspaceId;          // Back / Esc come home to this row
        location.hash = `workspaces/${item.dataset.workspaceId}`;
      };
      el.wsList.addEventListener('click', (e) => {
        const row = e.target.closest && e.target.closest('.ws-row[role="button"]');
        if (row) openWsRow(row);
      });
      el.wsList.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
        const row = e.target.closest && e.target.closest('.ws-row[role="button"]');
        if (!row || e.target !== row) return;
        e.preventDefault();
        openWsRow(row);
      });
    }

    // Delegated actions on the workspace page: the metrics home sheet and routing, the policy home
    // sheet and routing, the description editor, a member row, the Map tab.
    if (el.wsDetail) {
      el.wsDetail.addEventListener('click', async (e) => {
        if (!wsDetail) return;
        // The second click of a double-click lands on the repainted Map tab: a different verdict or another row.
        if (e.detail > 1 && e.target.closest('.wm-actions, .wm-add, .wm-regen, .wm-filters, .wm-coverage, .wm-graph')) return;
        const id = wsDetail.id;
        const w = workspaceById(id);
        const member = e.target.closest && e.target.closest('.wd-member[data-key]');
        if (member) { location.hash = `projects/${member.dataset.key}`; return; }
        if (e.target.closest('.wd-members-add')) return void openWsAddMembers(id);
        const rmBtn = e.target.closest('.wd-member-remove');
        if (rmBtn) return void removeWsMember(id, rmBtn.dataset.path);
        if (e.target.closest('.ws-home-change')) return void openWsHomeSheet(id);
        // Team policy line.
        if (e.target.closest('.wsp-home-change')) return void openWsPolicyHomeSheet(id);
        if (e.target.closest('.wsp-open')) { location.hash = `team-policy/workspace:${id}`; return; }
        if (e.target.closest('.wsp-route')) {
          const b = e.target.closest('.wsp-route'); b.disabled = true;
          deps.wsPolicyRouteResults.set(id, await postRoute(id, 'policy-route'));
          b.disabled = false;
          deps.tpCache.at = 0;
          await paintWsPolicyLines(true);
          return;
        }
        if (e.target.closest('.ws-route')) {
          const b = e.target.closest('.ws-route'); b.disabled = true;
          wsRouteResults.set(id, await postRoute(id, 'metrics-route'));
          b.disabled = false;
          await paintWsMetricsRows(true); // fresh counts + the saved result list
          return;
        }
        const pair = e.target.closest('.wm-pair');
        if (pair) { toggleWdMapPair(pair.dataset.from, pair.dataset.to); return; }
        const filt = e.target.closest('button.wm-filter, .wm-node.wm-filter');
        if (filt) { clickWdMapFilter(filt); return; }
        const act = e.target.closest('.wm-confirm, .wm-reject, .wm-clear');
        if (act) { void setWdEdgeState(act, act.classList.contains('wm-confirm') ? 'confirmed' : act.classList.contains('wm-reject') ? 'rejected' : null); return; }
        if (e.target.closest('.wm-del')) { void deleteWdManualEdge(e.target.closest('.wm-del')); return; }
        if (e.target.closest('.wm-add')) { void addWdManualEdge(e.target.closest('.wm-add')); return; }
        if (e.target.closest('.wm-regen')) { void regenerateWdDescription(e.target.closest('.wm-regen')); return; }
        const rescan = e.target.closest('.wm-rescan');
        if (rescan) {                       // rescanWorkspace disables only the header's Re-scan
          if (rescan.disabled) return;
          rescan.disabled = true;
          try { await rescanWorkspace(w); } finally { if (rescan.isConnected) rescan.disabled = false; }
          return;
        }
        if (e.target.closest('.ws-edit')) { openWsEdit(wsDetail.screen, w); return; }
        const tab = e.target.closest('.ws-desc-tab');
        if (tab) { setMdEditMode(wsDetail.screen.querySelector('.ws-desc-edit'), tab.dataset.mode === 'preview'); return; }
        if (e.target.closest('.ws-desc-cancel')) { closeWsEdit(wsDetail.screen); setWdError(wsDetail.screen, ''); refreshWdOverview(); return; }
        if (e.target.closest('.ws-desc-save')) { void saveWsDescription(wsDetail.screen, w); }
      });
      // Map tab: the four filter selects, and Enter / Space on a focused graph pair.
      el.wsDetail.addEventListener('change', (e) => {
        const s = e.target.closest && e.target.closest('select.wm-filter');
        if (!s || !wsDetail || !['member', 'kind', 'confidence', 'state'].includes(s.dataset.filter)) return;
        setWdMapFilters({ [s.dataset.filter]: s.value }, `select.wm-filter[data-filter="${s.dataset.filter}"]`);
      });
      el.wsDetail.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
        const pair = e.target.closest && e.target.closest('.wm-pair');
        if (!pair || !wsDetail) return;
        e.preventDefault();
        toggleWdMapPair(pair.dataset.from, pair.dataset.to);
      });
    }
    if (el.wsCreateBtn) el.wsCreateBtn.addEventListener('click', () => { void onCreateWorkspace(); });
    if (el.wsHowtoBtn) el.wsHowtoBtn.addEventListener('click', () => openWsGuide('learn'));

    workspaceWizard.wire();
  }

  return {
    wsRescans, subscribeRescan, pokeWsRescanRun, resumeWsRescan, endWsRescan, setMdEditMode, resetWizard, enterWizard,
    renderWizardImports, importWizardPaths, renderWizardProjects, startWizardScan, loadWorkspaces, setWsMsg,
    renderWorkspaces, wsTableOpen, paintWsMetricsRows, workspaceById, loadWorkspacesView, refreshWorkspacesPage,
    routeWsDetail, closeWsDetail, wire, load: loadWorkspacesView, paint: renderWorkspaces, show: routeWsDetail,
    // No timer and no listener outside the page: an open workspace is what there is to end.
    destroy: () => closeWsDetail({ instant: true }),
    get wsDetail() { return wsDetail; },
  };
}
