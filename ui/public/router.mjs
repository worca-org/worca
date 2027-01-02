import { notify } from './feedback.mjs';

export const SETTINGS_TABS = ['general', 'tags', 'presets', 'runs', 'automations', 'experimental', 'ask', 'guardrails', 'memory'];
export const SETTINGS_FORM_TABS = ['general', 'tags', 'runs', 'ask'];

export const VIEW_NAMES = ['chat', 'design', 'new', 'getting-started', 'runs', 'running', 'schedules', 'history', 'stats', 'team-metrics', 'team-policy', 'workflows', 'requirements', 'workspaces', 'workspace-create', 'projects', 'settings', 'marketplace', 'connectors', 'models', 'group'];
export const RUNS_VIEWS = new Set(['runs', 'running', 'history', 'group']);
const viewSection = (name) => (RUNS_VIEWS.has(name) ? 'runs' : name);
const PANEL_FIRST = new Set(['chat', 'workflows', 'settings', 'marketplace', 'connectors', 'models', 'new']);

export function splitRoute(target) {
  const i = target.indexOf('/');
  return i === -1 ? [target, ''] : [target.slice(0, i), target.slice(i + 1)];
}
export function parseSettingsParam(param = '') {
  const [tab, sub] = splitRoute(param);
  if (tab === 'memory') return [tab, ''];
  return SETTINGS_TABS.includes(tab) ? [tab, sub] : ['general', ''];
}
function showsMemory(name, param) {
  if (name === 'settings') return parseSettingsParam(param)[0] === 'memory';
  return name === 'projects' && splitRoute(splitRoute(param)[1])[0] === 'memory';
}
export function settingsParamFor(tab, sub = '') {
  if (tab === 'general') return sub ? `general/${sub}` : '';
  return sub ? `${tab}/${sub}` : tab;
}
function redirectRoute(movedRoutes, view, param = '') {
  if (view === 'feature') return ['runs', ''];
  const path = param ? `${view}/${param}` : view;
  for (const [from, to] of Object.entries(movedRoutes)) {
    if (path !== from && !path.startsWith(`${from}/`)) continue;
    const rest = path.slice(from.length + 1);
    return splitRoute(rest ? `${to}/${rest}` : to);
  }
  return null;
}

