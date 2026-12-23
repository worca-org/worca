// ui/public/history/history-detail.mjs — the page of a saved run: opening it from its row or a link, loading its record, and repainting it
// as its row changes.
import { jsonFetch } from '../http.mjs';
import { decorFromState, isGraphManifest } from '../graph/run-decor.mjs';
import { workModeOf } from '../run-kind.mjs';
import { createSavedLog } from '../run-page/saved-log.mjs';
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

// A saved run's address under its History record: the workspace route for a workspace run (its projectKey is
// `workspaces/<id>`, a form the project route's key check refuses), else the project route. Its detail, log, diff
// and comments are read here (`suffix`); its artifacts and ask files have a route by run id alone.
export function historyRunUrl(id, record, suffix = '') {
  const ws = workspaceIdOf(record);
  const home = ws ? `/api/workspaces/${encodeURIComponent(ws)}/runs`
    : `/api/history/${encodeURIComponent((record && record.projectKey) || '')}`;
  return `${home}/${encodeURIComponent(id)}${suffix}`;
}

// The saved run's detail ({state, auditMarkdown}). A record with no store key is read by its project folder: the
// detail alone has that way in, so a log, diff or comment read always needs the key.
export function historyDetailUrl(projectDir, id, record) {
  if (record && record.projectKey) return historyRunUrl(id, record);
  return `/api/runs/${encodeURIComponent(id)}?projectDir=${encodeURIComponent(projectDir)}`;
}

// The History store key of a record — byte-identical to the `storeKey` the server
// puts in a diff-comments-changed frame. Workspace records already carry the
// "workspaces/" prefix (workspaceIdOf strips it to build a URL).
export const hdStoreKey = (record) => (record && record.projectKey) || '';

// ---------------------------------------------------------------------------
// History detail screen (#history/<projectKey>/<id>)
// ---------------------------------------------------------------------------
// The param after "history/" is "<projectKey>/<id>", optionally followed by
// "/details[/<tab>]" (the Details mode, as on the Running page). projectKey contains a
// slash ONLY as the fixed "workspaces/<wk>" prefix, and ids never contain "/", so once
// the suffix is off, splitting at the LAST slash is unambiguous.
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

// Projects, any way: the object that names a saved run's work mode — the record when it has `workMode`, else the
// detail payload's state (a deep link's stub record has none). Predicates read isGitRun(hdRunOf(record, data)).
export function hdRunOf(record, data) {
  return record && record.workMode ? record : ((data && data.state) || {});
}
export function hdWorkMode(record, data) {
  return workModeOf(hdRunOf(record, data));
}
// A Folder run's changes: the History row first (fresher after pipelines-changed), then the saved state's changes.
export function hdChangesOf(record, data) {
  return (record && record.changes) || (data && data.state && data.state.changes) || null;
}

