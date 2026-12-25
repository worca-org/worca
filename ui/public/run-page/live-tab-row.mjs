// ui/public/run-page/live-tab-row.mjs — the Details tabs of a live run: the table of tabs, their numbers, and how an open one follows the
// run. What a tab holds is in its own file (live-tabs.mjs, changes-tab.mjs, live-log.mjs…).
import { openQuestion } from '../../../src/shared/run-status.mjs';
import { sessionsTabVisible, sessionsBadge } from '../run-sessions-view.mjs';
import { isGitRun, isFolderRun, isNoProjectRun, workModeOf } from '../run-kind.mjs';
import { changesCounts } from '../folder-changes.mjs';
import { memoryChanged } from '../results-view.mjs';
import { gitOnlyResults } from '../history/diff-tab.mjs';
import { RD_TERMINAL, isGraphRun, isLive, isTerminalStatus } from '../runs/step-model.mjs';
import { levelAtLeast } from '../ui-level.mjs';
import { gitOn } from '../git-gate.mjs';
import { copyLogToClipboard } from '../runs/log-pane.mjs';
import { paintTelemetry } from '../run-telemetry-view.mjs';
import { historyRunUrl } from '../history/history-detail.mjs';
import { HD_TAB_ICONS } from './detail-tabs.mjs';
import { memberChangesTotal } from './changes-tab.mjs';
import { isDisplayableArtifact } from './open-artifact.mjs';
import { questionCount } from './live-glance.mjs';
import { destroyActionsIn } from './actions-tab.mjs';
import { createLiveLog } from './live-log.mjs';
import { createAgentsTab, LIVE_AGENTS } from './agents-tab.mjs';
import { createSessionsTab } from './sessions-tab.mjs';
import { createStepDrawer } from './step-drawer.mjs';
import { createRunPages } from './page-adapter.mjs';

