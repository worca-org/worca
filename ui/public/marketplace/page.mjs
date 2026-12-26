import { buildCatalog } from './catalog.mjs';
import { chip } from './kinds.mjs';
import { LAYER_CLOSED } from '../design-system/layers.mjs';
import { dialogOpen } from '../modal-guard.mjs';
import { h } from '../dom.mjs';

export const TABS = ['browse', 'installed', 'marketplaces'];
const LABELS = { browse: 'Browse', installed: 'Installed', marketplaces: 'Marketplaces' };
const list = (v) => (Array.isArray(v) ? v : []);

export function tabFromParam(param) {
  const first = String(param ?? '').split('/')[0];
  return TABS.includes(first) ? first : 'browse';
}

export function tabHash(tab) {
  return TABS.includes(tab) && tab !== 'browse' ? `#marketplace/${tab}` : '#marketplace';
}

export function targetFromParam(param) {
  const seg = String(param ?? '').split('/');
  const dec = (s) => { try { return decodeURIComponent(s); } catch { return ''; } };
  if (seg[0] === 'installed' && seg[1] && (seg.length === 2 || (seg.length === 3 && seg[2] === 'settings'))) {
    const name = dec(seg[1]);
    return name ? { kind: 'manage', name, section: seg.length === 3 ? 'settings' : null } : null;
  }
  if (seg[0] === 'browse' && seg.length === 3 && seg[1] && seg[2]) {
    const marketplace = dec(seg[1]);
    const name = dec(seg[2]);
    return marketplace && name ? { kind: 'install', marketplace, name } : null;
  }
  return null;
}

export function updatesChip(doc, n) {
  if (!(n >= 1)) return null;
  const c = chip(doc, 'upd', n === 1 ? '1 update' : `${n} updates`);
  c.classList.add('mk-upd-chip');
  return c;
}

async function quiet(fn) {
  try { return await fn(); } catch { return null; }
}

