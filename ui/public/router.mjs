// ui/public/router.mjs — which page shows, and in what order one page gives way to the next.
//
// The router owns the page on screen (`currentShownView`), the Settings tab on screen, the count of visits to New run and
// the mark of an address it wrote itself. What a page does when it comes and goes is its row in the `table` app.js hands
// over: { leave(next, nextParam), enter(param, prev), otherwise() }, each optional. A new page is a new row.
//   leave      runs for the page on screen on EVERY showView, also when the next page is the same one: Settings compares
//              its tabs, any other page checks `next` and stays as it is.
//   enter      runs once the sections are toggled, for the page asked for.
//   otherwise  runs in the same phase for every page that is not entered, at boot too.
import { notify } from './feedback.mjs';

// ── Settings tabs ───────────────────────────────────────────────────────────
// The tab is the Settings view's hash param; a guardrail deep link nests its id
// behind it (#settings/guardrails/<id>). parseHash splits on the FIRST '/' only,
// so that is view 'settings', param 'guardrails/<id>' — no parseHash change.
export const SETTINGS_TABS = ['general', 'tags', 'presets', 'runs', 'automations', 'experimental', 'ask', 'guardrails', 'memory'];
// Tabs whose cards are painted from GET /api/settings (loadSettings paints every card, wherever
// it sits). The Models page loads it too: the Catalogue's Default chip and the Jobs tab's load-error line.
export const SETTINGS_FORM_TABS = ['general', 'tags', 'runs', 'ask'];

// workflows took over composer, agents, scripts and agent-create (see MOVED_ROUTES); workspaces + workspace-create are appended.
// workspace-create is in the array (so deep-links resolve) but has no nav link.
// guardrails LEFT this array: it is a Settings tab now, reached as #settings/guardrails
// (old addresses redirect — see MOVED_ROUTES). The Add-ons pages went the other way:
// Settings tabs once, pages of their own now (Providers then became a tab of Models).
export const VIEW_NAMES = ['chat', 'design', 'new', 'getting-started', 'runs', 'running', 'schedules', 'history', 'stats', 'team-metrics', 'team-policy', 'workflows', 'requirements', 'workspaces', 'workspace-create', 'projects', 'settings', 'marketplace', 'connectors', 'models', 'group'];
// One Runs page, four route names: the bare list (#runs), the two run routes every deep link already uses
// (#running/<id>…, #history/<projectKey>/<id>…) and the group page's (#group/<id>…, run 3 D1).
// All four render the `data-view="runs"` section and light the one Runs nav button.
export const RUNS_VIEWS = new Set(['runs', 'running', 'history', 'group']);
/** The section of index.html a route shows. */
const viewSection = (name) => (RUNS_VIEWS.has(name) ? 'runs' : name);
// The chat panel is moved to its place (the Chat page, or beside the page) before these pages paint, and after the others.
const PANEL_FIRST = new Set(['chat', 'workflows', 'settings', 'marketplace', 'connectors', 'models', 'new']);

/** 'view/rest/of/it' -> ['view', 'rest/of/it']. */
export function splitRoute(target) {
  const i = target.indexOf('/');
  return i === -1 ? [target, ''] : [target.slice(0, i), target.slice(i + 1)];
}
// '' | 'bogus' | 'general' -> ['general', ''];  'guardrails/gr_x' -> ['guardrails', 'gr_x']
export function parseSettingsParam(param = '') {
  const [tab, sub] = splitRoute(param);
  return SETTINGS_TABS.includes(tab) ? [tab, sub] : ['general', ''];
}
// The canonical param for a tab: General is plain '#settings', never '#settings/general'; a link to one of its
// cards keeps the card ('general/appearance-card', a top bar search pick).
export function settingsParamFor(tab, sub = '') {
  if (tab === 'general') return sub ? `general/${sub}` : '';
  return sub ? `${tab}/${sub}` : tab;
}
/** null for a page's own address; otherwise the [view, param] an old one means now, by `movedRoutes` (old prefix -> new). */
function redirectRoute(movedRoutes, view, param = '') {
  // The old Shaper's feature page is gone: #feature/<id> (a link in an old chat or notice) opens the Runs list.
  if (view === 'feature') return ['runs', ''];
  const path = param ? `${view}/${param}` : view;
  for (const [from, to] of Object.entries(movedRoutes)) {
    if (path !== from && !path.startsWith(`${from}/`)) continue;
    const rest = path.slice(from.length + 1);
    return splitRoute(rest ? `${to}/${rest}` : to);
  }
  return null;
}

