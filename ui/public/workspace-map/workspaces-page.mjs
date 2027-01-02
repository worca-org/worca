import { jsonResult, refusalText } from '../http.mjs';
import { createSlideDetail } from '../detail-shell.mjs';
import { engineChoiceLabel } from '../../../src/shared/engine-switch.mjs';
import { renderWsSummary } from '../team-metrics-surfaces.mjs';
import { openWorkspaceGuide, shouldAutoOpenWorkspaceGuide } from '../workspace-guide.mjs';
import { gitOn } from '../git-gate.mjs';
import { createWorkspaceOverview } from './overview-tab.mjs';
import { closeWsEdit, createWorkspaceRescan, setWdError, WS_RESCAN_ENDED } from './rescan.mjs';
import { createMapTab } from './map-tab.mjs';
import { createWorkspaceReadiness } from './ws-readiness.mjs';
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
  open.innerHTML = CHEVRON_RIGHT_SVG;
  actions.append(syncAll, toggle, open);
  row.append(main, actions);
  const table = document.createElement('div');
  table.className = 'table-wrap ws-table';
  table.hidden = true;
  table.id = `ws-table-${w.id}`;
  toggle.setAttribute('aria-controls', table.id);
  for (const x of [roll, syncAll, toggle, table]) x.dataset.needsGit = '';
  item.append(row, table);
  if (!known) item.setAttribute('aria-busy', 'true');
  return item;
}

