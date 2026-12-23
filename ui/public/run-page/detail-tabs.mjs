// ui/public/run-page/detail-tabs.mjs — the tab row of a detail page: which tabs show, which fold into More, and which one is open.
import { icon } from '../icons.mjs';
import { foldTabs } from '../tab-fold.mjs';
import { levelAtLeast, tagLevel } from '../ui-level.mjs';
import { gitOn } from '../git-gate.mjs';
import { toggleMenu } from '../workflows/menu.mjs';
import { $$ } from '../page-util.mjs';

// --- section tabs: pill row + lazily-built section bodies -------------------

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
  // Sessions (session groups): the tray's own glyph, a terminal prompt in a frame.
  sessions: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="M7.5 10l3 2.5-3 2.5M12.5 15.5h4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  // Memory: the canvas's brain, the nine paths of icons.mjs `brain` (its More row).
  memory: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/><path d="M17.599 6.5a3 3 0 0 0 .399-1.375"/><path d="M6.003 5.125A3 3 0 0 0 6.401 6.5"/><path d="M3.477 10.896a4 4 0 0 1 .585-.396"/><path d="M19.938 10.5a4 4 0 0 1 .585.396"/><path d="M6 18a4 4 0 0 1-1.967-.516"/><path d="M19.967 17.484A4 4 0 0 1 18 18"/></svg>',
};

/** A tab's count as its More row's hint: none when the count is tagged above the interface level. */
function menuHintOf(badge) {
  return badge && levelAtLeast(badge.dataset.minLevel || 'simple') ? badge.textContent : undefined;
}
// A mode change can hide the tab that is open. Its pill would vanish with the section still up, so
// the first tab the new mode shows takes over. (A deep link never lands here: tabs have no route.)
export function reselectHiddenDetailTabs() {
  for (const active of $$('.rd-tab.active, .hd-tab.active, .pd-tab.active')) {
    const shows = (b) => levelAtLeast(b.dataset.minLevel || 'simple') && (gitOn() || b.dataset.needsGit === undefined);
    if (shows(active)) continue;
    const next = [...active.parentElement.children].find((b) => b.getAttribute('role') === 'tab' && shows(b));   // never "More"
    if (next) next.click();
  }
}