export function createRouter({ win, doc, views, navLinks, movedRoutes, table, deps }) {
  let currentShownView = null;
  let currentSettingsTab = null;
  let syncingHash = false;
  let newFormVisit = 0;

  const parseHash = () => splitRoute(win.location.hash.slice(1));
  function currentView() {
    const [view] = parseHash();
    return VIEW_NAMES.includes(view) ? view : 'chat';
  }
  function inRunsView(v = currentView()) { return RUNS_VIEWS.has(v); }

  // Why: Safari throws when replaceState is called too often; a throw here would stop the page change.
  const replaceHash = (hash) => { try { win.history.replaceState(null, '', hash); } catch {} };
  function rewriteHash([view, param]) { replaceHash(`#${param ? `${view}/${param}` : view}`); }
  function fallbackToChat(raw) {
    replaceHash('#chat');
    showView('chat', '');
    if (raw) notify({ tone: 'info', title: 'Unknown address', detail: `#${raw} is not a page. Opened Chat.`, key: 'route-unknown' });
  }

  function paintNav(name) {
    const navSection = viewSection(name);
    navLinks.forEach((b) => {
      const on = b.dataset.nav === navSection;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    for (const b of doc.querySelectorAll('#acct-menu .mi-page[data-nav]')) {
      if (b.dataset.nav === navSection) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    deps.paintTopnavTitle(name);
  }
  const syncGuide = (name, param) => deps.syncHowItWorks(deps.isDesignRoute(name, param) ? 'design' : name);
  function repaintChatNav() {
    if (currentShownView !== 'chat') return;
    const param = parseHash()[1];
    paintNav('chat');
    syncGuide('chat', param);
  }

  function showView(name, param = '') {
    deps.routeAsked(name);
    if (name === 'group' && !param) return showView('runs', '');
    if (name === 'settings') {
      const moved = redirectRoute(movedRoutes, name, param);
      if (moved) return showView(moved[0], moved[1]);
    }
    if (name === 'requirements' && !deps.flagOn('requirements')) return showView('chat', '');
    if (name === 'design' && !deps.flagOn('design')) return showView('chat', '');
    if (name === 'design' && !param) {
      if (/^#design\/?$/.test(win.location.hash)) replaceHash('#chat/new/design/all');
      return showView('chat', 'new/design/all');
    }
    if ((name === 'running' || name === 'history') && !param) {
      name = 'runs';
      if (/^#(running|history)\/?$/.test(win.location.hash)) replaceHash('#runs');
    }
    const want = deps.runToReopen(name, param);
    if (want) {
      replaceHash(`#${want}`);
      return showView(...splitRoute(want));
    }
    deps.beforeLeave(name);
    const prevView = currentShownView;
    if (prevView) table[prevView]?.leave?.(name, param);
    if (name === 'settings') param = settingsParamFor(...parseSettingsParam(param));
    if (prevView === 'new' && name !== 'new') newFormVisit += 1;
    deps.beforeShown(name, prevView);
    currentShownView = name;
    deps.pageChanged(name, param);

    const targetHash = param ? `${name}/${param}` : name;
    deps.addressSet(name, targetHash);
    if (win.location.hash.slice(1) !== targetHash) {
      syncingHash = true;
      win.location.hash = targetHash;
    }
    deps.refreshAllCounts();

    views.forEach((v) => v.classList.toggle('hidden', v.dataset.view !== viewSection(name)));
    paintNav(name);
    syncGuide(name, param);
    deps.closeMenus();
    const flag = (cls, on) => doc.body.classList.toggle(cls, on);
    flag('view-runs', RUNS_VIEWS.has(name));
    flag('view-projects', name === 'projects');
    flag('view-workspaces', name === 'workspaces');
    flag('view-workflows', name === 'workflows');
    flag('view-chat', name === 'chat');
    flag('view-design', name === 'design');
    flag('view-memory', showsMemory(name, param));

    for (const [view, row] of Object.entries(table)) if (view !== name) row.otherwise?.();
    if (PANEL_FIRST.has(name)) deps.syncAskSide(name);
    table[name]?.enter?.(param, prevView);
    if (!PANEL_FIRST.has(name)) deps.syncAskSide(name);
    deps.paintSearchPlaceholder();
  }

  function listen() {
    navLinks.forEach((b) =>
      b.addEventListener('click', () => {
        const target = b.dataset.hash || b.dataset.nav;
        if (win.location.hash.slice(1) === target) showView(...splitRoute(target));
        else win.location.hash = target;
      })
    );
    win.addEventListener('hashchange', () => {
      if (syncingHash) { syncingHash = false; return; }
      const [view, param] = parseHash();
      const moved = redirectRoute(movedRoutes, view, param);
      if (moved) { rewriteHash(moved); showView(moved[0], moved[1]); return; }
      if (view && VIEW_NAMES.includes(view)) showView(view, param);
      else fallbackToChat(view ? [view, param].filter(Boolean).join('/') : '');
    });
  }

  function start() {
    const [view, param] = parseHash();
    const moved = redirectRoute(movedRoutes, view, param);
    if (moved) { rewriteHash(moved); showView(moved[0], moved[1]); }
    else if (VIEW_NAMES.includes(view)) showView(view, param);
    else showView('chat', '');
  }

  return {
    showView, parseHash, currentView, inRunsView, repaintChatNav, listen, start, views,
    get currentShownView() { return currentShownView; },
    get currentSettingsTab() { return currentSettingsTab; },
    set currentSettingsTab(tab) { currentSettingsTab = tab; },
    get newFormVisit() { return newFormVisit; },
  };
}