const WS_TABS = ['overview', 'map', 'team', 'actions', 'automations'];
const WD_MAP_ACTIONS = new Set(['map', 'scan-created', 'scan-updated', 'members']);
export function parseWsParam(param = '') {
  const s = String(param || '');
  if (!s) return null;
  const i = s.indexOf('/');
  const id = i === -1 ? s : s.slice(0, i);
  const tab = i === -1 ? '' : s.slice(i + 1);
  return { id, tab: WS_TABS.includes(tab) && tab !== 'overview' ? tab : 'overview' };
}
export const wsParamFor = (id, tab = 'overview') => (WS_TABS.includes(tab) && tab !== 'overview' ? `${id}/${tab}` : id);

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

  const readiness = createWorkspaceReadiness({
    deps: {
      state, localStorage,
      projectByKey: (...a) => projectByKey(...a), workspaceById: (...a) => workspaceById(...a), beginRun: (...a) => beginRun(...a),
      get wsDetail() { return wsDetail; }, get readinessMenu() { return deps.readinessMenu; },
    },
  });

  const workspaceOverview = createWorkspaceOverview({
    deps: {
      state, hdMarkdown,
      loadTmScopes: (...a) => loadTmScopes(...a), pluginModal: (...a) => pluginModal(...a), cancelPluginModal: (...a) => cancelPluginModal(...a),
      closePluginModal: (...a) => closePluginModal(...a), openTmEnableDialog: (...a) => openTmEnableDialog(...a),
      paintWsMetricsRows: (...a) => paintWsMetricsRows(...a), bindMarkdown: (...a) => bindMarkdown(...a),
      bindMarkdownReady: (...a) => bindMarkdownReady(...a), renderWsRescan: (...a) => renderWsRescan(...a), projectByKey: (...a) => projectByKey(...a),
      paintPdBranchCards: (...a) => paintPdBranchCards(...a), refreshSyncChips: (...a) => refreshSyncChips(...a),
      paintMembersReadiness: (...a) => readiness.paintMembers(...a), warmReadiness: (...a) => deps.readinessMenu.warmReadiness(...a),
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

  async function loadWorkspaces() {
    const { ok, data } = await jsonResult('GET', '/api/workspaces');
    state.workspaces = ok && Array.isArray(data.workspaces) ? data.workspaces : [];
    deps.askPanel?.pageChanged?.();
    for (const w of state.workspaces) if (w && w.rescan && w.rescan.runId) trackWsRescan(w.id, w.rescan);
    const remembered = localStorage.getItem(LAST_WORKSPACE_KEY) || '';
    if (ok && remembered && !state.workspaces.some((w) => w && w.id === remembered)) {
      localStorage.removeItem(LAST_WORKSPACE_KEY);
      if (state.selectedWorkspaceId === remembered) state.selectedWorkspaceId = '';
      if (state.runTarget === 'workspace') setRunTarget('project');
    }
    return state.workspaces;
  }

  function setWsMsg(text, kind) {
    reportStatus(el.wsMsg, 'form-msg', text, kind);
  }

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
    const known = peekTmScopes();
    const knownById = new Map(((known && known.workspaces) || []).map((w) => [w.id, w]));
    for (const w of state.workspaces) list.appendChild(buildWorkspaceRow(w, knownById.get(w.id)));
    card.append(head, list);
    host.appendChild(card);
    paintWsMetricsRows();
    paintWsPolicyLines();
    paintSyncChips();
    void refreshSyncChips();
  }
  const wsTableOpen = new Map();

  const wsRouteResults = new Map();

  async function paintWsMetricsRows(force = false) {
    const data = await loadTmScopes({ force });
    const byId = new Map(data.workspaces.map((w) => [w.id, w]));
    for (const item of document.querySelectorAll('#ws-list .ws-item')) {
      const w = byId.get(item.dataset.workspaceId);
      const sum = item.querySelector('.ws-projects');
      const own = state.workspaces.find((x) => x && x.id === item.dataset.workspaceId);
      if (sum) sum.replaceChildren(renderWsSummary(w || { projectPaths: (own && own.projectPaths) || [], home: { state: 'unset' }, members: [] }, { doc: document }));
      item.removeAttribute('aria-busy');
    }
    paintWdMetrics(byId.get(wsDetail?.id));
  }
  const workspaceById = (id) => state.workspaces.find((x) => x && x.id === id) || null;

  let wsDetail = null;
  let wsReturnFocus = '';

  let workspacesLoadToken = 0;
  async function loadWorkspacesView() {
    const token = ++workspacesLoadToken;
    await loadWorkspaces();
    if (token !== workspacesLoadToken || router.currentShownView !== 'workspaces') return;
    renderWorkspaces();
    const [view, param] = parseHash();
    if (view === 'workspaces') routeWsDetail(param, { instant: true });
  }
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
    const rescan = wsRescans.get(w.id);
    if (rescan && rescan.seen && WS_RESCAN_ENDED.has(rescan.state)) wsRescans.delete(w.id);
    const screen = $('#ws-detail-tpl').content.firstElementChild.cloneNode(true);
    host.appendChild(screen);
    wsDetail = { id: w.id, name: w.name, screen };
    screen.querySelector('.pd-back').addEventListener('click', () => { location.hash = 'workspaces'; });
    screen.querySelector('.ws-rescan').addEventListener('click', () => { void rescanWorkspace(workspaceById(w.id)); });
    screen.querySelector('.ws-scan-model').addEventListener('click', () => { void changeWsScanModel(workspaceById(w.id)); });
    screen.querySelector('.ws-delete').addEventListener('click', () => { void deleteWorkspaceFromPage(w.id); });
    readiness.wireActions(screen, w.id);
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

  const WD_TABS = [
    { key: 'overview', label: 'Overview', level: 'simple', badge: () => null, visible: () => true, build: (sec, id) => buildWdOverview(sec, id) },
    { key: 'map', label: 'Map', level: 'advanced', badge: () => null, visible: () => true, build: (sec, id) => buildWdMap(sec, id) },
    { key: 'team', label: 'Team', level: 'expert', badge: () => null, visible: () => true, build: (sec, id) => buildWdTeam(sec, id) },
    { key: 'actions', needsGit: true, label: 'Actions', level: 'advanced', badge: () => null, visible: () => true, build: (sec, id) => buildWdActions(sec, id) },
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
      if (!state.workspaces.length && deps.gs.status) {
        const wasSeen = deps.gs.status.workspaceGuideSeen === true || deps.gs.status.guidesSeen?.workspaces === true;
        deps.gs.status = { ...deps.gs.status, workspaceGuideSeen: false, ...(wasSeen ? { guidesSeen: { ...deps.gs.status.guidesSeen, workspaces: true } } : {}) };
      }
      if (state.selectedWorkspaceId === w.id) state.selectedWorkspaceId = '';
      if (localStorage.getItem(LAST_WORKSPACE_KEY) === w.id) localStorage.removeItem(LAST_WORKSPACE_KEY);
      const warnings = Array.isArray(data.warnings) ? data.warnings : [];
      renderWorkspaces();
      showView('workspaces', '');
      setWsMsg(warnings.length ? `Deleted. Warnings: ${warnings.join('; ')}` : 'Workspace deleted.', warnings.length ? 'warn' : 'ok');
    } finally {
      if (btn && btn.isConnected) btn.disabled = false;
    }
  }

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
    if (wsGuide.handle || wsGuide.checking) return;
    wsGuide.checking = true;
    try {
      const seen = await readWorkspaceGuideSeen();
      if (currentView() !== 'workspaces') return;
      if (shouldAutoOpenWorkspaceGuide({ seen, workspaceCount: state.workspaces.length })) openWsGuide('create');
      else location.hash = 'workspace-create';
    } finally {
      wsGuide.checking = false;
    }
  }

  function wire() {
    if (el.wsList) {
      const openWsRow = (row) => {
        const item = row.closest('.ws-item');
        if (!item || !item.dataset.workspaceId) return;
        wsReturnFocus = item.dataset.workspaceId;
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

    if (el.wsDetail) {
      el.wsDetail.addEventListener('click', async (e) => {
        if (!wsDetail) return;
        if (e.detail > 1 && e.target.closest('.wm-actions, .wm-add, .wm-regen, .wm-filters, .wm-coverage, .wm-graph')) return;
        const id = wsDetail.id;
        const w = workspaceById(id);
        const member = e.target.closest && e.target.closest('.wd-member[data-key]');
        if (member) { location.hash = `projects/${member.dataset.key}`; return; }
        if (e.target.closest('.wd-members-add')) return void openWsAddMembers(id);
        const rmBtn = e.target.closest('.wd-member-remove');
        if (rmBtn) return void removeWsMember(id, rmBtn.dataset.path);
        if (e.target.closest('.ws-home-change')) return void openWsHomeSheet(id);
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
          await paintWsMetricsRows(true);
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
        if (rescan) {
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
    routeWsDetail, closeWsDetail, readiness, wire, load: loadWorkspacesView, paint: renderWorkspaces, show: routeWsDetail,
    destroy: () => closeWsDetail({ instant: true }),
    get wsDetail() { return wsDetail; },
  };
}