export function createMarketplacePage({ doc, win, host, deps }) {
  const state = {
    tab: 'browse', loaded: false, refreshing: false, plugins: [], orphans: [], marketplaces: [], channelStatus: [],
    policy: null, catalog: [], filters: { q: '', adds: null, from: null, hideInstalled: false },
  };
  const specs = new Map();
  const providers = new Map();
  const listeners = new Set();
  const make = (tag, cls) => h(doc, tag, cls);

  const head = make('div', 'mk-head');
  const nav = make('nav', 'tabs mk-tabs');
  nav.setAttribute('aria-label', 'Marketplace sections');
  const actions = make('div', 'mk-head-actions');
  actions.dataset.tab = state.tab;
  const links = {};
  const counts = {};
  const chips = {};
  const panels = {};
  for (const tab of TABS) {
    const a = make('a', 'tab mk-tab');
    a.dataset.tab = tab;
    a.setAttribute('href', tabHash(tab));
    counts[tab] = make('span', 'mk-count');
    counts[tab].hidden = true;
    a.append(doc.createTextNode(LABELS[tab]), counts[tab]);
    nav.append(a);
    links[tab] = a;
    const panel = make('div', 'mk-panel');
    panel.dataset.tab = tab;
    panel.hidden = tab !== state.tab;
    panel.setAttribute('aria-busy', 'true');
    panels[tab] = panel;
  }
  const howto = make('span', 'howto-slot');
  howto.dataset.howtoSlot = 'marketplace';
  howto.dataset.howtoSize = 'md';
  head.append(nav, actions, howto);
  host.replaceChildren(head, ...TABS.map((t) => panels[t]));

  function addressTab() {
    const raw = String(win.location?.hash ?? '').replace(/^#/, '');
    const i = raw.indexOf('/');
    if ((i === -1 ? raw : raw.slice(0, i)) !== 'marketplace') return null;
    return tabFromParam(i === -1 ? '' : raw.slice(i + 1));
  }

  function keepFocus(paint) {
    const before = doc.activeElement;
    const inside = !!before && host.contains(before);
    const key = inside ? before.dataset?.focusKey : undefined;
    paint();
    const shown = (n) => !!n && host.contains(n) && !n.closest('[hidden]');
    if (!inside || shown(doc.activeElement)) return;
    if (key !== undefined) {
      for (const n of host.querySelectorAll('[data-focus-key]')) {
        if (n.dataset.focusKey === key && shown(n)) { n.focus(); if (doc.activeElement === n) return; }
      }
    }
    const a = doc.activeElement;
    if (a && a !== doc.body && !host.contains(a)) return;
    (host.querySelector('.mk-head-actions .mk-add-mkt') || host.querySelector('a.mk-tab[aria-current="page"]'))?.focus();
  }

  function paintSelection() {
    for (const tab of TABS) {
      const on = tab === state.tab;
      links[tab].classList.toggle('on', on);
      if (on) links[tab].setAttribute('aria-current', 'page'); else links[tab].removeAttribute('aria-current');
      panels[tab].hidden = !on;
    }
  }

  function paintHeader() {
    actions.dataset.tab = state.tab;
    actions.replaceChildren();
    specs.get(state.tab)?.header?.(state, actions, page);
  }

  function paintTab(tab) {
    const spec = specs.get(tab);
    links[tab].firstChild.textContent = spec?.label ?? LABELS[tab];
    chips[tab]?.remove();
    chips[tab] = null;
    counts[tab].hidden = !state.loaded || !spec;
    if (state.loaded) panels[tab].removeAttribute('aria-busy');
    if (!spec || !state.loaded) return;
    counts[tab].textContent = String(spec.count(state));
    chips[tab] = spec.chip?.(state) ?? null;
    if (chips[tab]) links[tab].append(chips[tab]);
  }

  let pending = false;
  function render({ background = false } = {}) {
    if (background && dialogOpen(doc)) { pending = true; return; }
    pending = false;
    keepFocus(() => {
      for (const tab of TABS) paintTab(tab);
      paintSelection();
      paintHeader();
      for (const [tab, spec] of specs) {
        try { spec.render(state, panels[tab], page); } catch (e) { deps.setMsg(e.message, 'err-inline'); }
      }
    });
  }

  function changed() {
    for (const fn of [...listeners]) fn(state);
  }

  async function refreshNow() {
    if (state.refreshing) return;
    state.refreshing = true;
    keepFocus(paintHeader);
    let fresh = null;
    try {
      const r = await deps.api('POST', '/api/marketplaces/refresh');
      if (r?.ok && Array.isArray(r.data?.marketplaces)) fresh = r.data.marketplaces;
    } catch {}
    state.refreshing = false;
    try {
      if (fresh) {
        state.marketplaces = [...fresh].sort((a, b) => String(a?.name ?? '').localeCompare(String(b?.name ?? '')));
        state.catalog = buildCatalog(state.marketplaces, state.plugins);
        changed();
        render({ background: true });
      }
      if (!fresh || pending) keepFocus(paintHeader);
    } catch (e) { deps.setMsg(e.message, 'err-inline'); }
  }

  let loadErr = false;
  async function read({ refresh, background }) {
    try {
      if (!background) { deps.setMsg(''); loadErr = false; }
      const [p, m] = await Promise.all([deps.api('GET', '/api/plugins'), deps.api('GET', '/api/marketplaces')]);
      if (!p?.ok) { deps.setMsg(p?.data?.error || `HTTP ${p?.status}`, 'err-inline'); loadErr = true; return; }
      if (loadErr) { deps.setMsg(''); loadErr = false; }
      const chat = await quiet(() => deps.api('GET', '/api/chat/status'));
      const policy = await quiet(() => deps.loadPolicy?.());
      state.plugins = list(p.data?.plugins);
      state.orphans = list(p.data?.orphans);
      if (m?.ok) state.marketplaces = list(m.data?.marketplaces);
      state.channelStatus = chat?.ok ? list(chat.data?.channels) : [];
      state.policy = policy ?? null;
      state.catalog = buildCatalog(state.marketplaces, state.plugins);
      state.loaded = true;
      changed();
      render({ background });
      if (refresh) void refreshNow();
    } catch (e) { deps.setMsg(e.message, 'err-inline'); loadErr = true; }
  }

  let running = null;
  let next = null;
  function start(opts) {
    running = read(opts).finally(() => { running = null; });
    return running;
  }
  function load({ refresh = false, background = false } = {}) {
    if (next) {
      next.refresh ||= refresh;
      next.background &&= background;
      return next.promise;
    }
    if (!running) return start({ refresh, background });
    const queued = { refresh, background };
    queued.promise = running.then(() => { next = null; return start(queued); });
    next = queued;
    return queued.promise;
  }

  function setTab(tab) {
    state.tab = TABS.includes(tab) ? tab : 'browse';
    keepFocus(() => { paintSelection(); paintHeader(); });
    if (addressTab() !== state.tab) deps.navigate(tabHash(state.tab));
  }

  function onTabClick(ev) {
    const a = ev.target.closest?.('a.mk-tab');
    if (!a || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    ev.preventDefault();
    setTab(a.dataset.tab);
  }
  nav.addEventListener('click', onTabClick);

  function flushHeld() {
    if (pending && !dialogOpen(doc)) render();
  }
  let pressing = false;
  const onPress = () => { pressing = true; };
  const onRelease = () => { pressing = false; win.setTimeout(flushHeld, 0); };
  const onFocusIn = () => { if (!pressing) flushHeld(); };
  doc.addEventListener(LAYER_CLOSED, flushHeld);
  doc.addEventListener('pointerdown', onPress, true);
  doc.addEventListener('pointerup', onRelease, true);
  doc.addEventListener('pointercancel', onRelease, true);
  doc.addEventListener('contextmenu', onRelease, true);
  host.addEventListener('focusin', onFocusIn);

  const page = {
    state,
    load,
    render,
    setTab,
    registerTab(key, spec) { specs.set(key, spec); },
    provide(name, fn) { providers.set(name, fn); },
    act(name, ...args) {
      const fn = providers.get(name);
      if (!fn) throw new Error(`no provider for ${name}`);
      return fn(...args);
    },
    onChange(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    setFilters(patch) {
      state.filters = { ...state.filters, ...patch };
      const spec = specs.get('browse');
      if (spec && state.loaded) keepFocus(() => spec.render(state, panels.browse, page));
    },
    destroy() {
      doc.removeEventListener(LAYER_CLOSED, flushHeld);
      doc.removeEventListener('pointerdown', onPress, true);
      doc.removeEventListener('pointerup', onRelease, true);
      doc.removeEventListener('pointercancel', onRelease, true);
      doc.removeEventListener('contextmenu', onRelease, true);
      host.removeEventListener('focusin', onFocusIn);
      nav.removeEventListener('click', onTabClick);
      listeners.clear();
      host.replaceChildren();
    },
  };
  return page;
}
