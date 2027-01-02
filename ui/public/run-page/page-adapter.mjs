import { levelAtLeast } from '../ui-level.mjs';
import { SESSION_DEFAULT_LABEL } from '../../../src/shared/graph/sessions.mjs';
import { nodeLabelLookup } from './agent-groups.mjs';
import { logsWaitText } from './live-log.mjs';
import { fullLogRecs } from './saved-log.mjs';
import { logTargetOpener, logsTabShown, markLogTarget, paintDrawerSessionLine, revealLogDrawer } from './step-drawer.mjs';

function targetLabel(r, t) {
  if (t.label) return t.label;
  if (t.session) return SESSION_DEFAULT_LABEL;
  try { return r && r.stepper ? nodeLabelLookup(r.stepper)(t.node) : t.node; } catch { return t.node; }
}

function targetFilter(t, recs) {
  if (t.session) return { session: t.session, sessionMembers: t.sessionMembers || [] };
  if (!t.sources) return { node: t.node, execution: t.execution || '' };
  const seen = new Set(recs.map((x) => x.source));
  return { source: t.sources.find((src) => seen.has(src)) || t.sources[0] };
}

function setAddress(screen, hash) {
  try { screen.ownerDocument.defaultView.history.replaceState(null, '', `#${hash}`); } catch {}
}

export function createRunPages({ drawer, tabsOf, liveState, liveCtx, isOver, setLiveFilter, setLiveMode, liveHash, savedState, savedLogUrl, setSavedMode, savedHash }) {
  const live = {
    screen: (r) => { const s = liveState(); return s.runId === r.runId ? s.screen : null; },
    recs: (screen, r) => r.logLines,
    drawerSec: (screen, host) => host.closest('.rd-sec[data-sec="workflow"]'),
    ownsGraph(host) { const sec = host && this.drawerSec(null, host); return !!(sec && sec.__drawer); },
    mayOpen: (tabs) => logsTabShown(tabs),
    openDrawer({ sec, r, target }) {
      r.logDrawer = target;
      paintLiveDrawer(sec, r, logTargetOpener(sec, target));
    },
    setLogFilter(r, cell, patch) { setLiveFilter(r, patch); return !!cell; },
    showDetails(screen, key) {
      const hash = liveHash('details', key);
      if (screen.dataset.mode === 'details' && screen.ownerDocument.defaultView.location.hash === `#${hash}`) return;
      setLiveMode(screen, 'details', key, { focus: false });
      setAddress(screen, hash);
    },
  };

  const saved = {
    screen: () => { const s = savedState(); return (s && s.screen) || null; },
    recs(screen) {
      const s = savedState();
      return fullLogRecs(screen, savedLogUrl(s.record || { projectKey: s.key, id: s.id }));
    },
    drawerSec(screen) { const cell = tabsOf(screen).cells.get('workflow'); return cell ? cell.sec : null; },
    ownsGraph: (host) => !!(host && host.closest('.hd-graph')),
    mayOpen: (tabs, owned) => !owned || logsTabShown(tabs),
    openDrawer({ screen, sec, r, target, toLogs }) {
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
      const mine = () => sec.__logTarget === t;
      saved.recs(screen).then(
        (recs) => { if (mine()) drawer.fill(sec, recs, targetFilter(target, recs)); },
        (e) => { if (mine()) d.body.textContent = `Could not load logs: ${e.message}`; });
    },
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
    drawer.fill(sec, live.recs(null, r), t, logsWaitText(r));
    d.open({ label: targetLabel(r, t), isLive: !isOver(r), opener });
    paintDrawerSessionLine(d, r.steps, r.sessionHosts, t);
    markLogTarget(sec, t);
    if (opener) revealLogDrawer(sec);
  }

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

  function refreshLiveDrawer(sec, r) {
    if (!sec.__drawer || !r.logDrawer) return;
    sec.__drawer.setLive(!isOver(r));
    markLogTarget(sec, r.logDrawer);
    paintDrawerSessionLine(sec.__drawer, r.steps, r.sessionHosts, r.logDrawer);
  }

  function appendLiveLine(screen, r) {
    drawer.append(screen.querySelector('.rd-sec[data-sec="workflow"]'), r.logLines[r.logLines.length - 1], r.logDrawer);
  }

  function refillLiveDrawer(screen, r) {
    const sec = screen.querySelector('.rd-sec[data-sec="workflow"]');
    if (sec && !sec.hidden && sec.__drawer && sec.__drawer.isOpen()) paintLiveDrawer(sec, r);
  }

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

  function openSavedCard(screen, target, toLogs) {
    openTarget(saved, { screen, owned: true, target, toLogs });
  }

  function openStepLog(host, ctx, executionId, nodeId) {
    if (!ctx || !ctx.run) return;
    openFromGraph(host, ctx, { node: nodeId || '', execution: executionId || '' }, () => focusLogExecution(ctx, executionId, nodeId));
  }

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

  function focusLogExecution(ctx, executionId, nodeId) {
    focusLogFilter(ctx, { execution: executionId, node: nodeId, session: '', sessionMembers: [] });
  }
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
    page.showDetails(screen, 'logs');
    tabs.activate('logs');
    cell.sec.scrollIntoView({ block: 'nearest' });
  }

  function openDetailsTab(ctx, key) {
    if (!ctx || !ctx.run) return;
    const tabs = tabsOn(pageOf(ctx).screen(ctx.run));
    const cell = tabs && tabs.cells.get(key);
    if (!cell || !levelAtLeast(cell.tab.level || 'simple')) return;
    cell.btn.click();
    cell.btn.focus({ preventScroll: true });
  }

  return { mountLiveDrawer, refreshLiveDrawer, refillLiveDrawer, appendLiveLine, openStepLog, openSessionLog, openSavedCard, openDetailsTab, focusLogExecution };
}
