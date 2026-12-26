import { icon } from '../icons.mjs';
import { foldTabs } from '../tab-fold.mjs';
import { levelAtLeast, tagLevel } from '../ui-level.mjs';
import { gitOn } from '../git-gate.mjs';
import { toggleMenu } from '../workflows/menu.mjs';
import { $$ } from '../page-util.mjs';

export const HD_TAB_ICONS = {
  task: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4.5V3h6v1.5M9 10h6M9 14h6M9 18h3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  diff: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 3h8l4 4v14H6z" stroke-linejoin="round"/><path d="M14 3v4h4" stroke-linejoin="round"/></svg>',
  overview: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8"/><path d="M12 8h.01M11 12h1v4h1" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  agents: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="6" cy="6" r="2.4"/><circle cx="6" cy="18" r="2.4"/><circle cx="18" cy="12" r="2.4"/><path d="M8 6h5a3 3 0 0 1 3 3v0M8 18h5a3 3 0 0 0 3-3v0" stroke-linecap="round"/></svg>',
  clarify: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 4.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-6.5L8 21v-3.5H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z" stroke-linejoin="round"/><path d="M9.9 9.1a2.2 2.2 0 1 1 3.2 2c-.7.4-1.1.9-1.1 1.6M12 14.9h.01" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  logs: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 6h16M4 12h16M4 18h10" stroke-linecap="round"/></svg>',
  artifacts: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 8l9-4 9 4-9 4-9-4z" stroke-linejoin="round"/><path d="M3 8v8l9 4 9-4V8" stroke-linejoin="round"/><path d="M12 12v8" stroke-linecap="round"/></svg>',
  actions: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 5l11 7-11 7z"></path></svg>',
  changes: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 3h8l4 4v14H6z" stroke-linejoin="round"/><path d="M14 3v4h4" stroke-linejoin="round"/><path d="M12 11v6M9 14h6" stroke-linecap="round"/></svg>',
  sessions: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M7.5 10l3 2.5-3 2.5M12.5 15.5h4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  memory: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/><path d="M17.599 6.5a3 3 0 0 0 .399-1.375"/><path d="M6.003 5.125A3 3 0 0 0 6.401 6.5"/><path d="M3.477 10.896a4 4 0 0 1 .585-.396"/><path d="M19.938 10.5a4 4 0 0 1 .585.396"/><path d="M6 18a4 4 0 0 1-1.967-.516"/><path d="M19.967 17.484A4 4 0 0 1 18 18"/></svg>',
};

function menuHintOf(badge) {
  return badge && levelAtLeast(badge.dataset.minLevel || 'simple') ? badge.textContent : undefined;
}
export function reselectHiddenDetailTabs() {
  for (const active of $$('.rd-tab.active, .hd-tab.active, .pd-tab.active')) {
    const shows = (b) => levelAtLeast(b.dataset.minLevel || 'simple') && (gitOn() || b.dataset.needsGit === undefined);
    if (shows(active)) continue;
    const next = [...active.parentElement.children].find((b) => b.getAttribute('role') === 'tab' && shows(b));
    if (next) next.click();
  }
}

