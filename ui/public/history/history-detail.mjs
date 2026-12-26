import { jsonFetch } from '../http.mjs';
import { decorFromState, isGraphManifest } from '../graph/run-decor.mjs';
import { workModeOf } from '../run-kind.mjs';
import { createSavedLog } from '../run-page/saved-log.mjs';
import { barIntoHeader } from '../run-page/page-parts.mjs';
import { createSlideDetail } from '../detail-shell.mjs';
import { newerBaseCheck } from '../base-check.mjs';
import { levelAtLeast } from '../ui-level.mjs';
import { gitOn } from '../git-gate.mjs';
import { toggleMenu } from '../workflows/menu.mjs';
import { createSavedTabs, hdChecks } from './saved-tabs.mjs';
import {
  createSavedActions, HD_RESUMABLE, hdCanTry, hdLimitPauseOf, hdPauseOf, hdResumeReason, hdSetArchiveGate, paintHdResumeSwitch,
  runMoreItems, SCHEDULE_REFUSED_PAUSE,
} from './saved-actions.mjs';
import { createDetailHead, paintHdAfter, paintHistStatusIcon } from './detail-head.mjs';
import { createBaseCheckItem } from './base-check-item.mjs';
import { createDetailPr } from './detail-pr.mjs';
import { createRetainedWork } from './retained-work.mjs';
import { hasWsMembers, histWsMembers, wsRollupPr } from './pr-eligible.mjs';
import { copyLogToClipboard } from '../runs/log-pane.mjs';
import { $, workspaceIdOf } from '../page-util.mjs';
import { RD_TERMINAL, subAgentsForNode } from '../runs/step-model.mjs';

export function historyRunUrl(id, record, suffix = '') {
  const ws = workspaceIdOf(record);
  const home = ws ? `/api/workspaces/${encodeURIComponent(ws)}/runs`
    : `/api/history/${encodeURIComponent((record && record.projectKey) || '')}`;
  return `${home}/${encodeURIComponent(id)}${suffix}`;
}

export function historyDetailUrl(projectDir, id, record) {
  if (record && record.projectKey) return historyRunUrl(id, record);
  return `/api/runs/${encodeURIComponent(id)}?projectDir=${encodeURIComponent(projectDir)}`;
}

export const hdStoreKey = (record) => (record && record.projectKey) || '';

export function histDetailParam(p) { return `${p.projectKey}/${p.id}`; }

const HIST_DETAILS_SUFFIX = /\/details(?:\/([a-z]+))?$/;

export function parseHistDetailParam(param) {
  let s = String(param || '');
  const m = s.match(HIST_DETAILS_SUFFIX);
  const mode = m ? 'details' : 'glance';
  const tab = m && m[1] ? m[1] : '';
  if (m) s = s.slice(0, m.index);
  const i = s.lastIndexOf('/');
  if (i <= 0 || i === s.length - 1) return null;
  const projectKey = s.slice(0, i);
  const id = s.slice(i + 1);
  return { projectKey, id, workspace: projectKey.startsWith('workspaces/'), mode, tab };
}

export function hdHash(parsedOrState, mode = 'glance', tab = '') {
  const base = `history/${parsedOrState.projectKey || parsedOrState.key}/${parsedOrState.id}`;
  if (mode !== 'details') return base;
  return tab ? `${base}/details/${tab}` : `${base}/details`;
}

export function hdRunOf(record, data) {
  return record && record.workMode ? record : ((data && data.state) || {});
}
export function hdWorkMode(record, data) {
  return workModeOf(hdRunOf(record, data));
}
export function hdChangesOf(record, data) {
  return (record && record.changes) || (data && data.state && data.state.changes) || null;
}