export function createHistoryDetail({ host: el, deps }) {
  const {
    hdMarkdown, state, MAX_LOG_LINES, bindMarkdownReady, pageMarkdown, buildHdMemory, buildHdTask, detailTabsOf,
    initDetailTabs, buildHdDiff, personShown, personLabel, buildHdActions, buildChangesTab, buildMemberChanges,
    hdFolderMembers, memberChangesTotal, isDisplayableArtifact, buildHdArtifacts, paintAwayAnswers, paintHdSavePreset,
    paintHdPublish, scheduleLimitResume, repaintLimitNotices, upsertRun, memoFor, histRun, paintRunsList, readLastRun,
    forgetLastRun, pickResumeModel, resumePipelineOnEngine, dropHistoryRun, dropArchivedRun, loadHistoryView,
    confirmModal, alertRun, fmtResetAtLocal, pauseRun, showResumePending, seedResumedLog, postResume, resumeAsks,
    settleFinishedParkedCopy, openStopModal, paintHistory, openReportModal, hideViewer, latestPipelineRun, runAction,
    renderRunningView, leaveSavedRun, landOnResumedRun, rdModelRun, withPrWatch, updateNavCounts, readyFor,
    paintRerunCarrier, runLiveHere, paintLimitItem, paintWorkflowCard, paintResumeEngineItems, personChip,
    paintMemberBars, groupHomeOf, paintAutoBadge, openRunArtifact, paintGroupLine, paintRunPlace, rdCheckoutGroup,
    paintActionsRowValue, paintPageHead, stateLineChips, paintRunKindChip, paintResultCard, tasksDoneOf, resultFiles,
    nowModelLabels, paintHdHead, repaintRunNeed, openShipItModal, histPrEligible, paintHdPush, setCtaContent,
    writeHistoryCache, actionsCall, actionsRunUrl, refreshActionsModel, rdRepaintOpenGlance, showViewer, pokeAskRuns,
    appendLogRec, buildLogFilterBar, runsLayout, closeShipItModal, rememberRun, destroyActionsIn, paintActionsHeaders,
    destroyGraphMounts, backToRunsList, barIntoHeader, watchPageTitle, forgetNoRunChats, focusRunsRow, closeStopModal,
    closeReportModal, histCanShip, loadHistoryArchived, graphModelLabel, paintGraphFor,
  } = deps;

  const savedTabs = createSavedTabs({
    deps: {
      hdMarkdown,
      buildHdMemory: (...a) => buildHdMemory(...a), buildHdTask: (...a) => buildHdTask(...a), buildHdDiff: (...a) => buildHdDiff(...a),
      buildHdActions: (...a) => buildHdActions(...a), hdChangesOf: (...a) => hdChangesOf(...a), buildChangesTab: (...a) => buildChangesTab(...a),
      buildMemberChanges: (...a) => buildMemberChanges(...a), hdFolderMembers: (...a) => hdFolderMembers(...a),
      memberChangesTotal: (...a) => memberChangesTotal(...a), isDisplayableArtifact: (...a) => isDisplayableArtifact(...a),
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
      fmtResetAtLocal: (...a) => fmtResetAtLocal(...a), confirmModal: (...a) => confirmModal(...a),
      latestPipelineRun: (...a) => latestPipelineRun(...a), histRun: (...a) => histRun(...a), rdModelRun: (...a) => rdModelRun(...a),
      withPrWatch: (...a) => withPrWatch(...a), memoFor: (...a) => memoFor(...a), runAction: (...a) => runAction(...a),
      upsertRun: (...a) => upsertRun(...a), loadHistoryView: (...a) => loadHistoryView(...a), alertRun: (...a) => alertRun(...a),
      showResumePending: (...a) => showResumePending(...a), seedResumedLog: (...a) => seedResumedLog(...a), postResume: (...a) => postResume(...a),
      resumeAsks: (...a) => resumeAsks(...a), settleFinishedParkedCopy: (...a) => settleFinishedParkedCopy(...a),
      historyRunUrl: (...a) => historyRunUrl(...a), hideViewer: (...a) => hideViewer(...a), renderRunningView: (...a) => renderRunningView(...a),
      landOnResumedRun: (...a) => landOnResumedRun(...a), updateNavCounts: (...a) => updateNavCounts(...a),
      paintRunsList: (...a) => paintRunsList(...a), readLastRun: (...a) => readLastRun(...a), forgetLastRun: (...a) => forgetLastRun(...a),
      dropHistoryRun: (...a) => dropHistoryRun(...a), paintHistory: (...a) => paintHistory(...a), paintHdLive: (...a) => paintHdLive(...a),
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
      paintWorkflowCard: (...a) => paintWorkflowCard(...a), hdPipelineRun: (...a) => hdPipelineRun(...a),
      paintHdActions: (...a) => paintHdActions(...a), hdCurrentRecord: (...a) => hdCurrentRecord(...a), hdWorkMode: (...a) => hdWorkMode(...a),
      hdChangesOf: (...a) => hdChangesOf(...a), hdCanTry: (...a) => hdCanTry(...a), hdFolderMembers: (...a) => hdFolderMembers(...a),
      paintMemberBars: (...a) => paintMemberBars(...a), groupHomeOf: (...a) => groupHomeOf(...a), paintGroupLine: (...a) => paintGroupLine(...a),
      paintRunPlace: (...a) => paintRunPlace(...a), rdCheckoutGroup: (...a) => rdCheckoutGroup(...a),
      paintActionsRowValue: (...a) => paintActionsRowValue(...a), paintPageHead: (...a) => paintPageHead(...a),
      stateLineChips: (...a) => stateLineChips(...a), paintRunKindChip: (...a) => paintRunKindChip(...a), paintHdHead: (...a) => paintHdHead(...a),
      memoFor: (...a) => memoFor(...a), hdModelRun: (...a) => hdModelRun(...a), readyFor: (...a) => readyFor(...a),
      paintLimitItem: (...a) => paintLimitItem(...a), paintResumeEngineItems: (...a) => paintResumeEngineItems(...a),
      hdLiveRun: (...a) => hdLiveRun(...a), hdResumeReason: (...a) => hdResumeReason(...a), gateHdResume: (...a) => gateHdResume(...a),
      hdPauseOf: (...a) => hdPauseOf(...a), paintHdResumeSwitch: (...a) => paintHdResumeSwitch(...a), hdRunEngine: (...a) => hdRunEngine(...a),
      hdLimitPauseOf: (...a) => hdLimitPauseOf(...a), repaintRunNeed: (...a) => repaintRunNeed(...a), hdHash: (...a) => hdHash(...a),
      hdRunOf: (...a) => hdRunOf(...a), hdChecks: (...a) => hdChecks(...a), isDisplayableArtifact: (...a) => isDisplayableArtifact(...a),
      paintResultCard: (...a) => paintResultCard(...a), tasksDoneOf: (...a) => tasksDoneOf(...a), resultFiles: (...a) => resultFiles(...a),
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
      hdRunOf: (...a) => hdRunOf(...a), setCtaContent: (...a) => setCtaContent(...a),
      get histDetailState() { return histDetailState; },
    },
  });
  const { hdShowsRun, paintWsMergePills, paintHdPr } = detailPr;

  const retainedWork = createRetainedWork({
    deps: {
      state,
      writeHistoryCache: (...a) => writeHistoryCache(...a), confirmModal: (...a) => confirmModal(...a),
      refreshActionsModel: (...a) => refreshActionsModel(...a), paintHistory: (...a) => paintHistory(...a), showViewer: (...a) => showViewer(...a),
      rdRepaintOpenGlance: (...a) => rdRepaintOpenGlance(...a), paintHdGlance: (...a) => paintHdGlance(...a), pokeAskRuns: (...a) => pokeAskRuns(...a),
      actionsCall: (...a) => actionsCall(...a), actionsRunUrl: (...a) => actionsRunUrl(...a), hdCurrentRecord: (...a) => hdCurrentRecord(...a),
      hdCanTry: (...a) => hdCanTry(...a), paintActionsRowValue: (...a) => paintActionsRowValue(...a), paintHdHead: (...a) => paintHdHead(...a),
      get historyCache() { return deps.historyCache; }, get histDetailState() { return histDetailState; }, get runs() { return deps.runs; },
    },
  });
  const {
    mergeBackHolderName, mergeBackText, discardRetainedWorktree, applyRetainedFlow, paintFolderBars, folderApplyFlow, folderDiscardFlow,
    releaseCheckoutFlow, paintHdBanners,
  } = retainedWork;

  // The saved run page's log (./run-page/saved-log.mjs).
  const savedLog = createSavedLog({ maxLines: MAX_LOG_LINES, buildBar: buildLogFilterBar, appendLogRec, copyLog: copyLogToClipboard });
  function loadLiveLogs(panel, logUrl, st) { return savedLog.load(panel, logUrl, st); }

  // The OPEN saved screen's address: its Runs page route.
  function hdScreenHash(mode = 'glance', tab = '') {
    return hdHash(histDetailState, mode, tab);
  }
  // A Details-tab hop on the open saved screen (rdGoDetails' twin).
  function hdGoDetails(tab = '') {
    if (!histDetailState) return;
    location.hash = hdHash(histDetailState, 'details', tab);
  }

  // Show the glance or the Details screen of the open History run (the Running page's
  // setRdMode, for the History screen). `tab` opens that tab when the level shows it.
  function setHdMode(screen, mode, tab = '', { focus = true } = {}) {
    if (!screen) return;
    // One level, as on the live page: Details with the run card as its Overview tab.
    if (mode !== 'details' && !tab) tab = 'overview';
    const details = true;
    const changed = screen.dataset.mode !== 'details';
    screen.dataset.mode = 'details';
    screen.querySelector('.hd-details').hidden = false;
    screen.querySelector('.hd-back').hidden = false;
    if (details) {
      const tabs = detailTabsOf(screen);
      if (tabs && tab && tabs.cells.has(tab) && levelAtLeast(tabs.cells.get(tab).tab.level || 'simple') && (gitOn() || !tabs.cells.get(tab).tab.needsGit)) tabs.activate(tab);
      else if (!tabs && tab) screen.dataset.wantTab = tab;   // the data is still loading
    }
    if (changed && el.histDetail) el.histDetail.scrollTop = 0;
    if (changed && focus) {
      // Side by side the glance's way back to the list is hidden (the list is in view), so
      // coming back from Details lands on the glance's title (tabindex="-1") instead.
      const target = runsLayout() === 'split' ? screen.querySelector('.hd-title') : screen.querySelector('.hd-back');
      if (target && !target.hidden) target.focus({ preventScroll: true });
    }
  }

  let histDetailState = null; // { key, id, record, data, screen } while open
  // The Runs row the saved page belongs to, by DATA STAMPS rather than by
  // node: a repaint between open and close replaces the element, so closeHistDetail
  // re-queries (slide layout only; side by side focus never left the list).
  let histReturnFocus = null; // { id, projectKey } | null

  function routeHistoryDetail(param, { instant = false } = {}) {
    const parsed = parseHistDetailParam(param);
    if (!parsed) { closeHistDetail({ instant }); return; }
    // Re-routing to the already-open run is a no-op (hashchange echo). Drop any
    // pending ship-it intent on that path: openHistDetail is the only consumer, so
    // leaving it set here would strand a one-shot flag that auto-opens the modal on
    // some later, unrelated visit to the same run.
    if (histDetailState && histDetailState.key === parsed.projectKey && histDetailState.id === parsed.id) {
      deps.shipIt.pendingShipIt = null;
      setHdMode(histDetailState.screen, parsed.mode, parsed.tab);   // glance <-> details
      return;
    }
    openHistDetail(parsed, { instant });
    if (histDetailState && histDetailState.screen) setHdMode(histDetailState.screen, parsed.mode, parsed.tab, { focus: false });
  }

  function histRecordFor(parsed) {
    const hit = (deps.historyCache.historyAll || []).find((r) => r && r.id === parsed.id && r.projectKey === parsed.projectKey);
    if (hit) return hit;
    // The Archived feed is its own source of truth (archived rows never enter
    // historyAll): without this an archived run opens as the stub below — no
    // projectDir, no title — and the glance head prints "(no project)".
    const arch = (deps.historyCache.historyArchived || []).find((r) => r && r.id === parsed.id && r.projectKey === parsed.projectKey);
    if (arch) return arch;
    // Deep link before the list loaded: a minimal record is enough for the keyed
    // detail/log/diff URL builders (they only read projectKey/target). It has NO
    // pauseReason and NO retainedWork — neither lives in the detail payload — so
    // the row is re-resolved once the list lands.
    return parsed.workspace
      ? { id: parsed.id, projectKey: parsed.projectKey, target: 'workspace' }
      : { id: parsed.id, projectKey: parsed.projectKey };
  }

  const histSlide = createSlideDetail({
    shell: () => el.histShell, host: () => el.histDetail, ...deps.runsSlide, backSel: '.hd-back', isOpen: () => !!histDetailState,
  });
  function openHistDetail(parsed, { instant = false } = {}) {
    forgetNoRunChats();                                   // ask again whether a chat follows a run
    const host = el.histDetail;
    const shell = el.histShell;
    if (!host || !shell) return;
    // A detail->detail hop never passes through closeHistDetail, so without this the
    // screen is swapped underneath an open ship-it modal whose confirm handler still
    // closes over the PREVIOUS record — one click would open a PR for the run the
    // user just navigated away from. No-op when nothing is open.
    closeShipItModal();
    const record = histRecordFor(parsed);
    histDetailState = { key: parsed.projectKey, id: parsed.id, record, data: null, screen: null };

    destroyActionsIn(host);                   // the old screen's Actions controller stops following frames
    destroyGraphMounts(host);                 // a detail->detail hop never passes closeHistDetail
    host.innerHTML = '';
    host.scrollTop = 0;                       // a prior visit's scroll must not carry over
    const screen = $('#hist-detail-tpl').content.firstElementChild.cloneNode(true);
    host.appendChild(screen);
    histDetailState.screen = screen;
    barIntoHeader(screen);
    watchPageTitle(screen, 'hd');
    deps.toolPanel?.syncIcons();                   // the bar's tool icons (issue 1064)

    screen.querySelector('.hd-back').addEventListener('click', () => backToRunsList());   // the list itself, never the restore
    // Glance <-> Details are routes, so the browser's back and forward walk them.
    const toDetails = (tab = '') => { hdGoDetails(tab); };
    // The saved bar is the primary action, Run after, Stop and ⋯; ⋯ drives the controls CSS hides there.
    screen.querySelector('.hd-bar-more')?.addEventListener('click', (e) => {
      const extra = histDetailState ? deps.wfvTests.runMenuItems(histDetailState.record, histDetailState.data) : [];   // Use as test example
      toggleMenu({ doc: document, anchor: e.currentTarget, items: runMoreItems(screen, { extra }), align: 'end', label: 'More for this run' });
    });
    screen.querySelector('.hd-glance .rd-sheet').addEventListener('click', (e) => {
      const row = e.target.closest && e.target.closest('[data-rd-tab]');
      if (row) toDetails(row.dataset.rdTab);
    });
    // The address follows the open tab without a history entry per click.
    screen.querySelector('.hd-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('.hd-tab');
      if (!btn || !histDetailState || screen.dataset.mode !== 'details') return;
      const want = `#${hdScreenHash('details', btn.dataset.sec)}`;
      if (location.hash !== want) { try { window.history.replaceState(null, '', want); } catch { /* ignore */ } }
    });
    screen.querySelector('.hd-title').textContent = record.title || parsed.id;
    // paintPageHead runs only once the details land: name the run now, so the title is never blank while loading.
    const hdPageTitle = screen.querySelector('.hd-glance .rd-page-title');
    hdPageTitle.textContent = record.title || parsed.id;
    hdPageTitle.title = hdPageTitle.textContent;
    paintHistStatusIcon(screen.querySelector('.hd-sic'), record);

    histSlide.open(screen, { instant });
    // The row to hand focus back to on a slide close (the list row, by its data stamps).
    histReturnFocus = { id: parsed.id, projectKey: parsed.projectKey };
    rememberRun({ runId: '', pipelineId: parsed.id, projectKey: parsed.projectKey });

    // Consume the one-shot ship-it intent HERE, not inside the async loader, so a
    // failed detail fetch cannot strand it for a later, unrelated visit.
    const ship = deps.shipIt.pendingShipIt;
    deps.shipIt.pendingShipIt = null;
    loadHistDetailScreen(screen, record, parsed, ship);
    paintActionsHeaders();
  }

  function closeHistDetail({ instant = false } = {}) {
    closeShipItModal();   // no-op when nothing is open; the modal is a TOP-LEVEL
                          // overlay, so emptying #hist-detail would not dismiss it
    // Same class, same reason — and the detail->list hop inside History never reaches
    // showView (the view name does not change), so this is the only call that covers it.
    // Safe above the detail-open early return, like closeShipItModal: #report-modal
    // opens ONLY from the detail screen, never from a list card.
    closeReportModal();
    const shell = el.histShell;
    const host = el.histDetail;
    if (!shell || !host) return;
    if (!shell.classList.contains('detail-open')) { histDetailState = null; deps.diffTab.hdCommentState = null; return; }
    destroyActionsIn(host);
    // The bar's Stop opens #stop-modal too, and showView closes it only when leaving
    // Running. Below the early return: the run page's own Stop is closeRunDetail's.
    closeStopModal();
    histDetailState = null;
    deps.diffTab.hdCommentState = null;
    const back = histReturnFocus;
    histReturnFocus = null;
    histSlide.close({ instant, focusBack: () => { if (back) focusRunsRow({ pipelineId: back.id, projectKey: back.projectKey }); } });
  }

  // `ship` (4th param) is the consumed pendingShipIt token: the list card's
  // Create-PR click, honored once the screen has its data.
  async function loadHistDetailScreen(screen, record, parsed, ship = null) {
    let data;
    // (1) FETCH — this try owns network/shape failures only.
    try {
      data = await jsonFetch('GET', historyDetailUrl(record.projectDir || null, parsed.id, record));
      if (!data.state) throw new Error('no saved details for this pipeline yet');
    } catch (e) {
      if (!histDetailState || histDetailState.screen !== screen) return; // navigated away mid-fetch
      // A remembered saved run that no longer loads is not worth reopening next time.
      const m = readLastRun();
      if (m && !m.runId && m.pipelineId === parsed.id && m.projectKey === parsed.projectKey) forgetLastRun();
      const err = screen.querySelector('.hd-error');
      if (err) { err.hidden = false; err.textContent = `Could not load run: ${e.message}`; }   // the failed load is said here
      return;
    }
    if (!histDetailState || histDetailState.screen !== screen) return;   // navigated away mid-fetch
    histDetailState.data = data;

    // (2) RE-RESOLVE THE RECORD. This is not belt-and-braces — without it the
    // deep-link upgrade is lost on the real boot path. showView's history branch
    // calls loadHistoryView() BEFORE routeHistoryDetail(), so on a cache-COLD deep
    // link the list fetch is issued first and (at equal await depth) its
    // continuation runs first — the list paint happens while this screen's `data`
    // is still null, and nothing else would re-resolve the record afterwards. The
    // minimal {id, projectKey} stub would then stick for the life of the screen.
    const matchRow = (r) => r && r.id === parsed.id && r.projectKey === parsed.projectKey;
    const row = (deps.historyCache.historyAll || []).find(matchRow)
      // An ARCHIVED deep link resolves from the Archived feed when it has loaded;
      // an archived row never appears in historyAll, so without this the stub —
      // no projectDir, no title — sticks and the glance head prints "(no project)".
      || (deps.historyCache.historyArchived || []).find(matchRow);
    if (row) { histDetailState.record = row; deps.askPanel?.pageChanged?.(); }   // the side column's Run chip names the run
    // A deep-linked ARCHIVED run on a cold feed: the payload's stamp says the row
    // lives in the archived feed, so fetch that feed now (its lazy load runs
    // refreshHdFromRow at the end, which repairs the stub record and repaints).
    // Not while a load of it is on its way (savedRunStanding asks for the feed too):
    // that answer repairs the record, and a second call would queue a refetch.
    if (!row && data.state.archivedAt && !deps.historyCache.historyArchivedLoading) loadHistoryArchived();
    const rec = histDetailState.record;

    // (3) PAINT — deliberately OUTSIDE the fetch try. A painter bug must not be
    // reported as `Could not load run: …` with the header actions silently unbound.
    screen.querySelector('.hd-title').textContent = data.state.title || rec.title || parsed.id;
    paintHistStatusIcon(screen.querySelector('.hd-sic'), { ...rec, status: data.state.status });

    // The Workflow tab's graph. Scoped: the parked glance, and with it the Live workflow card's host, comes first here.
    const flow = screen.querySelector('.hd-graph .run-flow');
    const st = data.state;
    // v2: the frozen state renders through the same reducer as the live one (History
    // carries `record` in the bag: that marks a saved page); v1: the untouched
    // column painter, as a thunk. The bag without its mode is built once and kept on the screen,
    // and each host takes its own copy: the tab's `monitor` here, the Live workflow card's per view (paintHdGlance).
    screen._hdDecor = isGraphManifest(st.stepper) ? Object.assign(
      decorFromState(st, { live: false, now: 0, subsOf: (id) => subAgentsForNode(st, id), modelLabel: graphModelLabel }),
      // `logs`: the run saved a log (HD_TABS' Logs tab shows), so a tray header has a log to open; its cards link the same way.
      { run: st, runId: parsed.id, record: rec, logs: Array.isArray(data.artifacts) && data.artifacts.some((a) => a && a.kind === 'live-log') })
      : null;
    paintGraphFor(flow, st.stepper, screen._hdDecor ? { ...screen._hdDecor, mode: 'monitor' } : null, st.steps);

    paintHdHeaderMeta(screen, rec, data);
    setupHdActions(screen, rec, data);
    initHdTabs(screen, rec, data);
    wireHdGraphLogLinks(screen);   // AFTER initHdTabs: it reads the screen's tab cells
    // A deep link to a tab (#history/<key>/<id>/details/<tab>) waited for the tabs.
    const want = screen.dataset.wantTab;
    if (want) {
      delete screen.dataset.wantTab;
      const tabs = detailTabsOf(screen);
      if (tabs && tabs.cells.has(want) && levelAtLeast(tabs.cells.get(want).tab.level || 'simple') && (gitOn() || !tabs.cells.get(want).tab.needsGit)) tabs.activate(want);
    }
    paintHdGlance(screen, rec, data);

    if (ship && ship.id === parsed.id && ship.projectKey === parsed.projectKey) {
      // The history CACHE strips `pr` (and every workspace member's `pr`) from persisted
      // rows, so after the hop the matched record may read them as undefined again.
      // Honor the click-time facts instead of re-deriving (else the intent is dropped on
      // essentially every cache-warm navigation).
      if (rec.target === 'workspace' && hasWsMembers(rec)) {
        // The card's click proved per-member facts, not "no PR": a workspace card offers
        // Create PR while SOME members already have OPEN/MERGED PRs. Restore exactly what
        // it saw for members the cache stripped; anything it did not see stays pending.
        const seen = ship.memberPrs && typeof ship.memberPrs === 'object' ? ship.memberPrs : {};
        for (const m of histWsMembers(rec)) {
          if (m.pr === undefined && Object.prototype.hasOwnProperty.call(seen, m.memberKey)) m.pr = seen[m.memberKey];
        }
        if (rec.pr === undefined && !histWsMembers(rec).some((m) => m.pr === undefined)) rec.pr = wsRollupPr(rec);
      } else if (rec.pr === undefined) {
        // Single run: the list button's click already proved "no PR".
        rec.pr = null;
      }
      paintHdPr(screen, rec, data);
      paintHdAfter(screen, rec, data);
      void paintHdSavePreset(screen, data);
      // histCanShip carries both old belts plus the workspace rule:
      //  - no open or merged PR (single runs) — the stale-button -> double-POST race is fixed at the
      //    source (the ship path calls patchHistoryPr, and a shipped record is OPEN); this is the
      //    backstop. A CLOSED PR does not block, as in paintHdPr: the history-pr rows carry closed
      //    PRs (the Runs list draws them), and the Create button offered for one must still open the dialog.
      //  - `histPrEligible(rec)` — MANDATORY. Without it the modal opens for a run whose
      //    own detail button paintHdPr just deliberately hid (gh gone, branch deleted
      //    between paint and click), and confirming fires a POST /api/pr that fails.
      //  - a workspace run never auto-opens while any member PR is unresolved.
      if (histCanShip(rec)) openShipItModal(rec, data);
    }
  }

  // THE record accessor for detail-screen click handlers. `setupHdActions` binds
  // Resume and Archive exactly once and is deliberately NEVER re-run (re-running it
  // would double-bind), while `refreshHdFromRow` REPLACES histDetailState.record —
  // with the authoritative list row on the deep-link path, and with a freshly-minted
  // row object after any forced reload. Closing over the load-time `record`
  // therefore means acting on a superseded object: on a deep link that object is the
  // minimal {id, projectKey} stub, so Resume would land a running card titled with
  // the raw run id and projectDir '' (blank project name, branch label lost) and
  // Archive would put the raw id where the fixed copy wants the run title.
  // Resolve at CLICK time instead; `record` stays only as the fallback for the
  // (impossible-in-practice) case of a click after the state was cleared.
  function hdCurrentRecord(fallback) {
    return (histDetailState && histDetailState.record) || fallback;
  }

  function refreshHdFromRow() {
    if (!histDetailState || !histDetailState.screen || !histDetailState.data) return;
    const match = (r) => r && r.id === histDetailState.id && r.projectKey === histDetailState.key;
    // historyAll first, then the Archived feed: an open ARCHIVED run's row lives
    // only there, and without this lookup its stub deep-link record (no
    // projectDir, no title) is never repaired once the feed lands.
    const row = (deps.historyCache.historyAll || []).find(match)
      || (deps.historyCache.historyArchived || []).find(match);
    if (!row) return;                       // filtered out of the model entirely
    // A saved run loaded before it ended that ended under the page (stopped through this tab's paused entry, or from
    // another tab, the CLI or chat; a working run that finished): its header, banners, tabs and the Result card read the
    // loaded detail, so load it again.
    const loaded = String((histDetailState.data.state && histDetailState.data.state.status) || '').toLowerCase();
    if (loaded && !RD_TERMINAL.includes(loaded) && RD_TERMINAL.includes(String(row.status || '').toLowerCase()) && reloadHistDetail()) return;
    // History rows intentionally carry only base-check summaries. If one is newer than the loaded detail,
    // rehydrate the detail instead of replacing its authoritative conflicting-file list with that summary.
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
    const held = paintHdBanners(screen, row, data);       // corrects in BOTH directions
    hdSetArchiveGate(screen.querySelector('.hd-archive'), held.retained, held.checkout);
    refreshHistResumeGating();
    paintHdPr(screen, row, data);                         // idempotent; re-binds btn.onclick
    paintHdAfter(screen, row, data);
    void paintHdSavePreset(screen, data);
    paintHdBase(screen, row, data);                       // a post-run check that landed after the open
    paintHdLive(screen, row, data);
    paintHdGlance(screen, row, data);   // the head's project/day/clock line re-reads the record
    refreshHdOverviewTab();   // the one tab body that reads mutable record fields
  }

  // Re-open the saved run in place (a fresh detail fetch): its status moved under the page — a
  // Stop — and the bar, banners and tabs all read the loaded detail, which refreshHdFromRow keeps.
  function reloadHistDetail() {
    if (!histDetailState || !histDetailState.screen) return false;
    const parsed = parseHistDetailParam(location.hash.replace(/^#history\//, ''));
    if (!parsed || parsed.id !== histDetailState.id || parsed.projectKey !== histDetailState.key) return false;
    // A Stop dialog opened on this page asks about the run it was (another tab, the CLI or chat may have
    // stopped it): it closes with the page, as leaving the page closes it (closeHistDetail).
    closeStopModal();
    // An open diff-comment draft lives only in this page: keep the page, whose bar still repaints from
    // the row (refreshHdFromRow). The next row refresh with no draft open re-reads it.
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
    // No timer and no listener outside the page: an open record is what there is to end.
    destroy: () => closeHistDetail({ instant: true }),
    get histDetailState() { return histDetailState; },
  };
}