export function createDetailTabs() {
  // Per-screen tab state, keyed by the SCREEN element. The cells + activate() pair
  // this replaces lived in two module globals, so it could
  // describe exactly ONE open detail; the Running detail is a second screen that
  // can be initialised while History's is still mounted. Keeping the cells on the
  // screen makes the engine reentrant and lets the state die with the node.
  const detailTabState = new WeakMap();   // screen -> { cells, activate, relayout, menu }

  /** The tab state of a screen initDetailTabs has run on, else null. */
  function detailTabsOf(screen) {
    return (screen && detailTabState.get(screen)) || null;
  }

  // Table-driven pill row + lazily-built section bodies for a detail screen.
  // `tabs` is a list of { key, label, badge(ctx), visible(ctx), build(sec, ...args) }.
  // `opts` names the markup — { tabsSel, secsSel, tabClass, secClass, badgeClass,
  // idPrefix, initial?, buildArgs?, overflow? } — and the five class/selector names
  // deliberately have NO defaults: falling back to History's class names inside the
  // Running screen would paint an unstyled tab bar that still passes every
  // structural check.
  //   t.icon    — trusted static SVG markup on the TAB, injected as innerHTML (no
  //               interpolation). Omitted -> label only; never the string "undefined".
  //   t.attn    — optional (ctx) => boolean: the badge it draws wears `is-attn` (the live Q&A count while
  //               questions wait). rdPaintTabBadges keeps it on every live paint.
  //   initial   — (ctx) => key for the initially active tab; first visible otherwise
  //   buildArgs — (ctx) => extra args appended after `sec`, evaluated at ACTIVATION
  //               time so a builder sees late-corrected context (History's record)
  //   overflow  — {}, opt-in: any object turns the width fold on. Every shown tab sits on
  //               the one line in table order; those the measured bar does not hold go under
  //               a "More" menu (foldTabs: from the right end; never Overview or the open tab,
  //               which is then drawn last, just before More). An unmeasured bar folds nothing.
  //               A table entry may carry `menuIcon` (an icons.mjs name) for its menu row.
  //               The screen's state `relayout()` recomputes this after a level, git,
  //               visibility or size change (a ResizeObserver on the bar and its buttons,
  //               released by `dispose()`); without `overflow` it does nothing.
  function initDetailTabs(screen, tabs, ctx, opts) {
    const {
      tabsSel, secsSel, tabClass, secClass, badgeClass, idPrefix,
      initial = null, buildArgs = null, overflow = null,
    } = opts;
    const bar = screen.querySelector(tabsSel);
    const secs = screen.querySelector(secsSel);
    if (!bar || !secs) return;   // a screen whose template lacks the two hosts
    detailTabState.get(screen)?.menu?.close();   // never a menu left anchored to a button this rebuild drops
    detailTabState.get(screen)?.dispose();       // nor an observer left watching those buttons
    bar.innerHTML = '';
    bar.classList.add('tabs');
    // The run card lives in the Overview section (adoptRunCard): park it back at the screen's top level, so the
    // rebuilt Overview adopts it again rather than the reset destroying it.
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
      if (t.level) tagLevel(btn, t.level);                       // interface mode (docs/ui-levels.md)
      if (t.needsGit) btn.dataset.needsGit = '';
      if (t.icon) btn.innerHTML = t.icon;                        // static markup, no interpolation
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
      // Panels that scroll internally (History's .hd-diff-rows and .hd-sec-logs .log,
      // Running's live log) are not reliably reachable by keyboard otherwise;
      // tabindex=0 on the panel is the standard tabs remedy and costs nothing on the
      // others.
      sec.tabIndex = 0;
      sec.hidden = true;
      secs.appendChild(sec);
      cells.set(t.key, { tab: t, btn, sec });
      btn.addEventListener('click', () => activate(t.key));
    }
    function activate(key) {
      // TWO PHASES on purpose. Building inside the toggle loop means a throwing
      // builder aborts the loop mid-iteration: every cell after the active one keeps
      // its previous `.active`/`hidden` state, so the user is left with two lit pills
      // and/or two visible sections — and builders are explicitly allowed to throw
      // (the retry contract below). Toggle everything first, then build exactly the
      // newly-activated section.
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
        // Stamp AFTER the builder returns: a builder that throws leaves the tab
        // un-stamped and retries on the next activation instead of being stuck
        // permanently empty. History's Logs builder (buildHdLogs) kicks off an async
        // loadLiveLogs and returns immediately; the `dataset.loaded = ''` error reset
        // lives in the catch of run-page/saved-log.mjs and writes the SAME node, so it lands after
        // this stamp — the retry contract holds.
        pending.tab.build(pending.sec, ...(buildArgs ? buildArgs(ctx) : [ctx]));
        pending.sec.dataset.loaded = '1';
      }
    }
    // The More button (opts.overflow): not a tab, so no tab selector or selection state sees it.
    let more = null;
    if (overflow) {
      more = document.createElement('button');
      more.type = 'button';
      more.className = 'tab tab-more';
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      more.append('More', icon(document, 'chevron-down', 12));
      more.addEventListener('click', () => {
        // Read at open time: the shown candidates, their live badge counts and the open one.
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
    // A tab the interface mode and git show; `inBar` also drops one its page hid while open.
    function showsTab(k) { return cells.has(k) && levelAtLeast(cells.get(k).tab.level || 'simple') && (gitOn() || !cells.get(k).tab.needsGit); }
    function inBar(k) { return showsTab(k) && !cells.get(k).btn.hidden; }
    // Which tabs go under More at the bar's width now. A folded tab is display:none and has no width, so a measured bar
    // is unfolded (and given its More button) while the natural widths are read: relayout folds it again in the same
    // task, before anything paints. The answer depends on those widths only, never on the fold the bar had.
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
    // The line's order: the unfolded tabs, the folded ones (CSS draws only the open one), then More. With nothing folded
    // there is no More, and every tab keeps its table place.
    function relayout() {
      if (!overflow) return;
      const had = document.activeElement;
      const fold = measureFold();
      for (const [k, { btn }] of cells) btn.toggleAttribute('data-overflow', fold.includes(k));
      const use = fold.length > 0;
      const all = [...cells.values()].map((c) => c.btn);
      const over = (b) => b.hasAttribute('data-overflow');
      const order = use ? [...all.filter((b) => !over(b)), ...all.filter(over), more] : all;
      const gone = !use && (had === more || !!state.menu?.el.contains(had));   // the focus is on More or in its menu
      if (!use) { state.menu?.close(); more.remove(); }
      // Move only when the order changed: moving a focused button drops its focus.
      if (order.length !== bar.children.length || order.some((n, i) => n !== bar.children[i])) bar.append(...order);
      const folded = all.includes(had) && over(had) && !had.classList.contains('active');   // a focused tab just left the row
      if (folded) more.focus({ preventScroll: true });
      else if (had && had !== document.activeElement && (gone || order.includes(had))) {
        const to = order.includes(had) ? had : bar.querySelector('[role="tab"][aria-selected="true"]');
        to?.focus({ preventScroll: true });
      }
    }
    // A new size, re-fitted once per frame. A screen dropped without a rebuild lets go of its observer.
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
    // The opening tab is always one the interface mode shows: History prefers Diff and Running the
    // live log, both advanced, so Simple lands on Overview instead of on a tab with no pill lit.
    const want = initial ? initial(ctx) : null;
    const first = [...cells.keys()].find(showsTab);
    activate(showsTab(want) ? want : (first || cells.keys().next().value));
    // The buttons too: a badge count that grows takes room without resizing the bar. Through `window.` like the file's
    // other ResizeObserver sites.
    if (overflow && typeof window.ResizeObserver === 'function') {
      observer = new window.ResizeObserver(schedule);
      for (const node of [bar, ...[...cells.values()].map((c) => c.btn), more]) observer.observe(node);
    }
  }
  /** A level or git change: each open run page recomputes which tabs go under "More". */
  function relayoutDetailTabs() {
    for (const screen of $$('.rd, .hd')) detailTabsOf(screen)?.relayout();
  }

  return {
    detailTabsOf, initDetailTabs, relayoutDetailTabs,
  };
}
