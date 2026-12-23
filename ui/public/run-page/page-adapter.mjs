// ui/public/run-page/page-adapter.mjs — how a click on a run's graph, a session or a tab link reaches the page that shows
// the run. There are two such pages: a live run's (its lines in `r.logLines`, its filter in `r.logFilter`, the drawer's
// target in `r.logDrawer`) and a saved run's in History (its log read once from disk, its Logs tab built on first use).
// Each is one adapter below with the same verbs; everything else asks `pageOf(ctx)` and never which page it is.
import { levelAtLeast } from '../ui-level.mjs';
import { SESSION_DEFAULT_LABEL } from '../../../src/shared/graph/sessions.mjs';
import { nodeLabelLookup } from './agent-groups.mjs';
import { fullLogRecs } from './saved-log.mjs';
import { logTargetOpener, logsTabShown, markLogTarget, paintDrawerSessionLine, revealLogDrawer } from './step-drawer.mjs';

// The drawer's title: a step's card label, or the session's.
function targetLabel(r, t) {
  if (t.label) return t.label;
  if (t.session) return SESSION_DEFAULT_LABEL;
  try { return r && r.stepper ? nodeLabelLookup(r.stepper)(t.node) : t.node; } catch { return t.node; }
}

// The lines a target stands for. A v1 card carries the names its lines may be logged under; the log itself picks.
function targetFilter(t, recs) {
  if (t.session) return { session: t.session, sessionMembers: t.sessionMembers || [] };
  if (!t.sources) return { node: t.node, execution: t.execution || '' };
  const seen = new Set(recs.map((x) => x.source));
  return { source: t.sources.find((src) => seen.has(src)) || t.sources[0] };
}

// The address of the tab just opened, without a history entry.
function setAddress(screen, hash) {
  try { screen.ownerDocument.defaultView.history.replaceState(null, '', `#${hash}`); } catch { /* the page still shows it */ }
}

/**
 * @param {{ drawer: { mount: Function, fill: Function, append: Function }, tabsOf: Function, liveState: Function, liveCtx: Function,
 *   isOver: Function, setLiveFilter: Function, setLiveMode: Function, liveHash: Function, savedState: Function, savedLogUrl: Function,
 *   setSavedMode: Function, savedHash: Function }} deps
 *   `drawer`: ./step-drawer.mjs; `tabsOf(screen)`: a page's tabs, or null; `liveState()` / `savedState()`: the page open now
 *   (read at every call, never kept); `liveCtx(r)`: a live run's click context; `setLiveMode` / `setSavedMode(screen, mode,
 *   tab, opts)` and `liveHash` / `savedHash(mode, tab)`: each page's own mode switch and address; `savedLogUrl(record)`.
 */