export function createHistoryDetail({ host: el, deps }) {
  const {
    hdMarkdown, state, MAX_LOG_LINES, bindMarkdownReady, pageMarkdown, buildHdMemory, buildHdTask, detailTabsOf,
    initDetailTabs, buildHdDiff, personShown, personLabel, buildHdActions, buildChangesTab, buildMemberChanges,
    hdFolderMembers, memberChangesTotal, buildHdArtifacts, paintAwayAnswers, paintHdSavePreset,
    paintHdPublish, scheduleLimitResume, repaintLimitNotices, upsertRun, memoFor, histRun, paintRunsList, readLastRun,
    forgetLastRun, pickResumeModel, resumePipelineOnEngine, dropHistoryRun, dropArchivedRun, loadHistoryView,
    confirmModal, alertRun, pauseRun, showResumePending, seedResumedLog, postResume, resumeAsks,
    settleFinishedParkedCopy, openStopModal, paintHistory, openReportModal, hideViewer, latestPipelineRun, runAction,
    renderRunningView, leaveSavedRun, landOnResumedRun, rdModelRun, withPrWatch, updateNavCounts, readyFor,
    paintRerunCarrier, runLiveHere, paintLimitItem, paintResumeEngineItems, personChip,
    paintMemberBars, groupHomeOf, paintAutoBadge, openRunArtifact, paintGroupLine, paintActionsRowValue,
    nowModelLabels, paintHdHead, repaintRunNeed, openShipItModal, histPrEligible, paintHdPush,
    writeHistoryCache, actionsRunUrl, refreshActionsModel, rdRepaintOpenGlance, showViewer, pokeAskRuns,
    appendLogRec, buildLogFilterBar, runsLayout, closeShipItModal, rememberRun, destroyActionsIn, paintActionsHeaders,
    destroyGraphMounts, backToRunsList, watchPageTitle, forgetNoRunChats, focusRunsRow, closeStopModal,
    closeReportModal, histCanShip, loadHistoryArchived, graphModelLabel, paintGraphFor, historyRowsEdited,
  } = deps;

  const savedTabs = createSavedTabs({
    deps: {
      hdMarkdown,
      buildHdMemory: (...a) => buildHdMemory(...a), buildHdTask: (...a) => buildHdTask(...a), buildHdDiff: (...a) => buildHdDiff(...a),
      buildHdActions: (...a) => buildHdActions(...a), hdChangesOf: (...a) => hdChangesOf(...a), buildChangesTab: (...a) => buildChangesTab(...a),
      buildMemberChanges: (...a) => buildMemberChanges(...a), hdFolderMembers: (...a) => hdFolderMembers(...a),
      memberChangesTotal: (...a) => memberChangesTotal(...a),
      buildHdArtifacts: (...a) => buildHdArtifacts(...a), initDetailTabs: (...a) => initDetailTabs(...a),
      hdCurrentRecord: (...a) => hdCurrentRecord(...a), detailTabsOf: (...a) => detailTabsOf(...a), hdRunOf: (...a) => hdRunOf(...a),
      bindMarkdownReady: (...a) => bindMarkdownReady(...a), pageMarkdown: (...a) => pageMarkdown(...a), personShown: (...a) => personShown(...a),
      personLabel: (...a) => personLabel(...a), paintAwayAnswers: (...a) => paintAwayAnswers(...a), historyRunUrl: (...a) => historyRunUrl(...a),
      loadLiveLogs: (...a) => loadLiveLogs(...a),
      get sessionsTab() { return deps.sessionsTab; }, get RD_WORKFLOW_ICON() { return deps.RD_WORKFLOW_ICON; }, get runPages() { return deps.runPages; },
      get histDetailState() { return histDetailState; }, get renderAgentsTab() { return deps.renderAgentsTab; },
    },
  });
  const { initHdTabs, wireHdGraphLogLinks, refreshHdOverviewTab, buildHdOverview, buildHdClarify } = savedTabs;

  const savedActions = createSavedActions({
    host: el,
    deps: {
      confirmModal: (...a) => confirmModal(...a),
      latestPipelineRun: (...a) => latestPipelineRun(...a), histRun: (...a) => histRun(...a), rdModelRun: (...a) => rdModelRun(...a),
      withPrWatch: (...a) => withPrWatch(...a), memoFor: (...a) => memoFor(...a), runAction: (...a) => runAction(...a),
      upsertRun: (...a) => upsertRun(...a), loadHistoryView: (...a) => loadHistoryView(...a), alertRun: (...a) => alertRun(...a),
      showResumePending: (...a) => showResumePending(...a), seedResumedLog: (...a) => seedResumedLog(...a), postResume: (...a) => postResume(...a),
      resumeAsks: (...a) => resumeAsks(...a), settleFinishedParkedCopy: (...a) => settleFinishedParkedCopy(...a),
      historyRunUrl: (...a) => historyRunUrl(...a), hideViewer: (...a) => hideViewer(...a), renderRunningView: (...a) => renderRunningView(...a),
      landOnResumedRun: (...a) => landOnResumedRun(...a), updateNavCounts: (...a) => updateNavCounts(...a),
      paintRunsList: (...a) => paintRunsList(...a), readLastRun: (...a) => readLastRun(...a), forgetLastRun: (...a) => forgetLastRun(...a),
      dropHistoryRun: (...a) => dropHistoryRun(...a), historyRowsEdited: (...a) => historyRowsEdited(...a),
      paintHistory: (...a) => paintHistory(...a), paintHdLive: (...a) => paintHdLive(...a),
      paintHdSavePreset: (...a) => paintHdSavePreset(...a), paintHdBase: (...a) => paintHdBase(...a), paintHdPr: (...a) => paintHdPr(...a),
      paintHdBanners: (...a) => paintHdBanners(...a), paintHdPublish: (...a) => paintHdPublish(...a),
      scheduleLimitResume: (...a) => scheduleLimitResume(...a), repaintLimitNotices: (...a) => repaintLimitNotices(...a),
      pickResumeModel: (...a) => pickResumeModel(...a), resumePipelineOnEngine: (...a) => resumePipelineOnEngine(...a),
      dropArchivedRun: (...a) => dropArchivedRun(...a), pauseRun: (...a) => pauseRun(...a), openStopModal: (...a) => openStopModal(...a),
      hdCurrentRecord: (...a) => hdCurrentRecord(...a), reloadHistDetail: (...a) => reloadHistDetail(...a),
      openReportModal: (...a) => openReportModal(...a), leaveSavedRun: (...a) => leaveSavedRun(...a),
      get histDetailState() { return histDetailState; }, get COST_OVERRIDE_CONFIRM() { return deps.COST_OVERRIDE_CONFIRM; },
      get budgetState() { return deps.budgetState; }, get runs() { return deps.runs; }, get alerts() { return deps.alerts; }, get toolPanel() { return deps.toolPanel; },
      get historyCache() { return deps.historyCache; }, get baseCheckItem() { return baseCheckItem; },
    },
  });
  const {
    refreshHistResumeGating, histCostOverride, hdPipelineRun, hdLiveRun, gateHdResume, hdRunEngine, hdModelRun, paintHdActions, resumePipeline,
    archiveRunFlow, setupHdActions,
  } = savedActions;

  const detailHead = createDetailHead({
    deps: {
      paintRerunCarrier: (...a) => paintRerunCarrier(...a), runLiveHere: (...a) => runLiveHere(...a), paintFolderBars: (...a) => paintFolderBars(...a),
      hdPipelineRun: (...a) => hdPipelineRun(...a), paintHdActions: (...a) => paintHdActions(...a), hdCurrentRecord: (...a) => hdCurrentRecord(...a), hdWorkMode: (...a) => hdWorkMode(...a),
      hdChangesOf: (...a) => hdChangesOf(...a), hdCanTry: (...a) => hdCanTry(...a), hdFolderMembers: (...a) => hdFolderMembers(...a),
      paintMemberBars: (...a) => paintMemberBars(...a), groupHomeOf: (...a) => groupHomeOf(...a), paintGroupLine: (...a) => paintGroupLine(...a),
      paintActionsRowValue: (...a) => paintActionsRowValue(...a), paintHdHead: (...a) => paintHdHead(...a),
      memoFor: (...a) => memoFor(...a), hdModelRun: (...a) => hdModelRun(...a), readyFor: (...a) => readyFor(...a),
      paintLimitItem: (...a) => paintLimitItem(...a), paintResumeEngineItems: (...a) => paintResumeEngineItems(...a),
      hdLiveRun: (...a) => hdLiveRun(...a), hdResumeReason: (...a) => hdResumeReason(...a), gateHdResume: (...a) => gateHdResume(...a),
      hdPauseOf: (...a) => hdPauseOf(...a), paintHdResumeSwitch: (...a) => paintHdResumeSwitch(...a), hdRunEngine: (...a) => hdRunEngine(...a),
      hdLimitPauseOf: (...a) => hdLimitPauseOf(...a), repaintRunNeed: (...a) => repaintRunNeed(...a), hdHash: (...a) => hdHash(...a),
      hdRunOf: (...a) => hdRunOf(...a), hdChecks: (...a) => hdChecks(...a),
      nowModelLabels: (...a) => nowModelLabels(...a), personShown: (...a) => personShown(...a), personChip: (...a) => personChip(...a),
      paintAutoBadge: (...a) => paintAutoBadge(...a), openRunArtifact: (...a) => openRunArtifact(...a),
      get histDetailState() { return histDetailState; }, get historyCache() { return deps.historyCache; }, get HD_RESUMABLE() { return HD_RESUMABLE; },
      get SCHEDULE_REFUSED_PAUSE() { return SCHEDULE_REFUSED_PAUSE; },
    },
  });
  const { paintHdGlance, hdShownStatus, paintHdLive, paintHdHeaderMeta } = detailHead;

  const baseCheckItem = createBaseCheckItem({
    deps: {
      hdPipelineRun: (...a) => hdPipelineRun(...a), hdCurrentRecord: (...a) => hdCurrentRecord(...a), hdRunOf: (...a) => hdRunOf(...a),
      paintHdHead: (...a) => paintHdHead(...a), paintHdPublish: (...a) => paintHdPublish(...a),
      get histDetailState() { return histDetailState; }, get toolPanel() { return deps.toolPanel; },
    },
  });
  const { baseCheckReady, paintHdBase, hdBaseNeedsLine, hdBaseMsgs, hdBaseAction } = baseCheckItem;

  const detailPr = createDetailPr({
    deps: {
      openShipItModal: (...a) => openShipItModal(...a), histPrEligible: (...a) => histPrEligible(...a), paintHdPush: (...a) => paintHdPush(...a),
      hdRunOf: (...a) => hdRunOf(...a),
      get histDetailState() { return histDetailState; },
    },
  });
  const { hdShowsRun, paintWsMergePills, paintHdPr } = detailPr;

  const retainedWork = createRetainedWork({
    deps: {
      state,
      historyRowsEdited: (...a) => historyRowsEdited(...a), writeHistoryCache: (...a) => writeHistoryCache(...a),
      confirmModal: (...a) => confirmModal(...a),
      refreshActionsModel: (...a) => refreshActionsModel(...a), paintHistory: (...a) => paintHistory(...a), showViewer: (...a) => showViewer(...a),
      rdRepaintOpenGlance: (...a) => rdRepaintOpenGlance(...a), paintHdGlance: (...a) => paintHdGlance(...a), pokeAskRuns: (...a) => pokeAskRuns(...a),
      actionsRunUrl: (...a) => actionsRunUrl(...a), hdCurrentRecord: (...a) => hdCurrentRecord(...a),
      hdCanTry: (...a) => hdCanTry(...a), paintActionsRowValue: (...a) => paintActionsRowValue(...a), paintHdHead: (...a) => paintHdHead(...a),
      get historyCache() { return deps.historyCache; }, get histDetailState() { return histDetailState; }, get runs() { return deps.runs; },
    },
  });
  const {
    mergeBackHolderName, mergeBackText, discardRetainedWorktree, applyRetainedFlow, paintFolderBars, folderApplyFlow, folderDiscardFlow,
    releaseCheckoutFlow, paintHdBanners,
  } = retainedWork;

  const savedLog = createSavedLog({ maxLines: MAX_LOG_LINES, buildBar: buildLogFilterBar, appendLogRec, copyLog: copyLogToClipboard });
  function loadLiveLogs(panel, logUrl, st) { return savedLog.load(panel, logUrl, st); }

  function hdScreenHash(mode = 'glance', tab = '') {
    return hdHash(histDetailState, mode, tab);
  }
  function hdGoDetails(tab = '') {
    if (!histDetailState) return;
    location.hash = hdHash(histDetailState, 'details', tab);
  }

  function setHdMode(screen, mode, tab = '', { focus = true } = {}) {
    if (!screen) return;
    if (mode !== 'details' && !tab) tab = 'overview';
    const details = true;
    const changed = screen.dataset.mode !== 'details';
    screen.dataset.mode = 'details';
    screen.querySelector('.hd-details').hidden = false;
    screen.querySelector('.hd-back').hidden = false;
    if (details) {
      const tabs = detailTabsOf(screen);
      if (tabs && tab && tabs.cells.has(tab) && levelAtLeast(tabs.cells.get(tab).tab.level || 'simple') && (gitOn() || !tabs.cells.get(tab).tab.needsGit)) tabs.activate(tab);
      else if (!tabs && tab) screen.dataset.wantTab = tab;
    }
    if (changed && el.histDetail) el.histDetail.scrollTop = 0;
    if (changed && focus) {
      const target = runsLayout() === 'split' ? screen.querySelector('.hd-title') : screen.querySelector('.hd-back');
      if (target && !target.hidden) target.focus({ preventScroll: true });
    }
  }

  let histDetailState = null;
  let histReturnFocus = null;

  function routeHistoryDetail(param, { instant = false } = {}) {
    const parsed = parseHistDetailParam(param);
    if (!parsed) { closeHistDetail({ instant }); return; }
    if (histDetailState && histDetailState.key === parsed.projectKey && histDetailState.id === parsed.id) {
      deps.shipIt.pendingShipIt = null;
      setHdMode(histDetailState.screen, parsed.mode, parsed.tab);
      return;
    }
    openHistDetail(parsed, { instant });
    if (histDetailState && histDetailState.screen) setHdMode(histDetailState.screen, parsed.mode, parsed.tab, { focus: false });
  }

  function histRecordFor(parsed) {
    const hit = (deps.historyCache.historyAll || []).find((r) => r && r.id === parsed.id && r.projectKey === parsed.projectKey);
    if (hit) return hit;
    const arch = (deps.historyCache.historyArchived || []).find((r) => r && r.id === parsed.id && r.projectKey === parsed.projectKey);
    if (arch) return arch;
    return parsed.workspace
      ? { id: parsed.id, projectKey: parsed.projectKey, target: 'workspace' }
      : { id: parsed.id, projectKey: parsed.projectKey };
  }

  const histSlide = createSlideDetail({
    shell: () => el.histShell, host: () => el.histDetail, ...deps.runsSlide, backSel: '.hd-back', isOpen: () => !!histDetailState,
  });
  function openHistDetail(parsed, { instant = false } = {}) {
    forgetNoRunChats();
    const host = el.histDetail;
    const shell = el.histShell;
    if (!host || !shell) return;
    closeShipItModal();
    const record = histRecordFor(parsed);
    histDetailState = { key: parsed.projectKey, id: parsed.id, record, data: null, screen: null };

    destroyActionsIn(host);
    destroyGraphMounts(host);
    host.innerHTML = '';
    host.scrollTop = 0;
    const screen = $('#hist-detail-tpl').content.firstElementChild.cloneNode(true);
    host.appendChild(screen);
    histDetailState.screen = screen;
    barIntoHeader(screen);
    watchPageTitle(screen, 'hd');
    deps.toolPanel?.syncIcons();

    screen.querySelector('.hd-back').addEventListener('click', () => backToRunsList());
    const toDetails = (tab = '') => { hdGoDetails(tab); };
    screen.querySelector('.hd-bar-more')?.addEventListener('click', (e) => {
      const extra = histDetailState ? deps.wfvTests.runMenuItems(histDetailState.record, histDetailState.data) : [];
      toggleMenu({ doc: document, anchor: e.currentTarget, items: runMoreItems(screen, { extra }), align: 'end', label: 'More for this run' });
    });
    screen.querySelector('.hd-glance .rd-sheet').addEventListener('click', (e) => {
      const row = e.target.closest && e.target.closest('[data-rd-tab]');
      if (row) toDetails(row.dataset.rdTab);
    });
    screen.querySelector('.hd-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('.hd-tab');
      if (!btn || !histDetailState || screen.dataset.mode !== 'details') return;
      const want = `#${hdScreenHash('details', btn.dataset.sec)}`;
      if (location.hash !== want) { try { window.history.replaceState(null, '', want); } catch {} }
    });
    screen.querySelector('.hd-title').textContent = record.title || parsed.id;
    const hdPageTitle = screen.querySelector('.hd-glance .rd-page-title');
    hdPageTitle.textContent = record.title || parsed.id;
    hdPageTitle.title = hdPageTitle.textContent;
    paintHistStatusIcon(screen.querySelector('.hd-sic'), record);

    histSlide.open(screen, { instant });
    histReturnFocus = { id: parsed.id, projectKey: parsed.projectKey };
    rememberRun({ runId: '', pipelineId: parsed.id, projectKey: parsed.projectKey });

    const ship = deps.shipIt.pendingShipIt;
    deps.shipIt.pendingShipIt = null;
    loadHistDetailScreen(screen, record, parsed, ship);
    paintActionsHeaders();
  }

  function closeHistDetail({ instant = false } = {}) {
    closeShipItModal();
    closeReportModal();
    const shell = el.histShell;
    const host = el.histDetail;
    if (!shell || !host) return;
    if (!shell.classList.contains('detail-open')) { histDetailState = null; deps.diffTab.hdCommentState = null; return; }
    destroyActionsIn(host);
    closeStopModal();
    histDetailState = null;
    deps.diffTab.hdCommentState = null;
    const back = histReturnFocus;
    histReturnFocus = null;
    histSlide.close({ instant, focusBack: () => { if (back) focusRunsRow({ pipelineId: back.id, projectKey: back.projectKey }); } });
  }

  async function loadHistDetailScreen(screen, record, parsed, ship = null) {
    let data;
    try {
      data = await jsonFetch('GET', historyDetailUrl(record.projectDir || null, parsed.id, record));
      if (!data.state) throw new Error('no saved details for this pipeline yet');
    } catch (e) {
      if (!histDetailState || histDetailState.screen !== screen) return;
      const m = readLastRun();
      if (m && !m.runId && m.pipelineId === parsed.id && m.projectKey === parsed.projectKey) forgetLastRun();
      const err = screen.querySelector('.hd-error');
      if (err) { err.hidden = false; err.textContent = `Could not load run: ${e.message}`; }
      return;
    }
    // Why: An answer for a run that was left would give the open page that run's record: Archive would hit it.
    if (!histDetailState || histDetailState.screen !== screen) return;
    histDetailState.data = data;

    const matchRow = (r) => r && r.id === parsed.id && r.projectKey === parsed.projectKey;
    const row = (deps.historyCache.historyAll || []).find(matchRow)
      || (deps.historyCache.historyArchived || []).find(matchRow);
    if (row) { histDetailState.record = row; deps.askPanel?.pageChanged?.(); }
    if (!row && data.state.archivedAt && !deps.historyCache.historyArchivedLoading) loadHistoryArchived();
    const rec = histDetailState.record;

    screen.querySelector('.hd-title').textContent = data.state.title || rec.title || parsed.id;
    paintHistStatusIcon(screen.querySelector('.hd-sic'), { ...rec, status: data.state.status });

    const flow = screen.querySelector('.hd-graph .run-flow');
    const st = data.state;
    const decor = isGraphManifest(st.stepper) ? Object.assign(
      decorFromState(st, { live: false, now: 0, subsOf: (id) => subAgentsForNode(st, id), modelLabel: graphModelLabel }),
      { run: st, runId: parsed.id, record: rec, logs: Array.isArray(data.artifacts) && data.artifacts.some((a) => a && a.kind === 'live-log'), mode: 'monitor' })
      : null;
    paintGraphFor(flow, st.stepper, decor, st.steps);

    paintHdHeaderMeta(screen, rec, data);
    setupHdActions(screen, rec, data);
    initHdTabs(screen, rec, data);
    wireHdGraphLogLinks(screen);
    const want = screen.dataset.wantTab;
    if (want) {
      delete screen.dataset.wantTab;
      const tabs = detailTabsOf(screen);
      if (tabs && tabs.cells.has(want) && levelAtLeast(tabs.cells.get(want).tab.level || 'simple') && (gitOn() || !tabs.cells.get(want).tab.needsGit)) tabs.activate(want);
    }
    paintHdGlance(screen, rec, data);

    if (ship && ship.id === parsed.id && ship.projectKey === parsed.projectKey) {
      if (rec.target === 'workspace' && hasWsMembers(rec)) {
        // Why: A member the click did not see stays undefined: read as none, it could get a second pull request.
        const seen = ship.memberPrs && typeof ship.memberPrs === 'object' ? ship.memberPrs : {};
        for (const m of histWsMembers(rec)) {
          if (m.pr === undefined && Object.prototype.hasOwnProperty.call(seen, m.memberKey)) m.pr = seen[m.memberKey];
        }
        if (rec.pr === undefined && !histWsMembers(rec).some((m) => m.pr === undefined)) rec.pr = wsRollupPr(rec);
      } else if (rec.pr === undefined) {
        rec.pr = null;
      }
      historyRowsEdited();
      paintHdPr(screen, rec, data);
      paintHdAfter(screen, rec, data);
      void paintHdSavePreset(screen, data);
      // Why: The row may have got a pull request since the click: unchecked, the dialog could make a second.
      if (histCanShip(rec)) openShipItModal(rec, data);
    }
  }

  // Why: Rows replace the open record later: a handler's own copy can lack the title, project and work mode.
  function hdCurrentRecord(fallback) {
    return (histDetailState && histDetailState.record) || fallback;
  }

  function refreshHdFromRow() {
    if (!histDetailState || !histDetailState.screen || !histDetailState.data) return;
    const match = (r) => r && r.id === histDetailState.id && r.projectKey === histDetailState.key;
    const row = (deps.historyCache.historyAll || []).find(match)
      || (deps.historyCache.historyArchived || []).find(match);
    if (!row) return;
    const loaded = String((histDetailState.data.state && histDetailState.data.state.status) || '').toLowerCase();
    if (loaded && !RD_TERMINAL.includes(loaded) && RD_TERMINAL.includes(String(row.status || '').toLowerCase()) && reloadHistDetail()) return;
    const st = histDetailState.data.state || {};
    const rowNewer = (summary, full) => !!summary && newerBaseCheck(full, summary) === summary;
    const baseChanged = st.target === 'workspace'
      ? (row.members || []).some((m) => rowNewer(m.baseCheck, st.branches?.[m.memberKey]?.baseCheck))
      : rowNewer(row.baseCheck, st.branch?.baseCheck);
    if (baseChanged && reloadHistDetail()) return;
    histDetailState.record = row;
    deps.askPanel?.pageChanged?.();
    const { screen, data } = histDetailState;
    paintHdHeaderMeta(screen, row, data);
    const held = paintHdBanners(screen, row, data);
    hdSetArchiveGate(screen.querySelector('.hd-archive'), held.retained, held.checkout);
    refreshHistResumeGating();
    paintHdPr(screen, row, data);
    paintHdAfter(screen, row, data);
    void paintHdSavePreset(screen, data);
    paintHdBase(screen, row, data);
    paintHdLive(screen, row, data);
    paintHdGlance(screen, row, data);
    refreshHdOverviewTab();
  }

  function reloadHistDetail() {
    if (!histDetailState || !histDetailState.screen) return false;
    const parsed = parseHistDetailParam(location.hash.replace(/^#history\//, ''));
    if (!parsed || parsed.id !== histDetailState.id || parsed.projectKey !== histDetailState.key) return false;
    closeStopModal();
    if (histDetailState.screen.querySelector('.hd-cmt-thread[data-draft="1"], .hd-cmt-block[data-composer="1"]')) return false;
    openHistDetail(parsed, { instant: true });
    if (histDetailState && histDetailState.screen) setHdMode(histDetailState.screen, parsed.mode, parsed.tab, { focus: false });
    return true;
  }

  return {
    buildHdOverview, buildHdClarify, refreshHistResumeGating, histCostOverride, hdPipelineRun, hdLiveRun, hdModelRun,
    resumePipeline, archiveRunFlow, paintHdGlance, hdShownStatus, paintHdLive, paintHdHeaderMeta, baseCheckItem,
    baseCheckReady, paintHdBase, hdBaseNeedsLine, hdBaseMsgs, hdBaseAction, hdShowsRun, paintWsMergePills, paintHdPr,
    mergeBackHolderName, mergeBackText, discardRetainedWorktree, applyRetainedFlow, paintFolderBars, folderApplyFlow,
    folderDiscardFlow, releaseCheckoutFlow, loadLiveLogs, hdScreenHash, hdGoDetails, setHdMode, routeHistoryDetail,
    closeHistDetail, hdCurrentRecord, refreshHdFromRow, load: reloadHistDetail, paint: refreshHdFromRow,
    show: routeHistoryDetail,
    destroy: () => closeHistDetail({ instant: true }),
    get histDetailState() { return histDetailState; },
  };
}