export const RD_WORKFLOW_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="9" width="6" height="6" rx="1.5"/><rect x="15" y="4" width="6" height="6" rx="1.5"/><rect x="15" y="14" width="6" height="6" rx="1.5"/><path d="M9 12h3m0 0V7h3m-3 5v5h3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export function createLiveTabRow({ deps }) {
  const {
    buildRdWorkflow, buildRdQa, buildRdTask, buildRdOverview, rdMemoryRows, buildRdMemory, buildRdActions, buildRdDiff, buildRdChanges,
    rdFolderMembers, buildRdArtifacts, rdFolderChanges, initDetailTabs, detailTabsOf, destroyGraphMounts, trimLogDom, appendLogRec,
    schedulePinToBottom, buildLogFilterBar, stepModelByNode, stepModelPillHtml, hdCurrentRecord, focusLogExecution, runDecorFor,
    paintActionsHeaders, MAX_LOG_LINES, historyDetail, hdScreenHash, setHdMode, cloneLogViewSeg, applyRunLogFilter, rdScreenHash, setRdMode,
  } = deps;

  // The one context object every RD_TABS callback receives. Deliberately just the
  // run plus its screen: the table is re-consulted on every live frame, so anything
  // cached in here would go stale between builds. `ctx.run` stays current across
  // the screen's whole life because upsertRun mutates the run object in place
  // rather than replacing it in the Map.
  function rdCtx(r) {
    return { run: r, screen: (deps.runDetailState && deps.runDetailState.screen) || null };
  }

  // The Details tabs. Overview first and default; Workflow is the run's graph.
  // Diff reads the live worktree while the run goes (GET
  // /api/runs/:id/live-diff) and the persisted patch once it is over; Q&A is the record
  // of every question the run asked. A question still WAITING renders on the glance,
  // not here.
  const RD_TABS = [
    // The same order as History's HD_TABS: results first, then the process —
    // Overview · Task · Diff · Artifacts · Actions · Workflow · Q&A · Logs · Agents.
    {
      key: 'overview', label: 'Overview', icon: HD_TAB_ICONS.overview, level: 'simple',
      badge: () => null, visible: () => true,
      build: (sec, ctx) => buildRdOverview(sec, ctx),
    },
    {
      key: 'task', label: 'Task', menuIcon: 'tab-task', icon: HD_TAB_ICONS.task, level: 'simple',
      badge: () => null, visible: () => true,
      build: (sec, ctx) => buildRdTask(sec, ctx),
    },
    {
      key: 'diff', label: 'Diff', menuIcon: 'tab-diff', icon: HD_TAB_ICONS.diff, level: 'simple', needsGit: true,
      badge: (ctx) => rdDiffBadge(ctx.run),
      visible: (ctx) => isGitRun(ctx.run),
      build: (sec, ctx) => buildRdDiff(sec, ctx),
    },
    { key: 'changes', label: 'Changes', menuIcon: 'tab-changes', icon: HD_TAB_ICONS.changes, level: 'simple', badge: (ctx) => { const fm = rdFolderMembers(ctx.run); const n = fm.length ? memberChangesTotal(fm) : ((changesCounts(rdFolderChanges(ctx.run)) || {}).total || 0); return n ? String(n) : null; }, visible: (ctx) => isFolderRun(ctx.run) || rdFolderMembers(ctx.run).length > 0, build: (sec, ctx) => buildRdChanges(sec, ctx) },
    {
      key: 'artifacts', label: 'Artifacts', menuIcon: 'cube', icon: HD_TAB_ICONS.artifacts, level: 'advanced',
      badge: (ctx) => {
        const n = Array.isArray(ctx.run.artifacts)
          ? ctx.run.artifacts.filter(isDisplayableArtifact).length : 0;
        return n ? String(n) : null;
      },
      visible: () => true,
      build: (sec, ctx) => buildRdArtifacts(sec, ctx),
    },
    // Run page restyle 11 (C9, D10): what the run changed in memory, once it changed something (a refused or failed write
    // alone is listed in the body, never a reason for the tab). Live from the state frames (C7), else the saved detail.
    {
      key: 'memory', label: 'Memory', menuIcon: 'brain', icon: HD_TAB_ICONS.memory, level: 'advanced',
      badge: (ctx) => { const n = memoryChanged(rdMemoryRows(ctx.run)); return n ? String(n) : null; },
      visible: (ctx) => memoryChanged(rdMemoryRows(ctx.run)) > 0,
      build: (sec, ctx) => buildRdMemory(sec, ctx),
    },
    {
      key: 'actions', label: 'Actions', menuIcon: 'play', icon: HD_TAB_ICONS.actions, level: 'advanced', needsGit: true,
      badge: () => null, visible: (ctx) => isGitRun(ctx.run),
      build: (sec, ctx) => buildRdActions(sec, ctx),
    },
    {
      key: 'workflow', label: 'Workflow', menuIcon: 'workflow', icon: RD_WORKFLOW_ICON, level: 'simple',
      badge: () => null, visible: () => true,
      build: (sec, ctx) => buildRdWorkflow(sec, ctx),
    },
    {
      // Run page restyle 11 (C9, Q14): while questions wait, their count, in amber (attn); none once they are answered.
      key: 'qa', label: 'Q&A', menuIcon: 'tab-qa', icon: HD_TAB_ICONS.clarify, level: 'simple',
      badge: (ctx) => (openQuestion(ctx.run) ? String(questionCount(ctx.run.pendingQuestion)) : null),
      attn: (ctx) => !!openQuestion(ctx.run),
      visible: () => true,
      build: (sec, ctx) => buildRdQa(sec, ctx),
    },
    {
      key: 'logs', label: 'Logs', menuIcon: 'tab-logs', icon: HD_TAB_ICONS.logs, level: 'advanced',
      badge: () => null, visible: () => true,
      build: (sec, ctx) => liveLog.build(sec, ctx),
    },
    {
      key: 'sessions', label: 'Sessions', menuIcon: 'terminal', icon: HD_TAB_ICONS.sessions, level: 'advanced',
      badge: (ctx) => sessionsBadge(ctx.run), visible: (ctx) => sessionsTabVisible(ctx.run),
      build: (sec, ctx) => sessionsTab.buildLive(sec, ctx),
    },
    {
      key: 'agents', label: 'Agents', menuIcon: 'agent', icon: HD_TAB_ICONS.agents, level: 'expert',
      badge: (ctx) => {
        const n = Array.isArray(ctx.run.subAgents) ? ctx.run.subAgents.length : 0;
        return n ? String(n) : null;
      },
      visible: () => true,
      build: (sec, ctx) => buildRdAgents(sec, ctx),
    },
  ];

  // Build the pill row + the lazy panels into an open detail screen. Called once per
  // screen build; live frames go through rdUpdateSections, never through a rebuild.
  // No `initial`: the engine opens the first tab the interface level shows (Overview).
  function initRdTabs(screen, r) {
    const noProject = isNoProjectRun(r);
    const tabs = noProject ? RD_TABS.map((t) => (t.key === 'artifacts' ? { ...t, level: 'simple' } : t)) : RD_TABS;
    initDetailTabs(screen, tabs, rdCtx(r), {
      initial: () => (noProject ? 'artifacts' : null),
      tabsSel: '.rd-tabs',
      secsSel: '.rd-sections',
      tabClass: 'rd-tab',
      secClass: 'rd-sec',
      badgeClass: 'rd-tab-badge',
      idPrefix: 'rd',
      overflow: {},
    });
  }

  // ── Diff tab ────────────────────────────────────────────────────────────────
  function rdDiffBadge(r) {
    const res = RD_TERMINAL.includes(r.status)
      ? gitOnlyResults(r._rdData && r._rdData.data && r._rdData.data.results, rdFolderMembers(r).map((m) => m.memberKey))
      : (r._rdLiveDiff && r._rdLiveDiff.results);
    const s = res && res.summary;
    if (!s) return null;
    const n = (s.filesNew || 0) + (s.filesChanged || 0);
    return n ? String(n) : null;
  }

  // C13: openRunDetail can mount on a deep link BEFORE `hello`, when runs.get(runId)
  // is still undefined — and RD_TABS' Agents badge dereferences `ctx.run.subAgents`.
  // So the bar is built from paintRunDetail (which is only ever reached with a real
  // run), once, and is idempotent for every later repaint.
  function ensureRdTabs(screen, r) {
    if (!screen || !r) return;
    const mode = workModeOf(r);
    // P5: Folder members learned later rebuild the tabs; so does a session (its manifest can come after the first paint)
    // and the run's first memory change (C9: the Memory tab shows only then).
    const sig = `${mode}|${rdFolderMembers(r).map((m) => m.memberKey).join(',')}${sessionsTabVisible(r) ? '|sessions' : ''}${memoryChanged(rdMemoryRows(r)) > 0 ? '|memory' : ''}`;
    const built = !!screen.querySelector('.rd-tab');
    if (built && screen.dataset.tabsMode === sig) return;
    let open = '';
    let refocus = null;
    if (built) {
      // C9: the open tab is kept on every rebuild, except when the mode turns `none` on this one (P3: a run found to have no
      // project opens on its Artifacts).
      const was = screen.querySelector('.rd-tab.active');
      const turnsNone = mode === 'none' && String(screen.dataset.tabsMode || '').split('|')[0] !== 'none';
      if (was && !turnsNone) open = was.dataset.sec;
      refocus = rdTabsFocus(screen);
      const secs = screen.querySelector('.rd-sections'); destroyActionsIn(secs); destroyGraphMounts(secs);
    }
    screen.dataset.tabsMode = sig;
    initRdTabs(screen, r);
    const tabs = detailTabsOf(screen);
    const want = screen.dataset.wantTab;
    if (want) {
      delete screen.dataset.wantTab;
      if (tabs && tabs.cells.has(want) && levelAtLeast(tabs.cells.get(want).tab.level || 'simple') && (gitOn() || !tabs.cells.get(want).tab.needsGit)) tabs.activate(want);
      // C9: a deep link to a tab a later frame reveals (…/details/memory before the run's first change) waits for it; the
      // .rd-tabs click handler drops it once the person picks a tab.
      else if (RD_TABS.some((t) => t.key === want) && !(tabs && tabs.cells.has(want))) screen.dataset.wantTab = want;
    }
    const linked = !!want && !!(tabs && tabs.cells.get(want)?.btn.classList.contains('active'));
    if (open && !linked && tabs && tabs.cells.has(open)) tabs.activate(open);
    if (refocus) refocus();
  }

  /** C9: initDetailTabs empties the bar and the sections, so a rebuild drops the focus to <body>. Read where it is first: on a
   *  tab of this bar, on More or in its open menu (in document.body), or in this screen's sections; focus elsewhere is left
   *  alone (null). The returned step puts it back: the same node when the rebuild kept it and it takes the focus (the run
   *  card, re-adopted: a move drops the focus; parked off Overview it takes none), else that tab's new button while it is
   *  drawn on the line, else More while it is there (it goes when nothing folds), else the open tab's button. */
  function rdTabsFocus(screen) {
    const had = document.activeElement;
    const bar = screen.querySelector('.rd-tabs');
    if (!had || had === document.body || !bar) return null;
    const menu = detailTabsOf(screen)?.menu?.el || null;
    let tab = '';
    let more = false;
    if (bar.contains(had)) {
      if (had.closest('.tab-more')) more = true;
      else tab = had.closest('.rd-tab')?.dataset.sec || '';
    } else if (menu && menu.contains(had)) more = true;
    else if (!screen.querySelector('.rd-sections')?.contains(had)) return null;
    return () => {
      const keep = { preventScroll: true };
      if (had.isConnected) {
        if (document.activeElement !== had) had.focus(keep);
        if (document.activeElement === had) return;   // else it is parked (the run card off Overview): the open tab's button
      }
      const line = screen.querySelector('.rd-tabs');
      if (!line) return;
      const btn = tab ? [...line.querySelectorAll('.rd-tab')].find((b) => b.dataset.sec === tab) : null;
      const drawn = !!btn && !btn.hidden && (!btn.hasAttribute('data-overflow') || btn.classList.contains('active'));
      const moreBtn = line.querySelector(':scope > .tab-more');
      const to = drawn ? btn : ((tab || more) && moreBtn) ? moreBtn : line.querySelector('.rd-tab[aria-selected="true"]');
      if (to) to.focus(keep);
    };
  }

  // ── Live log tab (./live-log.mjs) ──────────────────────────────────

  /** The open run page's Logs section when the page is this run's, else null. */
  const openLogSection = (r) => (deps.runDetailState.runId === r.runId && deps.runDetailState.screen ? deps.runDetailState.screen.querySelector('.rd-sec-logs') : null);
  const liveLog = createLiveLog({ buildBar: buildLogFilterBar, appendLogRec, trimLogDom, copyLog: copyLogToClipboard, pinToBottom: schedulePinToBottom,
    openSection: openLogSection,
    // One source for the switch as for the bar: a clone keeps the role/aria-checked/tabindex triple that makes it operable.
    buildSwitch: () => document.getElementById('log-bar-tpl').content.querySelector('.switch-row').cloneNode(true) });

  function rdRepaintLog(sec, r) { liveLog.repaint(sec, r); }

  // ── Agents tab (./agents-tab.mjs) ──────────────────────────────────

  const renderAgentsTab = createAgentsTab({ stepModelByNode, stepModelPillHtml, paintTelemetry });
  // ── Sessions tab (./sessions-tab.mjs) ──────────────────────────────
  const sessionsTab = createSessionsTab({ openLog: focusLogExecution, openDetailsTab: (ctx, key) => runPages.openDetailsTab(ctx, key), isLive, isOver: isTerminalStatus, liveCtx: rdCtx, currentRecord: hdCurrentRecord,
    traysOf: (r) => (isGraphRun(r) ? runDecorFor(r).sessions : null) });

  function buildRdAgents(sec, ctx) {
    const paint = ({ run: r }) => renderAgentsTab(sec, { subAgents: r.subAgents, steps: r.steps, stepper: r.stepper, runEngine: r.runEngine,
      telemetryId: r.pipelineId || r.id }, LIVE_AGENTS);
    paint(ctx);
    sec.__update = paint;
  }

  // Tab badges are computed once by initDetailTabs, but the Agents count is live —
  // repaint them from the table on every frame so a hidden tab still shows the
  // truth. Creates/removes the badge node rather than leaving an empty pill.
  function rdPaintTabBadges(screen, ctx) {
    for (const t of RD_TABS) {
      const btn = screen.querySelector(`.rd-tab[data-sec="${t.key}"]`);
      if (!btn) continue;
      const want = t.badge(ctx);
      let b = btn.querySelector('.rd-tab-badge');
      if (want == null) { if (b) b.remove(); continue; }
      if (!b) {
        b = document.createElement('span');
        b.className = 'rd-tab-badge';
        btn.appendChild(b);
      }
      b.textContent = want;
      b.classList.toggle('is-attn', typeof t.attn === 'function' && !!t.attn(ctx));   // C9: the waiting Q&A count, amber
    }
  }

  // The ACTIVE section repaints in place, keeping its scroll, its filter and (on
  // Overview) its expander. Hidden ones only lose their `loaded` stamp, so the next
  // activation rebuilds them against current data instead of showing a frozen
  // snapshot — cheaper than updating three bodies for every frame, and it is the
  // one rule that covers a section that was never built at all.
  function rdUpdateSections(r) {
    const screen = deps.runDetailState && deps.runDetailState.screen;
    if (!screen) return;
    const ctx = rdCtx(r);
    for (const sec of screen.querySelectorAll('.rd-sec')) {
      if (sec.hidden) { delete sec.dataset.loaded; continue; }
      if (typeof sec.__update === 'function') sec.__update(ctx);
    }
    rdPaintTabBadges(screen, ctx);
    paintActionsHeaders();   // the pill needs the run's pipeline id, which arrives with state frames
  }

  // One arriving log record, straight into the open detail's pane. A full
  // paintRunDetail per line would rebuild the graph and every banner at log speed;
  // this mirrors onLog's tail with the section as the root and the section's own
  // cycle cursor.
  //
  // It reads the record off `r.logLines`, so it must be called AFTER onLog pushed
  // it — which is exactly where it is hooked (onLog's tail), NOT from
  // handleServerMessage's `log` branch. Six other producers write through onLog and
  // never emit a `log` frame: onExec, onArtifact, the answer-failure paths and the
  // stop/pause/resume failure paths. Hooking the frame type instead of the writer
  // would show those lines on the card and silently drop them from the open detail —
  // the card/detail drift D9's shared bar exists to prevent.
  function rdAppendLogFrame(r) {
    // D8: once the run is terminal this pane is a settled artifact, not a live one —
    // "the log stops growing". onLog still records the line to r.logLines, so nothing
    // is lost: History's Logs tab is the durable view, and re-opening this tab
    // rebuilds from the model.
    if (RD_TERMINAL.includes(r.status)) return;
    const screen = deps.runDetailState && deps.runDetailState.screen;
    if (!screen) return;
    runPages.appendLiveLine(screen, r);
    const sec = screen.querySelector('.rd-sec[data-sec="logs"]');
    if (!sec) return;
    // Hidden tab: drop the built body so activation rebuilds it from r.logLines —
    // the same re-arm rule rdUpdateSections applies to the other two sections.
    if (sec.hidden) { delete sec.dataset.loaded; return; }
    liveLog.append(sec, r);
  }

  // ── Step log drawer and the way to a step's log (./step-drawer.mjs, ./page-adapter.mjs) ──
  const runPages = createRunPages({
    drawer: createStepDrawer({ maxLines: MAX_LOG_LINES, buildSwitch: cloneLogViewSeg, appendLogRec, trimLogDom, pinToBottom: schedulePinToBottom }),
    tabsOf: detailTabsOf, liveState: () => deps.runDetailState, liveCtx: rdCtx, isOver: (r) => RD_TERMINAL.includes(r.status),
    setLiveFilter: applyRunLogFilter, setLiveMode: setRdMode, liveHash: rdScreenHash,
    savedState: () => historyDetail.histDetailState, savedLogUrl: (record) => historyRunUrl(record.id, record, '/log'), setSavedMode: setHdMode, savedHash: hdScreenHash,
  });

  function openStepLog(host, ctx, executionId, nodeId) { runPages.openStepLog(host, ctx, executionId, nodeId); }

  function openSessionLog(host, ctx, sid) { return runPages.openSessionLog(host, ctx, sid); }

  return {
    rdCtx, ensureRdTabs, liveLog, rdRepaintLog, renderAgentsTab, sessionsTab, rdPaintTabBadges, rdUpdateSections, rdAppendLogFrame, runPages,
    openStepLog, openSessionLog,
  };
}