/**
 * @param {object} o
 * @param {Window} o.win @param {Document} o.doc
 * @param {HTMLElement[]} o.views      the `.view` sections, one per data-view
 * @param {HTMLElement[]} o.navLinks   the rows that light with their page (data-nav)
 * @param {Record<string, string>} o.movedRoutes   old address prefix -> the one it means now
 * @param {Record<string, { leave?: Function, enter?: Function, otherwise?: Function }>} o.table   one row per page
 * @param {object} o.deps   the shell around the pages, read when a route runs
 */
export function createRouter({ win, doc, views, navLinks, movedRoutes, table, deps }) {
  let currentShownView = null;     // the page on screen
  // The Settings tab currently painted, so the leave-guards can fire on a
  // TAB transition and not only on a view transition.
  let currentSettingsTab = null;
  // True only while showView() is writing location.hash itself, to prevent re-entry.
  let syncingHash = false;
  let newFormVisit = 0;   // bumped each time New run is left: a prefill from an earlier visit must not hold a rerun

  const parseHash = () => splitRoute(win.location.hash.slice(1));
  function currentView() {
    const [view] = parseHash();
    return VIEW_NAMES.includes(view) ? view : 'chat';
  }
  function inRunsView(v = currentView()) { return RUNS_VIEWS.has(v); }

  // Why: Safari throws when replaceState is called too often; a throw here would stop the page change.
  const replaceHash = (hash) => { try { win.history.replaceState(null, '', hash); } catch { /* sandboxed */ } };
  // Swap the old address for the new one IN PLACE: a pushed entry would send Back to the
  // old address, which redirects forward again, so Back could never get past it. Unlike
  // replaceRoute (a bounce, routed on a microtask), the caller routes right away.
  function rewriteHash([view, param]) { replaceHash(`#${param ? `${view}/${param}` : view}`); }
  // An unknown address opens Chat, as boot does, in place (no new history entry).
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
    deps.paintTopnavTitle(name);
  }
  // A design chat is a Design route: its How it works is the Design guide.
  const syncGuide = (name, param) => deps.syncHowItWorks(deps.isDesignRoute(name, param) ? 'design' : name);
  /** A design chat's design mounted or left after the route painted (the chat loads first): light the nav again, and
   *  name How it works for it, as showView does. Only while Chat shows, so the route How it works holds is Chat's. */
  function repaintChatNav() {
    if (currentShownView !== 'chat') return;
    const param = parseHash()[1];
    paintNav('chat');
    syncGuide('chat', param);
  }

  function showView(name, param = '') {
    deps.routeAsked(name);
    if (name === 'group' && !param) return showView('runs', '');
    // A caller that still names a Settings tab that became a page ('settings' + 'providers…')
    // lands on that page: parseSettingsParam would read the unknown tab as General.
    if (name === 'settings') {
      const moved = redirectRoute(movedRoutes, name, param);
      if (moved) return showView(moved[0], moved[1]);
    }
    // Requirements is behind its flag (docs/feature-flags.md): a deep link while it is off lands on Chat.
    if (name === 'requirements' && !deps.flagOn('requirements')) return showView('chat', '');
    // Design too: a deep link while the design flag is off lands on Chat.
    if (name === 'design' && !deps.flagOn('design')) return showView('chat', '');
    // A bare #design is the Chat home's Design tab with Your designs open (the #chat/new/design/all alias, which
    // enterChatView swaps for #chat). The address is swapped, as #running's below, so Back does not land on #design and
    // come back here; the nested call finds the hash already right and pushes nothing.
    if (name === 'design' && !param) {
      if (/^#design\/?$/.test(win.location.hash)) replaceHash('#chat/new/design/all');
      return showView('chat', 'new/design/all');
    }
    // A bare #running / #history is the Runs list now (both lists merged into it). Replace the
    // entry rather than letting the hash sync below PUSH #runs: Back would land on #history
    // again, normalize again, and never get past it.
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
    // Canonicalise the Settings param before the hash sync below: General is always
    // plain '#settings', and an unknown tab (#settings/bogus) falls back to it
    // rather than sticking a dead segment in the URL.
    if (name === 'settings') param = settingsParamFor(...parseSettingsParam(param));
    if (prevView === 'new' && name !== 'new') newFormVisit += 1;
    deps.beforeShown(name, prevView);
    currentShownView = name;
    deps.pageChanged(name, param);

    // Sync hash so direct callers (beginRun, resume, boot) don't leave hash stale.
    // Reconstruct the full hash (view + optional param) so a focused Running deep
    // link (running/<id>) is preserved rather than collapsed to a bare view.
    const targetHash = param ? `${name}/${param}` : name;
    deps.addressSet(name, targetHash);
    if (win.location.hash.slice(1) !== targetHash) {
      syncingHash = true;
      win.location.hash = targetHash;
    }
    deps.refreshAllCounts();        // every view switch re-reads the authoritative counts

    views.forEach((v) => v.classList.toggle('hidden', v.dataset.view !== viewSection(name)));
    paintNav(name);
    syncGuide(name, param);
    deps.closeMenus();
    // Body flags let CSS drop .main's padding for the full-height pages (the Runs panes).
    const flag = (cls, on) => doc.body.classList.toggle(cls, on);
    flag('view-runs', RUNS_VIEWS.has(name));
    flag('view-projects', name === 'projects');
    flag('view-workspaces', name === 'workspaces');
    flag('view-workflows', name === 'workflows');
    flag('view-chat', name === 'chat');       // worca Chat: the page fills the column (style.css)
    flag('view-design', name === 'design');   // Design: full-bleed, the stage fills the column

    for (const [view, row] of Object.entries(table)) if (view !== name) row.otherwise?.();
    if (PANEL_FIRST.has(name)) deps.syncAskSide(name);
    table[name]?.enter?.(param, prevView);
    if (!PANEL_FIRST.has(name)) deps.syncAskSide(name);
    deps.paintSearchPlaceholder();
  }

  // Nav clicks only update the hash; the single hashchange listener drives
  // showView so each navigation runs it exactly once (no double /api/runs fetch).
  function listen() {
    navLinks.forEach((b) =>
      b.addEventListener('click', () => {
        const target = b.dataset.hash || b.dataset.nav;   // data-hash: a row that opens a route of another page
        // If hash already equals target, no hashchange fires — call showView directly.
        if (win.location.hash.slice(1) === target) showView(...splitRoute(target));
        else win.location.hash = target;
      })
    );
    win.addEventListener('hashchange', () => {
      // Why: showView writing the address also fires hashchange; without this the page is entered a second time.
      if (syncingHash) { syncingHash = false; return; }
      const [view, param] = parseHash();
      // An old address (#plugins, #guardrails/<id>, a Settings tab that became a page …) is
      // swapped for the one it means now before anything renders (redirectRoute).
      const moved = redirectRoute(movedRoutes, view, param);
      if (moved) { rewriteHash(moved); showView(moved[0], moved[1]); return; }
      if (view && VIEW_NAMES.includes(view)) showView(view, param);
      else fallbackToChat(view ? [view, param].filter(Boolean).join('/') : '');
    });
  }

  /** Boot: parse view + optional param so a reload on a deep link (#running/<id>)
   *  restores the Running view instead of silently resetting to Chat (worca Chat U5: the app's home). */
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