export function createRunPages({ drawer, tabsOf, liveState, liveCtx, isOver, setLiveFilter, setLiveMode, liveHash, savedState, savedLogUrl, setSavedMode, savedHash }) {
  /** A live run. The target lives on the run, so the drawer survives the Workflow section's rebuild when its tab is
   *  re-activated. */
  const live = {
    screen: (r) => { const s = liveState(); return s.runId === r.runId ? s.screen : null; },
    recs: (screen, r) => r.logLines,
    drawerSec: (screen, host) => host.closest('.rd-sec[data-sec="workflow"]'),
    ownsGraph(host) { const sec = host && this.drawerSec(null, host); return !!(sec && sec.__drawer); },
    // Below the Logs tab's level nothing opens, whatever was clicked.
    mayOpen: (tabs) => logsTabShown(tabs),
    openDrawer({ sec, r, target }) {
      r.logDrawer = target;
      paintLiveDrawer(sec, r, logTargetOpener(sec, target));
    },
    // The run keeps the filter, so it holds with no Logs tab too.
    setLogFilter(r, cell, patch) { setLiveFilter(r, patch); return !!cell; },
    showDetails(screen, key) {
      const hash = liveHash('details', key);
      if (screen.dataset.mode === 'details' && screen.ownerDocument.defaultView.location.hash === `#${hash}`) return;
      setLiveMode(screen, 'details', key, { focus: false });
      setAddress(screen, hash);
    },
  };

  /** A saved run. Its drawer is made on the first click, and its log is read once per screen for every target and the
   *  Logs tab. */
  const saved = {
    screen: () => { const s = savedState(); return (s && s.screen) || null; },
    recs(screen) {
      const s = savedState();
      return fullLogRecs(screen, savedLogUrl(s.record || { projectKey: s.key, id: s.id }));
    },
    drawerSec(screen) { const cell = tabsOf(screen).cells.get('workflow'); return cell ? cell.sec : null; },
    ownsGraph: (host) => !!(host && host.closest('.hd-graph')),
    // A graph outside the page's own (the glance's workflow card) goes straight to the Logs tab.
    mayOpen: (tabs, owned) => !owned || logsTabShown(tabs),
    openDrawer({ screen, sec, r, target, toLogs }) {
      // The graph joins this section only once the Workflow tab is built, so cards are found from the screen.
      const graph = screen.querySelector('.hd-graph');
      const d = sec.__drawer || drawer.mount(sec, {
        onClose: () => { sec.__logTarget = null; markLogTarget(screen.querySelector('.hd-graph'), null); },
        onOpenInLogs: () => { if (sec.__logTarget) sec.__logTarget.toLogs(); },
      });
      const t = { ...target, toLogs };
      sec.__logTarget = t;
      d.open({ label: targetLabel(r, target), isLive: false, opener: logTargetOpener(graph, target) });
      const s = savedState();
      const st = s && s.data ? s.data.state : null;
      paintDrawerSessionLine(d, st && st.steps, st && st.sessionHosts, target);
      markLogTarget(graph, target);
      revealLogDrawer(sec);
      d.body.textContent = 'Loading…';
      const mine = () => sec.__logTarget === t;   // not retargeted while the log loaded
      saved.recs(screen).then(
        (recs) => { if (mine()) drawer.fill(sec, recs, targetFilter(target, recs)); },
        (e) => { if (mine()) d.body.textContent = `Could not load logs: ${e.message}`; });
    },
    // The Logs tab is built on first use: hand the patch to the panel when it exists, else park it for its first paint.
    setLogFilter(r, cell, patch) {
      if (!cell) return false;
      if (typeof cell.sec.__setLogFilter === 'function') cell.sec.__setLogFilter(patch);
      else cell.sec.__pendingLogFilter = patch;
      return true;
    },
    showDetails(screen, key) {
      if (screen.dataset.mode !== 'details') setSavedMode(screen, 'details', '', { focus: false });
      setAddress(screen, savedHash('details', key));
    },
  };

  const pageOf = (ctx) => (ctx.record ? saved : live);
  const tabsOn = (screen) => (screen ? tabsOf(screen) : null);

  function paintLiveDrawer(sec, r, opener = null) {
    const d = sec.__drawer;
    const t = r.logDrawer;
    if (!d || !t) return;
    drawer.fill(sec, live.recs(null, r), t);
    d.open({ label: targetLabel(r, t), isLive: !isOver(r), opener });
    paintDrawerSessionLine(d, r.steps, r.sessionHosts, t);
    markLogTarget(sec, t);
    if (opener) revealLogDrawer(sec);   // a click, not a rebuild on tab re-activation
  }

  /** The live Workflow section's own drawer, open again when the run still has a target. */
  function mountLiveDrawer(sec, r) {
    drawer.mount(sec, {
      onClose: () => { r.logDrawer = null; markLogTarget(sec, null); },
      onOpenInLogs: () => {
        const t = r.logDrawer;
        if (t && t.session) focusLogSession(liveCtx(r), t);
        else if (t) focusLogExecution(liveCtx(r), t.execution, t.node);
      },
    });
    paintLiveDrawer(sec, r);
  }

  /** A frame of the live run: the live mark, the marked card (a repaint may have rebuilt the cards) and the session line. */
  function refreshLiveDrawer(sec, r) {
    if (!sec.__drawer || !r.logDrawer) return;
    sec.__drawer.setLive(!isOver(r));
    markLogTarget(sec, r.logDrawer);
    paintDrawerSessionLine(sec.__drawer, r.steps, r.sessionHosts, r.logDrawer);
  }

  /** The live run's newest line, on its page `screen`. */
  function appendLiveLine(screen, r) {
    drawer.append(screen.querySelector('.rd-sec[data-sec="workflow"]'), r.logLines[r.logLines.length - 1], r.logDrawer);
  }

  // A target into the drawer of the page the graph sits on, or into its Logs tab when that page has no drawer for it.
  function openTarget(page, { screen, owned, host = null, r = null, target, toLogs }) {
    if (!page.mayOpen(tabsOn(screen), owned)) return;
    const sec = owned ? page.drawerSec(screen, host) : null;
    if (sec) page.openDrawer({ screen, sec, r, target, toLogs });
    else toLogs();
  }
  function openFromGraph(host, ctx, target, toLogs) {
    const page = pageOf(ctx);
    const screen = page.screen(ctx.run);
    openTarget(page, { screen, owned: !!screen && page.ownsGraph(host), host, r: ctx.run, target, toLogs });
  }

  /** A card of History's own graph: `target` is { node, label }, or { sources, mark, label } for a v1 card. */
  function openSavedCard(screen, target, toLogs) {
    openTarget(saved, { screen, owned: true, target, toLogs });
  }

  /** A graph click (card or footer row): into the Workflow tab's drawer when the graph is there. */
  function openStepLog(host, ctx, executionId, nodeId) {
    if (!ctx || !ctx.run) return;
    openFromGraph(host, ctx, { node: nodeId || '', execution: executionId || '' }, () => focusLogExecution(ctx, executionId, nodeId));
  }

  /** A session tray's header: the drawer filtered to the whole session — its main agent's lines (source `session`) and
   *  every member's own, each cycle and ×N slice included. Returns the drawer's target `{ session, sessionMembers, label }`,
   *  or null when no member ran yet (the header is inert then). A page without the drawer opens the Logs tab with the
   *  session chip. */
  function openSessionLog(host, ctx, sid) {
    const s = ctx && ctx.sessions && ctx.sessions[sid];
    const r = ctx && ctx.run;
    if (!s || !r) return null;
    const mine = new Set(s.members);
    if (!(Array.isArray(r.steps) ? r.steps : []).some((x) => x && x.executionId && mine.has(x.nodeId))) return null;
    const labelOf = nodeLabelLookup(r.stepper);
    const t = { session: sid, sessionMembers: [...s.members], label: `${s.label || SESSION_DEFAULT_LABEL} · ${s.members.map((id) => labelOf(id)).join(' + ')}` };
    openFromGraph(host, ctx, t, () => focusLogSession(ctx, t));
    return t;
  }

  /** Footer row -> narrow the log to that execution and bring the log into view. */
  function focusLogExecution(ctx, executionId, nodeId) {
    focusLogFilter(ctx, { execution: executionId, node: nodeId, session: '', sessionMembers: [] });   // a step, not a session
  }
  /** A session tray's "Open in Logs": the Logs tab narrowed to the session, its chip shown. */
  function focusLogSession(ctx, t) {
    focusLogFilter(ctx, { session: t.session, sessionMembers: [...(t.sessionMembers || [])], execution: '', node: '' });
  }
  function focusLogFilter(ctx, patch) {
    const r = ctx && ctx.run;
    if (!r) return;
    const page = pageOf(ctx);
    const screen = page.screen(r);
    const tabs = tabsOn(screen);
    const cell = tabs && tabs.cells.get('logs');
    if (!page.setLogFilter(r, cell, patch)) return;
    page.showDetails(screen, 'logs');   // a row clicked on the glance or the Workflow tab opens Details › Logs
    tabs.activate('logs');              // the builder reads the filter just set
    cell.sec.scrollIntoView({ block: 'nearest' });   // after activate: the panel is no longer hidden
  }

  /** A Details tab of the open run page, if the level shows it: its pill's own click (the address follows), then the
   *  focus on the pill, as a click on it leaves it. */
  function openDetailsTab(ctx, key) {
    if (!ctx || !ctx.run) return;
    const tabs = tabsOn(pageOf(ctx).screen(ctx.run));
    const cell = tabs && tabs.cells.get(key);
    if (!cell || !levelAtLeast(cell.tab.level || 'simple')) return;
    cell.btn.click();
    cell.btn.focus({ preventScroll: true });
  }

  return { mountLiveDrawer, refreshLiveDrawer, appendLiveLine, openStepLog, openSessionLog, openSavedCard, openDetailsTab, focusLogExecution };
}