export function createDetailTabs() {
  const detailTabState = new WeakMap();

  function detailTabsOf(screen) {
    return (screen && detailTabState.get(screen)) || null;
  }

  function initDetailTabs(screen, tabs, ctx, opts) {
    const {
      tabsSel, secsSel, tabClass, secClass, badgeClass, idPrefix,
      initial = null, buildArgs = null, overflow = null,
    } = opts;
    const bar = screen.querySelector(tabsSel);
    const secs = screen.querySelector(secsSel);
    if (!bar || !secs) return;
    detailTabState.get(screen)?.menu?.close();
    detailTabState.get(screen)?.dispose();
    bar.innerHTML = '';
    bar.classList.add('tabs');
    const card = secs.querySelector('.rd-glance');
    if (card) screen.insertBefore(card, screen.querySelector(':scope > :is(.rd-details,.hd-details)'));
    secs.innerHTML = '';
    const shown = tabs.filter((t) => t.visible(ctx));
    const cells = new Map();
    for (const t of shown) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `${tabClass} tab`;
      btn.dataset.sec = t.key;
      btn.id = `${idPrefix}-tab-${t.key}`;
      btn.setAttribute('role', 'tab');
      if (t.level) tagLevel(btn, t.level);
      if (t.needsGit) btn.dataset.needsGit = '';
      if (t.icon) btn.innerHTML = t.icon;
      btn.appendChild(document.createTextNode(' ' + t.label));
      const badge = t.badge(ctx);
      if (badge != null) {
        const b = document.createElement('span');
        b.className = badgeClass;
        b.textContent = badge;
        if (typeof t.attn === 'function' && t.attn(ctx)) b.classList.add('is-attn');
        btn.appendChild(b);
      }
      bar.appendChild(btn);
      const sec = document.createElement('div');
      sec.className = secClass;
      sec.dataset.sec = t.key;
      sec.id = `${idPrefix}-sec-${t.key}`;
      sec.setAttribute('role', 'tabpanel');
      sec.setAttribute('aria-labelledby', btn.id);
      btn.setAttribute('aria-controls', sec.id);
      sec.tabIndex = 0;
      sec.hidden = true;
      secs.appendChild(sec);
      cells.set(t.key, { tab: t, btn, sec });
      btn.addEventListener('click', () => activate(t.key));
    }
    function activate(key) {
      let pending = null;
      for (const [k, { tab, btn, sec }] of cells) {
        const on = k === key;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
        sec.hidden = !on;
        if (on && sec.dataset.loaded !== '1') pending = { tab, sec };
      }
      relayout();
      if (pending) {
        pending.tab.build(pending.sec, ...(buildArgs ? buildArgs(ctx) : [ctx]));
        pending.sec.dataset.loaded = '1';
      }
    }
    let more = null;
    if (overflow) {
      more = document.createElement('button');
      more.type = 'button';
      more.className = 'tab tab-more';
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      more.append('More', icon(document, 'chevron-down', 12));
      more.addEventListener('click', () => {
        state.menu = toggleMenu({ doc: document, anchor: more, align: 'end', label: 'More tabs',
          items: [...cells].filter(([k, c]) => inBar(k) && c.btn.hasAttribute('data-overflow')).map(([, { tab, btn }]) => ({
            label: tab.label, icon: tab.menuIcon, hint: menuHintOf(btn.querySelector(`.${badgeClass}`)),
            checked: btn.classList.contains('active'),
            onSelect: () => { btn.click(); btn.focus({ preventScroll: true }); },
          })) });
      });
    }
    const state = { cells, activate, relayout, dispose, menu: null };
    detailTabState.set(screen, state);
    let observer = null;
    let cancelFrame = null;
    function showsTab(k) { return cells.has(k) && levelAtLeast(cells.get(k).tab.level || 'simple') && (gitOn() || !cells.get(k).tab.needsGit); }
    function inBar(k) { return showsTab(k) && !cells.get(k).btn.hidden; }
    function measureFold() {
      const css = window.getComputedStyle(bar);
      const px = (v) => parseFloat(v) || 0;
      const avail = bar.clientWidth - px(css.paddingLeft) - px(css.paddingRight);
      if (avail > 0) {
        for (const { btn } of cells.values()) btn.removeAttribute('data-overflow');
        if (!more.isConnected) bar.append(more);
      }
      const width = (node) => node.getBoundingClientRect().width;
      const tabs = [...cells].filter(([k]) => inBar(k)).map(([key, { btn }]) => ({ key, width: width(btn) }));
      const active = [...cells.keys()].find((k) => cells.get(k).btn.classList.contains('active'));
      return foldTabs({ tabs, active, avail, gap: px(css.columnGap), more: width(more) });
    }
    function relayout() {
      if (!overflow) return;
      const had = document.activeElement;
      const fold = measureFold();
      for (const [k, { btn }] of cells) btn.toggleAttribute('data-overflow', fold.includes(k));
      const use = fold.length > 0;
      const all = [...cells.values()].map((c) => c.btn);
      const over = (b) => b.hasAttribute('data-overflow');
      const order = use ? [...all.filter((b) => !over(b)), ...all.filter(over), more] : all;
      const gone = !use && (had === more || !!state.menu?.el.contains(had));
      if (!use) { state.menu?.close(); more.remove(); }
      if (order.length !== bar.children.length || order.some((n, i) => n !== bar.children[i])) bar.append(...order);
      const folded = all.includes(had) && over(had) && !had.classList.contains('active');
      if (folded) more.focus({ preventScroll: true });
      else if (had && had !== document.activeElement && (gone || order.includes(had))) {
        const to = order.includes(had) ? had : bar.querySelector('[role="tab"][aria-selected="true"]');
        to?.focus({ preventScroll: true });
      }
    }
    function schedule() {
      if (cancelFrame) return;
      const run = () => { cancelFrame = null; if (bar.isConnected) relayout(); else dispose(); };
      if (typeof window.requestAnimationFrame === 'function') {
        const id = window.requestAnimationFrame(run);
        cancelFrame = () => window.cancelAnimationFrame(id);
      } else {
        const id = setTimeout(run, 16);
        cancelFrame = () => clearTimeout(id);
      }
    }
    function dispose() {
      observer?.disconnect();
      cancelFrame?.();
      observer = cancelFrame = null;
    }
    if (!cells.size) return;
    const want = initial ? initial(ctx) : null;
    const first = [...cells.keys()].find(showsTab);
    activate(showsTab(want) ? want : (first || cells.keys().next().value));
    if (overflow && typeof window.ResizeObserver === 'function') {
      observer = new window.ResizeObserver(schedule);
      for (const node of [bar, ...[...cells.values()].map((c) => c.btn), more]) observer.observe(node);
    }
  }
  function relayoutDetailTabs() {
    for (const screen of $$('.rd, .hd')) detailTabsOf(screen)?.relayout();
  }

  return {
    detailTabsOf, initDetailTabs, relayoutDetailTabs,
  };
}
