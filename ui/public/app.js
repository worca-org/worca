
const sessionGuard = installSessionGuard();
const state = {
  ws: null,
  wsReady: false,
  selectedRunId: '',
  helloSubscribed: new Set(),
  projectDir: '',
  projects: [],
  config: { steps: {}, customModels: [] },
  models: [],
  efforts: [],
  subagentModels: ['sonnet', 'opus', 'fable', 'auto', 'inherit'],
  workflowId: DEFAULT_WORKFLOW_ID,
  guardrailsId: null,
  guardrailsDefault: 'normal',
  mcpOptOut: [],
  mcpPreview: null,
  scanRuns: SCAN_DEFAULT,
  engine: 'claude',
  runDefaults: null,
  engineTouched: false,
  execEnv: 'local',
  execEnvDefault: 'local',
  execEnvTouched: false,
  presets: [],
  rerun: null,
  preset: null,
  askLink: null,
  presetWorkflowNames: null,
  guardrailSets: [],
  agents: {},
  workflowCache: {},
  stepDefaults: {},
  scriptsList: [],
  runGroups: [],
  runGroupsLoaded: false,
  ghAvailable: false,
  adoAvailable: false,

  workspaces: [],
  selectedWorkspaceId: '',
  wsHumanInLoop: true,
  runTarget: 'project',
  sync: freshSyncState(),
  syncChips: {},

  wizard: { name: '', selectedPaths: [], starting: false, imports: [], importing: false },

  pluginSources: [],
  activePluginSource: null,
  activePluginProfile: null,
};

import { runIcon } from './icons.mjs';
import { copyFromButton, writeClipboard } from './copy-button.mjs';
import { applyLogView } from './log-view.mjs';
import { alreadyApplied, noteBoot } from './ws-seq.mjs';
import { createAlerts } from './alerts.mjs';
import { createConnection, paintConnectionBanner } from './connection-state.mjs';
import { bareReason, failedTitle, failureText, lostAnswer } from './action-errors.mjs';
import { jsonFetch, jsonResult, safeJson, refusalText } from './http.mjs';
import { NO_PROJECT_KEY } from './run-kind.mjs';
import {
  AUTO_WORKFLOW_ID, AUTO_WORKFLOW_NAME, DEFAULT_WORKFLOW_ID, DEFAULT_WORKFLOW_NAME, LEAN_WORKFLOW_ID, LEAN_WORKFLOW_NAME,
  GONE_WORKFLOW_NAMES, NOT_SHARED_TEXT, goneWorkflowText,
} from '../../src/shared/workflow-capabilities.mjs';
import { HINDSIGHT_NAME, HINDSIGHT_WORKFLOW_ID, SCAN_DEFAULT } from '../../src/shared/hindsight.mjs';
import { openQuestion } from '../../src/shared/run-status.mjs';
import { fmtUsd, fmtUsd4, fmtDuration } from '../../src/shared/format.mjs';
import { escapeHtml } from '../../src/shared/html.mjs';
import { countNeedsYou } from './runs-list.mjs';
import { setNumeral, stepRunMs } from './run-overview.mjs';
import { createScriptsController, nextCopyKey } from './scripts-view.mjs';
import { renderShipItStrip, shipItTryState, renderRunningActionRows, historyActionBadges, withPort } from './actions-view.mjs';
import { editorFieldEl, renderProjectActionsEditor, renderStackEditor } from './actions-config-view.mjs';
import { createConnectorLayers } from './mcp-servers/connectors-layers.mjs';
import { createMcpView, parseMcpParam } from './mcp-view.mjs';
import { mountSideResize, SIDE_W_DEFAULT } from './side-resize.mjs';
import { refreshChatPrWatch } from './chat/action-cards.mjs';
import { createTerminalTool } from './terminal-pane.mjs';
import { createToolPanel } from './tool-panel.mjs';
import { createOverview } from './tool-overview.mjs';
import { overviewSourceFor } from './tool-overview-sources.mjs';
import { resolveRefKeys } from './ask-ref-chips.mjs';
import { createToolRegistry } from './tool-kinds.mjs';
import { createTabModel, stateOfTarget } from './tool-tabs.mjs';
import { createTabMirror } from './tool-mirror.mjs';
import { createFilesKind } from './tool-files.mjs';
import { createBrowserKind, readRecentUrls, classifyUrl } from './tool-browser.mjs';
import { createFrameVerdicts } from './frame-verdicts.mjs';
import { notify, dismissSubject, projectSubject, withButton, fieldError, clearFieldErrors, cardAlert, trackDirty, splitMessage } from './feedback.mjs';
import { watchDialogEdges } from './dialog-layout.mjs';
import { createEngineReady } from './engine-ready.mjs';
import { setWorcaBox } from './worca-box.mjs';
import { guardModal, dialogOpen, typedSince } from './modal-guard.mjs';
import { pendingSaves } from './pending-saves.mjs';
import { MAX_FILE_SECTION_CODE_UNITS } from '../../src/shared/diff-view.mjs';
import {
  cycleAwareLabel, skillPillsHtml, stepGraphifyFromSteps, stepSkillsFromSteps, stepStatusByKey, subGroupStatus, subsByNodeCycleArrays,
  subsGroupsForRender,
} from './run-page/agent-groups.mjs';
import { executionChipText, readLogFilterFrom } from './run-page/log-filter-bar.mjs';
import { setAutoscroll } from './run-page/live-log.mjs';
import { createHljsLoader } from './hljs-loader.mjs';
import { createMarkdownRenderer } from './ask-markdown.mjs';
import { installSessionGuard } from './session-guard.mjs';
import { renderInstallConsent, renderConfigForm, collectConfigForm, renderConnectResult, renderNeedsGit } from './plugins-view.mjs';
import { mountMarketplace, tabFromParam, targetFromParam } from './marketplace/index.mjs';
import { renderExtensionPairings, browserLabel, formatPairCode, renderExtensionInstall, selectInstallBrowser, detectBrowser } from './extension-settings-view.mjs';
import { loadCredentials } from './credential-badges.mjs';
import { providerFreeLine } from './openrouter-free-view.mjs';
import {
  renderGuardrailList, renderGuardrailEditor, collectGuardrailEditor,
  renderStartStep, collectStartStep, renderGuardrailReferences409, isReadOnlyGuardrailSet,
} from './guardrails-view.mjs';
import { renderStatsBody, renderStatsView, statsQuery, groupsToCsv, statsRangeLabel, DEFAULT_FMT } from './stats-view.mjs';
import { createCostReport } from './cost-report.mjs';
import { setSavedName, setNameSource, setProfileName, shownName, greetingName, profileName, nameApplies, onShownName } from './display-name.mjs';
import { personInitials, describeAccount, paintAccountCorner, paintIdentityCard, renderSpendCard, paintAwayRow, paintAppearanceIcon, paintAcctPages } from './account-menu.mjs';
import { mountSideQuick } from './side-quick.mjs';
import { mountSideLists } from './side-lists.mjs';
import { usageModel, ringParts, paintUsageRings, paintUsageRow, renderUsageMenu } from './usage-view.mjs';
import { createComposer, isReservedWorkflowId, isBuiltinWorkflow } from './graph/composer.mjs';
import { createWorkflowsShell, toSpawnEntry } from './workflows/shell.mjs';
import { createLibrary } from './workflows/library.mjs';
import { createChatDock } from './workflows/chat-dock.mjs';
import { createWorkflowVersions, workflowVersionsApi, workflowCanHaveVersions } from './workflows/versions-app.mjs';
import { createWorkflowTests } from './workflows/tests-app.mjs';
import { mintId } from '../../src/shared/graph/template.mjs';
import { portsFnFor } from '../../src/shared/graph/ports.mjs';
import { indexByKey } from '../../src/shared/graph/agent-meta.mjs';
import { coerceDraftIcon } from '../../src/shared/graph/agent-icon.mjs';
import { renderMarkdown as renderArtifactMarkdown } from './artifacts/render.mjs';
import { createPinpoint } from './pinpoint.mjs';
import { resolveNodeTunables, pruneNodeSelection } from './node-tunables.mjs';
import { renderProjectTpChip } from './team-policy-view.mjs';
import { renderProjectTmChip, renderEnableDialogBody } from './team-metrics-surfaces.mjs';
import { createHowItWorks } from './how-it-works/how-it-works.mjs';
import { paintVersionStatusInto, paintUpdateMarkerInto } from './about-links.mjs';
import { createUpdateUi } from './update-view.mjs';
import { renderReasonOptions, renderOptIns, previewText, reportBlobParts, REPORT_PREVIEW_DEBOUNCE_MS } from './report-run.mjs';
import { openScheduleSheet, closeScheduleSheet } from './schedule-sheet.mjs';
import { openScheduleDialog, closeScheduleDialog } from './scheduled-runs/schedule-dialog.mjs';
import { scanSizeOf } from './scheduled-runs/schedule-words.mjs';
import { freshSyncState } from './branch-sync.mjs';
import { describeAwayRow } from '../../src/shared/away-mode/describe.mjs';
import { createSchedulesView } from './schedules-view.mjs';
import { parseScheduleParam } from './scheduled-runs/schedule-links.mjs';
import { createRequirementsView } from './requirements-view.mjs';
import { mountDesignView } from './design/view.mjs';
import { createDesignChat } from './design/chat.mjs';
import { createDesignStudio } from './design/studio.mjs';
import { createDesignKind } from './tool-design.mjs';
import { createDesignTabs } from './design/design-tabs.mjs';
import { createDesignMemory } from './design/design-memory.mjs';
import { createDesignActivity } from './design/activity.mjs';
import { createLevelController, levelAtLeast, currentLevel, keepVisible, LEVEL_INFO } from './ui-level.mjs';
import { applyFlags, currentFlags, decorateFlagChips, flagOn, onFlagChange } from './flags.mjs';
import { gitOn, applyGit, onGitChange as onGitFlip, refreshGit, GIT_MISSING_TEXT } from './git-gate.mjs';
import { renderAutomations, renderAutomationsOverview, ruleGuardrailField, ruleGuardrailsId, budgetEditField, BUDGET_ADD_FIELD, budgetLimits, reviewOptions, replyWorkflowField } from './automations-view.mjs';
import { createTagInput, fetchTagVocabulary } from './tag-input.mjs';
import { createFlagsView, bindFlagSwitch } from './flags-view.mjs';
import { createFlyout } from './side-flyout.mjs';
import { readinessAddedToast } from './readiness-chip.mjs';
import { createTopnavSearch } from './topnav-search.mjs';
import { createSearchUnlock } from './search-unlock.mjs';
import { chatRows, CHAT_LIMIT } from './global-search.mjs';
import { pageTitle } from './topnav.mjs';
import { activityModel } from './activity-model.mjs';
import { createActivityMenu } from './activity-menu.mjs';
import { createAwayScreensaver } from './away-screensaver.mjs';
import { createChatPage } from './chat/chat-page.mjs';
import { installInputMode } from './input-mode.mjs';
import { openMenu } from './workflows/menu.mjs';
import { installFetchDedup } from './fetch-dedup.mjs';
import { createRouter, parseSettingsParam, RUNS_VIEWS, settingsParamFor, splitRoute } from './router.mjs';
import { createHistoryDetail, hdHash, hdRunOf, hdStoreKey, histDetailParam, historyDetailUrl, historyRunUrl, parseHistDetailParam } from './history/history-detail.mjs';
import { adoptRunCard, hdAwayOthers } from './history/saved-tabs.mjs';
import { postResumeTicket } from './history/saved-actions.mjs';
import { histStatusMeta, paintHdAfter, projectRunsLine } from './history/detail-head.mjs';
import { createRunToPreset } from './run-presets/run-to-preset.mjs';
import { closeCostPop, createCostPopover } from './history/cost-popover.mjs';
import { BASE_PR_FINAL, baseAutoCheck, baseCheckStale } from './history/base-check-item.mjs';
import { mergePillOwner, scheduleMergeRecheck, setMergePill } from './history/detail-pr.mjs';
import { createPublishDialog } from './history/publish-dialog.mjs';
import { createShipItGroup, focusGroupHead } from './history/ship-it-group.mjs';
import { createShipIt } from './history/ship-it.mjs';
import { createPrEligible, hasWsMembers, prStateOf } from './history/pr-eligible.mjs';
import { createLiveTabs } from './run-page/live-tabs.mjs';
import { createLimitPanel } from './run-page/limit-panel.mjs';
import { createTaskTab } from './run-page/task-tab.mjs';
import { createDetailTabs, reselectHiddenDetailTabs } from './run-page/detail-tabs.mjs';
import { createRunsView } from './runs/runs-page.mjs';
import { createGroupPane } from './runs/group-pane.mjs';
import { createLastRun } from './runs/last-run.mjs';
import { runsRoundOf } from './runs/run-items.mjs';
import { buildWorkspaceRow, createWorkspacesView, wsParamFor } from './workspace-map/workspaces-page.mjs';
import { WS_RESCAN_ENDS } from './workspace-map/rescan.mjs';
import { paintScanEffort, paintScanModelPickers, readScanModelPickers, scanModelsFrom, wireScanEngineChange, WS_SCAN_SETTINGS_IDS } from './workspace-map/scan-models.mjs';
import { createProjectsView } from './projects/projects-page.mjs';
import { afterDependentsNote, projParamFor, scheduleDependentsNote } from './projects/project-page.mjs';
import { pickedPaths, pickFolder, routePickedFolders } from './projects/add-dialogs.mjs';
import { createPolicyView } from './team-policy/policy-page.mjs';
import { createPolicyLine } from './team-policy/policy-line.mjs';
import { createRequiredPlugins } from './team-policy/required-plugins.mjs';
import { createResumeEngine } from './runs/resume-engine.mjs';
import { closeTlPopover, createMetricsView, mergePrStatus } from './team-metrics/metrics-page.mjs';
import { createSettingsView } from './settings/settings-page.mjs';
import { createInfoTips } from './settings/info-tips.mjs';
import { createLookSettings } from './settings/look.mjs';
import { testFlow, testModelRow } from './models/model-lists.mjs';
import { createModelsView } from './models/models-page.mjs';
import { createPresets } from './run-presets/presets.mjs';
import { createGuides } from './getting-started/guides.mjs';
import { paintBootNotices } from './cli-notice.mjs';
import { createDiffTab } from './history/diff-tab.mjs';
import { createQuestionPanel } from './runs/question-panel.mjs';
import { appendLog, createLogPane, flashLabel } from './runs/log-pane.mjs';
import { createHistoryCache } from './history/history-cache.mjs';
import { ACK_RUNS_KEY, createRunStore } from './runs/run-store.mjs';
import { createParkedCopies } from './runs/parked-copies.mjs';
import {
  $, $$, coalesce, COMMENT_POKE_MS, estTitle, mcpApi, oneWrite, pluginApi, projectName, reportStatus, runScopeQuery, testHookInt, viewApi,
} from './page-util.mjs';
import { safeDecode } from './dom.mjs';
import { createMentions } from './new-run/mentions.mjs';
import { createNewRunPage } from './new-run/new-run-page.mjs';
import { listWorkflowsApi } from './new-run/workflow-picker.mjs';
import { LAST_TARGET_KEY } from './new-run/run-target.mjs';
import { createExportModal } from './workflows/export-modal.mjs';
import { createAgentsView } from './workflows/agents-page.mjs';
import { createFolderBrowser } from './projects/folder-browser.mjs';
import { jumpTo, markFound, wentOn } from './shell/jump-to.mjs';
import { createModals } from './shell/modals.mjs';
import {
  createStepModel, durByNode, effectiveDefaultsOf, isLive, isPaused, isPipelineRun, isTerminalStatus, manifestSig, RD_TERMINAL, subAgentsForNode,
  subAgentsOf, subsByNode,
} from './runs/step-model.mjs';
import { createOpenArtifact, artifactViewerDeps } from './run-page/open-artifact.mjs';
import { createRunGraph, paintAutoBadge } from './run-page/run-graph.mjs';
import { createRunTags } from './run-page/run-tags.mjs';
import { createRunControl, COST_OVERRIDE_CONFIRM } from './runs/run-control.mjs';
import { createRunEvents, onNightDecision, applyServerStatus, onSubagent, onStepSkills, onStepGraphify } from './runs/run-events.mjs';
import { createActionsTab, actionsRunUrl, destroyActionsIn } from './run-page/actions-tab.mjs';
import { createChangesTab, hdFolderMembers, memberChangesTotal } from './run-page/changes-tab.mjs';
import { createPrStatus } from './run-page/pr-status.mjs';
import { createTryIt } from './run-page/try-it.mjs';
import { createAwayAnswers } from './run-page/away-answers.mjs';
import { createNeedsRow } from './run-page/needs-row.mjs';
import { createSharedHead } from './run-page/shared-head.mjs';
import { createPageParts } from './run-page/page-parts.mjs';
import { createLiveGlance, rdGlanceRun, rdElapsedMs, askHeading } from './run-page/live-glance.mjs';
import { createLiveHeader, answerLabelOf } from './run-page/live-header.mjs';
import { createLiveTabRow, RD_WORKFLOW_ICON } from './run-page/live-tab-row.mjs';
import { createHandOff } from './run-page/hand-off.mjs';
import { createLivePage, scrollToQuestions, runDetailParts, rdHash } from './run-page/live-page.mjs';

const localStorage = (() => {
  try { const s = globalThis.localStorage; if (s) return s; } catch {}
  const m = new Map();
  return { getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null), setItem: (k, v) => { m.set(String(k), String(v)); },
    removeItem: (k) => { m.delete(String(k)); }, clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
})();

installFetchDedup(window);

const diffHljsLoader = window.__worcaTestHooks?.hljsLoader ?? createHljsLoader();

let allTagDimsCache = null;
let allTagDimsInflight = null;
function loadAllTagDims() {
  if (allTagDimsCache && Date.now() - allTagDimsCache.at < 15_000) return Promise.resolve(allTagDimsCache.dims);
  if (allTagDimsInflight) return allTagDimsInflight;
  allTagDimsInflight = (async () => {
    let dims = [];
    try { const r = await fetch('/api/tag-dimensions'); dims = r.ok ? ((await safeJson(r))?.dims || []) : []; } catch {}
    if (!Array.isArray(dims)) dims = [];
    allTagDimsCache = { at: Date.now(), dims };
    allTagDimsInflight = null;
    return dims;
  })();
  return allTagDimsInflight;
}

const loadAskMarkdown = window.__worcaTestHooks?.askMarkdown
  ?? (() => Promise.all([import('/vendor/marked/marked.esm.js'), import('/vendor/dompurify/purify.es.mjs')])
    .then(([m, d]) => ({ marked: m.marked, createDOMPurify: d.default })));
const hdMarkdown = createMarkdownRenderer({ doc: document, load: loadAskMarkdown, hljsLoader: diffHljsLoader });

function bindMarkdown(el, text) {
  const out = hdMarkdown.isReady() ? hdMarkdown.render(text) : { kind: 'plain' };
  el.classList.toggle('artifact-markdown', out.kind === 'md');
  if (out.kind === 'md') { el.replaceChildren(out.frag); void hdMarkdown.highlight(el); }
  else el.textContent = String(text ?? '');
  return out.kind === 'md';
}
function bindMarkdownReady() {
  if (hdMarkdown.isReady()) return Promise.resolve(true);
  if (hdMarkdown.isFailed()) return Promise.resolve(false);
  return hdMarkdown.ensure();
}
const pageMarkdown = (text) => (hdMarkdown.isReady() ? hdMarkdown.render(text) : { kind: 'plain' });

const pinpoint = createPinpoint({ doc: document, win: window, fetch: (u, o) => fetch(u, o) });
const pinpointDraft = (quote, text) => openChat({ text, quote });

function gatherRunGroups() { void loadRunGroups(); }
let activityMenu = null;
const designActivity = createDesignActivity({
  loadTitle: async (id) => (await safeJson(await fetch(`/api/design/${encodeURIComponent(id)}`))).design?.title,
  onChange: () => updateNavCounts(),
});
let awayScreensaver = null;
let terminalTool = null;
let toolPanel = null;
let toolMirror = null;
const engineReady = createEngineReady();
const readyEngines = (onLoad) => engineReady.ready(onLoad);
const readyEngineRows = (onLoad) => engineReady.rows(onLoad);
function addModelOn(engine, { onAdded = null } = {}) {
  const back = { hash: location.hash.replace(/^#/, '') || 'chat', onAdded };
  mvState.openEditorOnLoad = engine === 'opencode' || engine === 'gemini' ? { step: 2, where: 'signin', engine, back } : { where: 'signin', engine, back };
  showView('models');
}
function returnAfterAdd(back, ids) {
  location.hash = back.hash;
  if (typeof back.onAdded === 'function' && ids.length) {
    try { void Promise.resolve(back.onAdded(ids)).catch(() => {}); } catch {}
  }
}
const readyFor = (pause, onLoad) => (pause?.reason === 'usage_limit' && pause?.limitEngine ? readyEngines(onLoad) : null);

const views = $$('.view');
const MOVED_ROUTES = Object.freeze({
  plugins: 'marketplace',
  guardrails: 'settings/guardrails',
  'settings/plugins': 'marketplace',
  'settings/mcp': 'connectors',
  'settings/models': 'models',
  'settings/providers': 'models/providers',
  providers: 'models/providers',
  composer: 'workflows',
  agents: 'workflows/agents',
  scripts: 'workflows/scripts',
  'agent-create': 'workflows/agents/new',
});

const leaving = (name, fn) => (next, nextParam) => { if (next !== name) fn(next, nextParam); };
const VIEWS = {
  chat: {
    leave: leaving('chat', () => chatPage.leave()),
    enter: (param, prev) => {
      if (prev !== 'chat') sideLists?.select('chats');
      enterChatView(param, prev);
    },
  },
  new: { leave: leaving('new', () => newRunForm.leave()), enter: (param, prev) => newRunForm.enter(param, prev) },
  runs: { enter: (param, prev) => enterRuns(prev) },
  running: {
    leave: leaving('running', (next) => {
      closeStopModal();
      closeRunDetail({ instant: next !== 'runs' });
    }),
    enter: (param, prev) => enterRuns(prev, (entering) => {
        routeRunDetail(param, { instant: entering });
        if (state.selectedRunId) {
          const sr = runs.get(state.selectedRunId);
          if (sr && !isPaused(sr) && (sr._finished || isTerminalStatus(sr.status))) acknowledgeRun(state.selectedRunId);
        }
    }),
  },
  history: {
    leave: leaving('history', (next) => closeHistDetail({ instant: next !== 'runs' })),
    enter: (param, prev) => enterRuns(prev, (entering) => routeHistoryDetail(param, { instant: entering })),
  },
  group: {
    leave: leaving('group', (next) => closeGroupPane({ instant: next !== 'runs' })),
    enter: (param, prev) => enterRuns(prev, () => {
      const [rawId, tab = 'runs'] = String(param).split('/');
      openGroupPane('group', decodeURIComponent(rawId), tab);
    }),
  },
  schedules: {
    enter(param) {
      const r = parseScheduleParam(param);
      if (r.legacy) window.history.replaceState(null, '', '#schedules');
      schedulesView.show(r);
      void Promise.all([withWorkspaces(), loadRunGroups()]).then(() => schedulesView.load());
    },
  },
  stats: { enter: () => loadStatsView() },
  'team-metrics': {
    enter(param, prevView) {
      tmState.tab = param === 'timeline' ? 'timeline' : 'overview';
      if (prevView === 'team-metrics' && tmState.data) { closeTlPopover(); applyTmTab(); if (tmState.tab === 'overview') renderTeamMetrics(); }
      else loadTeamMetricsView();
    },
    otherwise: () => closeTlPopover(),
  },
  'team-policy': { enter: (param) => loadTeamPolicyView(param) },
  requirements: {
    enter: (param) => { void requirementsView.show(param); },
    otherwise: () => requirementsView.leave(),
  },
  design: {
    enter: (param) => { void designView.show(param); },
    otherwise: () => designView.leave(),
  },
  workflows: {
    leave: leaving('workflows', () => workflowsExit()),
    enter: (param, prev) => { void enterWorkflowsView(param, prev); },
  },
  workspaces: {
    leave: leaving('workspaces', () => closeWsDetail({ instant: true })),
    enter(param, prevView) {
      setWsMsg('');
      if (prevView !== 'workspaces') void loadWorkspacesView();
      else routeWsDetail(param);
    },
  },
  'workspace-create': {
    leave: leaving('workspace-create', () => resetWizard()),
    enter: () => enterWizard(),
  },
  projects: {
    leave: leaving('projects', () => closeProjDetail({ instant: true })),
    enter(param, prevView) {
      setProjectsMsg('');
      if (prevView !== 'projects') void loadProjectsView();
      else routeProjectDetail(param);
    },
  },
  settings: {
    leave(next, nextParam) {
      const nextTab = next === 'settings' ? parseSettingsParam(nextParam)[0] : null;
      const tab = router.currentSettingsTab;
      if (nextTab === tab) return;
      hideInfoTip();
      if (tab === 'guardrails' && grvState.wizard) {
        grvState.wizard = null; grvState.editing = null; closePluginModal();
      }
    },
    enter: (param) => showSettingsTab(param),
  },
  marketplace: {
    leave: leaving('marketplace', () => hideInfoTip()),
    enter: (param, prev) => enterMarketplace(param, prev),
  },
  connectors: {
    leave: leaving('connectors', () => {
      hideInfoTip();
      closePluginModal();
      if (connectorLayers) { connectorLayers.modal.close(); connectorLayers.sheet.close(); }
    }),
    enter: (param) => { void showConnectors(param); },
  },
  models: {
    leave: leaving('models', () => hideInfoTip()),
    enter: (param, prev) => modelsPage.show(param, prev),
  },
};

function loadRunsList() {
  loadHistoryView();
  void withWorkspaces().then(() => schedulesView.load()).then(() => { sharedHead.routeChainsSettled = true; if (inRunsView()) { paintRunsList(); repaintOpenRunGroupLine(); } repaintLimitNotices(); paintGroupPageNow(); });
}

function enterRuns(prevView, open) {
  const entering = !RUNS_VIEWS.has(prevView);
  if (entering) {
    measureRunsLayout();
    sideLists?.select('runs');
    loadRunsList();
  }
  open?.(entering);
  paintRunsList();
  syncRunsPane();
}

const router = createRouter({
  win: window, doc: document, views, navLinks: $$('.nav button[data-nav], .side-quick button[data-nav], #acct-settings'), movedRoutes: MOVED_ROUTES, table: VIEWS,
  deps: {
    flagOn,
    routeAsked(name) {
      if (name !== 'new' || !newRunForm.newPipelinePrefill) state.pinWorkflowId = null;
    },
    runToReopen(name, param) {
      if (name === 'runs' && !param) {
        if (!runsUi.skipRestore && (!RUNS_VIEWS.has(router.currentShownView) || runsLayout() === 'split')) {
          const want = rememberedRunHash();
          if (want) {
            runsUi.restored = want;
            return want;
          }
        }
        runsUi.restored = '';
      } else {
        runsUi.skipRestore = false;
        if ((param ? `${name}/${param}` : name) !== runsUi.restored) runsUi.restored = '';
      }
      return '';
    },
    beforeLeave(name) {
      if (name === 'projects' || name === 'new') void refreshGit();
      closeReportModal();
    },
    beforeShown(name, prevView) {
      if (name !== 'new') newRunForm.newPipelinePrefill = null;
      if (prevView !== name) { closeScheduleSheet(); closeScheduleDialog(); closeStartMenu(); }
    },
    pageChanged(name, param) {
      searchUnlock.routed(name, param);
      paintLevelBanner();
      onboardingViewChanged(name);
      if (toolPanel) toolPanel.onContextChange();
      state.selectedRunId = (name === 'running') ? runDetailParts(param).runId : '';
    },
    addressSet(name, hash) { if (name !== 'workflows') wfvReturn = hash; },
    refreshAllCounts: () => refreshAllCounts(),
    paintTopnavTitle: (name) => paintTopnavTitle(name),
    isDesignRoute: (name, param) => isDesignRoute(name, param),
    syncHowItWorks: (area) => howItWorks.syncRoute(area),
    closeMenus() {
      setMobileNavOpen(false);
      sideActionsFlyout?.close();
      acctFly.close();
    },
    syncAskSide: (name) => syncAskSide(name),
    paintSearchPlaceholder: () => paintSearchPlaceholder(),
  },
});
const { showView, parseHash, currentView, repaintChatNav } = router;
let sideLists = null;
const inRunsView = (v) => router.inRunsView(v) || !!sideLists?.runsShown();

const MAX_LOG_LINES = testHookInt('maxLogLines', 4000);

const DIFF_BODY = { windowLines: testHookInt('diffWindowLines', 5_000), maxCodeUnits: testHookInt('maxSectionCodeUnits', MAX_FILE_SECTION_CODE_UNITS) };

const JOBS_PART_OF = Object.freeze({ roles: 'roles', steps: 'steps', helpers: 'helpers', design: 'design',
  'model-roles-card': 'roles', engine: 'steps', 'engine-settings-card': 'steps', 'title-model': 'helpers' });
const el = {
  form: $('#run-form'),
  acctKeepAwake: $('#acct-keepawake'),
  smartNamingSwitch: $('#smartNamingSwitch'),
  projectSelect: $('#projectSelect'),
  projectHint: $('#projectHint'),
  addProject: $('#add-project'),
  newProjectName: $('#newProjectName'),
  newProjectPath: $('#newProjectPath'),
  addProjectSave: $('#addProjectSave'),
  addProjectCancel: $('#addProjectCancel'),
  addProjectMsg: $('#addProjectMsg'),
  newProjectBrowse: $('#newProjectBrowse'),
  newProjectBrowseMany: $('#newProjectBrowseMany'),
  folderBrowser: $('#folder-browser'),
  folderBrowserTitle: $('#folderBrowserTitle'),
  folderBrowserClose: $('#folderBrowserClose'),
  folderUp: $('#folderUp'),
  folderHome: $('#folderHome'),
  folderCurrent: $('#folderCurrent'),
  folderList: $('#folderList'),
  folderSelect: $('#folderSelect'),
  folderPickCount: $('#folderPickCount'),
  folderSelectMany: $('#folderSelectMany'),
  folderMsg: $('#folderMsg'),
  folderScope: $('#folderScope'),
  title: $('#title'),
  titleRetry: $('#titleSnRetry'), titleClear: $('#titleSnClear'),
  sourceBranch: $('#sourceBranch'),
  featureBranch: $('#featureBranch'),
  branchType: $('#branchType'), branchTypeWrap: $('#branchTypeWrap'), branchRetry: $('#branchSnRetry'), branchClear: $('#branchSnClear'),
  sameAsSource: $('#sameAsSource'),
  presetSelect: $('#presetSelect'),
  presetChip: $('#preset-chip'),
  presetBtn: $('#preset-btn'),
  presetClear: $('#preset-clear'),
  presetSummary: $('#preset-summary'),
  presetUpdate: $('#preset-update'),
  presetBroken: $('#preset-broken'),
  rerunNotes: $('#rerun-notes'),
  sameAsSourceHint: $('#sameAsSourceHint'),
  sourceRadios: $$('input[name="source"]'),
  promptPane: $('#prompt-pane'),
  markdownPane: $('#markdown-pane'),
  planPane: $('#plan-pane'),
  planWorkflowNote: $('#planWorkflowNote'),
  sourceSeg: $('#source-seg'),
  pluginSourcePane: $('#plugin-source-pane'),
  prompt: $('#prompt'),
  promptMarkdown: $('#promptMarkdown'),
  mdFile: $('#mdFile'),
  mdFileName: $('#mdFileName'),
  extras: $('#extras'),
  extrasNote: $('#extrasNote'),
  extrasPills: $('#extrasPills'),
  reuseTask: $('#reuse-task'),
  reuseTaskBtn: $('#reuse-task-btn'),
  mock: $('#mock'),
  startBtn: $('#start-btn'),
  startMore: $('#start-more'),
  startMenu: $('#start-menu'),
  startMenuNow: $('#start-menu-now'),
  startMenuSchedule: $('#start-menu-schedule'),
  newSched: $('#new-sched'),
  newSchedBadge: $('#new-sched-badge'),
  newSchedText: $('#new-sched-text'),
  newSchedChange: $('#new-sched-change'),
  newSchedClear: $('#new-sched-clear'),
  startBtnLabel: $('#start-btn-label'),
  navSchedulesCount: $('#nav-schedules-count'),
  navSchedulesUnread: $('#nav-schedules-unread'),
  formMsg: $('#form-msg'),

  pipelineConfig: $('#pipeline-config'),
  configError: $('#config-error'),
  workflowSelect: $('#workflowSelect'),
  guardrailsSelect: $('#guardrailsSelect'),
  guardrailsHint: $('#guardrailsHint'),
  agentsConfig: $('#agents-config'),
  agentRows: $('#agents-rows'),
  hitlRow: $('#hitl-row'),
  humanInLoop: $('#humanInLoop'),
  nightMode: $('#nightMode'),
  noMemory: $('#noMemory'),
  scanRunsRow: $('#scan-runs-row'),
  scanRunsSeg: $('#scan-runs-seg'),
  scanTargetNote: $('#scanTargetNote'),
  engineSelect: $('#engineSelect'),
  execEnvSelect: $('#execEnvSelect'),
  execEnvStatus: $('#exec-env-status'),
  engineHint: $('#engine-hint'),
  engineDefaultHint: $('#engine-default-hint'),
  engineMcpjsonHint: $('#engine-mcpjson-hint'),
  execEnvHint: $('#exec-env-hint'),
  engineRefusal: $('#engineRefusal'),
  engineRefusalText: $('#engineRefusalText'),
  engineAllowRow: $('#engineAllowRow'),
  engineAllowUnguarded: $('#engineAllowUnguarded'),
  agentsWorkflow: $('#agentsWorkflow'),
  agentsSummary: $('#agentsSummary'),
  agentsPromote: $('#agentsPromote'),
  agentsReset: $('#agentsReset'),
  wfFeedbackConfig: $('#wf-feedback-config'),
  advancedConfig: $('#advanced-config'),

  histShell: $('#hist-shell'),
  histDetail: $('#hist-detail'),
  runShell: $('#run-shell'),
  runDetail: $('#run-detail'),
  runsShell: $('#runs-shell'),
  runsListPane: $('#runs-list-pane'),
  runsList: $('#runs-list'),
  runsPane: $('#runs-pane'),
  runsEmpty: $('#runs-empty'),
  groupShell: $('#group-shell'),
  groupDetail: $('#group-detail'),

  targetSeg: $('#target-seg'),
  targetRadios: $$('input[name="target"]'),
  targetProjectPane: $('#target-project-pane'),
  targetWorkspacePane: $('#target-workspace-pane'),
  targetNonePane: $('#target-none-pane'),
  noProjectWorkDir: $('#noProjectWorkDir'),
  needsRepoNote: $('#needsRepoNote'),
  workspaceSelect: $('#workspaceSelect'),
  wsMembers: $('#ws-members'),
  sourceBranchWrap: $('#sourceBranchWrap'),
  branchesCtx: $('#branches-ctx'), branchesModeWrap: $('#branches-mode-wrap'), branchesMode: $('#branches-mode'),
  btProjectRow: $('#bt-project-row'), btProjectName: $('#bt-project-name'), btProjectOutcome: $('#bt-project-outcome'),
  featureBranchHint: $('#featureBranchHint'), branchesBlocked: $('#branches-blocked'),
  wsSourceBranches: $('#ws-source-branches'),
  wsSourcePreviousRow: $('#ws-source-previous-row'), wsSourcePrevious: $('#ws-source-previous'),

  wsCreateBtn: $('#ws-create-btn'),
  wsHowtoBtn: $('#ws-howto-btn'),
  wsMsg: $('#ws-msg'),
  wsList: $('#ws-list'),
  wsShell: $('#ws-shell'),
  wsDetail: $('#ws-detail'),

  wizName: $('#wiz-name'),
  wizProjects: $('#wiz-projects'),
  wizSelectAll: $('#wiz-select-all'),
  wizStep1Hint: $('#wiz-step1-hint'),
  wizSizeNote: $('#wiz-size-note'),
  wizStartScan: $('#wiz-start-scan'),
  wizClose: $('#wiz-close'),
  wizScanModel: $('#wiz-scan-model'),
  wizScanEffort: $('#wiz-scan-effort'),
  wizImportAdd: $('#wiz-import-add'),
  wizImportDeep: $('#wiz-import-deep'),
  wizImportPaste: $('#wiz-import-paste'),
  wizImportPasteAdd: $('#wiz-import-paste-add'),
  wizImportHint: $('#wiz-import-hint'),
  wizImportList: $('#wiz-import-list'),

  viewerCard: $('#viewer-card'),
  viewerTitle: $('#viewer-title'),
  viewerFull: $('#viewer-full'),
  viewer: $('#viewer'),
  viewerClose: $('#viewer-close'),

  settingsRoot: $('#settingsRoot'),
  displayNameRow: $('#displayNameRow'),
  displayName: $('#displayName'),
  screensaverOn: $('#screensaverOn'),
  screensaverAfter: $('#screensaverAfter'),
  screensaverAfterRow: $('#screensaverAfterRow'),
  settingsProjectsRoot: $('#settingsProjectsRoot'),
  settingsProjectsRootBrowse: $('#settingsProjectsRootBrowse'),
  settingsSave: $('#settingsSave'),
  settingsReset: $('#settingsReset'),

  budgetReadout: $('#budgetReadout'),
  budgetPerPipeline: $('#budgetPerPipeline'),
  budgetTotal: $('#budgetTotal'),
  budgetResetPeriod: $('#budgetResetPeriod'),
  budgetHumanRate: $('#budgetHumanRate'),
  budgetLimitResume: $('#budgetLimitResume'),
  budgetSave: $('#budgetSave'),
  budgetReset: $('#budgetReset'),
  teamCapsReadout: $('#teamCapsReadout'),
  policyLine: $('#policyLine'),
  mcpRunsField: $('#mcpRunsField'),
  mcpRunsLabel: $('#mcpRunsLabel'),
  mcpRunsPop: $('#mcpRunsPop'),
  tpBody: $('#tp-body'),
  tpScope: $('#tp-scope'),
  tpSync: $('#tp-sync'),

  agentsList: $('#agents-list'),
  agentsMsg: $('#agents-msg'),
  scriptsHost: $('#scripts-host'),
  scriptsMsg: $('#scripts-msg'),

  projectsList: $('#projects-list'),
  projectsSyncAll: Object.assign(document.createElement('button'), { type: 'button', id: 'projects-sync-all', className: 'btn btn-quiet btn-sm', hidden: true, textContent: 'Sync all' }),
  projectsMsg: $('#projects-msg'),
  projectAddBtn: $('#project-add-btn'),
  projShell: $('#proj-shell'),
  projDetail: $('#proj-detail'),

  confirmModal: $('#confirm-modal'),
  confirmTitle: $('#confirm-title'),
  confirmMessage: $('#confirm-message'),
  confirmOk: $('#confirm-ok'),
  confirmCancel: $('#confirm-cancel'),
  confirmFields: $('#confirm-fields'),
  confirmCheckboxWrap: $('#confirm-checkbox-wrap'),
  confirmCheckbox: $('#confirm-checkbox'),
  confirmCheckboxLabel: $('#confirm-checkbox-label'),

  scanModelModal: $('#scan-model-modal'),
  scanModelTitle: $('#scan-model-title'),
  scanModelMessage: $('#scan-model-message'),
  scanModelOk: $('#scan-model-ok'),
  scanModelCancel: $('#scan-model-cancel'),
  scanModelClear: $('#scan-model-clear'),

  projectGitModal: $('#project-git-modal'),
  projGitTitle: $('#proj-git-title'),
  projGitLead: $('#proj-git-lead'),
  projGitUrl: $('#proj-git-url'),
  projGitUrlOpt: $('#proj-git-url-opt'),
  projGitMsg: $('#proj-git-msg'),
  projGitSave: $('#proj-git-save'),
  projGitCancel: $('#proj-git-cancel'),

  projectAddModal: $('#project-add-modal'),
  projAddName: $('#proj-add-name'),
  projAddPath: $('#proj-add-path'),
  projAddBrowse: $('#proj-add-browse'),
  projAddBrowseMany: $('#proj-add-browse-many'),
  projAddSave: $('#proj-add-save'),
  projAddCancel: $('#proj-add-cancel'),
  projAddMsg: $('#proj-add-msg'),
  projAddTabs: $('#proj-add-tabs'),
  projAddFolderPane: $('#proj-add-folder-pane'),
  projAddClonePane: $('#proj-add-clone-pane'),
  projAddNameField: $('#proj-add-name-field'),
  projAddNewPane: $('#proj-add-new-pane'),
  projAddLocation: $('#proj-add-location'),
  projAddDetect: $('#proj-add-detect'),
  projAddNote: $('#proj-add-note'),
  projAddRoot: $('#proj-add-root'),
  projAddGitRow: $('#proj-add-git-row'),
  projAddSourceBranchField: $('#proj-add-source-branch-field'),
  projAddSourceBranch: $('#proj-add-source-branch'),
  projAddFixedBranch: $('#proj-add-fixed-branch'),
  projAddGit: $('#proj-add-git'),
  projCloneUrl: $('#proj-clone-url'),
  projCloneBranch: $('#proj-clone-branch'),
  projCloneName: $('#proj-clone-name'),
  projectBulkModal: $('#project-bulk-modal'),
  projBulkTitle: $('#proj-bulk-title'),
  projBulkClose: $('#proj-bulk-close'),
  projBulkList: $('#proj-bulk-list'),
  projBulkMsg: $('#proj-bulk-msg'),
  projBulkSave: $('#proj-bulk-save'),

  agwName: $('#agw-name'),
  agwPurpose: $('#agw-purpose'),
  agwDetails: $('#agw-details'),
  agwBefore: $('#agw-before'),
  agwAfter: $('#agw-after'),
  agwOwnToggle: $('#agw-own-md-toggle'),
  agwOwnPane: $('#agw-own-md-pane'),
  agwOwnMd: $('#agw-own-md'),
  agwStart: $('#agw-start'),
  agwStatus: $('#agw-status'),
  agwAbort: $('#agw-abort'),
  agwStep1Hint: $('#agw-step1-hint'),
  agwMsg: $('#agw-msg'),
  agwSave: $('#agw-save'),
  agwRegen: $('#agw-regen'),
  agwClose: $('#agw-close'),

  pluginsMsg: $('#plugins-msg'),
  pluginModal: $('#plugin-modal'),
  pluginModalTitle: $('#plugin-modal-title'),
  pluginModalBody: $('#plugin-modal-body'),
  pluginModalActions: $('#plugin-modal-actions'),
  pluginModalClose: $('#plugin-modal-close'),

  chatSettingsHost: $('#chat-settings-host'),
  chatSettingsSave: $('#chatSettingsSave'),
  settingsTabs: $('#settings-tabs'),

  aboutVersion: $('#aboutVersion'),
  aboutUpdateCheck: $('#aboutUpdateCheck'), aboutCheckNow: $('#aboutCheckNow'), sideUpdate: $('#side-update'),
  aboutRepoLink: $('#aboutRepoLink'),

  guardrailsList: $('#guardrails-list'),
  guardrailsMsg: $('#guardrails-msg'),
  guardrailCreateBtn: $('#guardrail-create-btn'),

  memoryHost: $('#memory-host'),

  flagsHost: $('#flags-host'),
  flagsMsg: $('#flags-msg'),
  flagsReset: $('#flags-reset'),

  modelsList: $('#models-list'),
  modelPanelHost: $('#model-panel-host'),
  modelsMsg: $('#models-msg'),
  modelsJobsMsg: $('#models-jobs-msg'),
  jobsRoot: $('#jobs-root'),
  providersList: $('#providers-list'),
  providersMsg: $('#providers-msg'),
  modelEditorModal: $('#model-editor-modal'),
  modelEditorHost: $('#mv-editor-host'),
  modelCreateBtn: $('#model-create-btn'),
  modelsMoreBtn: $('#models-more-btn'),

  statsBody: $('#stats-body'),
  statsRange: $('#stats-range'),

  reportModal: $('#report-modal'),
  reportClose: $('#report-close'),
  reportReason: $('#report-reason'),
  reportExpectation: $('#report-expectation'),
  reportOptins: $('#report-optins'),
  reportPreview: $('#report-preview'),
  reportCopy: $('#report-copy'),
  reportDownload: $('#report-download'),
  reportIssue: $('#report-issue'),
  reportCreate: $('#report-create-issue'),
  reportFiled: $('#report-filed'),
};

const runStore = createRunStore({
  deps: {
    state, parseHash, localStorage, inRunsView,
    applyServerStatus: (...a) => applyServerStatus(...a), alertRun: (...a) => alertRun(...a), renderPipelineTabs: (...a) => renderPipelineTabs(...a),
    updateNavCounts: (...a) => updateNavCounts(...a), replaceRoute: (...a) => replaceRoute(...a), runDetailParts: (...a) => runDetailParts(...a),
    rdHash: (...a) => rdHash(...a), scheduleRunsPaint: (...a) => scheduleRunsPaint(...a),
    get alerts() { return alerts; }, get runDetailState() { return livePage.runDetailState; },
  },
});
const {
  runs, runStartedAts, makeRun, upsertRun, dropSupersededPaused, dropParkedRuns, supersedesParkedCopy, loadIdSet, acknowledged, lingering,
  persistIdSet, markLingering, acknowledgeRun,
} = runStore;

let sideResize = null;
const chatPage = createChatPage({
  deps: {
    state, router, localStorage, loadAskMarkdown, diffHljsLoader, pinpoint, runs,
    promptModal: (...a) => promptModal(...a), openShipItFor: (...a) => openShipItFor(...a), addProjectFlow: (...a) => addProjectFlow(...a),
    confirmModal: (...a) => confirmModal(...a), openNewPipeline: (...a) => openNewPipeline(...a),
    openWorkflowFromAsk: (...a) => openWorkflowFromAsk(...a), askComposerActions: (...a) => askComposerActions(...a),
    openEngineSetup: (...a) => openEngineSetup(...a), addModelOn: (...a) => addModelOn(...a), parseHash: (...a) => parseHash(...a),
    rdHash: (...a) => rdHash(...a), showView: (...a) => showView(...a), currentView: (...a) => currentView(...a),
    goRunsList: (...a) => goRunsList(...a), usePresetOnNewRun: (...a) => usePresetOnNewRun(...a), designNavigate: (...a) => designNavigate(...a),
    openReadinessSettings: (...a) => openReadinessSettings(...a), loadPresets: (...a) => loadPresets(...a),
    presetTargetNow: (...a) => presetTargetNow(...a), liveRuns: (...a) => liveRuns(...a), cmpTabRuns: (...a) => cmpTabRuns(...a),
    runsGroupFor: (...a) => runsGroupFor(...a), listWorkflows: (...a) => listWorkflows(...a),
    openRunArtifactPopup: (...a) => openRunArtifactPopup(...a), downloadRunArtifact: (...a) => downloadRunArtifact(...a),
    artifactViewerDeps: (...a) => artifactViewerDeps(...a), detailTabsOf: (...a) => detailTabsOf(...a),
    runDetailParts: (...a) => runDetailParts(...a), projectByKey: (...a) => projectByKey(...a),
    selectedProjectPath: (...a) => selectedProjectPath(...a), workspaceById: (...a) => workspaceById(...a),
    historyKeyForRun: (...a) => historyKeyForRun(...a), renderQpanel: (...a) => renderQpanel(...a), setPanelBusy: (...a) => setPanelBusy(...a),
    paintQpanelDeadline: (...a) => paintQpanelDeadline(...a), askHeading: (...a) => askHeading(...a), pauseRun: (...a) => pauseRun(...a),
    resumeRunFromCard: (...a) => resumeRunFromCard(...a), resumePipeline: (...a) => resumePipeline(...a),
    openStopModal: (...a) => openStopModal(...a), stepPost: (...a) => stepPost(...a), prHostAvailable: (...a) => prHostAvailable(...a),
    folderApplyFlow: (...a) => folderApplyFlow(...a), withWorkspaces: (...a) => withWorkspaces(...a),
    repaintOpenRunGroupLine: (...a) => repaintOpenRunGroupLine(...a), groupHomeOf: (...a) => groupHomeOf(...a), memoFor: (...a) => memoFor(...a),
    groupAction: (...a) => groupAction(...a), runAction: (...a) => runAction(...a), runDecorFor: (...a) => runDecorFor(...a),
    rdElapsedMs: (...a) => rdElapsedMs(...a), graphModelLabel: (...a) => graphModelLabel(...a),
    applySidebarCollapsed: (...a) => applySidebarCollapsed(...a), repaintNavMode: (...a) => repaintNavMode(...a),
    closeSideNav: () => setMobileNavOpen(false), toggleSideRail: () => toggleSideRail(), revealSideList: () => revealSideList(),
    syncSideQuick: () => sideQuick().sync(),
    get designStudio() { return designStudio; }, get designChatHost() { return designChatHost; }, get toolPanel() { return toolPanel; },
    get historyCache() { return historyCache; }, get frameVerdicts() { return frameVerdicts; }, get runDetailState() { return livePage.runDetailState; },
    get historyDetail() { return historyDetail; }, get tpState() { return tpState; }, get tmState() { return tmState; },
    get CHAT_QPANELS() { return CHAT_QPANELS; }, get schedulesView() { return schedulesView; }, get mobileNavOpen() { return mobileNavOpen; },
    set wfvReturn(v) { wfvReturn = v; }, set routeChainsSettled(v) { sharedHead.routeChainsSettled = v; },
  },
});
const {
  openChat, enterChatView, syncAskSide, chatDeps, latestPipelineRun, pokeAskRuns, chatLiveRun, chatReleaseQuestion, chatPaintQuestion,
  setPreviewPortGate, setChatSummariesPref, setChatLinksPref, askAboutDiffComment, paintAskSideCover, loadHomePins, homePinned, toggleHomePin,
  chatRunControls, toolPickToChat, askRunStore, openChatFile, toolPageContext,
} = chatPage;

const runsPage = createRunsView({
  host: el,
  deps: {
    state, localStorage, chatDeps, router, inRunsView,
    loadRunGroups: (...a) => loadRunGroups(...a), forgetRemovedRuns: (...a) => forgetRemovedRuns(...a),
    reloadRunsHistory: (...a) => reloadRunsHistory(...a), dropParkedRuns: (...a) => dropParkedRuns(...a), persistIdSet: (...a) => persistIdSet(...a),
    confirmModal: (...a) => confirmModal(...a), runAction: (...a) => runAction(...a), goRunsList: (...a) => goRunsList(...a),
    activeNodes: (...a) => activeNodes(...a), runDecorFor: (...a) => runDecorFor(...a), personShown: (...a) => personShown(...a),
    prStateOf: (...a) => prStateOf(...a), hasWsMembers: (...a) => hasWsMembers(...a), limitRowNote: (...a) => limitRowNote(...a),
    isLingering: (...a) => isLingering(...a), latestPipelineRun: (...a) => latestPipelineRun(...a), rdModelRun: (...a) => rdModelRun(...a),
    glancePrInput: (...a) => glancePrInput(...a), rdHistoryRecord: (...a) => rdHistoryRecord(...a), rdFolderChanges: (...a) => rdFolderChanges(...a),
    loadIdSet: (...a) => loadIdSet(...a), loadHistoryArchived: (...a) => loadHistoryArchived(...a), pipelineTabRuns: (...a) => pipelineTabRuns(...a),
    scheduleGroupPagePaint: (...a) => scheduleGroupPagePaint(...a), loadHistoryView: (...a) => loadHistoryView(...a), historyRowsEdited: (...a) => historyRowsEdited(...a),
    scrollToQuestions: (...a) => scrollToQuestions(...a), setRdMode: (...a) => setRdMode(...a), historyPeople: (...a) => historyPeople(...a),
    loadAllTagDims: (...a) => loadAllTagDims(...a), pageEscapeYields: (...a) => pageEscapeYields(...a),
    destroyGraphMounts: (...a) => destroyGraphMounts(...a),
    get toolPanel() { return toolPanel; }, get histDetailState() { return historyDetail.histDetailState; }, get historyCache() { return historyCache; },
    get runs() { return runs; }, get BASE_PR_FINAL() { return BASE_PR_FINAL; }, get schedulesView() { return schedulesView; },
    get conn() { return conn; }, get viewer() { return viewer; }, get SCHEDULED_GROUP_WINDOW_MS() { return SCHEDULED_GROUP_WINDOW_MS; },
    get askPanel() { return chatPage.askPanel; }, get GROUP_PAGE() { return GROUP_PAGE; }, get runDetailState() { return livePage.runDetailState; },
    get wantQuestionsFor() { return livePage.wantQuestionsFor; }, set wantQuestionsFor(v) { livePage.wantQuestionsFor = v; },
  },
});
const {
  runBulkAction, openAddToGroup, runItems, memoFor, runsGroupFor, runsLiveItem, storedPrOf, histOf, runsGroupItems, histRun, runsHistItems, runsUi,
  paintRunsList, scheduleRunsPaint, setRunsView, applyLabelsLocally, runsListOwnsEscape, openGroupMoreMenu, openRunsForProject, openRunsSelected,
  runsLayout, holdRunsAnim, measureRunsLayout, syncRunsPane, focusRunsRow, releaseRunsList, runsSlide,
} = runsPage;

const historyDetail = createHistoryDetail({
  host: el,
  deps: {
    hdMarkdown, state, MAX_LOG_LINES,
    bindMarkdownReady: (...a) => bindMarkdownReady(...a), pageMarkdown: (...a) => pageMarkdown(...a),
    buildHdTask: (...a) => buildHdTask(...a), detailTabsOf: (...a) => detailTabsOf(...a), initDetailTabs: (...a) => initDetailTabs(...a),
    buildHdDiff: (...a) => buildHdDiff(...a), personShown: (...a) => personShown(...a), personLabel: (...a) => personLabel(...a),
    buildHdActions: (...a) => buildHdActions(...a), buildChangesTab: (...a) => buildChangesTab(...a),
    buildMemberChanges: (...a) => buildMemberChanges(...a), hdFolderMembers: (...a) => hdFolderMembers(...a),
    memberChangesTotal: (...a) => memberChangesTotal(...a),
    buildHdArtifacts: (...a) => buildHdArtifacts(...a), paintAwayAnswers: (...a) => paintAwayAnswers(...a),
    paintHdSavePreset: (...a) => paintHdSavePreset(...a), paintHdPublish: (...a) => paintHdPublish(...a),
    scheduleLimitResume: (...a) => scheduleLimitResume(...a), repaintLimitNotices: (...a) => repaintLimitNotices(...a),
    upsertRun: (...a) => upsertRun(...a), memoFor: (...a) => memoFor(...a), histRun: (...a) => histRun(...a),
    paintRunsList: (...a) => paintRunsList(...a), readLastRun: (...a) => readLastRun(...a), forgetLastRun: (...a) => forgetLastRun(...a),
    pickResumeModel: (...a) => pickResumeModel(...a), resumePipelineOnEngine: (...a) => resumePipelineOnEngine(...a),
    dropHistoryRun: (...a) => dropHistoryRun(...a), dropArchivedRun: (...a) => dropArchivedRun(...a),
    loadHistoryView: (...a) => loadHistoryView(...a), confirmModal: (...a) => confirmModal(...a), alertRun: (...a) => alertRun(...a),
    pauseRun: (...a) => pauseRun(...a), showResumePending: (...a) => showResumePending(...a),
    seedResumedLog: (...a) => seedResumedLog(...a), postResume: (...a) => postResume(...a), resumeAsks: (...a) => resumeAsks(...a),
    settleFinishedParkedCopy: (...a) => settleFinishedParkedCopy(...a), openStopModal: (...a) => openStopModal(...a),
    paintHistory: (...a) => paintHistory(...a), openReportModal: (...a) => openReportModal(...a), hideViewer: (...a) => hideViewer(...a),
    latestPipelineRun: (...a) => latestPipelineRun(...a), runAction: (...a) => runAction(...a), renderRunningView: (...a) => renderRunningView(...a),
    leaveSavedRun: (...a) => leaveSavedRun(...a), landOnResumedRun: (...a) => landOnResumedRun(...a), rdModelRun: (...a) => rdModelRun(...a),
    withPrWatch: (...a) => withPrWatch(...a), updateNavCounts: (...a) => updateNavCounts(...a), readyFor: (...a) => readyFor(...a),
    paintRerunCarrier: (...a) => paintRerunCarrier(...a), runLiveHere: (...a) => runLiveHere(...a), paintLimitItem: (...a) => paintLimitItem(...a),
    paintResumeEngineItems: (...a) => paintResumeEngineItems(...a),
    personChip: (...a) => personChip(...a), paintMemberBars: (...a) => paintMemberBars(...a), groupHomeOf: (...a) => groupHomeOf(...a),
    paintAutoBadge: (...a) => paintAutoBadge(...a), openRunArtifact: (...a) => openRunArtifact(...a), paintGroupLine: (...a) => paintGroupLine(...a),
    paintActionsRowValue: (...a) => paintActionsRowValue(...a),
    nowModelLabels: (...a) => nowModelLabels(...a), paintHdHead: (...a) => paintHdHead(...a), repaintRunNeed: (...a) => repaintRunNeed(...a),
    openShipItModal: (...a) => openShipItModal(...a), histPrEligible: (...a) => histPrEligible(...a), paintHdPush: (...a) => paintHdPush(...a),
    historyRowsEdited: (...a) => historyRowsEdited(...a), writeHistoryCache: (...a) => writeHistoryCache(...a),
    actionsRunUrl: (...a) => actionsRunUrl(...a), refreshActionsModel: (...a) => refreshActionsModel(...a),
    rdRepaintOpenGlance: (...a) => rdRepaintOpenGlance(...a), showViewer: (...a) => showViewer(...a), pokeAskRuns: (...a) => pokeAskRuns(...a),
    appendLogRec: (...a) => appendLogRec(...a), buildLogFilterBar: (...a) => buildLogFilterBar(...a), runsLayout: (...a) => runsLayout(...a),
    closeShipItModal: (...a) => closeShipItModal(...a), rememberRun: (...a) => rememberRun(...a), destroyActionsIn: (...a) => destroyActionsIn(...a),
    paintActionsHeaders: (...a) => paintActionsHeaders(...a), destroyGraphMounts: (...a) => destroyGraphMounts(...a),
    backToRunsList: (...a) => backToRunsList(...a), watchPageTitle: (...a) => watchPageTitle(...a),
    forgetNoRunChats: (...a) => forgetNoRunChats(...a), focusRunsRow: (...a) => focusRunsRow(...a), closeStopModal: (...a) => closeStopModal(...a),
    closeReportModal: (...a) => closeReportModal(...a), histCanShip: (...a) => histCanShip(...a),
    loadHistoryArchived: (...a) => loadHistoryArchived(...a), graphModelLabel: (...a) => graphModelLabel(...a),
    paintGraphFor: (...a) => paintGraphFor(...a),
    get RD_WORKFLOW_ICON() { return RD_WORKFLOW_ICON; }, get renderAgentsTab() { return renderAgentsTab; }, get sessionsTab() { return sessionsTab; },
    get runPages() { return runPages; }, get toolPanel() { return toolPanel; }, get runs() { return runs; },
    get historyCache() { return historyCache; }, get alerts() { return alerts; }, get budgetState() { return budgetState; },
    get COST_OVERRIDE_CONFIRM() { return COST_OVERRIDE_CONFIRM; }, get shipIt() { return shipIt; }, get runsSlide() { return runsSlide; },
    get wfvTests() { return wfvTests; }, get diffTab() { return diffTab; }, get askPanel() { return chatPage.askPanel; },
  },
});
const {
  buildHdOverview, buildHdClarify, refreshHistResumeGating, histCostOverride, hdPipelineRun, hdLiveRun, hdModelRun, resumePipeline, archiveRunFlow,
  paintHdGlance, hdShownStatus, paintHdLive, paintHdHeaderMeta, baseCheckItem, baseCheckReady, paintHdBase, hdBaseNeedsLine, hdBaseMsgs, hdBaseAction,
  hdShowsRun, paintWsMergePills, paintHdPr, mergeBackHolderName, mergeBackText, discardRetainedWorktree, applyRetainedFlow, paintFolderBars,
  folderApplyFlow, folderDiscardFlow, releaseCheckoutFlow, loadLiveLogs, hdScreenHash, hdGoDetails, setHdMode, routeHistoryDetail, closeHistDetail,
  hdCurrentRecord, refreshHdFromRow,
} = historyDetail;

const runToPreset = createRunToPreset({
  deps: {
    state,
    rerunRun: (...a) => rerunRun(...a), presetTargetNames: (...a) => presetTargetNames(...a), paintPresetMenu: (...a) => paintPresetMenu(...a),
    loadPresets: (...a) => loadPresets(...a), promptModal: (...a) => promptModal(...a),
    get histDetailState() { return historyDetail.histDetailState; }, get runs() { return runs; },
  },
});
const { paintRunSavePreset, paintHdSavePreset, paintRerunCarrier, runLiveHere } = runToPreset;

const costPopover = createCostPopover();

const publishDialog = createPublishDialog({
  deps: {
    hdCurrentRecord: (...a) => hdCurrentRecord(...a), hdRunOf: (...a) => hdRunOf(...a), paintHdHead: (...a) => paintHdHead(...a),
  },
});
const { paintHdPublish, openPublishModal } = publishDialog;

const shipItGroup = createShipItGroup({
  deps: {
    state,
    hdShowsRun: (...a) => hdShowsRun(...a), baseCheckReady: (...a) => baseCheckReady(...a), paintHdBase: (...a) => paintHdBase(...a),
    baseCheckStale: (...a) => baseCheckStale(...a), baseAutoCheck: (...a) => baseAutoCheck(...a), patchHistoryPr: (...a) => patchHistoryPr(...a),
    setShipItLabel: (...a) => setShipItLabel(...a), resetShipItDesc: (...a) => resetShipItDesc(...a), loadRunGroups: (...a) => loadRunGroups(...a),
    paintGroupPageNow: (...a) => paintGroupPageNow(...a),
    paintWsMergePills: (...a) => paintWsMergePills(...a), historyRowsEdited: (...a) => historyRowsEdited(...a),
    get histDetailState() { return historyDetail.histDetailState; }, get shipIt() { return shipIt; }, get schedulesView() { return schedulesView; },
  },
});
const { shipItBaseRecheck, groupShip, openShipItWsModal } = shipItGroup;

const shipIt = createShipIt({
  deps: {
    setMdEditMode: (...a) => setMdEditMode(...a), histCanShip: (...a) => histCanShip(...a),
    loadHistoryView: (...a) => loadHistoryView(...a), historyDetailUrl: (...a) => historyDetailUrl(...a),
    patchHistoryPr: (...a) => patchHistoryPr(...a), confirmModal: (...a) => confirmModal(...a), paintShipItTry: (...a) => paintShipItTry(...a),
    setMergePill: (...a) => setMergePill(...a), mergePillOwner: (...a) => mergePillOwner(...a),
    scheduleMergeRecheck: (...a) => scheduleMergeRecheck(...a), shipItBaseRecheck: (...a) => shipItBaseRecheck(...a),
    hdShowsRun: (...a) => hdShowsRun(...a), openShipItWsModal: (...a) => openShipItWsModal(...a),
    paintHdSavePreset: (...a) => paintHdSavePreset(...a), paintHdAfter: (...a) => paintHdAfter(...a), paintHdPr: (...a) => paintHdPr(...a),
    paintHdHeaderMeta: (...a) => paintHdHeaderMeta(...a),
    get historyCache() { return historyCache; }, get histDetailState() { return historyDetail.histDetailState; },
  },
});
const { closeShipItModal, setShipItLabel, resetShipItDesc, openShipItFor, openShipItModal } = shipIt;

const prEligible = createPrEligible({
  deps: {
    state,
    rdRepaintOpenGlance: (...a) => rdRepaintOpenGlance(...a),
    paintHdGlance: (...a) => paintHdGlance(...a), paintHdSavePreset: (...a) => paintHdSavePreset(...a), paintHdAfter: (...a) => paintHdAfter(...a),
    paintHdPr: (...a) => paintHdPr(...a), paintHdPublish: (...a) => paintHdPublish(...a), paintHdHeaderMeta: (...a) => paintHdHeaderMeta(...a),
    paintHdBase: (...a) => paintHdBase(...a),
    get syncBar() { return syncBar; }, get askPanel() { return chatPage.askPanel; }, get histDetailState() { return historyDetail.histDetailState; },
  },
});
const { prHostAvailable, recHasNoRemote, histPrEligible, histCanShip, paintHdPush, pushSourceFlow, hdSyncPr } = prEligible;

const liveTabs = createLiveTabs({
  deps: {
    paintRdGraph: (...a) => paintRdGraph(...a), ensureRdTabs: (...a) => ensureRdTabs(...a), rdOpenRun: (...a) => rdOpenRun(...a),
    paintNightDecisions: (...a) => paintNightDecisions(...a), paintRdGlance: (...a) => paintRdGlance(...a),
    hdAwayOthers: (...a) => hdAwayOthers(...a), buildHdClarify: (...a) => buildHdClarify(...a), historyKeyForRun: (...a) => historyKeyForRun(...a),
    runStatusMeta: (...a) => runStatusMeta(...a), personLabel: (...a) => personLabel(...a), modelById: (...a) => modelById(...a),
    runTaskCard: (...a) => runTaskCard(...a), paintTaskTab: (...a) => paintTaskTab(...a), adoptRunCard: (...a) => adoptRunCard(...a),
    get runPages() { return runPages; }, get runDetailState() { return livePage.runDetailState; },
  },
});
const { buildRdWorkflow, rdLoadData, buildRdQa, rdStateCopy, buildRdTask, buildRdOverview } = liveTabs;

const limitPanel = createLimitPanel({
  deps: {
    postResumeTicket: (...a) => postResumeTicket(...a),
    paintHdLive: (...a) => paintHdLive(...a), repaintRunNeed: (...a) => repaintRunNeed(...a),
    get schedulesView() { return schedulesView; }, get runs() { return runs; }, get histDetailState() { return historyDetail.histDetailState; },
    get runDetailState() { return livePage.runDetailState; },
  },
});
const {
  limitModelOf, limitRowNote, paintLimitNotice, scheduleLimitResume, ensureLimitTick, repaintLimitNotices, paintLimitItem, paintRdLimitItem,
} = limitPanel;

const taskTab = createTaskTab({
  deps: {
    bindMarkdown: (...a) => bindMarkdown(...a), bindMarkdownReady: (...a) => bindMarkdownReady(...a),
    openRunArtifactPopup: (...a) => openRunArtifactPopup(...a),
  },
});
const { runTaskCard, paintTaskTab, buildHdTask } = taskTab;

const detailTabs = createDetailTabs();
const { detailTabsOf, initDetailTabs, relayoutDetailTabs } = detailTabs;

const groupPane = createGroupPane({
  host: el,
  deps: {
    state, currentView,
    pokeAskRuns: (...a) => pokeAskRuns(...a), scheduleRunsPaint: (...a) => scheduleRunsPaint(...a),
    repaintOpenRunGroupLine: (...a) => repaintOpenRunGroupLine(...a), updateNavCounts: (...a) => updateNavCounts(...a),
    backToRunsList: (...a) => backToRunsList(...a), withWorkspaces: (...a) => withWorkspaces(...a), readLastRun: (...a) => readLastRun(...a),
    forgetLastRun: (...a) => forgetLastRun(...a), histOf: (...a) => histOf(...a), runsGroupItems: (...a) => runsGroupItems(...a),
    focusGroupHead: (...a) => focusGroupHead(...a), openGroupMoreMenu: (...a) => openGroupMoreMenu(...a),
    answerLabelOf: (...a) => answerLabelOf(...a), openGroupPrMenu: (...a) => openGroupPrMenu(...a),
    postAnswer: (...a) => postAnswer(...a), chatLiveRun: (...a) => chatLiveRun(...a), chatReleaseQuestion: (...a) => chatReleaseQuestion(...a),
    chatPaintQuestion: (...a) => chatPaintQuestion(...a), runBulkAction: (...a) => runBulkAction(...a), groupShip: (...a) => groupShip(...a),
    runAction: (...a) => runAction(...a), paintAwayAnswers: (...a) => paintAwayAnswers(...a), rememberRun: (...a) => rememberRun(...a),
    runsLayout: (...a) => runsLayout(...a), syncRunsPane: (...a) => syncRunsPane(...a), holdRunsAnim: (...a) => holdRunsAnim(...a),
    releaseRunsList: (...a) => releaseRunsList(...a),
    get schedulesView() { return schedulesView; }, get runs() { return runs; },
  },
});
const { GROUP_PAGE, loadRunGroups, paintGroupPageNow, scheduleGroupPagePaint, groupAction, openGroupPane, closeGroupPane } = groupPane;

const lastRun = createLastRun({
  deps: {
    localStorage,
    savedRunStanding: (...a) => savedRunStanding(...a), parseHistDetailParam: (...a) => parseHistDetailParam(...a),
    replaceRoute: (...a) => replaceRoute(...a), historyKeyForRun: (...a) => historyKeyForRun(...a),
    get runStore() { return runStore; }, get runs() { return runs; }, get runsUi() { return runsUi; },
  },
});
const { rememberRun, readLastRun, forgetLastRun, forgetRemovedRuns, reconcileLastRun, rememberedRunHash, rememberOpenRun, noteLastRun } = lastRun;

const workspacesPage = createWorkspacesView({
  host: el,
  deps: {
    state, hdMarkdown, localStorage, router, parseHash, showView, currentView,
    bindMarkdown: (...a) => bindMarkdown(...a), bindMarkdownReady: (...a) => bindMarkdownReady(...a), projectByKey: (...a) => projectByKey(...a),
    paintPdBranchCards: (...a) => paintPdBranchCards(...a), refreshSyncChips: (...a) => refreshSyncChips(...a),
    paintWsPolicyLines: (...a) => paintWsPolicyLines(...a), loadTmScopes: (...a) => loadTmScopes(...a), pluginModal: (...a) => pluginModal(...a),
    cancelPluginModal: (...a) => cancelPluginModal(...a), closePluginModal: (...a) => closePluginModal(...a),
    openTmEnableDialog: (...a) => openTmEnableDialog(...a), addProjectFlow: (...a) => addProjectFlow(...a),
    scanEngineAsk: (...a) => scanEngineAsk(...a), confirmModal: (...a) => confirmModal(...a), openFolderBrowser: (...a) => openFolderBrowser(...a),
    loadProjects: (...a) => loadProjects(...a), renderProjectOptions: (...a) => renderProjectOptions(...a),
    showClaudeSignedOut: (...a) => showClaudeSignedOut(...a), beginRun: (...a) => beginRun(...a), setRunTarget: (...a) => setRunTarget(...a),
    paintSyncChips: (...a) => paintSyncChips(...a), syncCheckedNodes: (...a) => syncCheckedNodes(...a), peekTmScopes: (...a) => peekTmScopes(...a),
    buildWdActions: (...a) => buildWdActions(...a), buildWdAutomations: (...a) => buildWdAutomations(...a),
    initDetailTabs: (...a) => initDetailTabs(...a), detailTabsOf: (...a) => detailTabsOf(...a),
    openWsPolicyHomeSheet: (...a) => openWsPolicyHomeSheet(...a), loadOnboarding: (...a) => loadOnboarding(...a),
    startGuide: (...a) => startGuide(...a),
    get tpCache() { return tpCache; }, get runs() { return runs; }, get claudeSignedOutHints() { return claudeSignedOutHints; },
    get askPanel() { return chatPage.askPanel; },
    get wsPolicyRouteResults() { return wsPolicyRouteResults; }, get gs() { return gs; }, get howItWorks() { return howItWorks; },
  },
});
const {
  wsRescans, subscribeRescan, pokeWsRescanRun, resumeWsRescan, endWsRescan, setMdEditMode, resetWizard, enterWizard, renderWizardImports,
  importWizardPaths, renderWizardProjects, startWizardScan, loadWorkspaces, setWsMsg, renderWorkspaces, wsTableOpen, paintWsMetricsRows,
  workspaceById, loadWorkspacesView, refreshWorkspacesPage, routeWsDetail, closeWsDetail,
} = workspacesPage;

const projectsPage = createProjectsView({
  host: el,
  deps: {
    state, localStorage, router, parseHash, showView,
    openPolicyEnableDialog: (...a) => openPolicyEnableDialog(...a), ensureHistoryLoaded: (...a) => ensureHistoryLoaded(...a),
    confirmModal: (...a) => confirmModal(...a),
    renderProjectOptions: (...a) => renderProjectOptions(...a), setRunTarget: (...a) => setRunTarget(...a),
    workspaceById: (...a) => workspaceById(...a), paintProjectCells: (...a) => paintProjectCells(...a),
    openTmEnableDialog: (...a) => openTmEnableDialog(...a), buildPdActions: (...a) => buildPdActions(...a),
    histDetailParam: (...a) => histDetailParam(...a), projectRunsLine: (...a) => projectRunsLine(...a),
    histStatusMeta: (...a) => histStatusMeta(...a), detailTabsOf: (...a) => detailTabsOf(...a), initDetailTabs: (...a) => initDetailTabs(...a),
    openRunsForProject: (...a) => openRunsForProject(...a), buildPdAutomations: (...a) => buildPdAutomations(...a),
    projectSyncPrefs: (...a) => projectSyncPrefs(...a), openFolderBrowser: (...a) => openFolderBrowser(...a),
    loadProjects: (...a) => loadProjects(...a),
    get toolPanel() { return toolPanel; }, get tmCache() { return tmCache; }, get awayCard() { return awayCard; },
    get historyCache() { return historyCache; }, get runs() { return runs; }, get wsDetail() { return workspacesPage.wsDetail; },
    get OUTCOME_ICONS() { return OUTCOME_ICONS; }, get wsTableOpen() { return wsTableOpen; },
  },
});
const {
  projectPage, paintPdTeam, projectByKey, projectHistoryRows, routeProjectDetail, leaveProjDetail, closeProjDetail, paintPdBranchCards,
  refreshProjOverview, deleteProject, refreshReadiness, openReadinessBreakdown, openReadinessSettings, syncBar, paintSyncChips, paintWsSyncItem,
  syncCheckedNodes, syncChipsWaiters, refreshSyncChips, addDialogs, openProjectGitModal, saveProjectGit, openProjectAddModal, setProjAddMode,
  onCloneJob, addProjectFlow, saveProjectAdd, openProjectBulkModal, saveProjectBulk, closeProjectBulkModal, setProjectsMsg, loadProjectsView,
  refreshProjectsPage, buildProjectRow, paintProjFilters, renderProjectsList,
} = projectsPage;

const policyPage = createPolicyView({
  host: el,
  deps: {
    localStorage, state,
    loadTmScopes: (...a) => loadTmScopes(...a), paintProjectCells: (...a) => paintProjectCells(...a), pluginModal: (...a) => pluginModal(...a),
    cancelPluginModal: (...a) => cancelPluginModal(...a), closePluginModal: (...a) => closePluginModal(...a),
    initDetailTabs: (...a) => initDetailTabs(...a), loadConfig: (...a) => loadConfig(...a),
    handlePolicyPluginClick: (...a) => handlePolicyPluginClick(...a),
    get wsDetail() { return workspacesPage.wsDetail; }, get pluginsViewMarketplaces() { return pluginsViewMarketplaces; },
    set pluginsViewMarketplaces(v) { pluginsViewMarketplaces = v; },
  },
});
const {
  tpCache, loadTpScopes, openPolicyEnableDialog, wsPolicyRouteResults, paintWsPolicyLines, openWsPolicyHomeSheet, tpState, loadTeamPolicyView,
  paintTeamCapsReadout,
} = policyPage;

const policyLine = createPolicyLine({
  host: el,
  deps: {
    state, currentView,
    selectedProjectPath: (...a) => selectedProjectPath(...a), updateGuardrailsHint: (...a) => updateGuardrailsHint(...a),
    promptModal: (...a) => promptModal(...a), confirmModal: (...a) => confirmModal(...a), resumeRunFromCard: (...a) => resumeRunFromCard(...a),
    get runs() { return runs; }, get tmState() { return tmState; },
  },
});
const {
  schedulePolicyLine, renderEngineMcpHint, renderMcpRuns, promptPastTeamCap, baseMovedConfirm, teamCapAsk, startTeamCapAsk, startAsks,
  confirmPastTeamCap, paintPooledBudgetTile,
} = policyLine;

const requiredPlugins = createRequiredPlugins({
  host: el,
  deps: {
    localStorage, currentView, parseHash,
    loadTpScopes: (...a) => loadTpScopes(...a), invalidateAgentCaches: (...a) => invalidateAgentCaches(...a),
    setPluginsMsg: (...a) => setPluginsMsg(...a), loadPluginsView: (...a) => loadPluginsView(...a),
    openInstallConsent: (...a) => openInstallConsent(...a), loadTeamPolicyView: (...a) => loadTeamPolicyView(...a),
    closePluginModal: (...a) => closePluginModal(...a), openPluginSettings: (...a) => openPluginSettings(...a),
    pluginModal: (...a) => pluginModal(...a), isGitMissing: (...a) => isGitMissing(...a), needsGitModal: (...a) => needsGitModal(...a),
    mcpTab: (...a) => mcpTab(...a),
    get pluginsViewMarketplaces() { return pluginsViewMarketplaces; }, get tpCache() { return tpCache; }, get tpState() { return tpState; },
  },
});
const { paintPluginsPolicy, handlePolicyPluginClick, openSetupChecklist, refreshMcpSurfaces } = requiredPlugins;

const resumeEngine = createResumeEngine({
  deps: {
    modelById: (...a) => modelById(...a), confirmModal: (...a) => confirmModal(...a), promptModal: (...a) => promptModal(...a),
    resumeRunFromCard: (...a) => resumeRunFromCard(...a), resumePipeline: (...a) => resumePipeline(...a),
    get runs() { return runs; },
  },
});
const { paintResumeEngineItems, pickResumeModel, engineRefusalRetry, scanEngineAsk, resumeRunOnEngine, resumePipelineOnEngine } = resumeEngine;

const metricsPage = createMetricsView({
  deps: {
    localStorage, currentView,
    storedChoice: (...a) => storedChoice(...a), loadAllTagDims: (...a) => loadAllTagDims(...a), downloadStatsCsv: (...a) => downloadStatsCsv(...a),
    paintPooledBudgetTile: (...a) => paintPooledBudgetTile(...a), storeChoice: (...a) => storeChoice(...a),
    bindChartTips: (...a) => bindChartTips(...a),
  },
});
const { tmCache, peekTmScopes, loadTmScopes, tmState, loadTeamMetricsView, applyTmTab, renderTeamMetrics } = metricsPage;

const settingsPage = createSettingsView({
  host: el,
  deps: {
    state, currentView, router,
    paintExecEnvStatus: (...a) => paintExecEnvStatus(...a), setPreviewPortGate: (...a) => setPreviewPortGate(...a),
    setChatSummariesPref: (...a) => setChatSummariesPref(...a), setChatLinksPref: (...a) => setChatLinksPref(...a),
    confirmModal: (...a) => confirmModal(...a), refreshBudget: (...a) => refreshBudget(...a), repaintJobs: (...a) => repaintJobs(...a),
    promptModal: (...a) => promptModal(...a), paintAwayMenuRow: (...a) => paintAwayMenuRow(...a), paintTheme: (...a) => paintTheme(...a), paintDisplayName: (...a) => paintDisplayName(...a),
    paintScreensaver: (...a) => paintScreensaver(...a), syncRunEngine: (...a) => syncRunEngine(...a),
    refreshVersionStatus: (...a) => refreshVersionStatus(...a), paintKeepAwakeRow: (...a) => paintKeepAwakeRow(...a),
    paintExtensionInstall: (...a) => paintExtensionInstall(...a), paintExtensionPairings: (...a) => paintExtensionPairings(...a),
    paintTeamCapsReadout: (...a) => paintTeamCapsReadout(...a), loadProjects: (...a) => loadProjects(...a), openSetup: (...a) => openSetup(...a),
    scanModelsFrom: (...a) => scanModelsFrom(...a), paintScanModelPickers: (...a) => paintScanModelPickers(...a),
    readScanModelPickers: (...a) => readScanModelPickers(...a), paintScanEffort: (...a) => paintScanEffort(...a),
    wireScanEngineChange: (...a) => wireScanEngineChange(...a), openFolderBrowser: (...a) => openFolderBrowser(...a),
    pickFolder: (...a) => pickFolder(...a), loadPresetsView: (...a) => loadPresetsView(...a),
    loadFlagsTab: (...a) => loadFlagsTab(...a), loadGuardrailsView: (...a) => loadGuardrailsView(...a),
    paintLevelBanner: (...a) => paintLevelBanner(...a),
    loadAutomationsView: (...a) => loadAutomationsView(...a),
    get chatLinksPref() { return chatPage.chatLinksPref; }, get marketplacePage() { return marketplacePage; }, get budgetState() { return budgetState; },
    get allTagDimsCache() { return allTagDimsCache; }, set allTagDimsCache(v) { allTagDimsCache = v; }, get levelCtl() { return levelCtl; },
    get alerts() { return alerts; }, get WS_SCAN_SETTINGS_IDS() { return WS_SCAN_SETTINGS_IDS; },
  },
});
const { paintExecEnvCardSelection, onChannelStatus, paintBudgetReadout, awayCard, loadSharedSettings, loadSettings, showSettingsTab } = settingsPage;

const infoTips = createInfoTips();
const { hideInfoTip } = infoTips;

const lookSettings = createLookSettings({ host: el });
const { paintTheme, paintScreensaver, paintDisplayName } = lookSettings;

const modelsPage = createModelsView({
  host: el,
  deps: {
    showView, JOBS_PART_OF, currentView, state, parseHash, views,
    returnAfterAdd: (...a) => returnAfterAdd(...a), openSetup: (...a) => openSetup(...a), testModelRow: (...a) => testModelRow(...a),
    confirmModal: (...a) => confirmModal(...a), refreshFreeDaily: (...a) => refreshFreeDaily(...a),
    testFlow: (...a) => testFlow(...a), readyEngines: (...a) => readyEngines(...a), openEngineSetup: (...a) => guides.openEngineSetup(...a), selectedProjectPath: (...a) => selectedProjectPath(...a),
    loadConfig: (...a) => loadConfig(...a), loadRunDefaults: (...a) => loadRunDefaults(...a), pageEscapeYields: (...a) => pageEscapeYields(...a),
    hideInfoTip: (...a) => hideInfoTip(...a), loadSettings: (...a) => loadSettings(...a),
    get engineReadyRows() { return engineReady.current; },
  },
});
const { loadJobs, repaintJobs, paintProvidersTab, repaintProviders, providerRoot, mvState, syncRunEngine, loadModelsView } = modelsPage;

const presets = createPresets({
  host: el,
  deps: {
    state, router,
    loadWorkflowsInto: (...a) => loadWorkflowsInto(...a), loadGuardrailsInto: (...a) => loadGuardrailsInto(...a),
    renderWorkflowConfig: (...a) => renderWorkflowConfig(...a), paintHiddenSettings: (...a) => paintHiddenSettings(...a),
    setRunEngine: (...a) => setRunEngine(...a), applyBudgetToNewView: (...a) => applyBudgetToNewView(...a),
    selectedProjectPath: (...a) => selectedProjectPath(...a), setFormMsg: (...a) => setFormMsg(...a),
    paintRunTagDimsWarn: (...a) => paintRunTagDimsWarn(...a), runPrFields: (...a) => runPrFields(...a),
    wantBranches: (...a) => wantBranches(...a), renderMcpRuns: (...a) => renderMcpRuns(...a),
    onProjectChanged: (...a) => onProjectChanged(...a), setRunTarget: (...a) => setRunTarget(...a),
    ensureWorkspaceOptions: (...a) => ensureWorkspaceOptions(...a), openNewPipeline: (...a) => openNewPipeline(...a),
    paintSameAsSource: (...a) => paintSameAsSource(...a), listWorkflowsApi: (...a) => listWorkflowsApi(...a),
    withWorkspaces: (...a) => withWorkspaces(...a), promptModal: (...a) => promptModal(...a),
    selectedProjectName: (...a) => selectedProjectName(...a), buildRunBody: (...a) => buildRunBody(...a),
    onLevelChange: (...a) => onLevelChange(...a), confirmModal: (...a) => confirmModal(...a), loadProjects: (...a) => loadProjects(...a),
    get runTagInput() { return runTagInput; }, get runTagDims() { return newRunForm.runTagDims; }, get bootProjects() { return bootProjects; },
  },
});
const {
  activeSetup, checkedHold, presetBlockReason, presetHumanInLoop, reapplyPresetAfter, presetTargetNames, paintPresetMenu, paintPresetChip,
  paintPresetBroken, schedulePresetCheck, notePresetChange, applyRunTagsFromPreset, applyPreset, usePresetOnNewRun, rerunRun, applyRerun, clearRerun,
  applyPresetSwitches, loadPresets, loadPresetsView,
} = presets;

const guides = createGuides({
  host: el,
  deps: {
    currentView, localStorage, router, showView, parseHash, state,
    engineChecked: () => engineReady.reload(() => { if (currentView() === 'models') modelsPage.repaintCatalogue(); }),
    setMobileNavOpen: (...a) => setMobileNavOpen(...a), isPhoneNav: (...a) => isPhoneNav(...a), confirmModal: (...a) => confirmModal(...a),
    get acctFly() { return acctFly; }, get howItWorks() { return howItWorks; }, get claudeSignedOutHints() { return claudeSignedOutHints; },
    get serverMock() { return serverMock; }, get projAddMode() { return addDialogs.projAddMode; }, get mobileNavOpen() { return mobileNavOpen; },
    get wfvLibrary() { return wfvLibrary; }, get projDetail() { return projectPage.projDetail; }, get levelCtl() { return levelCtl; },
  },
});
const {
  gs, openSetup, paintTeamNotice, loadOnboarding, scheduleOnboardingRefresh, paintOnboarding, paintShelf, openEngineSetup, gsRunPageHops, gsHops,
  startGuide, onboardingViewChanged,
} = guides;

const diffTab = createDiffTab({
  deps: {
    hdMarkdown, diffHljsLoader, pinpoint, diffBody: DIFF_BODY,
    personLabel: (...a) => personLabel(...a), pinpointDraft: (...a) => pinpointDraft(...a), confirmModal: (...a) => confirmModal(...a),
    diffEditorModel: (...a) => diffEditorModel(...a), openInEditor: (...a) => openInEditor(...a), historyRunUrl: (...a) => historyRunUrl(...a),
    hdStoreKey: (...a) => hdStoreKey(...a), hdFolderMembers: (...a) => hdFolderMembers(...a), openChat: (...a) => openChat(...a),
    askAboutDiffComment: (...a) => askAboutDiffComment(...a),
    get askPanel() { return chatPage.askPanel; }, get askSide() { return chatPage.askSide; }, get histDetailState() { return historyDetail.histDetailState; },
  },
});
const { pokeOpenDiffTab, buildHdDiff } = diffTab;

const questionPanel = createQuestionPanel({
  deps: {
    hdMarkdown,
    alertRun: (...a) => alertRun(...a), confirmModal: (...a) => confirmModal(...a),
    bindMarkdownReady: (...a) => bindMarkdownReady(...a), pageMarkdown: (...a) => pageMarkdown(...a), activeNodes: (...a) => activeNodes(...a),
    onLog: (...a) => onLog(...a),
    get alerts() { return alerts; }, get runDetailState() { return livePage.runDetailState; },
  },
});
const { onQuestion, renderQpanel, paintQpanelDeadline, stepPost, submitAnswer, postAnswer, CHAT_QPANELS, setPanelBusy, clearQpanel } = questionPanel;

const logPane = createLogPane({
  deps: {
    localStorage, maxLogLines: MAX_LOG_LINES,
    rdOpenRun: (...a) => rdOpenRun(...a), paintRdGraph: (...a) => paintRdGraph(...a), rdAppendLogFrame: (...a) => rdAppendLogFrame(...a),
    bindMarkdown, bindMarkdownReady,
    get runDetailState() { return livePage.runDetailState; }, get liveLog() { return liveLog; }, get runPages() { return runPages; },
  },
});
const {
  logView, setLogView, cloneLogViewSeg, trimLogDom, appendLogRec, schedulePinToBottom, onLog, buildLogFilterBar, paintLogFilters, applyRunLogFilter,
  focusLogExecution,
} = logPane;

const historyCache = createHistoryCache({
  host: el,
  deps: {
    localStorage, state, inRunsView,
    paintHistory: (...a) => paintHistory(...a), rdRepaintOpenGlance: (...a) => rdRepaintOpenGlance(...a), pokeAskRuns: (...a) => pokeAskRuns(...a),
    reconcileLastRun: (...a) => reconcileLastRun(...a), updateNavCounts: (...a) => updateNavCounts(...a), hdSyncPr: (...a) => hdSyncPr(...a),
    scheduleRunsPaint: (...a) => scheduleRunsPaint(...a), paintRunsList: (...a) => paintRunsList(...a),
    refreshHdFromRow: (...a) => refreshHdFromRow(...a), settleParkedFromHistory: (...a) => settleParkedFromHistory(...a),
  },
});
const {
  ensureHistoryLoaded, historyRowsEdited, writeHistoryCache, dropHistoryRun, dropArchivedRun, firstHistoryAsk, loadHistoryView, onHistoryPr, patchHistoryPr,
  reloadRunsHistory, historyChanged, reloadParkedHistory, resetHistoryReload, loadHistoryArchived, savedRunStanding,
} = historyCache;

const { endParkedCopy, settleFinishedParkedCopy, parkedInHistory, historyMayBeOutdated, settleParkedFromHistory } = createParkedCopies({
  deps: {
    runs, historyCache, router, inRunsView, loadHistoryView, rdHash: (...a) => rdHash(...a), onDone: (...a) => onDone(...a),
    alertRun: (...a) => alertRun(...a), finishRun: (...a) => finishRun(...a), pokeAskRuns: (...a) => pokeAskRuns(...a),
    scheduleGroupPagePaint: (...a) => scheduleGroupPagePaint(...a), rdHandOffOpen: (...a) => rdHandOffOpen(...a),
    get alerts() { return alerts; }, get runDetailState() { return livePage.runDetailState; },
  },
});

const mentions = createMentions({
  host: el,
  deps: {
    shownExtrasNames: (...a) => shownExtrasNames(...a), newRunHashInput: (...a) => newRunHashInput(...a),
    get newRunHash() { return newRunHash; },
  },
});
const { rebuildMentionIndex, scheduleMentionHighlight, refreshMentionHighlights } = mentions;

const exportModal = createExportModal({
  deps: {
    openFolderBrowser: (...a) => openFolderBrowser(...a), appendLog: (...a) => appendLog(...a), pickFolder: (...a) => pickFolder(...a),
    get gvApi() { return gvApi; },
  },
});
const { openExportModal } = exportModal;

const folderBrowser = createFolderBrowser({
  host: el,
  deps: {
    localStorage,
    renderProjectOptions: (...a) => renderProjectOptions(...a), hideAddProject: (...a) => hideAddProject(...a),
    routePickedFolders: (...a) => routePickedFolders(...a), openProjectBulkModal: (...a) => openProjectBulkModal(...a),
    setAddMsg: (...a) => setAddMsg(...a), pickFolder: (...a) => pickFolder(...a), pickedPaths: (...a) => pickedPaths(...a),
  },
});
const { openFolderBrowser } = folderBrowser;

const agentsPage = createAgentsView({
  host: el,
  deps: {
    state, router, hdMarkdown, pageMarkdown,
    bindMarkdownReady: (...a) => bindMarkdownReady(...a), scriptHighlight: (...a) => scriptHighlight(...a),
    confirmModal: (...a) => confirmModal(...a), showClaudeSignedOut: (...a) => showClaudeSignedOut(...a),
    invalidateAgentCaches: (...a) => invalidateAgentCaches(...a), gvLoadAgents: (...a) => gvLoadAgents(...a),
    routeWorkflows: (...a) => routeWorkflows(...a), wfvEls: (...a) => wfvEls(...a), wfvGoCanvas: (...a) => wfvGoCanvas(...a),
    wfvRefocus: (...a) => wfvRefocus(...a),
    get wfvSheet() { return wfvSheet; }, get wfvLibrary() { return wfvLibrary; }, get wfvPendingDraft() { return wfvPendingDraft; },
    get claudeSignedOutHints() { return claudeSignedOutHints; },
  },
});
const {
  openAgentSheet, leaveAgentSheet, agentSheetDirty, deleteAgentCard, duplicateAgentCard, setAgentsMsg, enterAgentWizard, leaveAgentWizard,
  agentWizardLoss, openAgentDraft, onAgentGenEvent, buildAgentCard, toggleAgentDetail, openAgentEdit, agentFormRender, agentFormRead,
  disposeAgentForm,
} = agentsPage;

const modals = createModals({ host: el });
const { confirmModal, promptModal } = modals;

const stepModel = createStepModel({
  deps: {
    state,
    buildGraphNodeRows: (...a) => buildGraphNodeRows(...a), runSlotDefaults: (...a) => runSlotDefaults(...a), modelById: (...a) => modelById(...a),
    scriptIndex: (...a) => scriptIndex(...a), panelPortsFn: (...a) => panelPortsFn(...a),
  },
});
const {
  buildNodeConfigRows, emptyStepText, agentSummaryText, buildFeedbackRows, activeNodes, graphModelLabel, runDecorFor, progressText, runDotClass,
  statusPill, runStatusMeta, stepModelByNode, stepModelPillHtml, runStepLabel,
} = stepModel;

const newRunForm = createNewRunPage({
  host: el,
  deps: {
    state, currentView, schedulePolicyLine, renderMcpRuns, activeSetup, presetHumanInLoop, buildNodeConfigRows, buildFeedbackRows,
    notePresetChange, agentSummaryText, emptyStepText, paintPresetChip, schedulePresetCheck, scheduleOnboardingRefresh, renderEngineMcpHint,
    paintExecEnvCardSelection, pageMarkdown, rebuildMentionIndex, refreshMentionHighlights, scheduleMentionHighlight, confirmModal,
    localStorage, loadWorkspaces, reapplyPresetAfter, checkedHold, scheduleRunsPaint, paintPresetMenu, runs, presetBlockReason, showView,
    upsertRun, gs, parseHash, startAsks, paintPresetBroken, clearRerun, applyPresetSwitches, openEngineSetup, router, startTeamCapAsk,
    applyRerun, applyRunTagsFromPreset, applyPreset, loadPresets,
    modelById: (...a) => modelById(...a), readyEngineRows: (...a) => readyEngineRows(...a), addModelOn: (...a) => addModelOn(...a),
    bindMarkdownReady: (...a) => bindMarkdownReady(...a), hideViewer: (...a) => hideViewer(...a),
    renderRunningView: (...a) => renderRunningView(...a), rdHash: (...a) => rdHash(...a), updateNavCounts: (...a) => updateNavCounts(...a),
    runDetailParts: (...a) => runDetailParts(...a), withWorkspaces: (...a) => withWorkspaces(...a),
    get gvScripts() { return gvScripts; }, get gvPortsFn() { return gvPortsFn; }, get CONNECT_POLL_MS() { return CONNECT_POLL_MS; },
    get CONNECT_MAX_MS() { return CONNECT_MAX_MS; }, get requirementsView() { return requirementsView; },
    get toolPanel() { return toolPanel; }, get askPanel() { return chatPage.askPanel; }, get freeDailyState() { return freeDailyState; },
    get budgetState() { return budgetState; }, get schedulesView() { return schedulesView; }, get bootProjects() { return bootProjects; },
  },
});
const {
  applyFreeDailyToNewView, applyBudgetToNewView, openAgentRows, loadConfig, scriptIndex, panelPortsFn, buildGraphNodeRows,
  renderEffortSelect, loadWorkflowsInto, refreshNewPipelinePickers, updateGuardrailsHint, loadGuardrailsInto, renderWorkflowConfig,
  setAgentRowsEnabled, paintHiddenSettings, renderAgentRows, setRunEngine, paintRunExecEnv, paintExecEnvStatus, runSlotDefaults,
  runTagInput, paintRunTagDimsWarn, runPrFields, loadRunDefaults, syncSourceToggle, loadTaskSources, serverMock, applyServerMock,
  shownExtrasNames, newRunHash, newRunHashInput, selectedProjectPath, selectedProjectName, selectedProjectRow, paintFormWorkMode,
  loadProjects, renderProjectOptions, onProjectChanged, refreshBranches, wantBranches, effectiveBase, syncApplies, OUTCOME_ICONS,
  refreshSyncStatusQuiet, paintSameAsSource, hideAddProject, setAddMsg, setRunTarget, renderWorkspaceSourceBranches,
  ensureWorkspaceOptions, buildRunBody, openScheduleExample, closeStartMenu, beginRun, setFormMsg, openNewPipeline,
  paintNewRunAwayHint, presetTargetNow,
} = newRunForm;


const openArtifacts = createOpenArtifact({
  deps: {
    runs, historyDetail, diffHljsLoader, pinpoint, pinpointDraft,
  },
});
const { openRunArtifact, openRunArtifactPopup, downloadRunArtifact, buildRdArtifacts, buildHdArtifacts } = openArtifacts;

const runGraph = createRunGraph({
  deps: {
    graphModelLabel, openRunArtifact, runDecorFor, openStepLog: (...a) => openStepLog(...a), openSessionLog: (...a) => openSessionLog(...a),
    focusQuestionPanel: (...a) => focusQuestionPanel(...a),
  },
});
const { GRAPH_MOUNTS, paintGraphFor, destroyGraphMounts, paintRdGraph } = runGraph;

const runTags = createRunTags({
  deps: {
    runs, scheduleRunsPaint, historyCache, historyRowsEdited, loadAllTagDims, applyLabelsLocally,
  },
});
const { paintRunTagLine } = runTags;

const runControl = createRunControl({
  host: el,
  deps: {
    runs, onLog, endParkedCopy, pokeAskRuns, updateNavCounts, MAX_LOG_LINES, confirmModal, baseMovedConfirm, teamCapAsk, engineRefusalRetry, state,
    upsertRun, settleFinishedParkedCopy, runsGroupItems, historyCache, chatLiveRun, chatRunControls, runBulkAction, openReportModal,
    renderRunningView: (...a) => renderRunningView(...a), alertRun: (...a) => alertRun(...a), landOnResumedRun: (...a) => landOnResumedRun(...a),
    get alerts() { return alerts; },
  },
});
const {
  pauseRun, showResumePending, seedResumedLog, confirmCostOverride, postResume, resumeAsks, resumeRunFromCard, closeStopModal, openStopModal,
  groupHomeOf, runAction,
} = runControl;

const runEvents = createRunEvents({
  deps: {
    clearQpanel, runStartedAts, dropSupersededPaused, historyCache, historyRowsEdited, onLog, inRunsView, markLingering, scheduleOnboardingRefresh,
    loadHistoryView, reloadParkedHistory, parkedInHistory, renderPipelineTabs, updateNavCounts, refreshBudget, alertRun: (...a) => alertRun(...a),
    rdOpenRun: (...a) => rdOpenRun(...a), rdUpdateSections: (...a) => rdUpdateSections(...a), renderRunningView: (...a) => renderRunningView(...a),
    get alerts() { return alerts; },
  },
});
const { onQuestionResolved, onState, onTitle, onArtifact, onArtifactGone, finishRun, onDone, onError } = runEvents;

const actionsTab = createActionsTab({
  deps: {
    historyDetail, hdGoDetails, state, confirmModal, runs, repaintTryHeads: (...a) => repaintTryHeads(...a),
    openTryHeadScopes: (...a) => openTryHeadScopes(...a), rdGoDetails: (...a) => rdGoDetails(...a),
    runningServicesOf: (...a) => runningServicesOf(...a), get tryModelAsked() { return tryModelAsked; },
    get runDetailState() { return livePage.runDetailState; },
  },
});
const {
  actionControllers, actionsModelCache, paintActionsStrips, refreshActionsModel, diffEditorModel, openInEditor, refreshActionsStrips,
  buildRdActions, buildHdActions, paintActionsHeaders,
} = actionsTab;

const changesTab = createChangesTab({
  deps: {
    rdLoadData, DIFF_BODY, openInEditor, chatPage, diffEditorModel, paintFolderBars, historyKeyForRun: (...a) => historyKeyForRun(...a),
    rdCtx: (...a) => rdCtx(...a), rdPaintTabBadges: (...a) => rdPaintTabBadges(...a), rdFolderChanges: (...a) => rdFolderChanges(...a),
    rdHistoryRecord: (...a) => rdHistoryRecord(...a), get runDetailState() { return livePage.runDetailState; },
  },
});
const { buildRdDiff, buildChangesTab, buildRdChanges, buildMemberChanges, rdFolderMembers, paintMemberBars } = changesTab;

const prStatus = createPrStatus({
  deps: {
    runs, historyDetail, hdCurrentRecord, paintHdHead: (...a) => paintHdHead(...a), paintRdHead: (...a) => paintRdHead(...a),
    get runDetailState() { return livePage.runDetailState; },
  },
});
const { togglePrWatch, resolvePrFlow, prStatusCache, headPrStatus, ensurePrStatus, refreshRdPrStatus } = prStatus;

const tryIt = createTryIt({
  deps: {
    actionsModelCache, refreshActionsModel, historyDetail, hdCurrentRecord, historyCache, rdOpenRun: (...a) => rdOpenRun(...a),
    paintHdHead: (...a) => paintHdHead(...a), paintRdHead: (...a) => paintRdHead(...a), rdHistoryRecord: (...a) => rdHistoryRecord(...a),
    get runDetailState() { return livePage.runDetailState; },
  },
});
const { tryModelAsked, tryFactsOf, repaintTryHeads, openTryHeadScopes, tryItFlow, tryStartFlow, tryStopFlow } = tryIt;

const awayAnswers = createAwayAnswers({
  deps: {
    modelById, state, paintNewRunAwayHint, paintAwayMenuRow, repaintRunNeed: (...a) => repaintRunNeed(...a), rdOpenRun: (...a) => rdOpenRun(...a),
    get runDetailState() { return livePage.runDetailState; }, set _awayRowRead(v) { _awayRowRead = v; },
  },
});
const { loadNightDecisions, paintNightDecisions, paintAwayAnswers, paintRdAwayPill, refreshAwayBodies } = awayAnswers;

const needsRow = createNeedsRow({
  deps: {
    personLabel, rdStateCopy, historyDetail, hdPipelineRun, hdLiveRun, hdShownStatus, hdCurrentRecord, runDecorFor, runs, ensureLimitTick, openChat,
    histCostOverride, resumePipeline, hdGoDetails, promptPastTeamCap, confirmPastTeamCap, confirmCostOverride, togglePrWatch, limitModelOf,
    paintLimitNotice, readyFor, pickResumeModel, resumeRunOnEngine, resumeRunFromCard, paintHdLive, rdGoDetails: (...a) => rdGoDetails(...a),
    rdHistoryRecord: (...a) => rdHistoryRecord(...a), rdOpenPauseBtn: (...a) => rdOpenPauseBtn(...a), get budgetState() { return budgetState; },
    get runDetailState() { return livePage.runDetailState; },
  },
});
const { rovNeedFacts, paintRunNeed, repaintRunNeed, forgetNoRunChats, rovNeedHandlers } = needsRow;

const sharedHead = createSharedHead({
  deps: {
    mergeBackHolderName, histOf, recHasNoRemote, histPrEligible, syncBar, syncChipsWaiters, refreshSyncChips, groupHomeOf, prStatusCache,
    headPrStatus, ensurePrStatus, state, localStorage, paintRunNeed, memoFor, histRun, historyDetail, hdPipelineRun, hdModelRun, hdBaseAction,
    hdGoDetails, hdCurrentRecord, openPublishModal, historyCache, paintRunTagLine, rovNeedFacts, rovNeedHandlers, tryFactsOf, baseCheckItem,
    hdBaseNeedsLine, hdBaseMsgs, runs, mergeBackText, folderApplyFlow, folderDiscardFlow, pushSourceFlow, openProjectGitModal, openReportModal,
    showViewer, togglePrWatch, resolvePrFlow, tryItFlow, tryStartFlow, tryStopFlow, glancePrInput: (...a) => glancePrInput(...a),
    rdModelRun: (...a) => rdModelRun(...a), get schedulesView() { return schedulesView; },
  },
});
const { headFactsOf, paintRunHead, paintHdHead, headHandlers, openGroupPrMenu } = sharedHead;

const pageParts = createPageParts({
  deps: {
    openAddToGroup, runs, historyDetail, hdCurrentRecord, groupHomeOf, paintHdHead, releaseCheckoutFlow, stepModelByNode, modelById,
    paintRdStatus: (...a) => paintRdStatus(...a), get runDetailState() { return livePage.runDetailState; },
  },
});
const { paintGroupLine, repaintOpenRunGroupLine, paintActionsRowValue, watchPageTitle, nowModelLabels } = pageParts;

const liveGlance = createLiveGlance({
  deps: {
    storedPrOf, memoFor, prStatusCache, paintFolderBars, rdLoadData, loadHistoryView, rdFolderMembers, paintMemberBars, nowModelLabels,
    prHostAvailable, histPrEligible, historyCache, paintActionsRowValue, renderQpanel, paintQpanelDeadline, setPanelBusy,
    rdOpenRun: (...a) => rdOpenRun(...a), paintRdBanners: (...a) => paintRdBanners(...a), rdCtx: (...a) => rdCtx(...a),
    rdPaintTabBadges: (...a) => rdPaintTabBadges(...a), paintRdStatus: (...a) => paintRdStatus(...a),
    paintRdMenuCarriers: (...a) => paintRdMenuCarriers(...a), rdNoticeCarrier: (...a) => rdNoticeCarrier(...a),
    get runDetailState() { return livePage.runDetailState; }, get wantQuestionsFor() { return livePage.wantQuestionsFor; },
    set wantQuestionsFor(v) { livePage.wantQuestionsFor = v; },
  },
});
const {
  rdRepaintOpenGlance, rdModelRun, rdModel, withPrWatch, rdPageModel, paintRdGlance, glancePrInput, rdHistoryRecord, rdFolderChanges,
  paintRdQuestions,
} = liveGlance;

const liveHeader = createLiveHeader({
  deps: {
    inRunsView, runs, refreshHistResumeGating, groupHomeOf, rdPageModel, paintGroupLine, paintRunSavePreset, paintRerunCarrier, rdHistoryRecord,
    runAction, shipIt, paintRunTagLine, headFactsOf, paintRunHead, headHandlers, rovNeedFacts, rovNeedHandlers, tryFactsOf, rdFolderChanges,
    discardRetainedWorktree, applyRetainedFlow, paintActionsRowValue, paintRdLimitItem, paintResumeEngineItems, focusLogExecution, runDecorFor,
    statusPill, runStepLabel, personShown, personChip, paintRdAwayPill, historyKeyForRun: (...a) => historyKeyForRun(...a),
    rdGoDetails: (...a) => rdGoDetails(...a), get runDetailState() { return livePage.runDetailState; }, get budgetState() { return budgetState; },
  },
});
const {
  repaintCostBanners, paintRdStatus, paintRdMenuCarriers, paintRdActions, paintRdHead, paintRdBanners, rdNoticeCarrier, paintRdHeader,
} = liveHeader;

const liveTabRow = createLiveTabRow({
  deps: {
    buildRdWorkflow, buildRdQa, buildRdTask, buildRdOverview, buildRdActions, buildRdDiff, buildRdChanges,
    rdFolderMembers, buildRdArtifacts, rdFolderChanges, initDetailTabs, detailTabsOf, destroyGraphMounts, trimLogDom, appendLogRec,
    schedulePinToBottom, buildLogFilterBar, stepModelByNode, stepModelPillHtml, hdCurrentRecord, focusLogExecution, runDecorFor,
    paintActionsHeaders, MAX_LOG_LINES, historyDetail, hdScreenHash, setHdMode, cloneLogViewSeg, applyRunLogFilter,
    rdScreenHash: (...a) => rdScreenHash(...a), setRdMode: (...a) => setRdMode(...a), get runDetailState() { return livePage.runDetailState; },
  },
});
const {
  rdCtx, ensureRdTabs, liveLog, rdRepaintLog, renderAgentsTab, sessionsTab, rdPaintTabBadges, rdUpdateSections, rdAppendLogFrame, runPages,
  openStepLog, openSessionLog,
} = liveTabRow;

const handOff = createHandOff({
  deps: {
    historyCache, paintRdActions, acknowledgeRun, parseHash, runs, rdHistoryRecord, replaceRoute: (...a) => replaceRoute(...a),
    goRunsList: (...a) => goRunsList(...a), get runDetailState() { return livePage.runDetailState; },
  },
});
const { historyKeyForRun, paintRdTerminal, rdHandOffToSaved, rdHandOffOpen, rdArchiveRecord, leaveLiveRun } = handOff;

const livePage = createLivePage({
  host: el,
  deps: {
    runs, rdUpdateSections, paintRdTerminal, rdPageModel, parseHash, runStore, scheduleRunsPaint, historyDetail, paintHdLive, noteLastRun, showView,
    runsUi, forgetLastRun, readLastRun, rdHandOffToSaved, runsLayout, detailTabsOf, paintRdGraph, runsSlide, archiveRunFlow, scheduleLimitResume,
    repaintLimitNotices, rememberOpenRun, pickResumeModel, resumeRunOnEngine, onLog, pauseRun, resumeRunFromCard, openStopModal, openReportModal,
    destroyGraphMounts, loadNightDecisions, rdArchiveRecord, leaveLiveRun, watchPageTitle, forgetNoRunChats, paintRdAwayPill, focusRunsRow,
    closeStopModal, historyKeyForRun, ensureRdTabs, paintNightDecisions, paintRdGlance, paintRdQuestions, paintRdBanners, paintRdHeader, router,
    submitAnswer, get toolPanel() { return toolPanel; },
  },
});
const {
  rdOpenRun, repaintRunDetail, focusQuestionPanel, renderRunningView, replaceRoute, goRunsList, backToRunsList, leaveSavedRun, rdScreenHash,
  rdGoDetails, routeRunDetail, setRdMode, closeRunDetail, rdOpenPauseBtn, landOnResumedRun, onRdDelegatedClick, rdTickHosts,
} = livePage;

watchDialogEdges(document);

function retryConnection() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (!state.wsReady) connectWS();
}
const conn = createConnection({
  onChange: (down) => {
    paintConnectionBanner(document.getElementById('conn-banner'), down, { onRetry: retryConnection });
    if (!down && !inRunsView()) { loadHistoryView({ force: true }); void loadRunGroups(); }
    scheduleRunsPaint();
    paintGroupPageNow();
  },
});
function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${location.host}/ws`;
  let ws;
  try {
    ws = new WebSocket(url);
  } catch {
    scheduleReconnect();
    return;
  }
  state.ws = ws;

  ws.addEventListener('open', () => {
    state.wsReady = true;
    state.helloSubscribed = new Set();
    for (const r of wsRescans.values()) if (r.state === 'running' && r.runId) subscribeRescan(r.runId);
  });

  ws.addEventListener('message', (e) => {
    let msg;
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    handleServerMessage(msg);
  });

  ws.addEventListener('close', (e) => {
    state.wsReady = false;
    conn.lost();
    if (terminalTool) terminalTool.onConnection(false);
    if (e?.code === 4001) { whoamiOnHello = true; scheduleReconnect(50); return; }
    sessionGuard.check();
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    try {
      ws.close();
    } catch {}
  });
}

let reconnectTimer = null;
function scheduleReconnect(delayMs = 1500) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWS();
  }, delayMs);
}

const alerts = createAlerts({
  Notification: typeof window.Notification === 'function' ? window.Notification : null,
  doc: document,
  nav: navigator,
  storage: { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) },
  win: window,
  onOpen: (target) => {
    if (target.askThread) { openChat({ threadId: target.askThread }); return; }
    if (target.href) { location.hash = target.href; return; }
    location.hash = target.schedule ? 'schedules' : rdHash(target.runId);
  },
});
const alertRun = (r) => {
  const home = r.pipelineId ? groupHomeOf(r.pipelineId) : null;
  return {
    runId: r.runId, title: r.title === '(untitled)' ? '' : r.title,
    line: home ? home.row.model.line : rdModel(r).line,
    href: home ? home.row.href : `#${rdHash(r.runId)}`,
  };
};

const SIDEBAR_KEY = 'worca-cc.sidebar.collapsed';

function readSidebarCollapsed() {
  try { return localStorage.getItem(SIDEBAR_KEY) === '1'; }
  catch { return false; }
}

let sidebarCollapsed = readSidebarCollapsed();

const PHONE_NAV_QUERY = '(max-width:760px)';
const RAIL_TIER_QUERY = '(max-width:1080px)';
function navMedia(q) {
  try { return typeof window.matchMedia === 'function' ? window.matchMedia(q) : null; }
  catch { return null; }
}
const phoneNavMq = navMedia(PHONE_NAV_QUERY);
const railTierMq = navMedia(RAIL_TIER_QUERY);
const isPhoneNav = () => !!(phoneNavMq && phoneNavMq.matches);
const isRailTier = () => !isPhoneNav() && !!(railTierMq && railTierMq.matches);
let mobileNavOpen = false;
function railCollapsed() {
  if (isPhoneNav()) return false;
  if (isRailTier()) return !mobileNavOpen;
  if (chatPage.askSide && chatPage.askSide.forcesRail()) return true;
  return sidebarCollapsed;
}

function paintSideEdges() {
  const aside = $('.sidebar');
  const band = document.getElementById('side-scroll');
  if (!aside || !band) return;
  aside.classList.toggle('under-top', band.scrollTop > 0);
  aside.classList.toggle('under-bottom', band.scrollTop + band.clientHeight < band.scrollHeight - 1);
  sideQuick().paint();
}
function sideQuick() {
  return sideQuick.ctl || (sideQuick.ctl = mountSideQuick({ doc: document, strip: document.getElementById('side-quick'),
    scroller: document.getElementById('side-scroll'), menu: document.querySelector('#side-scroll > .nav'),
    mirrors: document.getElementById('side-rail') || undefined }));
}
{
  const band = document.getElementById('side-scroll');
  band?.addEventListener('scroll', paintSideEdges, { passive: true });
  window.addEventListener('resize', paintSideEdges);
  if (band && typeof window.ResizeObserver === 'function') {
    const ro = new window.ResizeObserver(() => paintSideEdges());
    ro.observe(band);
    const nav = band.querySelector(':scope > .nav');
    if (nav) ro.observe(nav);
    const lists = document.getElementById('side-lists');
    if (lists) ro.observe(lists);
  }
}

function applySidebarCollapsed() {
  const collapsed = railCollapsed();
  const aside = $('.sidebar');
  if (aside) aside.classList.toggle('collapsed', collapsed);
  document.body.classList.toggle('rail-collapsed', collapsed);
  document.body.classList.toggle('ask-side-rail', !isPhoneNav() && !(railTierMq && railTierMq.matches) && !!(chatPage.askSide && chatPage.askSide.forcesRail()));
  const btn = $('#side-toggle');
  if (btn) {
    btn.setAttribute('aria-expanded', String(!collapsed));
    const label = collapsed ? 'Expand menu' : 'Collapse menu';
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }
  for (const b of $$('.nav > button[data-nav]:not([data-nav="runs"])')) {
    if (collapsed) {
      if (!b.dataset.railTitle) {
        const t = b.querySelector(':scope > span:not(.nav-count):not(.nav-rollup)');
        b.title = (t && t.textContent.trim()) || b.dataset.nav;
        b.dataset.railTitle = '1';
      }
    } else if (b.dataset.railTitle) {
      b.removeAttribute('title');
      delete b.dataset.railTitle;
    }
  }
  sideResize?.paint();
  sideLists?.sync();
}

function repaintNavMode() {
  applySidebarCollapsed();
  updateNavCounts();
  renderPipelineTabs();
  paintSideEdges();
}

function setSidebarCollapsed(v) {
  sidebarCollapsed = !!v;
  try { localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed ? '1' : '0'); }
  catch {}
  repaintNavMode();
}

function toggleSideRail() {
  if (isPhoneNav() || isRailTier()) { setMobileNavOpen(!mobileNavOpen); return; }
  if (!document.body.classList.contains('ask-side-rail')) setSidebarCollapsed(!sidebarCollapsed);
}
function revealSideList() {
  sideLists?.select('chats');
  if (isPhoneNav() || isRailTier()) { setMobileNavOpen(true); return mobileNavOpen; }
  if (railCollapsed() && !document.body.classList.contains('ask-side-rail')) setSidebarCollapsed(false);
  return !railCollapsed();
}
$('#side-toggle')?.addEventListener('click', toggleSideRail);

{
  const aside = $('.sidebar');
  if (aside) {
    sideResize = mountSideResize({
      doc: document, win: window, storage: localStorage, aside,
      isRail: railCollapsed,
      setRail: setSidebarCollapsed,
      locked: () => isPhoneNav() || !!(railTierMq && railTierMq.matches) || document.body.classList.contains('ask-side-rail'),
      room: () => (chatPage.askSide ? chatPage.askSide.menuRoom() : Infinity),
    });
  }
}

sideLists = mountSideLists({
  doc: document, storage: localStorage, shell: el.runsShell, pane: el.runsListPane,
  canDock: () => !isPhoneNav() && !isRailTier() && !railCollapsed(),
  onDock: () => measureRunsLayout(),
  onRunsShown: () => { loadRunsList(); paintRunsList(); },
  openRunsPage: () => { setMobileNavOpen(false); goRunsList(); },
  openChatPage: () => { if (currentView() !== 'chat') { setMobileNavOpen(false); location.hash = 'chat'; } },
});

const sideActionsTile = $('#side-actions-tile');
const sideActionsFly = $('#side-actions-fly');
const sideActionsFlyout = sideActionsTile && sideActionsFly
  ? createFlyout({ doc: document, win: window, trigger: sideActionsTile, menu: sideActionsFly, mode: 'side' })
  : null;

const topnavLazy = { workflows: [], schedules: [], tickets: [], plugins: [], catalog: [], connectors: [] };
let topnavPluginsStale = true;
function setTopnavPlugins(plugins, marketplaces) {
  if (Array.isArray(plugins)) {
    topnavLazy.plugins = plugins.filter((p) => p && typeof p.name === 'string' && p.name).map((p) => ({
      name: p.name, description: typeof p.description === 'string' ? p.description : '', enabled: p.enabled !== false, hasSettings: p.hasSettings === true }));
  }
  if (Array.isArray(marketplaces)) {
    topnavLazy.catalog = marketplaces.filter((m) => m && m.id).flatMap((m) => (Array.isArray(m.plugins) ? m.plugins : [])
      .filter((p) => p && typeof p.name === 'string' && p.name)
      .map((p) => ({ name: p.name, description: typeof p.description === 'string' ? p.description : '', marketplace: m.id,
        marketplaceName: m.name || m.id, installed: p.installed === true })));
  }
  if (Array.isArray(plugins) && Array.isArray(marketplaces)) topnavPluginsStale = false;
}
const topnavRead = (url) => fetch(url).then((res) => (res.ok ? safeJson(res) : null)).catch(() => null);
async function loadTopnavLazy() {
  const stale = topnavPluginsStale;
  const [workflows, sched, , plugins, mkts, mcp] = await Promise.all([
    listWorkflowsApi(),
    topnavRead('/api/schedules'),
    withWorkspaces(),
    stale ? topnavRead('/api/plugins') : null,
    stale ? topnavRead('/api/marketplaces') : null,
    topnavRead('/api/mcp/servers'),
  ]);
  if (workflows) topnavLazy.workflows = workflows.map((w) => ({ id: w.id, name: w.name, builtin: isReservedWorkflowId(w.id) }));
  if (sched) {
    topnavLazy.schedules = Array.isArray(sched.schedules) ? sched.schedules : [];
    topnavLazy.tickets = Array.isArray(sched.tickets) ? sched.tickets : [];
  }
  if (stale) setTopnavPlugins(plugins && plugins.plugins, mkts && mkts.marketplaces);
  if (mcp && Array.isArray(mcp.servers)) {
    topnavLazy.connectors = mcp.servers.filter((s) => s && s.id && s.base).map((s) => ({ id: s.id, name: s.base, description: typeof s.description === 'string' ? s.description : '' }));
  }
}
function topnavSources() {
  const live = pipelineTabRuns().map(runsLiveItem);
  const history = runsHistItems(historyCache.historyAll || []);
  return {
    live, history,
    projects: (state.projects || []).map((p) => ({ key: p.key, name: p.name || projectName(p.path) })),
    workspaces: (state.workspaces || []).map((w) => ({ id: w.id, name: w.name, projectCount: (w.projectPaths || []).length })),
    labels: [...new Set([...live, ...history].flatMap((r) => r.labels || []))].sort(),
    level: currentLevel(), flags: currentFlags(),
    models: (state.models || []).filter((m) => m && (m.custom === 'global' || m.custom === 'plugin' || m.custom === 'policy'))
      .map((m) => ({ id: m.id, label: m.label || m.id, source: m.custom, plugin: m.plugin || '' })),
    ...topnavLazy,
  };
}
function gotoHash(hash) {
  const target = String(hash).replace(/^#/, '');
  if (location.hash.slice(1) !== target) { location.hash = target; return; }
  const i = target.indexOf('/');
  showView(i < 0 ? target : target.slice(0, i), i < 0 ? '' : target.slice(i + 1));
}
const searchUnlock = createSearchUnlock({
  levelOk: (min) => levelAtLeast(min),
  flagOk: (key) => flagOn(key),
  openMode: () => levelCtl.open(),
  closeMode: () => levelCtl.close(),
  go: gotoHash,
  labsHash: (key) => `settings/experimental/${key}`,
});
document.addEventListener('worca:level', () => searchUnlock.changed());
document.addEventListener('worca:flags', () => searchUnlock.changed());
const topnavSearchRoot = $('.topnav-c .tsearch');
if (topnavSearchRoot) createTopnavSearch({
  doc: document, win: window, root: topnavSearchRoot,
  getSources: topnavSources,
  loadLazy: loadTopnavLazy,
  onAsk: (query) => { openChat({ text: query }); },
  askRow: () => (chatPage.askSide && chatPage.askSide.available() ? { title: 'Ask worca', meta: 'with this page' } : { title: 'Ask in Chat', meta: 'opens a chat' }),
  navigate: (href) => { location.hash = href; },
  openWorkflow: (id) => { void openWorkflowFromAsk(id); },
  openSetting: (row) => { if (row.locks && row.locks.length) searchUnlock.arm(row); else gotoHash(row.href); },
  onLabel: (label) => {
    if (!runsUi.view.labels.includes(label)) setRunsView({ labels: [...runsUi.view.labels, label] });
    goRunsList();
  },
  searchChats: (q) => fetch(`/api/ask/threads?limit=${CHAT_LIMIT}&q=${encodeURIComponent(q)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    .then((b) => chatRows(b && Array.isArray(b.threads) ? b.threads : [])),
  chatsFirst: () => document.body.classList.contains('view-chat'),
});

const railAtBoot = (railCollapsed() || (sideResize && sideResize.shown() !== SIDE_W_DEFAULT)) ? $('.sidebar') : null;
if (railAtBoot) railAtBoot.style.transition = 'none';
applySidebarCollapsed();
if (railAtBoot) {
  void railAtBoot.offsetWidth;
  railAtBoot.style.transition = '';
}

const mbarMenu = $('#mbar-menu');
const navScrim = $('#nav-scrim');
function setMobileNavOpen(open) {
  const next = !!open && (isPhoneNav() || isRailTier());
  if (next === mobileNavOpen) return;
  mobileNavOpen = next;
  const aside = $('.sidebar');
  const hadFocus = !!(aside && aside.contains(document.activeElement));
  document.body.classList.toggle('nav-open', next);
  mbarMenu?.setAttribute('aria-expanded', String(next));
  if (navScrim) navScrim.hidden = !next;
  for (const n of [$('.main'), $('#topnav'), $('body > .term-pane'), $('#ask-side')]) {
    if (n) n.toggleAttribute('inert', next);
  }
  paintAskSideCover();
  if (!isPhoneNav()) repaintNavMode();
  if (next) $('#side-close')?.focus();
  else if (hadFocus) (isPhoneNav() ? mbarMenu : $('#side-toggle'))?.focus();
}
mbarMenu?.addEventListener('click', () => setMobileNavOpen(!mobileNavOpen));
navScrim?.addEventListener('click', () => setMobileNavOpen(false));
$('#side-close')?.addEventListener('click', () => setMobileNavOpen(false));
$('.sidebar')?.addEventListener('click', (e) => {
  if (!mobileNavOpen) return;
  const b = e.target.closest && e.target.closest('button');
  if (!b || b.matches('[aria-haspopup]') || (b.closest('[role="menu"]') && !b.matches('[data-nav]'))) return;
  const lists = document.getElementById('side-lists');
  // Why: the list repaints under the click, so the pressed button is often detached by now.
  if (lists && (lists.contains(b) || (typeof e.composedPath === 'function' && e.composedPath().includes(lists)))) return;
  setMobileNavOpen(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !mobileNavOpen || e.defaultPrevented) return;
  if (document.querySelector('.viewer-modal:not(.hidden), .guide-layer')) return;
  setMobileNavOpen(false);
});
function onNavTierChange() {
  setMobileNavOpen(false);
  repaintNavMode();
}
for (const m of [phoneNavMq, railTierMq]) {
  if (!m) continue;
  if (typeof m.addEventListener === 'function') m.addEventListener('change', onNavTierChange);
  else if (typeof m.addListener === 'function') m.addListener(onNavTierChange);
}
function paintTopnavTitle(name) {
  const t = document.getElementById('topnav-title');
  if (t) t.textContent = pageTitle(name);
}

const budgetState = { budget: null, timer: null, fetching: false, pending: false, lastFetchMs: 0 };

const BUDGET_IDLE_REFETCH_MS = 5 * 60000;

const freeDailyState = { status: null, lastFetchMs: 0, fetching: false };

async function refreshFreeDaily({ force = false } = {}) {
  if (freeDailyState.fetching || (!force && Date.now() - freeDailyState.lastFetchMs < 20_000)) return;
  freeDailyState.fetching = true;
  freeDailyState.lastFetchMs = Date.now();
  try {
    const res = await fetch(`/api/openrouter/free-daily${force ? '?refresh=1' : ''}`);
    if (res.ok) freeDailyState.status = await safeJson(res);
  } catch {} finally { freeDailyState.fetching = false; }
  paintFreeDaily();
}

function paintFreeDaily() {
  paintSpendCard();
  applyFreeDailyToNewView();
  if (currentView() === 'models') paintProviderFreeDaily();
}

function paintProviderFreeDaily() {
  const line = providerFreeLine(freeDailyState.status);
  const root = providerRoot();
  const row = root && root.querySelector('.mv-pv-row[data-provider="openrouter"] .mv-pv-msg');
  if (!row || !line || (row.textContent && !row.dataset.freeDaily)) return;
  row.textContent = line;
  row.dataset.freeDaily = '1';
  row.className = 'hint mv-pv-msg';
}

async function refreshBudget() {
  refreshFreeDaily();
  if (budgetState.fetching) { budgetState.pending = true; return; }
  budgetState.fetching = true;
  try {
    do {
      budgetState.pending = false;
      budgetState.lastFetchMs = Date.now();
      try {
        const res = await fetch('/api/budget');
        const data = await safeJson(res);
        if (res.ok) { budgetState.budget = data; paintBudget(); }
      } catch {}
    } while (budgetState.pending);
  } finally { budgetState.fetching = false; budgetState.pending = false; }
}

function paintBudget() {
  const b = budgetState.budget;
  if (!b) return;
  paintAccount();
  paintSpendCard();
  applyBudgetToNewView();
  if (currentView() === 'settings' && router.currentSettingsTab === 'runs') paintBudgetReadout();
  repaintCostBanners();
}

function startBudgetTick() {
  if (budgetState.timer) return;
  const interval = typeof window.__budgetTickMs === 'number' ? window.__budgetTickMs : 60000;
  const idleRefetchMs = typeof window.__budgetIdleRefetchMs === 'number'
    ? window.__budgetIdleRefetchMs : BUDGET_IDLE_REFETCH_MS;
  budgetState.timer = setInterval(() => {
    if (usageResetPassed()) void refreshUsage();
    const b = budgetState.budget;
    if (!b) return;
    if (liveRuns().length || Date.now() >= b.windowEndMs) { refreshBudget(); return; }
    if (Date.now() - budgetState.lastFetchMs >= idleRefetchMs) { refreshBudget(); return; }
    b.msUntilReset = Math.max(0, b.windowEndMs - Date.now());
    paintBudget();
  }, interval);
  budgetState.timer.unref?.();
}

function attributedName(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s !== 'local' ? s : '';
}

const viewer = { shared: false, name: null };

function personShown(v) {
  return viewer.shared ? attributedName(v) : '';
}
function isViewer(name) {
  return !!(viewer.name && name && name.toLowerCase() === viewer.name.toLowerCase());
}
function personLabel(v) {
  const n = personShown(v);
  return !n ? '' : isViewer(n) ? 'you' : n;
}
function personIni(name, title) {
  const el = document.createElement('span');
  el.className = 'person-ini';
  el.textContent = personInitials(name);
  el.setAttribute('aria-hidden', 'true');
  if (title) el.title = title;
  return el;
}
function personChip(name, verb = 'Started by') {
  const chip = document.createElement('span');
  chip.className = 'person-chip';
  chip.title = `${verb} ${name}`;
  chip.append(personIni(name));
  const t = document.createElement('span');
  t.className = 'person-chip-name';
  t.textContent = name;
  chip.append(t);
  return chip;
}

let whoamiOnHello = false;
let appliedWhoami = null;

async function loadWhoami() {
  try {
    const res = await fetch('/api/whoami');
    if (!res.ok) return;
    const who = await res.json();
    const signature = JSON.stringify([who && who.name, who && who.source, who && who.shared, who && who.profileName]);
    if (signature === appliedWhoami?.signature) return;
    const previous = appliedWhoami;
    appliedWhoami = { signature, name: who && who.name, source: who && who.source };
    const otherPerson = previous && (previous.name !== appliedWhoami.name || previous.source !== appliedWhoami.source);
    const name = attributedName(who && who.name);
    viewer.shared = !!(who && who.shared === true && name);
    viewer.name = viewer.shared ? name : null;
    acctState.who = who;
    if (otherPerson) {
      setSavedName('');
      lookSettings.forgetDisplayName();
    }
    setProfileName(who && who.profileName);
    setNameSource(who && who.source);
    acctState.account = describeAccount(who, shownName());
    lookSettings.showNameRow(nameApplies());
    lookSettings.paintNamePlaceholder(profileName());
    paintAccount();
    paintIdentityCard(document.getElementById('acct-id'), acctState.account);
    if (viewer.shared) repaintPeople();
    if (otherPerson) reloadSettingsForPerson();
  } catch {}
}

function repaintPeople() {
  try { if (livePage.runDetailState.screen && runs.get(livePage.runDetailState.runId)) repaintRunDetail(runs.get(livePage.runDetailState.runId)); } catch {}
  try { if (Array.isArray(historyCache.historyAll) && historyCache.historyAll.length) paintHistory(); } catch {}
  try { if (inRunsView()) paintRunsList(); } catch {}
  try { schedulesView.repaint(); } catch {}
}

function reloadSettingsForPerson() {
  if (currentView() === 'settings' || currentView() === 'models') void loadSettings();
  else void loadSharedSettings();
}

const acctState = { account: describeAccount(null), who: null, away: null };
onShownName(() => {
  if (acctState.who) acctState.account = describeAccount(acctState.who, shownName());
  lookSettings.showNameRow(nameApplies());
  lookSettings.paintNamePlaceholder(profileName());
  paintAccount();
});
const acctBtn = document.getElementById('side-acct');
const acctMenu = document.getElementById('acct-menu');
const acctFly = createFlyout({ trigger: acctBtn, menu: acctMenu, mode: 'up', focusChecked: false, onOpen: () => { void paintTeamNotice(); } });
paintAppearanceIcon(document.querySelector('#acct-menu .theme-sect > .mi-ic'));
createFlyout({ trigger: document.getElementById('acct-lvl'), menu: document.getElementById('lvl-menu'), mode: 'beside', parent: acctMenu });
const usageState = { answer: null, fetching: false, pending: false };
const usageRow = document.getElementById('acct-usage');
const usageMenu = document.getElementById('usage-menu');
const usageFly = createFlyout({ trigger: usageRow, menu: usageMenu, mode: 'beside', parent: acctMenu,
  onOpen: () => { renderUsageMenu(usageMenu, currentUsageModel()); usageFly.reposition(); } });
const currentUsageModel = () => usageModel(usageState.answer, { now: Date.now() });
function usageResetPassed() {
  const hs = usageState.answer && Array.isArray(usageState.answer.harnesses) ? usageState.answer.harnesses : [];
  const now = Date.now();
  return hs.some((h) => h && Array.isArray(h.windows) && h.windows.some((w) => w && typeof w.resetsAt === 'number' && w.resetsAt <= now));
}
async function refreshUsage() {
  if (usageState.fetching) { usageState.pending = true; return; }
  usageState.fetching = true;
  try {
    do {
      usageState.pending = false;
      try {
        const res = await fetch('/api/usage-limits', { signal: AbortSignal.timeout(15000) });
        const data = await safeJson(res);
        if (res.ok && data && Array.isArray(data.harnesses)) usageState.answer = data;
      } catch {}
      paintUsage();
    } while (usageState.pending);
  } finally { usageState.fetching = false; usageState.pending = false; }
}
function paintUsage() {
  const model = currentUsageModel();
  const active = document.activeElement;
  const hadFocus = !!active && (usageMenu.contains(active) || usageRow.contains(active));
  if (!model.row && usageFly.isOpen()) usageFly.close();
  paintUsageRings(acctBtn, model);
  paintAccount();
  paintUsageRow(usageRow, model);
  renderUsageMenu(usageMenu, model);
  if (!model.row && hadFocus && acctFly.isOpen()) {
    const first = [...acctMenu.querySelectorAll('[role^="menuitem"]')].find((el) => !el.closest('[hidden]') && !el.hidden);
    first?.focus();
  }
  if (acctFly.isOpen()) acctFly.reposition();
  usageFly.reposition();
}
function paintAccount() {
  paintAccountCorner(acctBtn, acctState.account, {
    budget: budgetState.budget, away: acctState.away?.state === 'away',
    usageParts: ringParts(currentUsageModel()),
  });
}
paintAccount();

function paintSpendCard() {
  const mount = document.getElementById('acct-spend');
  if (!mount) return;
  const card = renderSpendCard(budgetState.budget, { fmt: { usd: fmtUsd, usd4: fmtUsd4 }, free: freeDailyState.status });
  const focused = mount.contains(document.activeElement) ? (document.activeElement.closest('.mc-free') ? '.mc-free' : '.mc-btn') : null;
  mount.replaceChildren(...(card ? [card] : []));
  mount.hidden = !card;
  if (focused) (mount.querySelector(focused) || acctBtn).focus();
  if (acctFly.isOpen()) acctFly.reposition();
}
acctMenu.addEventListener('click', (e) => {
  const b = e.target.closest('[data-nav]');
  if (!b || b.id === 'acct-settings') return;
  const target = b.dataset.hash || b.dataset.nav;
  if (location.hash.slice(1) === target) showView(...splitRoute(target));
  else location.hash = target;
});

const DEDUP_RESET_FRAMES = new Set(['hello', 'flags', 'git']);
const pokeMemoryPage = coalesce(() => {
  if (currentView() === 'settings' && router.currentSettingsTab === 'memory') settingsPage.loadMemory();
  if (currentView() === 'projects') void projectPage.projDetail?.memory?.load();
}, COMMENT_POKE_MS);
const FRAMES = {
  hello(msg) {
    const asked = historyCache.historyLoadToken;
    conn.back();
    if (whoamiOnHello) { whoamiOnHello = false; void loadWhoami(); }
    pokeMemoryPage();
    onHello(msg, { historyAsked: historyCache.historyLoadToken !== asked });
    refreshRunningActions();
    void refreshUsage();
    if (terminalTool) terminalTool.onHello(msg);
    if (toolPanel) toolPanel.onContextChange();
    if (Array.isArray(msg.extensionPairs)) msg.extensionPairs.forEach((r) => void promptExtensionPair(r));
  },
  flags(msg) {
    applyFlags(msg.flags);
    if (flagsTabCtl && currentView() === 'settings' && router.currentSettingsTab === 'experimental') void flagsTabCtl.load();
  },
  git(msg) { applyGit(msg.git); },
  'setup-apply'(msg) { guides.setupDialog?.onFrame(msg); },
  'ask-tool-tabs'(msg) {
    const v = toolPanel?.view();
    const onScreen = v?.side?.type === 'chat' && v.side.id === msg.threadId;
    const inColumn = !onScreen && !!chatPage.askSide?.shown?.() && chatPage.askPanel?.threadId?.() === msg.threadId;
    if (typeof msg.focus === 'string') { void toolPanel?.focusTab(msg.focus, stateOfTarget(msg.target), { show: onScreen || inColumn }); return; }
    if (!onScreen && !inColumn) return;
    if (onScreen) void toolPanel?.pullMirror();
    else void toolPanel?.pullChat(msg.threadId);
  },

  'channel-status'(msg) { onChannelStatus(msg); },

  'agentgen-progress'(msg) { onAgentGenEvent(msg); },

  'design-attached'(msg) { chatPage.askPanel?.setDesign(msg.threadId, msg.designId); },

  'history-pr'(msg) { onHistoryPr(msg); },

  'automations-changed'(msg) {
    if (currentView() === 'settings' && router.currentSettingsTab === 'automations') void loadAutomationsView();
    const sec = projectPage.projDetail && projectPage.projDetail.screen.querySelector('.pd-sec-automations');
    if (sec && sec.isConnected) void buildPdAutomations(sec, projectPage.projDetail.key);
    const wsec = workspacesPage.wsDetail && workspacesPage.wsDetail.screen && workspacesPage.wsDetail.screen.querySelector('.pd-sec-automations');
    if (wsec && wsec.isConnected) void buildWdAutomations(wsec, workspacesPage.wsDetail.id);
  },

  'run-pr-changed'(msg) {
    for (const fn of [...runPrListeners]) { try { fn(msg.pipelineId, msg.memberKey || null); } catch (e) { console.warn('run pr listener:', e); } }
    if (chatPage.askPanel) chatPage.chatWidgetsHost.onFrame(msg);
  },

  'pr-watch-changed'(msg) {
    refreshRdPrStatus(msg.projectKey, msg.pipelineId, msg.memberKey || '');
    refreshChatPrWatch(msg);
    const row = !msg.memberKey ? (historyCache.historyAll || []).find((p) => p && p.id === msg.pipelineId) : null;
    if (row && row.pr && typeof row.pr === 'object') { row.pr.fixing = !!msg.fixing; historyRowsEdited(); updateNavCounts(); scheduleRunsPaint(); }
    chatPage.chatRunCards?.refreshPipeline(msg.pipelineId);
    if (chatPage.askPanel) chatPage.chatWidgetsHost.onFrame(msg);
  },
  'round-changed'(msg) { chatPage.chatRunCards?.refreshPipeline(msg.origin); },
  'run-groups-changed'(msg) {
    gatherRunGroups();
    if (chatPage.askPanel) chatPage.chatWidgetsHost.onFrame(msg);
  },

  'memory-changed'({ scope }) {
    if (currentView() === 'settings' || scope === 'everywhere' || projectPage.projDetail?.key === scope) pokeMemoryPage();
  },
  'pipelines-changed'(msg) {
    pokeMemoryPage();
    if (msg.settledRunId && runs.has(msg.settledRunId)) runs.get(msg.settledRunId).settled = true;
    scheduleOnboardingRefresh();
    refreshAllCounts();
    refreshBudget();
    void refreshUsage();
    const goneRuns = new Set(Array.isArray(msg.removedRunIds) ? msg.removedRunIds : []);
    const gonePipelines = new Set(Array.isArray(msg.removedPipelineIds) ? msg.removedPipelineIds : []);
    const outdated = historyMayBeOutdated(gonePipelines);
    if (goneRuns.size || gonePipelines.size) dropParkedRuns((e) => goneRuns.has(e.runId) || gonePipelines.has(e.pipelineId));
    if (Array.isArray(msg.withdrawnRunIds) && msg.withdrawnRunIds.length) {
      const lost = new Set(msg.withdrawnRunIds);
      dropParkedRuns((e) => lost.has(e.runId), { anyStatus: true });
    }
    historyChanged({ outdated });
    gatherRunGroups();
    if (currentView() === 'stats') loadStatsView();
    if (currentView() === 'schedules') {
      clearTimeout(schedulesPipelinesTimer);
      schedulesPipelinesTimer = setTimeout(() => { if (currentView() === 'schedules') void schedulesView.load(); }, 1000);
    }
    if (chatPage.askPanel) chatPage.chatWidgetsHost.onFrame(msg);
  },
  'budget-changed'(msg) { refreshBudget(); },
  'usage-limits-changed'(msg) { void refreshUsage(); },
  'requirements-changed'(msg) { if (currentView() === 'requirements') void requirementsView.changed(msg.seq, msg.brief); },
  'workflow-tests-changed'(msg) { wfvTests.changed(msg); },
  'schedules-changed'(msg) {
    pokeMemoryPage();
    refreshAllCounts();
    gatherRunGroups();
    if (currentView() === 'schedules' || inRunsView() || router.currentShownView === 'group') void schedulesView.load().then(() => { if (inRunsView()) { paintRunsList(); rdRepaintOpenGlance(); } repaintLimitNotices(); paintGroupPageNow(); });
  },
  'extension-pair-request'(msg) { void promptExtensionPair(msg.request); },
  'extension-pairings-changed'(msg) { pairRequestResolved(msg.requestId); void paintExtensionPairings(); },
  notification(msg) {
    if (msg.type === 'notification') alerts.onScheduleNotification(msg.notification);
    refreshAllCounts();
    if (currentView() === 'schedules') void schedulesView.loadFeed();
  },
  'settings-changed'(msg) {
    void refreshAwayBodies().catch(() => {});
    if (currentView() === 'new') void loadRunDefaults(state.runTarget === 'workspace' ? '' : (state.projectDir || ''));
    if (currentView() === 'models') void loadModelsView();
    if (mvState.jobs.loaded) void loadJobs({ engines: false });
    reloadSettingsForPerson();
  },
  'away-hours'(msg) { onAwayHoursEdge(msg); },
  'onboarding-changed'(msg) { scheduleOnboardingRefresh(); },
  'clone-changed'(msg) { onCloneJob(msg.job); },
  'projects-changed'(msg) {
    if (msg.action === 'deleted' && msg.key) dismissSubject(projectSubject(msg.key));
    requirementsView.targetsChanged();
    chatPage.askPanel?.optionsChanged();
    scheduleOnboardingRefresh();
    refreshAllCounts();
    tmCache.at = 0;
    if (currentView() === 'projects') void refreshProjectsPage();
    else void loadProjects(selectedProjectRow()?.name || '', { quiet: true }).then(() => { if (state.wizard && state.wizard.imports.length) renderWizardImports(); });
  },
  'workspaces-changed'(msg) {
    requirementsView.targetsChanged();
    chatPage.askPanel?.optionsChanged();
    if (msg.workspaceId && WS_RESCAN_ENDS[msg.action]) endWsRescan(msg.workspaceId, WS_RESCAN_ENDS[msg.action], msg.runId || null);
    if (msg.workspaceId && msg.action === 'rescan-resumed' && msg.runId) resumeWsRescan(msg.workspaceId, msg.runId);
    scheduleOnboardingRefresh();
    refreshAllCounts();
    tmCache.at = 0;
    const before = state.workspaces.map((w) => w.id).join('\n');
    const refreshed = currentView() === 'workspaces' ? refreshWorkspacesPage(msg.action) : loadWorkspaces();
    void refreshed.then(() => {
      const changed = state.workspaces.map((w) => w.id).join('\n') !== before;
      if (changed && state.runTarget === 'workspace') void ensureWorkspaceOptions({ keepMembers: true });
    });
  },
  'team-metrics-changed'(msg) {
    scheduleOnboardingRefresh();
    tmCache.at = 0;
    if (currentView() === 'projects') paintProjectCells('metrics', true);
    if (currentView() === 'workspaces') paintWsMetricsRows(true);
    if (msg.action !== 'flush-failed' && currentView() === 'team-metrics') loadTeamMetricsView();
  },
  'plugins-changed'(msg) {
    requirementsView.importChanged();
    topnavPluginsStale = true;
    if (currentView() === 'marketplace') void marketplacePage.load({ background: true });
  },
  'marketplace-add-changed'(msg) { marketplacePage?.act('marketplaceAddChanged', msg.job); },
  'team-policy-changed'(msg) {
    scheduleOnboardingRefresh();
    void paintTeamNotice();
    tpCache.at = 0;
    if (currentView() === 'projects') paintProjectCells('policy', true);
    if (currentView() === 'workspaces') paintWsPolicyLines(true);
    if (currentView() === 'team-policy' && !tpState.editing) loadTeamPolicyView();
    if (currentView() === 'settings' && router.currentSettingsTab === 'runs') paintTeamCapsReadout(true);
    if (currentView() === 'marketplace') { void paintPluginsPolicy(true); void marketplacePage?.load(); }
    if (currentView() === 'connectors') refreshMcpSurfaces();
    if (currentView() === 'new') schedulePolicyLine();
  },

  'scripts-changed'() {
    state.scriptsList = [];
    gvAgentsDirty = true;
    if (router.currentShownView === 'workflows') void gvLoadAgents();
    if (scriptsCtl) scriptsCtl.onChanged();
  },
  'workflows-changed'() { if (router.currentShownView === 'workflows' && gvComposer) void wfvRefreshWorkflows(); },
  'actions-changed'() { refreshRunningActions(); for (const c of actionControllers) c.refresh(); refreshActionsStrips(); },

  'diff-comments-changed'(msg) {
    if (diffTab.hdCommentState && diffTab.hdCommentState.key === msg.storeKey && diffTab.hdCommentState.id === msg.pipelineId) {
      pokeOpenDiffTab();
    }
  },

  'readiness-changed'(msg) {
    const key = msg.action;
    const shown = key && (currentView() === 'projects'
      || [...document.querySelectorAll('.readiness-settings-card')].some((c) => c.dataset.key === key));
    if (shown) void refreshReadiness(key);
  },
  'readiness-added'(msg) {
    const toast = readinessAddedToast(msg, { run: () => openReadinessBreakdown(msg.projectKey) });
    if (toast) notify(toast);
  },

  'project-sync-changed'(msg) {
    const v = currentView();
    if (v === 'projects' || v === 'workspaces') void refreshSyncChips();
    if (v === 'new' && state.runTarget !== 'workspace' && !state.sync.busy && syncApplies() && effectiveBase()) void refreshSyncStatusQuiet();
  },
};
FRAMES['agentgen-done'] = FRAMES['agentgen-error'] = FRAMES['agentgen-progress'];
FRAMES['notifications-changed'] = FRAMES.notification;

const FRAME_FAMILIES = [
  ['design-', (msg) => { designStudio?.studio.pushFrame(msg); chatPage.chatHome?.pushDesignFrame(msg); if (msg.type === 'design-build' && designActivity.frame(msg)) updateNavCounts(); }],

  ['ask-', (msg) => {
    alerts.onAskFrame(msg);
    awayScreensaver?.onAskFrame(msg);
    chatPage.askPanel?.pushServerFrame(msg);
    if (chatPage.askPanel) chatPage.chatWidgetsHost.onFrame(msg);
    wfvChat?.pushFrame(msg);
    designStudio?.studio.pushAskFrame(msg);
    if (msg.type === 'ask-done' || msg.type === 'ask-error') {
      scheduleOnboardingRefresh();
      refreshBudget();
      if (currentView() === 'stats') loadStatsView();
    }
  }],
  ['scriptbench-', (msg) => { if (scriptsCtl) scriptsCtl.onFrame(msg); }],
  ['term-', (msg) => { terminalTool?.onFrame(msg); }],
  ['action-', (msg) => { for (const c of actionControllers) c.onFrame(msg); }],
];

const ATTACH_ONLY = new Set(['subagent', 'stepskills', 'stepgraphify', 'question-resolved', 'night-decision']);

const RUN_FRAMES = {
  log: (r, msg) => onLog(r, msg),
  question: (r, msg) => onQuestion(r, msg),
  'question-resolved': (r, msg) => onQuestionResolved(r, msg),
  'night-decision': (r, msg) => onNightDecision(r, msg),
  artifact: (r, msg) => onArtifact(r, msg),
  'artifact-gone': (r, msg) => onArtifactGone(r, msg),
  state: (r, msg) => onState(r, msg),
  title: (r, msg) => onTitle(r, msg),
  subagent: (r, msg) => onSubagent(r, msg),
  stepskills: (r, msg) => onStepSkills(r, msg),
  stepgraphify: (r, msg) => onStepGraphify(r, msg),
  done: (r, msg) => onDone(r, msg),
  error: (r, msg) => onError(r, msg),
  sessionHost: (r) => { r.sessionSeq = (r.sessionSeq || 0) + 1; },
};

function handleServerMessage(msg) {
  if (!msg || !msg.type) return;
  if (/-changed$/.test(msg.type) || DEDUP_RESET_FRAMES.has(msg.type)) { try { window.fetch?.dedupInvalidate?.(); } catch {} }

  if (Object.hasOwn(FRAMES, msg.type)) { FRAMES[msg.type](msg); return; }
  const family = typeof msg.type === 'string' ? FRAME_FAMILIES.find(([prefix]) => msg.type.startsWith(prefix)) : null;
  if (family) { family[1](msg); return; }

  if (msg.runId && wsRescans.size) pokeWsRescanRun(msg.runId);
  if (!msg.runId) return;
  if (msg.type === 'run-created') { onRunCreated(msg); return; }
  if (ATTACH_ONLY.has(msg.type) && !runs.has(msg.runId)) return;
  const heldRuns = runs.has(msg.runId) ? runs.size : -1;
  const r = upsertRun({ runId: msg.runId });
  if (alreadyApplied(r, msg)) return;

  if (Object.hasOwn(RUN_FRAMES, msg.type)) RUN_FRAMES[msg.type](r, msg);
  afterRunFrame(msg, heldRuns);
}

function onRunCreated(msg) {
  upsertRun({
    runId: msg.runId,
    title: msg.title,
    projectDir: msg.projectDir,
    status: msg.status || 'starting',
    startedAt: msg.startedAt,
    startedBy: msg.startedBy || undefined,
    lastAction: msg.lastAction || undefined,
    kind: msg.kind || 'run',
    workspaceId: msg.workspaceId || undefined,
    projectNames: Array.isArray(msg.projectNames) && msg.projectNames.length ? msg.projectNames : undefined,
    tags: Array.isArray(msg.tags) ? msg.tags : undefined,
    settled: false,
    workMode: msg.workMode || undefined,
    labels: Array.isArray(msg.labels) ? msg.labels : undefined,
  });
  updateNavCounts();
  renderPipelineTabs();
  renderRunningView();
  pokeAskRuns(msg.runId, 'run-created');
}

function afterRunFrame(msg, heldRuns) {
  const badges = msg.type !== 'log' || runs.size !== heldRuns;
  if (badges) updateNavCounts();
  if (badges) renderPipelineTabs();
  pokeAskRuns(msg.runId, msg.type);
  if (inRunsView()) renderRunningView({ skipDetail: msg.type === 'log' });
  if (msg.type !== 'log' && router.currentShownView === 'group') scheduleGroupPagePaint();
}

function onHello(msg, { historyAsked = false } = {}) {
  const ws = state.ws;
  const list = Array.isArray(msg.runs) ? msg.runs : [];
  const rebooted = !!(msg.bootId && state.serverBootId && state.serverBootId !== msg.bootId);
  noteBoot(state, msg.bootId, runs);
  applyServerMock(msg.serverMock);
  if (msg.flags) applyFlags(msg.flags);
  if (msg.git) applyGit(msg.git);
  if (rebooted) for (const r of runs.values()) r.staleBoot = true;

  const firstHello = !runStore.helloSeeded;
  if (!runStore.helloSeeded) {
    runStore.helloSeeded = true;
    for (const r0 of list) {
      if (!r0 || !r0.runId) continue;
      const terminal = isTerminalStatus(r0.status) && !openQuestion(r0);
      if (terminal && !lingering.has(r0.runId)) acknowledged.add(r0.runId);
    }
    persistIdSet(ACK_RUNS_KEY, acknowledged);
  }

  for (const r0 of list) {
    if (!r0 || !r0.runId) continue;
    const prev = runs.get(r0.runId);
    const prevQuestion = prev?.pendingQuestion || null;
    const question = openQuestion(r0);
    const pauseEnded = prev?.status === 'paused' && RD_TERMINAL.includes(r0.status);
    const missedFinish = !firstHello && RD_TERMINAL.includes(r0.status) && !question
      && (prev ? isLive(prev) : supersedesParkedCopy(r0.runId, r0.pipelineId));
    const rr = upsertRun({
      runId: r0.runId,
      title: r0.title,
      projectDir: r0.projectDir,
      status: r0.status,
      startedAt: r0.startedAt,
      pendingQuestion: question,
      kind: r0.kind || 'run',
      pipelineId: r0.pipelineId || null,
      pauseReason: r0.pauseReason || null,
      pauseDetail: r0.pauseDetail || null,
      limitEngine: r0.limitEngine || null,
      limitResetAt: r0.limitResetAt || null,
      modelConfirm: r0.modelConfirm || null,
      limitScope: r0.limitScope || null,
      limitModel: r0.limitModel || null,
      runEngine: r0.runEngine || undefined,
      runEngines: Array.isArray(r0.runEngines) ? r0.runEngines : undefined,
      execEnv: r0.execEnv || undefined,
      execEnvWaiting: !!r0.execEnvWaiting,
      execEnvPreparing: r0.execEnvPreparing || undefined,
      execEnvWaitUntil: r0.execEnvWaitUntil || undefined,
      execEnvReview: Array.isArray(r0.execEnvReview) ? r0.execEnvReview : undefined,
      startedBy: r0.startedBy || undefined,
      lastAction: r0.lastAction || undefined,
      workspaceId: r0.workspaceId || undefined,
      projectNames: Array.isArray(r0.projectNames) && r0.projectNames.length ? r0.projectNames : undefined,
      night: r0.night || undefined,
      networkWait: r0.networkWait || null,
      tags: Array.isArray(r0.tags) ? r0.tags : undefined,
      settled: typeof r0.settled === 'boolean' ? r0.settled : undefined,
      labels: Array.isArray(r0.labels) ? r0.labels : undefined,
      workMode: r0.workMode || undefined,
    });
    if (r0.stepper && rr.stepper == null) rr.stepper = r0.stepper;
    if (missedFinish && isPipelineRun(rr)) finishRun(rr, r0.status);
    if (question) alerts.onQuestion(alertRun(rr), question, { backfill: firstHello });
    else if (prevQuestion && prevQuestion.id != null) alerts.onResolved(alertRun(rr), { id: prevQuestion.id });
    if (r0.status === 'paused' && !question) alerts.onPaused(alertRun(rr), r0.pauseReason, { backfill: firstHello });
    else if (pauseEnded) {
      alerts.onResolved(alertRun(rr));
      rr.finishedAtMs = null;
    }

    const nonTerminal =
      r0.status === 'starting' || r0.status === 'running' || r0.status === 'pausing' ||
      r0.status === 'paused' || (question != null);
    if (nonTerminal && ws && state.wsReady && !state.helloSubscribed.has(r0.runId)) {
      state.helloSubscribed.add(r0.runId);
      try {
        ws.send(JSON.stringify({ type: 'subscribe', runId: r0.runId }));
      } catch {}
    }
  }
  const listed = new Set(list.map((r0) => r0?.runId));
  for (const r of [...runs.values()]) if (r.kind === 'agentgen' && !listed.has(r.runId)) runs.delete(r.runId);
  if (rebooted) {
    for (const r of runs.values()) {
      if (!r.staleBoot || !['starting', 'running', 'pausing'].includes(r.status)) continue;
      applyServerStatus(r, 'interrupted');
      r.pendingQuestion = null;
    }
  }

  pokeAskRuns(null, 'hello');
  chatPage.askPanel?.onHello(msg.ask);
  wfvChat?.onHello();
  designStudio?.studio.onHello({ rebooted });
  chatPage.chatHome?.onHello();
  designActivity.hello(msg.design);

  if (diffTab.hdCommentState) pokeOpenDiffTab();

  refreshAllCounts();
  refreshBudget();
  const cur = currentView();
  if (inRunsView(cur)) renderRunningView();
  const first = firstHistoryAsk();
  if (inRunsView(cur) || first) { loadHistoryView(); void loadRunGroups(); } else if (!historyAsked && historyMayBeOutdated()) { loadHistoryView({ force: true }); void loadRunGroups(); }
}

async function fetchAgents() {
  try {
    const res = await fetch('/api/agents');
    if (!res.ok) return null;
    return await safeJson(res);
  } catch {
    return null;
  }
}

async function listWorkflows() { return (await listWorkflowsApi()) || []; }

let gvComposer = null;
let gvAgents = [];
let gvAgentsAll = [];
let gvScripts = [];
let gvPortsFn = portsFnFor({});
let gvAgentsDirty = false;
let wfvShell = null;
let wfvLibrary = null;
let wfvReturn = 'chat';
let wfvSheet = '';
let wfvRuntimes = null;
let wfvChat = null;
const WFV_SESSION = mintId('cs_');
const wfvPendingDraft = { agent: null, script: null, build: null };
let wfvOpens = 0, wfvRevealId = '';
const gvNewIds = new Set();
const WF_ID_RE = /^[A-Za-z0-9_-]+$/;

const saves = pendingSaves();
const gvApi = {
  agents: async () => { const r = await fetchAgents(); return Array.isArray(r) ? r : (r && r.agents) || []; },
  agentsAll: async () => {
    const res = await fetch('/api/agents?all=1');
    if (!res.ok) throw new Error(`agents ${res.status}`);
    const d = await safeJson(res);
    return Array.isArray(d) ? d : (d && d.agents) || [];
  },
  config: async () => {
    const [res, def] = await Promise.all([fetch('/api/config'), fetch('/api/run-defaults').then((r) => (r.ok ? safeJson(r) : null)).catch(() => null)]);
    const d = await safeJson(res);
    const defaultEngine = (def && def.engine && typeof def.engine.value === 'string' && def.engine.value) || 'claude';
    return { models: d.models || [], efforts: d.efforts || [], subagentModels: d.subagentModels || [], defaultEngine };
  },
  listWorkflows: async () => listWorkflows(),
  listArchived: async () => {
    try {
      const res = await fetch('/api/workflows?archived=1');
      if (!res.ok) return [];
      const d = await safeJson(res);
      return Array.isArray(d && d.workflows) ? d.workflows : [];
    } catch { return []; }
  },
  readWorkflow: async (id) => {
    const res = await saves.read(`workflow ${id}`, () => fetch(`/api/workflows/${encodeURIComponent(id)}`));
    if (!res.ok) return null;
    return safeJson(res);
  },
  scripts: async () => {
    const res = await fetch('/api/scripts');
    if (!res.ok) throw new Error(`scripts ${res.status}`);
    const d = await safeJson(res);
    return Array.isArray(d && d.scripts) ? d.scripts : [];
  },
  saveWorkflow: async (body) => {
    const { ok, status, data: d } = await saves.save(`workflow ${body.id}`, () => jsonResult('POST', '/api/workflows', body));
    if (!ok) return { ok: false, status, issues: d.issues || d.errors, error: status ? d.error : refusalText(0), id: d.id };
    setTimeout(() => void wfvVersions.refresh(), 0);
    return { ok: true, workflow: d.workflow || d };
  },
  ...workflowVersionsApi({ fetch: (...a) => fetch(...a) }),
  deleteWorkflow: async (id) => {
    try {
      const res = await fetch(`/api/workflows/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) return { ok: true };
      const d = await safeJson(res);
      return { ok: false, status: res.status, error: (d && d.error) || `delete failed (${res.status})` };
    } catch { return { ok: false, status: 0, error: refusalText(0) }; }
  },
  importWorkflow: async (workflow, { dryRun = false, acceptScripts = false } = {}) => {
    let res;
    try {
      res = await fetch('/api/workflows/import-json', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workflow, ...(dryRun ? { dryRun: true } : {}), ...(acceptScripts ? { acceptScripts: true } : {}) }),
      });
    } catch { return { ok: false, status: 0, error: refusalText(0, null, dryRun ? 'GET' : 'POST') }; }
    const d = await safeJson(res);
    if (!res.ok) {
      return { ok: false, status: res.status, error: (d && d.error) || `import failed (${res.status})`, summary: d && d.summary, issues: d && d.errors };
    }
    if (dryRun) return { ok: true, scriptNodes: (d && d.scriptNodes) || [], warnings: (d && d.warnings) || [], requestedName: d && d.requestedName };
    return { ok: true, workflow: d.workflow, renamed: !!d.renamed, requestedName: d.requestedName, warnings: d.warnings || [], scriptNodes: d.scriptNodes || [] };
  },
};

function wfvEls() {
  const g = (id) => document.getElementById(id);
  return {
    root: g('wfv'), stage: g('wfv-stage'), canvas: g('wfv-canvas'), chip: g('wfv-chip'), back: g('wfv-back'),
    wfMenu: g('wfv-wf-menu'), name: g('wfv-name'), docState: g('wfv-doc'), errors: g('wfv-errors'), importFile: g('wfv-import-file'),
    status: g('wfv-status'), statusMore: g('wfv-status-more'),
    libToggle: g('wfv-lib-toggle'), saveWrap: g('wfv-savewrap'), save: g('wfv-save'), saveReason: g('wfv-save-reason'), add: g('wfv-add'),
    autolayout: g('wfv-autolayout'), zoom: g('wfv-zoom'), zoomLabel: g('wfv-zoom-label'), overlay: g('wfv-overlay'),
    library: g('wfv-library'), sheet: g('wfv-sheet'), sheetTitle: g('wfv-sheet-title'), sheetClose: g('wfv-sheet-close'),
    dialogHost: g('wfv-dialog-host'), chat: g('wfc'),
  };
}

async function gvLoadAgents() {
  if (!gvComposer) return;
  gvComposer.setReady(false);
  const runtimes = wfvRuntimes || await scriptsApi.runtimes().then((r) => (r.ok ? (wfvRuntimes = r.data) : {}), () => ({}));
  try {
    const [pal, all, cfg, scripts] = await Promise.all([gvApi.agents(), gvApi.agentsAll(), gvApi.config(), gvApi.scripts()]);
    gvAgentsDirty = false;
    gvAgents = pal; gvAgentsAll = all; gvScripts = scripts;
    gvPortsFn = portsFnFor(indexByKey(all), indexByKey(scripts));
    gvComposer.setModels(cfg);
    gvComposer.setAgents(indexByKey(pal));
    gvComposer.setScripts(indexByKey(scripts));
    gvComposer.setReady(true);
    wfvLibrary?.setData({ agents: all, scripts, runtimes, loadError: '' });
  } catch {
    gvComposer.setReady(false);
    wfvLibrary?.setData({ loadError: 'Couldn’t load agents. ', retry: () => { void gvLoadAgents(); } });
  }
}

function invalidateAgentCaches() {
  state.agents = {};
  gvAgentsDirty = true;
  return gvComposer && router.currentShownView === 'workflows' ? gvLoadAgents() : Promise.resolve();
}

async function wfvRefreshWorkflows() {
  scheduleOnboardingRefresh();
  const [rows, archived] = await Promise.all([gvApi.listWorkflows(), gvApi.listArchived()]);
  gvComposer?.setSavedDomains([...new Set(rows.map((w) => w.domain || 'general'))].sort());
  wfvLibrary?.setData({ workflows: rows, archived, newIds: gvNewIds });
  void loadHomePins();
}

async function wfvRevealWorkflow(id) {
  await wfvRefreshWorkflows();
  wfvShellActions().openLibrary('workflows');
  wfvLibrary?.highlight('workflow', id);
}

async function initWorkflows() {
  if (gvComposer) {
    gvComposer.resume();
    if (gvAgentsDirty) await gvLoadAgents();
    await wfvRefreshWorkflows();
    return false;
  }
  const els = wfvEls();
  const insBody = document.createElement('div');
  insBody.className = 'wfv-ins';
  gvComposer = createComposer({
    canvas: els.canvas, chip: els.chip, name: els.name, errors: els.errors, autoBtn: els.autolayout,
    saveBtn: els.save, saveWrap: els.saveWrap, saveReason: els.saveReason, docState: els.docState, insBody, dialogHost: els.dialogHost,
  }, {
    doc: document, api: gvApi, portsFn: (node) => gvPortsFn(node),
    highlight: scriptHighlight,
    notify: (o) => notify(o),
    allLevels: true,
    insetRight: () => {
      if (!(window.innerWidth <= 760 && wfvLibrary && wfvLibrary.isOpen())) return 0;
      const stageW = gvComposer ? gvComposer.view.stage.getBoundingClientRect().width : 0;
      return stageW - 396 >= 200 ? 396 : 0;
    },
  });
  gvComposer.mount();
  gvComposer.hooks.onSaved = () => { void wfvRefreshWorkflows(); };
  gvComposer.hooks.confirmDiscard = () => confirmModal({
    title: 'Discard unsaved changes?',
    message: 'This pipeline has edits you have not saved.\n\nReplacing the canvas discards them and clears the undo history.',
    confirmLabel: 'Discard',
    danger: true,
  });
  wfvLibrary = createLibrary({ doc: document, host: els.library, actions: wfvLibraryActions() });
  wfvShell = createWorkflowsShell({ doc: document, els: { ...els, inspector: insBody }, composer: gvComposer, actions: wfvShellActions() });
  wfvVersions.mount();
  wfvChat = createChatDock({
    doc: document, host: els.chat, composer: gvComposer, sessionId: WFV_SESSION,
    fetch: (...a) => fetch(...a),
    sendWs: (obj) => { const sock = state.ws; if (sock && state.wsReady) { try { sock.send(JSON.stringify(obj)); } catch {} } },
    storage: (() => { try { return window.localStorage; } catch { return null; } })(),
    renderMarkdown: (text, mount) => {
      const out = hdMarkdown.render(text);
      if (out && out.kind === 'md') { mount.classList.add('ask-md'); mount.replaceChildren(out.frag); return; }
      mount.textContent = text;
      if (!hdMarkdown.isReady() && !hdMarkdown.isFailed()) void hdMarkdown.ensure().then((ok) => { if (ok) wfvChat?.repaint(); });
    },
    actions: wfvChatActions(),
    canvas: () => wfvChatCanvas(),
    stage: els.stage, cluster: document.getElementById('wfv-br'), beside: [els.add, els.autolayout?.parentElement],
    confirm: (o) => confirmModal(o),
    projects: async () => {
      const r = await fetch('/api/projects');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await safeJson(r);
      return Array.isArray(d.projects) ? d.projects : [];
    },
    workspaces: async () => {
      const r = await fetch('/api/workspaces');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await safeJson(r);
      return Array.isArray(d.workspaces) ? d.workspaces : [];
    },
  });
  els.sheetClose?.addEventListener('click', () => { void wfvRequestCloseSheet(); });
  els.sheet?.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || ev.defaultPrevented) return;
    if (wfvSheet === 'script' && el.scriptsHost && el.scriptsHost.contains(ev.target)) return;
    if (ev.target && ev.target.closest && ev.target.closest('.code-editor')) return;
    if (el.confirmModal && !el.confirmModal.classList.contains('hidden')) return;
    ev.preventDefault();
    ev.stopPropagation();
    void wfvRequestCloseSheet();
  });
  gvComposer.loadTemplate(null);
  wfvSetLibraryOpen(window.innerWidth > 760);
  await gvLoadAgents();
  await wfvRefreshWorkflows();
  gvComposer.fit();
  return true;
}

function wfvSetLibraryOpen(open) {
  wfvLibrary?.setOpen(open);
  wfvShell?.paintLibToggle(open);
}

const wfvVersions = createWorkflowVersions({ doc: document, win: window, composer: () => gvComposer, api: gvApi,
  confirmModal, tests: () => wfvTests });
const wfvTests = createWorkflowTests({ doc: document, win: window, fetch: (...a) => fetch(...a), composer: () => gvComposer,
  api: gvApi, versions: () => wfvVersions, currentView, confirmModal, openNewPipeline, hdMarkdown,
  mock: () => serverMock.on, runPageShows: (pid) => !!historyDetail.histDetailState && historyDetail.histDetailState.id === pid });

function wfvShellActions() {
  return {
    engines: (onLoad) => readyEngineRows(onLoad),
    addModel: (engine) => addModelOn(engine),
    pinState: () => { const t = gvComposer.template(); return t && t.id ? { id: t.id, pinned: homePinned(t.id) } : null; },
    togglePin: () => { const t = gvComposer.template(); if (t && t.id) void toggleHomePin(t); },
    back: () => { location.hash = wfvReturn || 'chat'; },
    newCanvas: () => { wfvOpens += 1; void gvComposer.newCanvas().then((t) => { if (t) gvComposer.fit(); }); },
    openLibrary: (tab) => { wfvSetLibraryOpen(true); wfvLibrary?.open(tab); },
    toggleLibrary: () => wfvSetLibraryOpen(!wfvLibrary.isOpen()),
    importFile: async (f) => {
      let obj;
      try { obj = JSON.parse(await f.text()); }
      catch (e) { notify({ tone: 'err', title: 'Not a valid workflow file', detail: `${f.name} is not valid JSON: ${e.message}` }); return; }
      await gvImportWorkflowObject(obj);
    },
    exportCurrent: () => {
      const t = gvComposer.template();
      const exportRow = (wf) => openExportModal({ id: wf.id, name: wf.name || wf.id, versionable: workflowCanHaveVersions(wf) });
      if (t.id && !gvComposer.isDirty()) { exportRow(t); return; }
      if (gvComposer.isPristine()) {
        wfvSetLibraryOpen(true); wfvLibrary?.open('workflows');
        notify({ tone: 'info', title: 'Pick a pipeline to export', detail: 'Each saved pipeline has Export… in its ⋯ menu in the Library.' });
        return;
      }
      gvComposer.openSaveDialog({ then: exportRow });
    },
    newAgent: () => { location.hash = 'workflows/agents/new'; },
    newScript: () => { location.hash = 'workflows/scripts/new'; },
    afterRender: () => {
      wfvChat?.repaint();
      const placed = gvComposer.placedKinds().filter((k) => k === 'task' || k === 'end').sort().join(',');
      const openId = gvComposer.template().id || '';
      if (placed === wfvLibSig.placed && openId === wfvLibSig.openId) return;
      wfvLibSig = { placed, openId };
      wfvLibrary?.setData({ placedKinds: gvComposer.placedKinds(), openId });
    },
  };
}
let wfvLibSig = { placed: null, openId: null };

function wfvChatCanvas() {
  const t = gvComposer.serialize();
  return { sessionId: WFV_SESSION, docToken: gvComposer.docToken(), dirty: gvComposer.isDirty(), selection: gvComposer.selection(),
    graph: { id: t.id || '', name: t.name || '', domain: t.domain || '', nodes: t.nodes, wires: t.wires } };
}

function wfvChatActions() {
  return {
    notify: (o) => notify(o),
    reloadRegistry: () => gvLoadAgents(),
    libraryHas: (key, kind) => (kind !== 'script' && gvAgentsAll.some((a) => a.key === key)) || (kind !== 'agent' && gvScripts.some((s) => s.key === key)),
    openAgentDraft: (d) => openAgentDraft({ meta: { ...(d.meta || {}), key: d.key }, markdown: d.markdown || '' }),
    openScriptDraft: (d) => openScriptDraft({ meta: { ...(d.meta || {}), key: d.key }, source: d.source || '', sourceWin32: d.sourceWin32 || null, cases: d.cases || [] }),
    saveAgentDraft: async (d) => {
      try {
        const res = await fetch('/api/agents', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ meta: coerceDraftIcon({ ...(d.meta || {}), key: d.key }), markdown: d.markdown || '' }) });
        const data = await safeJson(res);
        if (!res.ok) return { ok: false, status: res.status, error: data.error || `HTTP ${res.status}` };
        await invalidateAgentCaches();
        notify({ tone: 'ok', title: `Agent "${data.meta.key}" created.` });
        wfvLibrary?.highlight('agent', data.meta.key);
        return { ok: true, key: data.meta.key };
      } catch (e) { return { ok: false, error: failureText(e), ...(lostAnswer(e) ? { status: 0 } : {}) }; }
    },
    saveScriptDraft: async (d) => {
      const r = await scriptsApi.create({ meta: { ...(d.meta || {}), key: d.key }, source: d.source || '', sourceWin32: d.sourceWin32 || null });
      if (!r.ok) return { ok: false, status: r.status, error: (r.data && r.data.error) || `HTTP ${r.status}` };
      const key = (r.data.meta && r.data.meta.key) || d.key;
      if (Array.isArray(d.cases) && d.cases.length) {
        const c = await scriptsApi.writeCases(key, d.cases);
        if (!c.ok) notify({ tone: 'warn', title: `Saved "${key}". Its test cases ${c.status === 0 ? 'may not be' : 'were not'} saved.`, detail: bareReason(c.data && c.data.error) });
      }
      notify({ tone: 'ok', title: `Saved "${key}".` });
      await gvLoadAgents();
      wfvLibrary?.highlight('script', key);
      return { ok: true, key };
    },
  };
}

function askComposerActions() {
  const a = wfvChatActions();
  return {
    notify: a.notify,
    saveAgentDraft: a.saveAgentDraft,
    saveScriptDraft: a.saveScriptDraft,
    openAgentDraft: a.openAgentDraft,
    openScriptDraft: a.openScriptDraft,
    openBuild: (build) => openBuildFromAsk(build),
  };
}

async function openBuildFromAsk(build) {
  wfvPendingDraft.build = build;
  if (location.hash.slice(1) === 'workflows' && gvComposer) await routeWorkflows('');
  else location.hash = 'workflows';
}

function refuseSharing(id, title) {
  if (id !== HINDSIGHT_WORKFLOW_ID) return false;
  notify({ tone: 'err', title, detail: NOT_SHARED_TEXT });
  return true;
}

async function wfvOpenSaved(id, { copy = false } = {}) {
  if (refuseSharing(id, 'Could not open the workflow')) return null;
  const mine = wfvOpens += 1, full = await gvApi.readWorkflow(id).catch(() => null);
  if (!full) {
    notify({ tone: 'err', title: 'Could not open the workflow', detail: goneWorkflowText(id) ?? `"${id}" was deleted or renamed, or Worca did not answer.` });
    return null;
  }
  if (mine !== wfvOpens || !(await wfvTests.guardOpen(copy ? null : id))) return false;
  const opened = copy || isBuiltinWorkflow(full) ? await gvComposer.openCopy(full) : await gvComposer.openTemplate(full);
  if (opened) gvComposer.fit();
  return Boolean(opened);
}

async function routeWorkflows(param = '') {
  const [head, ...rest] = String(param || '').split('/');
  const sub = rest.join('/');
  if (head === 'agents') {
    if (sub === 'new' || sub.startsWith('new/')) { const draft = wfvPendingDraft.agent; wfvPendingDraft.agent = null; wfvOpenSheet('agent-new', { draft }); return; }
    if (sub) { const [key, mode] = sub.split('/'); wfvOpenSheet('agent', { key, edit: mode === 'edit' }); return; }
    wfvCloseSheet();
    wfvShellActions().openLibrary('agents');
    return;
  }
  if (head === 'scripts') {
    if (sub) {
      const isNew = sub === 'new' || sub.startsWith('new/');
      const draft = isNew ? wfvPendingDraft.script : null;
      if (isNew) wfvPendingDraft.script = null;
      wfvOpenSheet('script', { param: sub, draft });
      return;
    }
    wfvCloseSheet();
    wfvShellActions().openLibrary('scripts');
    return;
  }
  wfvCloseSheet();
  if (!head && wfvPendingDraft.build) {
    const build = wfvPendingDraft.build; wfvOpens += 1;
    wfvPendingDraft.build = null;
    await gvLoadAgents();
    if (await gvComposer.guardDiscard()) { gvComposer.loadDraft(build); gvComposer.fit(); }
    return;
  }
  if (!head) return;
  const reveal = wfvRevealId === head;
  wfvRevealId = '';
  try { window.history.replaceState(null, '', '#workflows'); } catch {}
  if (!WF_ID_RE.test(head)) {
    notify({ tone: 'err', title: 'Could not open the workflow', detail: `"${head}" is not a workflow id or a Workflows address.` });
    return;
  }
  const opened = await wfvOpenSaved(head);
  if (reveal && opened !== null) await wfvRevealWorkflow(head);
  wfvTests.route(head, sub, opened);
}

async function enterWorkflowsView(param = '', prevView = '') {
  if (prevView === 'workflows' && gvComposer) { await routeWorkflows(param); return; }
  const first = await initWorkflows();
  if (!first) gvComposer.fit();
  await routeWorkflows(param);
  void wfvTests.refresh();
}

let wfvSheetOpener = null;

function wfvOpenSheet(pane, opts = {}) {
  const els = wfvEls();
  if (wfvSheet && wfvSheet !== pane) wfvTearDownPane(wfvSheet);
  if (!wfvSheet) {
    const a = document.activeElement;
    wfvSheetOpener = a && a !== document.body && !els.sheet.contains(a) ? { id: a.id || '', focusKey: (a.dataset && a.dataset.focusKey) || '' } : null;
    for (const n of [els.stage, els.library]) n?.setAttribute('inert', '');
  }
  wfvSheet = pane;
  for (const p of els.sheet.querySelectorAll('.wfv-pane')) p.hidden = p.dataset.pane !== pane;
  els.sheet.hidden = false;
  wfvShell?.closePopovers();
  gvComposer.suspend();
  let painted = null;
  if (pane === 'agent-new') { els.sheetTitle.textContent = 'New agent'; painted = enterAgentWizard(opts); }
  else if (pane === 'agent') { els.sheetTitle.textContent = 'Agent'; painted = openAgentSheet(opts.key, { edit: !!opts.edit }); }
  else if (pane === 'script') { els.sheetTitle.textContent = 'Script'; mountScriptsView(opts.param || '', { draft: opts.draft || null }); }
  wfvFocusSheet(pane, painted);
}

function wfvFocusSheet(pane, painted) {
  const els = wfvEls();
  if (!els.sheet.contains(document.activeElement)) els.sheetClose?.focus();
  void Promise.resolve(painted).then(() => {
    if (wfvSheet !== pane || document.activeElement !== els.sheetClose) return;
    const host = els.sheet.querySelector(`.wfv-pane[data-pane="${pane}"]`);
    const field = host && [...host.querySelectorAll('input, textarea, select')]
      .find((n) => n.type !== 'hidden' && n.type !== 'file' && !n.disabled && !n.closest('[hidden], .hidden'));
    if (field) field.focus();
  });
}

function wfvRefocus(to) {
  const a = document.activeElement;
  if (a !== document.body && !a.closest('[hidden], .hidden')) return;
  (to || wfvEls().sheetClose).focus();
}

function wfvTearDownPane(pane) {
  if (pane === 'script' && scriptsCtl) { scriptsCtl.destroy(); scriptsCtl = null; }
  if (pane === 'agent-new') leaveAgentWizard();
  if (pane === 'agent') leaveAgentSheet();
}

function wfvCloseSheet() {
  if (!wfvSheet) return;
  const pane = wfvSheet;
  const agentKey = agentsPage.agentSheetKey;
  wfvSheet = '';
  wfvTearDownPane(pane);
  setAgentsMsg('', '');
  const els = wfvEls();
  const lost = (a) => !a || a.contains(els.sheet) || els.sheet.contains(a) || !a.isConnected || !!a.closest('[hidden], .hidden');
  const hadFocus = lost(document.activeElement);
  els.sheet.hidden = true;
  for (const n of [els.stage, els.library]) n?.removeAttribute('inert');
  const opener = wfvSheetOpener;
  wfvSheetOpener = null;
  if (router.currentShownView === 'workflows') gvComposer?.resume();
  if (!hadFocus || router.currentShownView !== 'workflows') return;
  const gone = pane === 'agent' && agentKey && !agentsPage.hasAgent(agentKey);
  const byId = opener && opener.id ? document.getElementById(opener.id) : null;
  if (byId && !byId.closest('[hidden], .hidden')) byId.focus();
  else if (opener && opener.focusKey && wfvLibrary?.isOpen() && !(gone && `${opener.focusKey}:`.startsWith(`agent:${agentKey}:`))) wfvLibrary.render(opener.focusKey);
  if (lost(document.activeElement)) els.libToggle?.focus();
}

function wfvSheetLoss() {
  if (wfvSheet === 'script' && scriptsCtl && scriptsCtl.isDirty()) return 'This script has unsaved changes. Leave the page and discard them?';
  if (wfvSheet === 'agent' && agentSheetDirty()) return 'This agent has unsaved changes. Leave and discard them?';
  return agentWizardLoss();
}

async function wfvRequestCloseSheet() {
  const loss = wfvSheetLoss();
  if (loss) {
    const back = document.activeElement;
    const ok = await confirmModal({ title: 'Discard changes', message: loss, confirmLabel: 'Discard', danger: true });
    if (!ok) { back.focus(); wfvRefocus(); return; }
  }
  wfvGoCanvas();
}

function wfvGoCanvas() {
  if (location.hash.slice(1) === 'workflows') wfvCloseSheet();
  else location.hash = 'workflows';
}

if (typeof window !== 'undefined') window.__gv = () => (gvComposer ? { c: gvComposer, v: gvComposer.view } : null);
if (typeof window !== 'undefined') window.__gvImport = (obj) => gvImportWorkflowObject(obj);
if (typeof window !== 'undefined') window.__wfv = { chatActions: () => wfvChatActions(), routeWorkflows, wfvOpenSheet, wfvCloseSheet, openAgentDraft, openScriptDraft, openBuildFromAsk, sheet: () => wfvSheet, library: () => wfvLibrary, chat: () => wfvChat, session: WFV_SESSION };

function workflowsExit() {
  wfvCloseSheet();
  wfvShell?.closePopovers();
  for (const d of document.querySelectorAll('#wfv-dialog-host dialog[open]')) {
    if (typeof d.close === 'function') d.close(); else d.removeAttribute('open');
  }
  if (gvComposer) gvComposer.suspend();
}

function wfvLibraryActions() {
  const scriptsList = async () => { const r = await scriptsApi.list(); return r.ok && Array.isArray(r.data.scripts) ? r.data.scripts : []; };
  return {
    portsFn: (n) => gvPortsFn(n),
    isPinned: homePinned,
    togglePin: (wf) => void toggleHomePin(wf),
    closeLibrary: () => { wfvSetLibraryOpen(false); document.getElementById('wfv-lib-toggle')?.focus(); },
    addToCanvas: (payload) => {
      const node = gvComposer.spawn(toSpawnEntry(payload));
      if (node) gvComposer.view.centerOn(node.id);
    },
    editWorkflow: (id) => wfvOpenSaved(id),
    useAsTemplate: (id) => wfvOpenSaved(id, { copy: true }),
    ...wfvVersions.libraryActions(wfvOpenSaved),
    deleteWorkflow: async (wf) => {
      const schedNote = await scheduleDependentsNote(`workflowId=${encodeURIComponent(wf.id)}`, 'They will fail to start until you point them at another pipeline.');
      const ok = await confirmModal({ title: 'Delete pipeline', danger: true, confirmLabel: 'Delete',
        message: `Delete "${wf.name || wf.id}"?\n\nThis cannot be undone.${schedNote}` });
      if (!ok) return;
      const r = await gvApi.deleteWorkflow(wf.id);
      if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Not deleted', 'It may not have been deleted'), detail: r.error }); return; }
      notify({ tone: 'ok', title: `Pipeline deleted: ${wf.name || wf.id}` });
      await wfvRefreshWorkflows();
    },
    deleteArchived: async (wf) => {
      const ok = await confirmModal({ title: 'Delete pipeline', danger: true, confirmLabel: 'Delete',
        message: `Delete "${wf.name || wf.id}"?\n\nThis cannot be undone.` });
      if (!ok) return;
      const r = await gvApi.deleteWorkflow(wf.id);
      if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Not deleted', 'It may not have been deleted'), detail: r.error }); return; }
      await wfvRefreshWorkflows();
    },
    exportWorkflow: (wf) => refuseSharing(wf.id, 'Not exported') || openExportModal({ id: wf.id, name: wf.name || wf.id, versionable: workflowCanHaveVersions(wf) }),
    newAgent: () => { location.hash = 'workflows/agents/new'; },
    newScript: () => { location.hash = 'workflows/scripts/new'; },
    viewAgent: (key) => { location.hash = `workflows/agents/${key}`; },
    editAgent: (key) => { location.hash = `workflows/agents/${key}/edit`; },
    deleteAgent: (a) => deleteAgentCard(null, a),
    duplicateAgent: (a) => duplicateAgentCard(a),
    openScript: (key) => { location.hash = `workflows/scripts/${key}`; },
    deleteScript: async (s) => {
      const ok = await confirmModal({ title: 'Delete script', message: `Delete “${s.displayName || s.key}”?`, confirmLabel: 'Delete', danger: true });
      if (!ok) return;
      const r = await scriptsApi.remove(s.key);
      if (!r.ok) {
        const why = (r.data && r.data.error) || (r.status === 409 ? 'This script is in use.' : `HTTP ${r.status}`);
        notify({ tone: 'err', title: failedTitle(r.status, 'Cannot delete script', 'The script may not have been deleted'), detail: why, key: `script-del-${s.key}` });
        return;
      }
      notify({ tone: 'ok', title: `Deleted "${s.key}".` });
      void gvLoadAgents();
    },
    duplicateScript: async (s) => {
      const r = await scriptsApi.duplicate(s.key, nextCopyKey(s.key, await scriptsList()));
      if (!r.ok) { notify({ tone: 'err', title: failedTitle(r.status, 'Not duplicated', 'It may not have been duplicated'), detail: (r.data && r.data.error) || `HTTP ${r.status}` }); return; }
      notify({ tone: 'ok', title: `Duplicated as "${r.data.meta.key}".` });
      await gvLoadAgents();
      wfvLibrary?.highlight('script', r.data.meta.key);
    },
  };
}

function modelById(id) {
  return state.models.find((m) => m.id === id) || null;
}

if (typeof window !== 'undefined') {
  window.__np = Object.assign(window.__np || {}, {
    projectRunsLine,
    buildNodeConfigRows,
    resolveNodeTunables,
    buildFeedbackRows,
    renderEffortSelect,
    renderAgentRows,
    pruneNodeSelection,
    setAgentRowsEnabled,
    effectiveDefaultsOf,
    openAgentRows,
    _setModels: (m) => { state.models = Array.isArray(m) ? m : []; },
    manifestSig,
    stepStatusByKey,
    makeRun,
    onLog,
    setAutoscroll,
    onSubagent,
    onState,
    paintHdAfter,
    afterDependentsNote,
    getRun: (id) => runs.get(id),
    subsByNode,
    subsByNodeCycleArrays,
    subsGroupsForRender,
    cycleAwareLabel,
    subAgentsOf,
    subAgentsForNode,
    subGroupStatus,
    runStepLabel,
    skillPillsHtml,
    stepModelByNode,
    stepModelPillHtml,
    onStepSkills,
    onStepGraphify,
    stepSkillsFromSteps,
    stepGraphifyFromSteps,
    statusPill,
    runDotClass,
    rdStateCopy,
    activeNodes,
    runDecorFor,
    rdGlanceRun,
    finishRun,
    paintGraphFor,
    destroyGraphMounts,
    applyRunLogFilter,
    focusLogExecution,
    openStepLog,
    openSessionLog,
    paintLogFilters,
    readLogFilterFrom,
    executionChipText,
    openRunArtifact,
    progressText,
    paintHdHeaderMeta,
    buildHdOverview,
    paintRdHeader,
    runStatusMeta,
    histStatusMeta,
    histPrEligible,
    mergePrStatus,
    pauseRun,
    hdShownStatus,
    upsertRun,
    resumeRunFromCard,
    seedResumedLog,
    loadLiveLogs,
    rdOpenRun,
    repaintRunDetail,
    rdTickHosts,
    rdRepaintLog,
    initDetailTabs,
    detailTabsOf,
    openNewPipeline,
    onArtifact,
    onArtifactGone,
    buildRdArtifacts,
    buildHdArtifacts,
    openRunArtifactPopup,
  });
}

newRunForm.wireSetup();

questionPanel.wire();

newRunForm.wireTask();

mentions.wire();

function projectSyncPrefs(key, onSaved = () => {}) {
  const url = `/api/projects/${encodeURIComponent(key)}/sync/settings`;
  return {
    async load() {
      const res = await fetch(url);
      const data = await safeJson(res);
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    },
    async save(patch) {
      const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
      const data = await safeJson(res);
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      onSaved(data);
      return data;
    },
  };
}
newRunForm.wireProject();

folderBrowser.wire();

newRunForm.wireRunTarget();

const claudeSignedOutHints = new Map();
function showClaudeSignedOut(hint, restore) {
  const link = document.createElement('a');
  link.href = '#';
  link.textContent = 'Sign in…';
  link.addEventListener('click', (e) => { e.preventDefault(); openEngineSetup('claude'); });
  hint.classList.add('err');
  hint.replaceChildren("Claude Code isn't signed in. ", link);
  claudeSignedOutHints.set(hint, restore);
}

workspacesPage.wire();

function pageEscapeYields(e) {
  return e.key !== 'Escape' || !!chatPage.askPanel?.ownsKey(e) || !!e.target?.closest?.('.term-pane, #ask-side, #side-chats, .ask-changes')
    || dialogOpen(document) || !!document.querySelector('.guide-layer');
}

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || currentView() !== 'workspace-create' || pageEscapeYields(e)) return;
  if (document.querySelector('.wfv-menu, .group-picker, .label-picker')) return;
  if (el.wizClose) el.wizClose.click();
}, true);

if (typeof window !== 'undefined') {
  window.__ws = {
    setRunTarget, ensureWorkspaceOptions, loadWorkspaces, loadWorkspacesView,
    renderWorkspaces, buildWorkspaceRow, routeWsDetail, enterWizard,
    renderWizardProjects, startWizardScan, resetWizard,
    renderWorkspaceSourceBranches, importWizardPaths, renderWizardImports,
  };
}

agentsPage.wire();

if (typeof window !== 'undefined') {
  window.__agents = { deleteAgentCard, buildAgentCard, toggleAgentDetail, openAgentEdit, agentFormRender, agentFormRead, disposeAgentForm };
}

const PROJECT_TEAM_CELLS = {
  metrics: { load: loadTmScopes, chip: renderProjectTmChip, cls: 'pl-tm', add: 'prepend' },
  policy: { load: loadTpScopes, chip: renderProjectTpChip, cls: 'pl-tp', add: 'append' },
};
async function paintProjectCells(kind, force = false) {
  const { load, chip, cls, add } = PROJECT_TEAM_CELLS[kind];
  const data = await load({ force });
  const byKey = new Map(data.projects.map((s) => [s.key, s]));
  for (const slot of document.querySelectorAll('#projects-list .pl-team')) {
    const s = byKey.get(slot.dataset.key);
    const old = slot.querySelector(`.${cls}`);
    const next = s ? chip(s, { doc: document }) : Object.assign(document.createElement('span'), { className: `pl-team-item ${cls}` });
    if (old) old.replaceWith(next); else slot[add](next);
  }
  paintPdTeam(kind, byKey.get(projectPage.projDetail?.key));
}

projectsPage.wire();

if (typeof window !== 'undefined') {
  window.__projects = {
    loadProjectsView, renderProjectsList, buildProjectRow, deleteProject,
    confirmModal, promptModal, addProjectFlow, openProjectAddModal, saveProjectAdd, openProjectGitModal, saveProjectGit,
    openProjectBulkModal, saveProjectBulk, closeProjectBulkModal, openFolderBrowser,
    openAddProject: () => chatDeps.openAddProject(),
  };
}

newRunForm.wireStart();

async function patchSchedule(id, body) {
  try {
    await jsonFetch('PATCH', `/api/schedules/${id}`, body);
    notify({ tone: 'ok', ...splitMessage('Schedule changed') });
  } catch (err) { notify({ tone: 'err', ...splitMessage(err.message) }); }
  await schedulesView.load();
}
async function editSeries(s) {
  const scanRuns = scanSizeOf(s.summary);
  const res = await openScheduleDialog({
    mode: 'edit', task: s.title || 'Untitled run', targetLabel: projectLabel(s), scanRuns,
    initial: { rule: s.rule, overlap: s.overlap, maxFailures: s.maxFailures, ifMissed: s.ifMissed, graceMin: s.graceMin, runsCount: s.runsCount },
    defaults: schedulesView.defaults,
    submit: async (r) => {
      try {
        await jsonFetch('PATCH', `/api/schedules/${s.id}`, { rule: r.repeat.rule, overlap: r.repeat.overlap, maxFailures: r.repeat.maxFailures, ifMissed: r.ifMissed, graceMin: r.graceMin, scanRuns: r.scanRuns });
        return { ok: true };
      } catch (err) { return { error: err.message }; }
    },
  });
  if (!res) return;
  notify({ tone: 'ok', ...splitMessage('Schedule changed') });
  await schedulesView.load();
}
async function changeTicket(t) {
  const chained = !!t.after;
  const res = await openScheduleSheet({
    runTitle: t.title || '', defaults: schedulesView.defaults,
    initial: chained ? { after: t.after, afterPolicy: t.after.policy } : { scheduledFor: t.runAt, ifMissed: t.ifMissed, graceMin: t.graceMin },
    candidates: () => jsonFetch('GET', `/api/schedules/after-candidates?${t.workspaceId ? `workspaceId=${encodeURIComponent(t.workspaceId)}` : `projectDir=${encodeURIComponent(t.projectDir || '')}`}`),
  });
  if (res) await patchSchedule(t.id, res);
}
let versionStatusSeq = 0;
const updateGuards = new Map();
const updateUi = createUpdateUi({
  doc: document, fetchImpl: (...a) => fetch(...a), copyFromButton,
  report: (msg, kind) => reportStatus(null, '', msg, kind),
  guardModal: (modal, opts) => { if (!updateGuards.has(modal)) updateGuards.set(modal, guardModal(modal)); updateGuards.get(modal).opened(opts); },
});
updateUi.wire();
function paintVersionStatus(vs) {
  paintVersionStatusInto(document, vs);
  paintUpdateMarkerInto(document, vs);
  updateUi.setVersionStatus(vs);
}
async function refreshVersionStatus({ force = false } = {}) {
  const mine = ++versionStatusSeq;
  let vs = null;
  try {
    const res = await fetch(force ? '/api/app/version/check' : '/api/app/version', force ? { method: 'POST' } : undefined);
    if (res.ok) vs = await safeJson(res);
  } catch {}
  if (mine === versionStatusSeq) paintVersionStatus(vs);
  updateUi.refresh();
  return vs;
}

el.aboutUpdateCheck?.addEventListener('change', async () => {
  const on = el.aboutUpdateCheck.checked;
  if (el.aboutCheckNow) el.aboutCheckNow.hidden = !on || document.getElementById('aboutUpdateState')?.dataset.state === 'source';
  try {
    const res = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ updateCheck: on }) });
    const data = await safeJson(res);
    if (!res.ok) throw new Error(data.error || `The server answered ${res.status}.`);
    el.aboutUpdateCheck.checked = data.updateCheck !== false;
  } catch (e) {
    el.aboutUpdateCheck.checked = !on;
    reportStatus(null, '', `${failedTitle(e, 'Could not save the update check', 'The update check may not have been saved')}: ${failureText(e)}`, 'err');
  }
  void refreshVersionStatus();
});
el.aboutCheckNow?.addEventListener('click', (e) => withButton(e.currentTarget, async () => {
  const vs = await refreshVersionStatus({ force: true });
  return vs ? { ok: true } : { ok: false };
}, { busy: 'Checking…', done: 'Checked' }));

el.sideUpdate?.addEventListener('click', (e) => {
  e.preventDefault();
  if (location.hash !== '#settings') location.hash = '#settings';
  setTimeout(() => jumpTo(() => document.getElementById('about-card')), 0);
});
if (typeof window !== 'undefined') window.__np = Object.assign(window.__np || {}, {
  sharedPrefs: () => ({ screensaver: lookSettings.screensaverPref, chatSummaries: chatPage.chatSummariesPref, chatLinks: chatPage.chatLinksPref, previewPorts: chatPage.previewPortGate, runEngine: mvState.runEngine }),
});

let extensionInstallBrowser = null;
async function paintExtensionInstall() {
  const host = document.getElementById('extensionInstallHost');
  if (!host) return;
  let data = null;
  try { const r = await fetch('/api/extension/install'); data = r.ok ? await r.json() : null; } catch { data = null; }
  const browser = extensionInstallBrowser || detectBrowser(navigator.userAgent);
  host.replaceChildren(renderExtensionInstall(data, { doc: document, browser }));
}

document.getElementById('extensionInstallHost')?.addEventListener('click', async (e) => {
  const tab = e.target.closest('[data-xi-browser]');
  if (tab) {
    extensionInstallBrowser = tab.dataset.xiBrowser;
    selectInstallBrowser(e.currentTarget, extensionInstallBrowser);
    return;
  }
  const copy = e.target.closest('[data-copy-path]');
  if (!copy) return;
  const ok = await copyFromButton(copy, copy.dataset.copyPath);
  if (!ok) reportStatus(null, '', 'Could not copy the path: select it and copy it by hand.', 'err');
});

async function paintExtensionPairings() {
  const host = document.getElementById('extensionPairingsHost');
  if (!host) return;
  let data = null;
  try { const r = await fetch('/api/extension/pairings'); data = r.ok ? await r.json() : null; } catch { data = null; }
  if (data) { host.replaceChildren(renderExtensionPairings(data, { doc: document })); return; }
  const p = document.createElement('p');
  p.className = 'xp-empty';
  p.textContent = 'Could not load the paired browser extensions.';
  host.replaceChildren(p);
}
async function extensionCallError(method, url, refused, lost) {
  const { ok, status, data } = await jsonResult(method, url);
  if (ok) return null;
  return `${failedTitle(status, refused, lost)}: ${status ? data.error || `Worca refused (${status})` : refusalText(0)}`;
}

document.getElementById('extensionPairingsHost')?.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-revoke]');
  if (!b) return;
  const ok = await confirmModal({ title: 'Revoke browser extension', message: `Revoke “${b.dataset.name}”?\nIt stops working at once; pair it again from its sidebar.`, confirmLabel: 'Revoke', danger: true });
  if (!ok) return;
  b.disabled = true;
  const err = await extensionCallError('DELETE', `/api/extension/pairings/${encodeURIComponent(b.dataset.revoke)}`,
    'Could not revoke the extension', 'The extension may still be paired');
  if (err) reportStatus(null, '', err, 'err');
  void paintExtensionPairings();
});

const extensionPrompts = new Set();
const latestPairByOrigin = new Map();
let extensionPairQueue = Promise.resolve();
const confirmModalFree = async () => {
  while (el.confirmModal && !el.confirmModal.classList.contains('hidden')) await new Promise((res) => setTimeout(res, 250));
};
function promptExtensionPair(r) {
  if (!r || !r.requestId || extensionPrompts.has(r.requestId)) return;
  if (window.self !== window.top) return;
  extensionPrompts.add(r.requestId);
  latestPairByOrigin.set(r.origin, r.requestId);
  extensionPairQueue = extensionPairQueue.then(async () => {
    for (;;) {
      await confirmModalFree();
      if (r.expiresAt && r.expiresAt <= Date.now()) return;
      if (latestPairByOrigin.get(r.origin) !== r.requestId) return;
      if (resolvedPairRequests.has(r.requestId)) return;
      const pending = confirmModal({
        title: 'Connect a browser extension?',
        message: [`${r.name} (${browserLabel(r.browser)}) wants to use this Worca.\nExtension id: ${r.origin}\n\nCode: `,
          { strong: formatPairCode(r.code) },
          '\n\nApprove only if the Worca sidebar in your browser shows the same code. The extension will be able to use Chat, explain selected text on web pages and list your projects and workspaces.'],
        confirmLabel: 'Approve',
      });
      const gen = modals.modalGen;
      openPairPrompt = r.requestId;
      openPairGen = gen;
      el.confirmCancel.focus();
      const expiry = r.expiresAt ? setTimeout(() => { if (pairPromptUncovered(r.requestId)) el.confirmCancel.click(); }, Math.max(0, r.expiresAt - Date.now())) : null;
      const watch = setInterval(() => {
        if (openPairPrompt === r.requestId && el.confirmModal.classList.contains('hidden')) el.confirmCancel.click();
      }, 250);
      const ok = await pending;
      clearTimeout(expiry);
      clearInterval(watch);
      openPairPrompt = null;
      if (modals.modalGen !== gen) continue;
      const closedElsewhere = resolvedPairRequests.has(r.requestId) || (r.expiresAt && r.expiresAt <= Date.now());
      if (closedElsewhere) return;
      const err = await extensionCallError('POST', `/api/extension/pair/${encodeURIComponent(r.requestId)}/${ok ? 'approve' : 'deny'}`,
        'The extension was not approved', 'The extension may not have been approved');
      if (err && ok) reportStatus(null, '', err, 'err');
      void paintExtensionPairings();
      return;
    }
  }).catch(() => {}).finally(() => extensionPrompts.delete(r.requestId));
}
const resolvedPairRequests = new Set();
let openPairPrompt = null;
let openPairGen = 0;
const pairPromptUncovered = (requestId) => openPairPrompt === requestId && modals.modalGen === openPairGen;
function pairRequestResolved(requestId) {
  if (!requestId) return;
  resolvedPairRequests.add(requestId);
  if (pairPromptUncovered(requestId)) el.confirmCancel.click();
}

infoTips.wire();

lookSettings.wire();

function setPluginsMsg(text, kind, extra) {
  reportStatus(el.pluginsMsg, 'form-msg', text, kind, extra);
}

const pluginDismissHooks = new Set();
function onPluginModalDismiss(fn) { pluginDismissHooks.add(fn); return () => pluginDismissHooks.delete(fn); }
let pluginModalAfterClose = null;
function dismissPluginModal() {
  if (grvState.wizard) { grvExitWizard(); return; }
  const after = pluginModalAfterClose;
  pluginModalAfterClose = null;
  for (const fn of [...pluginDismissHooks]) fn();
  closePluginModal();
  if (after) void after();
}
const pluginGuard = el.pluginModal ? guardModal(el.pluginModal, { kind: 'form', close: () => dismissPluginModal() }) : null;

function pluginModal(title, bodyEl, actions = [], guard = {}) {
  pluginModalAfterClose = null;
  el.pluginModalTitle.textContent = title;
  el.pluginModalBody.replaceChildren(bodyEl);
  cardAlert(el.pluginModalActions.parentElement, null);
  el.pluginModalActions.replaceChildren(...actions.map(([label, cls, fn]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = cls.split(' ').filter((c) => c !== 'btn-sm').join(' '); b.textContent = label;
    b.addEventListener('click', fn);
    return b;
  }));
  el.pluginModal.classList.remove('hidden');
  pluginGuard?.opened(guard);
}
const pluginModalShows = (node) => !!node && !el.pluginModal.classList.contains('hidden') && el.pluginModalBody.contains(node);
const cancelPluginModal = () => pluginGuard?.cancel();
function closePluginModal() { el.pluginModal.classList.add('hidden'); pluginDismissHooks.clear(); document.dispatchEvent(new window.CustomEvent('mk-layer-closed', { detail: { layer: 'plugin-modal' } })); }

async function openTmEnableDialog(projectKeyStr, { mode = 'here', change = false, onDone = null } = {}) {
  const data = await loadTmScopes({ force: true });
  const s = data.projects.find((x) => x.key === projectKeyStr);
  if (!s) return;
  const homesByslug = new Map();
  for (const w of data.workspaces) if (w.home.state === 'ok') homesByslug.set(w.home.slug, w.name);
  const candidates = data.projects
    .filter((x) => x.key !== s.key && x.recordsLocally)
    .map((x) => ({ slug: x.slug, label: `${x.slug}${homesByslug.has(x.slug) ? ` · metrics home of ${homesByslug.get(x.slug)}` : ''}${x.runs == null ? '' : ` · ${x.runs} runs`}` }));
  const view = { project: s, origin: s.origin || s.slug, candidates, mode, attribution: 'git-user', change,
    repoInput: !!s.repoInput, needsGit: !!s.needsGit, repo: '' };
  const holder = document.createElement('div');
  const errEl = document.createElement('small'); errEl.className = 'hint err tm-enable-err'; errEl.hidden = true;
  const showTmEnableErr = (msg) => { errEl.textContent = msg; errEl.hidden = !msg; };
  const paint = () => holder.replaceChildren(renderEnableDialogBody(view, { doc: document }), errEl);
  paint();
  holder.addEventListener('input', (e) => { if (e.target.classList.contains('tm-repo')) view.repo = e.target.value; });
  holder.addEventListener('change', (e) => {
    if (e.target.name === 'tm-where') {
      view.mode = e.target.value;
      paint();
      holder.querySelector(`input[name="tm-where"][value="${view.mode}"]`)?.focus();
    }
    if (e.target.name === 'tm-attribution') view.attribution = e.target.value;
  });
  let submitting = false;
  const submit = async () => {
    if (submitting) return false;
    submitting = true;
    const btnEl = document.querySelector('#plugin-modal .tm-enable-submit');
    if (btnEl) btnEl.disabled = true;
    const done = (v) => { submitting = false; if (btnEl) btnEl.disabled = false; return v; };
    const target = holder.querySelector('select.tm-delegate-target');
    if (view.mode === 'delegate' && !(target && target.value)) {
      showTmEnableErr('No project on this machine records team metrics yet. Enable one first, then delegate to it.');
      return done(false);
    }
    const body = view.mode === 'delegate'
      ? { mode: 'delegate', delegateTo: target.value, change }
      : { mode: 'here', attribution: view.attribution };
    if (view.repoInput) body.repo = view.repo.trim();
    let r; let j = null;
    try {
      r = await fetch(`/api/projects/${encodeURIComponent(s.key)}/team-metrics/enable`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      j = await safeJson(r);
    } catch (err) {
      errEl.hidden = false;
      errEl.textContent = failureText(err);
      return done(false);
    }
    if (!r.ok) {
      errEl.hidden = false;
      if (r.status === 409 && j?.code === 'GIT_MISSING') { errEl.replaceChildren(renderNeedsGit(document)); return done(false); }
      errEl.textContent = [j?.error, j?.stderr && j.stderr.trim(), j?.hint].filter(Boolean).join(' · ');
      return done(false);
    }
    closePluginModal();
    await Promise.all([paintProjectCells('metrics', true), onDone ? onDone(j) : null]);
    return done(true);
  };
  pluginModal('Set up team metrics', holder, [
    ['Cancel', 'btn btn-sm', cancelPluginModal],
    ['Create and enable', 'btn btn-primary btn-sm tm-enable-submit', submit],
  ], { busy: () => submitting });
  if (view.needsGit) document.querySelector('#plugin-modal .tm-enable-submit').disabled = true;
}

const isGitMissing = (r) => !!(r && !r.ok && r.status === 409 && r.data && r.data.code === 'GIT_MISSING');
function needsGitModal(title) { pluginModal(title, renderNeedsGit(document)); }

let pluginsViewMarketplaces = [];
let marketplacePage = null;
marketplacePage = mountMarketplace({ doc: document, win: window, deps: {
  api: pluginApi, notify, confirmModal, promptModal, openMenu, invalidateAgentCaches, openSetupChecklist, setMsg: setPluginsMsg,
  loadPolicy: () => loadTpScopes({ force: true }),
  navigate: (hash) => { const t = String(hash).replace(/^#/, ''); if (location.hash.slice(1) !== t) location.hash = t; },
} });
let marketplaceSyncSig = null;
const marketplacesSyncSig = (ms) => (ms || []).filter((m) => m && m.lastSync).map((m) => `${m.id}@${m.lastSync.sha}`).sort().join('|');
marketplacePage.onChange((s) => {
  setTopnavPlugins(s.plugins, s.marketplaces);
  pluginsViewMarketplaces = s.marketplaces;
  const sig = marketplacesSyncSig(s.marketplaces);
  const prev = marketplaceSyncSig;
  marketplaceSyncSig = sig;
  if (prev !== null && sig !== prev && currentView() === 'marketplace') void paintPluginsPolicy(false);
});
async function loadPluginsView({ refresh = false } = {}) {
  await marketplacePage.load({ refresh });
  paintPluginsPolicy(false);
}
function enterMarketplace(param, prevView) {
  marketplacePage.setTab(tabFromParam(param));
  const loading = prevView !== 'marketplace' ? loadPluginsView({ refresh: true }) : null;
  const target = targetFromParam(param);
  if (target) void openMarketplaceTarget(target, loading);
}
async function openMarketplaceTarget(target, loading) {
  const hash = location.hash;
  try {
    if (!marketplacePage.state.loaded) await (loading || marketplacePage.load());
  } catch { return; }
  if (location.hash !== hash || !marketplacePage.state.loaded) return;
  if (target.kind === 'manage') marketplacePage.act('openManage', target.name, target.section ? { section: target.section } : {});
  else marketplacePage.act('openPlugin', { name: target.name, marketplace: target.marketplace });
}

function openInstallConsent(entry, { onInstalled = null } = {}) {
  const err = Object.assign(document.createElement('small'), { className: 'hint err', hidden: true });
  const body = document.createElement('div');
  const needsGit = !!pluginsViewMarketplaces.find((m) => m.id === entry.marketplace)?.needsGit;
  body.append(renderInstallConsent(entry, entry.inventory || {}, { needsGit }), err);
  if (needsGit) return void pluginModal(`Will install: ${entry.name}`, body, [['Cancel', 'btn btn-sm', closePluginModal]]);
  pluginModal(`Will install: ${entry.name}`, body, [
    ['Cancel', 'btn btn-sm', closePluginModal],
    ['Install', 'btn btn-primary btn-sm', async (ev) => {
      if (ev && ev.detail > 1) return;
      const req = { repoUrl: entry.repoUrl, subdir: entry.subdir, name: entry.name, sha: entry.sha,
        ...(entry.marketplace ? { marketplace: entry.marketplace } : {}) };
      const btn = ev && ev.currentTarget; if (btn && !gitOn()) btn.disabled = true;
      const pre = gitOn() ? null : await pluginApi('POST', '/api/plugins/install', req);
      if (pre && !pre.ok && pre.data && pre.data.code === 'GIT_MISSING') { err.textContent = pre.data.error || GIT_MISSING_TEXT; err.hidden = false; if (btn) btn.disabled = false; return; }
      if (pluginModalShows(body)) closePluginModal();
      const key = `plugin-install-${entry.name}`;
      notify({ tone: 'info', title: `Installing ${entry.name}…`, key, timeout: 0 });
      const { ok, data } = pre || await pluginApi('POST', '/api/plugins/install', req);
      if (!ok) {
        if (/not a valid object name|does not exist/.test(data.error || '')) {
          return setPluginsMsg('This plugin snapshot is stale. Refresh the marketplace and try again.', 'err', { key });
        }
        return setPluginsMsg(data.error || 'install failed', 'err', { key });
      }
      setPluginsMsg(`Installed ${entry.name}.`, 'ok', { key, action: { label: 'Open', run: () => openPluginSettings(entry.name) } });
      invalidateAgentCaches();
      loadPluginsView();
      onInstalled?.();
    }],
  ]);
}

async function savePluginConfigForms(name, body) {
  const forms = [...body.querySelectorAll('.pl-config-form')];
  let written = 0;
  let refused = null;
  for (const f of forms) {
    if (!pluginModalShows(body)) break;
    const collected = collectConfigForm(f);
    const payload = f.dataset.target === 'modelSecrets'
      ? { target: 'modelSecrets', values: collected.values }
      : collected;
    const r = await pluginApi('PUT', `/api/plugins/${encodeURIComponent(name)}/config`, payload);
    if (!r.ok) { refused = r; break; }
    written += 1;
  }
  const saved = written === forms.length;
  const error = refused ? refused.data.error || 'save failed' : '';
  const closed = !pluginModalShows(body);
  if (closed && saved) setPluginsMsg('Settings saved.', 'ok');
  else if (closed) {
    const part = written ? `${written} of ${forms.length} groups ${written === 1 ? 'was' : 'were'} saved` : '';
    const became = part ? 'were saved in part' : refused.status === 0 ? 'may not have been saved' : 'were not saved';
    const detail = !part ? error : refused ? `${part}. ${error}` : `${part} before the dialog closed.`;
    notify({ tone: refused ? 'err' : 'warn', title: `Settings of ${name} ${became}`, detail });
  }
  return { saved, error, closed };
}

async function addPluginProfile(name, sourceId) {
  let answers = { id: '', label: '' };
  let error = '';
  for (;;) {
    answers = await promptModal({
      title: 'New profile',
      confirmLabel: 'Create',
      message: error,
      messageTone: error ? 'err' : null,
      fields: [
        { id: 'id', label: 'Profile id', placeholder: 'work', mono: true, required: true, value: answers.id,
          hint: 'Lowercase letters, digits and dashes, e.g. "work".' },
        { id: 'label', label: 'Display name', placeholder: 'optional', value: answers.label },
      ],
    });
    if (!answers) return;
    const r = await pluginApi('POST', `/api/plugins/${encodeURIComponent(name)}/profiles`,
      { sourceId, id: answers.id, label: answers.label });
    if (r.ok) break;
    error = r.data.error || 'could not create the profile';
  }
  loadTaskSources();
  await openPluginSettings(name, answers.id);
}

async function deletePluginProfile(name, sourceId, profile, showErr) {
  if (!profile) return;
  const ok = await confirmModal({
    title: 'Delete profile', danger: true, confirmLabel: 'Delete',
    message: `Delete profile "${profile}"?\n\nIts settings, token and any project bound to it are removed.`,
  });
  if (!ok) return;
  const url = `/api/plugins/${encodeURIComponent(name)}/profiles/${encodeURIComponent(profile)}?sourceId=${encodeURIComponent(sourceId)}`;
  const r = await pluginApi('DELETE', url);
  if (!r.ok) return showErr(r.data.error || 'could not delete the profile');
  loadTaskSources();
  await openPluginSettings(name);
}

const CONNECT_POLL_MS = 5000;
const CONNECT_MAX_MS = 5 * 60 * 1000;

async function connectPluginSource(name, sourceId, slot, profile) {
  const run = (Number(slot.dataset.connectRun) || 0) + 1;
  slot.dataset.connectRun = String(run);
  const owns = () => pluginModalShows(slot) && slot.dataset.connectRun === String(run);
  const started = Date.now();
  for (;;) {
    if (!owns()) return;
    const { ok, data } = await pluginApi('POST', '/api/sources/call', { plugin: name, sourceId, op: 'validateConfig', profile }, { asks: true });
    if (!owns()) return;
    const result = ok && data.ok ? data.result : { ok: false, ...(data || {}) };
    slot.replaceChildren(renderConnectResult(result));
    if (result.ok || !result.pending) return;
    if (Date.now() - started > CONNECT_MAX_MS) {
      slot.replaceChildren(renderConnectResult({
        ok: false,
        errors: [{ message: 'Timed out waiting for the sign-in. Click Connect to try again.' }],
      }));
      return;
    }
    await new Promise((r) => setTimeout(r, CONNECT_POLL_MS));
  }
}

async function openPluginSettings(name, profile, { seeds = null } = {}) {
  const typed = typedSince(document);
  const { ok, data } = await saves.read(`plugin ${name}`, () => pluginApi('GET', `/api/plugins/${encodeURIComponent(name)}/config${profile ? `?profile=${encodeURIComponent(profile)}` : ''}`));
  if (!ok) return setPluginsMsg(data.error || 'config load failed', 'err');
  if (typed()) return;
  const sources = Array.isArray(data.sources) ? data.sources
    : [{ id: data.sourceId || '', schema: data.schema || [], values: data.values || {} }];
  const body = renderConfigForm({ sources, channels: data.channels || [] });
  if (seeds && typeof seeds === 'object') {
    const filled = [];
    for (const input of body.querySelectorAll('.pl-config-form input[data-key], .pl-config-form select[data-key]')) {
      const key = input.dataset.key;
      if (!(key in seeds) || input.type === 'password' || input.dataset.set === '1') continue;
      if (String(input.value || '').trim()) continue;
      input.value = String(seeds[key]);
      input.dataset.seeded = '1';
      filled.push(key);
    }
    if (filled.length) {
      body.prepend(Object.assign(document.createElement('p'), { className: 'hint pl-seeded-note',
        textContent: `${filled.join(', ')} filled in from the team policy. Save keeps them. Secrets are yours to enter.` }));
    }
  }
  if (data.models && Array.isArray(data.models.schema) && data.models.schema.length) {
    const head = document.createElement('h4');
    head.className = 'pl-config-h';
    head.textContent = 'Model secrets';
    body.appendChild(head);
    const broker = data.models.broker;
    const anySet = Object.values(data.models.values || {}).some((v) => v && v.set === true);
    if (broker) {
      const note = document.createElement('p');
      note.className = 'hint pl-broker-note';
      note.append(`The credential broker is on: each person adds ${data.models.schema.map((f) => f.label || f.key).join(', ')} on `);
      if (broker.keyPage) {
        const a = document.createElement('a');
        a.href = broker.keyPage; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'the key page';
        note.append(a);
      } else note.append('the key page');
      note.append(anySet ? '. Clear the values still saved here: worca refuses to start while they are.' : '.');
      body.appendChild(note);
    }
    if (!broker || anySet) {
      const msForm = renderConfigForm([{ id: '', schema: data.models.schema, values: data.models.values }])
        .querySelector('.pl-config-form');
      msForm.dataset.target = 'modelSecrets';
      body.appendChild(msForm);
    }
  }
  const sourceById = (id) => sources.find((s) => (s.id || '') === id) || {};
  let edits = 0;
  let kept = 0;
  let late = false;
  body.querySelectorAll('.pl-config-form').forEach((f) => {
    f.addEventListener('input', () => { edits += 1; });
  });
  body.querySelectorAll('.pl-profile-sel').forEach((sel) => {
    const prev = sel.value;
    sel.addEventListener('change', async () => {
      const wanted = sel.value;
      if (edits !== kept) {
        sel.value = prev;
        const ok = await confirmModal({
          title: 'Discard unsaved changes?',
          message: 'Switching profiles discards the edits you have not saved.',
          confirmLabel: 'Discard and switch',
        });
        if (!ok) return;
        sel.value = wanted;
      }
      openPluginSettings(name, wanted);
    });
  });
  const { busy, run } = oneWrite();
  body.querySelectorAll('.pl-profile-add').forEach((btn) => {
    btn.addEventListener('click', run(() => addPluginProfile(name, btn.dataset.sourceId)));
  });
  const errLine = document.createElement('p');
  errLine.className = 'hint err pl-settings-err';
  errLine.hidden = true;
  const showErr = (msg) => {
    errLine.textContent = msg || '';
    errLine.hidden = !msg;
    if (msg) errLine.scrollIntoView({ block: 'nearest' });
  };
  body.querySelectorAll('.pl-profile-del').forEach((btn) => {
    btn.addEventListener('click', run(() => deletePluginProfile(name, btn.dataset.sourceId, sourceById(btn.dataset.sourceId).profile, showErr)));
  });
  body.appendChild(errLine);
  const slot = document.createElement('div');
  slot.className = 'pl-connect-slot';
  body.appendChild(slot);
  const connectable = sources.filter((s) => !s.multiProfile || s.profile);
  let out = false;
  const saveForms = async () => {
    const sent = edits;
    out = true;
    const answer = await saves.save(`plugin ${name}`, () => savePluginConfigForms(name, body)).finally(() => { out = false; });
    if (!answer.saved || answer.closed) return answer;
    kept = sent;
    late = edits !== kept;
    if (!late) pluginGuard.markClean();
    return answer;
  };
  pluginModal(`Settings: ${name}`, body, [
    ['Cancel', 'btn btn-sm', cancelPluginModal],
    ...(sources.length ? [['Connect', 'btn btn-sm', async () => {
      if (out) return;
      if (!connectable.length) {
        return slot.replaceChildren(renderConnectResult({ ok: false, errors: [{ message: 'Add a profile first.' }] }));
      }
      const { saved, error, closed } = await saveForms();
      if (closed) return;
      if (!saved) return slot.replaceChildren(renderConnectResult({ ok: false, errors: [{ message: error }] }));
      slot.replaceChildren();
      const subs = connectable.map((s) => {
        const sub = document.createElement('div');
        sub.className = 'pl-connect-sub';
        if (connectable.length > 1) {
          sub.appendChild(Object.assign(document.createElement('div'),
            { className: 'pl-config-h', textContent: s.id }));
        }
        const out = document.createElement('div');
        sub.appendChild(out);
        out.replaceChildren(renderConnectResult({ ok: false, pending: true, message: 'Connecting…' }));
        slot.appendChild(sub);
        return out;
      });
      for (let i = 0; i < connectable.length; i++) {
        const s = connectable[i];
        await connectPluginSource(name, s.id, subs[i], s.profile || undefined);
      }
    }]] : []),
    ['Save', 'btn btn-primary btn-sm', async () => {
      if (out) return;
      showErr('');
      const { saved, error, closed } = await saveForms();
      if (closed) return;
      if (!saved) return showErr(error);
      if (late) return showErr('Saved, without what you changed meanwhile. Save again to keep that too.');
      closePluginModal();
      setPluginsMsg('Settings saved.', 'ok');
    }],
  ], { busy, stops: () => out, isDirty: () => pluginGuard.changed() || late });
}

if (el.pluginModalClose) el.pluginModalClose.addEventListener('click', () => pluginGuard?.cancel());

const grvState = { sets: [], editing: null, saved: null, wizard: null };
const grvWizardDirty = () => { const root = el.pluginModalBody.querySelector('.grv-editor'); return !!root && grvDirty(root); };
const GRV_GUARD = { isDirty: grvWizardDirty, discardMessage: 'This guardrail set has unsaved changes.', busy: () => !!grvState.wizard?.saving };
const grvClone = (o) => JSON.parse(JSON.stringify(o));
const emptyGuardrails = () => ({ honorProjectSettings: true, envScrub: false, envAllowlist: [], protectedPaths: [], deny: [] });

function setGuardrailsMsg(text, kind) {
  reportStatus(el.guardrailsMsg, 'form-msg', text, kind);
}

const GRV_LIST_FIELDS = { 'gr-allow': 'envAllowlist', 'gr-paths': 'protectedPaths', 'gr-deny': 'deny' };

function grvRenderEditor(settings, opts) {
  el.pluginModalBody.replaceChildren(renderGuardrailEditor(
    { ...grvState.editing, settings }, { mode: grvState.wizard.mode, ...opts },
  ));
}

function grvRenderStep1() {
  const sources = grvState.sets.map((s) => ({ id: s.id, name: s.name, origin: s.origin }));
  el.pluginModalBody.replaceChildren(renderStartStep(sources, { selectedId: grvState.wizard.sourceId || '' }));
  (el.pluginModalBody.querySelector('.grv-source:checked') || el.pluginModalBody.querySelector('.grv-next'))?.focus();
}

function openGuardrailWizard(mode, set) {
  if (mode === 'create') {
    grvState.wizard = { mode, step: 1, sourceId: '' };
    grvState.editing = { id: null, name: '', origin: null };
    grvState.saved = { name: '', settings: emptyGuardrails() };
    const sources = grvState.sets.map((s) => ({ id: s.id, name: s.name, origin: s.origin }));
    pluginModal('Create guardrails', renderStartStep(sources, { selectedId: '' }), [], GRV_GUARD);
    (el.pluginModalBody.querySelector('.grv-source:checked') || el.pluginModalBody.querySelector('.grv-next'))?.focus();
  } else {
    grvState.wizard = { mode, step: 2, sourceId: '' };
    grvState.editing = { id: set.id, name: set.name, origin: set.origin || null };
    grvState.saved = { name: set.name, settings: grvClone(set.settings) };
    pluginModal(mode === 'view' ? 'View guardrail set' : 'Edit guardrail set',
      renderGuardrailEditor({ ...grvState.editing, settings: grvClone(set.settings) },
        { mode, dirty: false, msg: '', msgErr: false }), [], GRV_GUARD);
    el.pluginModalBody.querySelector(mode === 'view' ? '.grv-save' : '.grv-name-input')?.focus();
  }
}

function grvDropWizard() { grvState.wizard = grvState.editing = null; closePluginModal(); }
function grvExitWizard() {
  grvDropWizard();
  if (location.hash.slice(1).startsWith('settings/guardrails/')) location.hash = 'settings/guardrails';
  else loadGuardrailsView();
}

function grvDirty(rootEl) {
  return JSON.stringify(collectGuardrailEditor(rootEl)) !== JSON.stringify(grvState.saved);
}

function grvFlipSwitch(s, sw) {
  if (sw.classList.contains('gr-confine')) { if (s.confineReads) delete s.confineReads; else s.confineReads = true; return; }
  const fld = sw.classList.contains('gr-honor') ? 'honorProjectSettings' : 'envScrub';
  s[fld] = !s[fld];
}

function grvMutate(rootEl, fn) {
  const cur = collectGuardrailEditor(rootEl);
  fn(cur.settings);
  grvState.editing.name = cur.name;
  const dirty = JSON.stringify(cur) !== JSON.stringify(grvState.saved);
  grvRenderEditor(cur.settings, { dirty, msg: '', msgErr: false });
}

async function grvSave(rootEl) {
  const cur = collectGuardrailEditor(rootEl);
  const mode = grvState.wizard.mode;
  if (mode === 'view') {
    grvState.wizard = { mode: 'create', step: 2, sourceId: grvState.editing.id };
    const settings = cur.settings;
    grvState.editing = { id: null, name: '', origin: null };
    grvState.saved = { name: '', settings: grvClone(settings) };
    el.pluginModalTitle.textContent = 'Create guardrails';
    grvRenderEditor(settings, { dirty: false, msg: '', msgErr: false });
    el.pluginModalBody.querySelector('.grv-name-input')?.focus();
    return;
  }
  if (!cur.name) return grvRenderEditor(cur.settings, { dirty: true, msg: 'name is required', msgErr: true });
  grvState.editing.name = cur.name;
  const isCreate = mode === 'create';
  const url = isCreate ? '/api/guardrails' : `/api/guardrails/${encodeURIComponent(grvState.editing.id)}`;
  const { wizard } = grvState;
  wizard.saving = rootEl.inert = true;
  try {
    const res = await saves.save('guardrails', () => fetch(url, {
      method: isCreate ? 'POST' : 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cur.name, settings: cur.settings }),
    }));
    const data = await safeJson(res);
    const msg = res.ok ? '' : (data.errors ? data.errors.join('; ') : data.error) || `HTTP ${res.status}`;
    if (grvState.wizard !== wizard) { notify(msg ? { tone: 'err', title: 'Guardrail set not saved', detail: msg } : { tone: 'ok', title: 'Guardrail set saved' }); return; }
    if (msg) return grvRenderEditor(cur.settings, { dirty: true, msg, msgErr: true });
    grvExitWizard();
  } catch (e) {
    if (grvState.wizard === wizard) grvRenderEditor(cur.settings, { dirty: true, msg: failureText(e), msgErr: true });
    else notify({ tone: 'err', title: 'Guardrail set may not have been saved', detail: failureText(e) });
  } finally {
    wizard.saving = rootEl.inert = false;
  }
}

let flagsTabCtl = null;
function loadFlagsTab(sub = '') {
  if (!el.flagsHost) return;
  if (!flagsTabCtl) {
    flagsTabCtl = createFlagsView({ host: el.flagsHost, msgEl: el.flagsMsg, resetBtn: el.flagsReset,
      api: (method, body) => mcpApi(method, '/api/flags', body), confirm: confirmModal });
  }
  void flagsTabCtl.load(sub ? safeDecode(sub) : '');
}

let scriptsCtl = null;

function scriptsCall(method, url, body) { return viewApi(method, url, body); }
const scriptUrl = (key, tail = '') => `/api/scripts/${encodeURIComponent(key)}${tail}`;

const histActionEntries = new WeakMap();

const runningActionsListeners = new Set();
const runPrListeners = new Set();
async function refreshRunningActions() {
  const r = await viewApi('GET', '/api/actions/running');
  if (r.ok && Array.isArray(r.data)) state.actionsRunning = r.data;
  paintRunningActions();
  for (const fn of runningActionsListeners) { try { fn(); } catch (e) { console.warn('running actions listener:', e); } }
}
const runningServicesOf = (runId) => (state.actionsRunning || []).filter((s) => s.runId === runId && s.kind === 'service');
async function stopActionInstance(s) {
  await viewApi('POST', `/api/actions/instances/${encodeURIComponent(s.instanceId)}/stop`, {});
  refreshRunningActions();
}
function openActionRun(s) {
  if (s.histKey == null) return;
  location.hash = hdHash({ projectKey: s.histKey, id: s.runId }, 'details', 'actions');
}
function paintRunningActions() {
  const running = state.actionsRunning || [];
  const side = document.getElementById('side-actions');
  if (side) {
    const services = running.filter((s) => s.kind === 'service');
    const opts = { doc: document, titleOf: (s) => s.runTitle || s.runId, onStop: stopActionInstance,
      onOpen: (s) => { sideActionsFlyout?.close(); openActionRun(s); },
      onBrowse: (s) => { sideActionsFlyout?.close(); openServiceInBrowser(s); } };
    const colHost = document.getElementById('side-actions-rows');
    const flyHost = document.getElementById('side-actions-fly-rows');
    const focusHost = [colHost, flyHost].find((host) => host && host.contains(document.activeElement)) || null;
    const focused = focusHost ? document.activeElement : null;
    const focusedId = focused?.closest('.act-srow')?.dataset.instanceId;
    const focusedPart = focused?.classList.contains('act-stop') ? '.act-stop'
      : focused?.classList.contains('act-srow-open') ? '.act-srow-open' : '.act-srow-name';
    const tileFocused = !!sideActionsTile && document.activeElement === sideActionsTile;
    const rows = renderRunningActionRows(services, opts);
    const flyRows = renderRunningActionRows(services, { ...opts, menu: true });
    colHost?.replaceChildren(...(rows ? [rows] : []));
    flyHost?.replaceChildren(...(flyRows ? [flyRows] : []));
    const n = rows ? rows.children.length : 0;
    if (sideActionsTile) {
      const label = `${n} running action${n === 1 ? '' : 's'}`;
      sideActionsTile.querySelector('.act-tile-n').textContent = String(n);
      sideActionsTile.setAttribute('aria-label', label);
      sideActionsTile.title = label;
    }
    side.hidden = !rows;
    if (!rows) sideActionsFlyout?.close();
    else if (sideActionsFlyout?.isOpen()) sideActionsFlyout.reposition();
    if ((focused && !focused.isConnected) || (tileFocused && !rows)) {
      const host = rows && (focusHost === colHost || sideActionsFlyout?.isOpen()) ? focusHost : null;
      const row = host && [...host.querySelectorAll('.act-srow')].find((r) => r.dataset.instanceId === focusedId);
      const next = host && (row?.querySelector(`button${focusedPart}`) || row?.querySelector('button.act-stop')
        || host.querySelector(`button${focusedPart}`) || host.querySelector('button'));
      for (const el of [next, $('.nav > button.active'), $('#side-toggle'), $('#topnav-activity')]) {
        el?.focus();
        if (el && document.activeElement === el) break;
      }
    }
  }
  paintActionsHeaders();
  paintHistActionBadges();
}
function paintHistCardActions(node, p) {
  const box = node.querySelector('.hist-actions-badges');
  if (!box) return;
  box.replaceChildren(...historyActionBadges(p, state.actionsRunning || []).map((b) => {
    const s = document.createElement('span'); s.className = b.cls; s.textContent = b.text; return s;
  }));
}
function paintHistActionBadges() {
  for (const node of document.querySelectorAll('.hist-card[data-pipeline-id]')) {
    const p = histActionEntries.get(node);
    if (p) paintHistCardActions(node, p);
  }
}

async function paintShipItTry(modal, record, gen, isClosed) {
  const box = modal.querySelector('.shipit-try');
  const tryBtn = modal.querySelector('.shipit-try-btn');
  if (!box || !tryBtn) return;
  box.hidden = true; box.replaceChildren();
  tryBtn.hidden = true; tryBtn.onclick = null;
  let tryFocused = false;
  let checkingOut = false;
  const settleTryFocus = () => {
    if (!tryFocused) return;
    tryFocused = false;
    (tryBtn.hidden ? modal.querySelector('.shipit-ok') : tryBtn).focus();
  };
  const scope = runScopeQuery(record);
  const call = (method, tail, body) => viewApi(method, actionsRunUrl(record.id, tail, scope), body);
  const repaint = async () => {
    if (gen !== shipIt.shipItRemotesGen || isClosed()) return;
    const r = await call('GET', '/actions');
    if (gen !== shipIt.shipItRemotesGen || isClosed()) return;
    if (!r.ok) { box.hidden = true; box.replaceChildren(); tryBtn.hidden = true; settleTryFocus(); return; }
    actionsModelCache.set(record.id, r.data);
    paintActionsStrips(record.id);
    const state = shipItTryState(r.data);
    tryBtn.hidden = state !== 'checkout';
    tryBtn.disabled = checkingOut;
    tryBtn.onclick = state === 'checkout'
      ? () => {
        tryFocused = document.activeElement === tryBtn;
        tryBtn.disabled = true;
        handlers.onCheckout(r.data.workspace ? undefined : [r.data.members.find((m) => m.branch).projectKey]);
      }
      : null;
    const node = state === 'strip' ? renderShipItStrip(r.data, { doc: document, handlers }) : null;
    box.replaceChildren(...(node ? [node] : []));
    box.hidden = !node;
    settleTryFocus();
  };
  const handlers = {
    onCheckout: async (members) => {
      checkingOut = true;
      const r = await call('POST', '/checkout', members ? { members } : {});
      checkingOut = false;
      cardAlert(modal.querySelector('.shipit-card'), r.ok ? null
        : { title: failedTitle(r.status, 'Not checked out', 'It may not have been checked out'), detail: r.data?.error || 'The checkout failed.' });
      await repaint();
    },
    onStart: async (member, actionId) => { await call('POST', `/actions/${encodeURIComponent(actionId)}/start`, { member }); await repaint(); },
    onBuiltin: async (member, key) => { await call('POST', `/builtins/${encodeURIComponent(key)}`, { member }); },
    onStop: async (member, actionId) => { await call('POST', `/actions/${encodeURIComponent(actionId)}/stop`, { member }); await repaint(); },
  };
  box.dataset.runId = record.id;
  box.__repaint = repaint;
  await repaint();
}

function actionsTabError(sec, text) {
  const p = document.createElement('p'); p.className = 'hint err'; p.textContent = text;
  sec.replaceChildren(p);
}
function actionsEditorSave(sec, url, okTitle) {
  let dirty = null;
  const save = async (body, button) => {
    const editor = sec.querySelector('.actions-config');
    dirty ||= trackDirty(editor, { saveBtn: button });
    clearFieldErrors(editor);
    cardAlert(editor, null);
    const s = await withButton(button, () => viewApi('PUT', url, body));
    if (s.skipped) return;
    if (s.ok) { dirty.markClean(); notify({ tone: 'ok', title: okTitle }); return; }
    const text = sentenceCase(s.data?.error || `The server answered ${s.status}.`);
    const target = editorFieldEl(editor, s.data?.field);
    if (target) fieldError(target, text);
    else cardAlert(editor, { title: failedTitle(s.status), detail: text });
  };
  queueMicrotask(() => {
    const editor = sec.querySelector('.actions-config');
    const btn = editor?.querySelector('.ac-save');
    if (editor && btn && !dirty) dirty = trackDirty(editor, { saveBtn: btn });
  });
  return save;
}
function sentenceCase(s) { const t = String(s || '').trim(); return t ? t[0].toUpperCase() + t.slice(1) : t; }
async function buildPdActions(sec, key) {
  sec.classList.add('pd-sec-actions');
  const url = `/api/projects/${encodeURIComponent(key)}/actions`;
  const r = await viewApi('GET', url);
  if (!r.ok) { actionsTabError(sec, r.data?.error || 'Could not load actions.'); return; }
  const onTry = async (actionId, btn) => {
    btn.disabled = true;
    const t = await viewApi('POST', `${url}/${encodeURIComponent(actionId)}/try`, {});
    btn.disabled = false;
    if (t.ok) { location.hash = hdHash({ projectKey: t.data.histKey, id: t.data.runId }, 'details', 'actions'); return; }
    btn.title = t.data?.code === 'NO_FINISHED_RUN' ? 'No finished run yet' : (t.data?.error || `HTTP ${t.status}`);
    const what = actionId || 'the action';
    notify({ tone: 'err', title: failedTitle(t.status, `Could not try ${what}`, `${what} may not have started`), detail: btn.title, key: `try-${actionId}` });
  };
  const onSave = actionsEditorSave(sec, url, `Actions saved for ${projectByKey(key)?.name || key}`);
  sec.replaceChildren(renderProjectActionsEditor(r.data.config, { doc: document, detected: r.data.detected, onSave, onTry }));
}
async function buildWdActions(sec, id) {
  sec.classList.add('pd-sec-actions');
  const url = `/api/workspaces/${encodeURIComponent(id)}/actions`;
  const r = await viewApi('GET', url);
  if (!r.ok) { actionsTabError(sec, r.data?.error || 'Could not load stacks.'); return; }
  const onSave = actionsEditorSave(sec, url, 'Stacks saved');
  sec.replaceChildren(renderStackEditor(r.data, { doc: document, onSave }));
}

const scriptsApi = {
  async list() {
    const r = await scriptsCall('GET', '/api/scripts');
    if (r.ok && Array.isArray(r.data.scripts)) state.scriptsList = r.data.scripts;
    return r;
  },
  read: (key) => scriptsCall('GET', scriptUrl(key)),
  create: (body) => scriptsCall('POST', '/api/scripts', body),
  update: (key, body) => scriptsCall('PUT', scriptUrl(key), body),
  remove: (key) => scriptsCall('DELETE', scriptUrl(key)),
  duplicate: (key, newKey) => scriptsCall('POST', scriptUrl(key, '/duplicate'), { newKey }),
  writeCases: (key, cases) => scriptsCall('PUT', scriptUrl(key, '/cases'), { cases }),
  runtimes: () => scriptsCall('GET', '/api/scripts/runtimes'),
  bench: (request) => scriptsCall('POST', '/api/scripts/bench', request),
  benchStop: (benchId) => scriptsCall('POST', '/api/scripts/bench/stop', { benchId }),
  benchOutput: (benchId, port, caseId = null) => `/api/scripts/bench/${encodeURIComponent(benchId)}/output/${encodeURIComponent(port)}`
    + (caseId ? `?caseId=${encodeURIComponent(caseId)}` : ''),
  history: () => scriptsCall('GET', '/api/history'),
  runArtifacts: (runId) => scriptsCall('GET', `/api/runs/${encodeURIComponent(runId)}/artifacts`),
  runArtifact: (runId, rel) => scriptsCall('GET', `/api/runs/${encodeURIComponent(runId)}/artifact?rel=${encodeURIComponent(rel)}`),
  projects: () => scriptsCall('GET', '/api/projects'),
};

async function scriptHighlight(text, language) {
  try {
    const bound = await diffHljsLoader.forLanguage(language);
    if (bound) return bound.highlight(String(text ?? ''), language);
  } catch {}
  return escapeHtml(String(text ?? ''));
}

function mountScriptsView(param = '', { draft = null } = {}) {
  if (!el.scriptsHost) return;
  if (!scriptsCtl) {
    scriptsCtl = createScriptsController({
      host: el.scriptsHost,
      msgEl: el.scriptsMsg,
      api: scriptsApi,
      notify: (o) => notify(o),
      navigate: (hash) => {
        const to = String(hash).replace(/^scripts(?=\/|$)/, 'workflows/scripts');
        if (location.hash.slice(1) !== to) location.hash = to;
      },
      confirm: confirmModal,
      highlight: scriptHighlight,
      renderMarkdown: (text, mount) => renderArtifactMarkdown(text, mount, artifactViewerDeps()),
      modal: {
        open: pluginModal,
        close: closePluginModal,
        onClose: (fn) => onPluginModalDismiss(fn),
      },
      ws: { send: (obj) => { const sock = state.ws; if (sock && state.wsReady) { try { sock.send(JSON.stringify(obj)); } catch {} } } },
      doc: document,
    });
  }
  void (draft ? scriptsCtl.openDraft(draft) : scriptsCtl.route(param));
}

async function openScriptDraft(draft) {
  const rt = ['node', 'python', 'shell'].includes(draft && draft.meta && draft.meta.runtime) ? draft.meta.runtime : 'node';
  const to = `workflows/scripts/new/${rt}`;
  wfvPendingDraft.script = draft;
  if (location.hash.slice(1) === to) { if (scriptsCtl) { wfvPendingDraft.script = null; await scriptsCtl.openDraft(draft); } else await routeWorkflows(`scripts/new/${rt}`); }
  else location.hash = to;
}

if (typeof window !== 'undefined') window.__scripts = { mountScriptsView, scriptsApi, ctl: () => scriptsCtl };

async function loadGuardrailsView(param = '') {
  if (!el.guardrailsList) return;
  setGuardrailsMsg('');
  if (grvState.wizard?.saving) grvDropWizard();
  const { wizard } = grvState;
  try {
    const res = await saves.read('guardrails', () => fetch('/api/guardrails'));
    const data = await safeJson(res);
    if (!res.ok) return setGuardrailsMsg(data.error || `HTTP ${res.status}`, 'err-inline');
    grvState.sets = Array.isArray(data.guardrails) ? data.guardrails : [];
    el.guardrailsList.replaceChildren(renderGuardrailList(grvState.sets));
    if (param && grvState.wizard === wizard) {
      const set = grvState.sets.find((s) => s.id === param);
      if (set) { openGuardrailWizard(isReadOnlyGuardrailSet(set) ? 'view' : 'edit', set); return; }
      setGuardrailsMsg(`guardrail set "${param}" not found`, 'err');
    }
    if (wizard && grvState.wizard === wizard) grvDropWizard();
  } catch (e) {
    setGuardrailsMsg(e.message, 'err-inline');
  }
}

modelsPage.wire();

const VIEW_CHIPS = ['overview', 'person', 'cost'];
const STATS_VIEW_KEY = 'worca-cc.stats.view';
function storedChoice(key, allowed, fallback) {
  try { const v = localStorage.getItem(key); return allowed.includes(v) ? v : fallback; } catch { return fallback; }
}
function storeChoice(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

const storedStatsView = () => { const v = storedChoice(STATS_VIEW_KEY, [...VIEW_CHIPS, 'tag'], 'overview'); return v === 'tag' ? 'cost' : v; };
const statsState = { range: null, from: '', to: '', tags: [], person: '', groupBy: '', view: storedStatsView(), last: null };

let costReport = null;
function costReportFor() {
  if (costReport) return costReport;
  let reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch {}
  costReport = createCostReport({
    doc: document, fmt: { usd: fmtUsd, usd4: fmtUsd4, duration: fmtDuration, estTitle, hours: DEFAULT_FMT.hours },
    storage: localStorage, reducedMotion: reduced,
    onOpenRuns: (ids) => openRunsSelected(ids),
    onDownload: (csv, name) => downloadStatsCsv(csv, name),
  });
  return costReport;
}
const statsTagInput = createTagInput(document, { suggest: fetchTagVocabulary, placeholder: 'Filter by tags: client:acme…', strict: false, label: 'Filter by tags (key:value)' });
document.getElementById('stats-tags')?.appendChild(statsTagInput.el);
statsTagInput.onChange((tags) => { statsState.tags = tags; loadStatsView(); });

const statsOption = (text, value) => Object.assign(document.createElement('option'), { textContent: text, value });

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function paintStatsViewChips() {
  const dims = await loadAllTagDims();
  const seg = document.getElementById('stats-view');
  const view = statsState.view;
  for (const b of seg.querySelectorAll('button[data-stats-view]')) {
    const on = b.dataset.statsView === view;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
  return { view, dims };
}

function paintStatsPeople(people) {
  const sel = document.getElementById('stats-person');
  const sig = (people || []).join('\u0000');
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.replaceChildren(statsOption('Everyone', ''), ...(people || []).map((p) => statsOption(p, p)));
  }
  sel.value = statsState.person;
}

function defaultStatsRange() {
  const period = budgetState.budget?.resetPeriod;
  return period === 'weekly' ? 'week' : 'month';
}

async function loadStatsView() {
  if (!statsState.range) statsState.range = defaultStatsRange();
  for (const b of el.statsRange.querySelectorAll('button')) {
    b.classList.toggle('on', b.dataset.range === statsState.range);
  }
  const custom = statsState.range === 'custom';
  document.getElementById('stats-custom').hidden = !custom;
  const inverted = custom && statsState.from && statsState.to && statsState.to < statsState.from;
  for (const id of ['stats-from', 'stats-to']) {
    if (inverted) document.getElementById(id).setAttribute('aria-invalid', 'true');
    else document.getElementById(id).removeAttribute('aria-invalid');
  }
  document.getElementById('stats-custom-err').hidden = !inverted;
  if (inverted) return;
  const body = el.statsBody;
  if (body.childElementCount) body.classList.add('is-loading');
  const { view, dims } = await paintStatsViewChips().catch(() => ({ view: 'overview', dims: [] }));
  const cost = view === 'cost';
  document.getElementById('stats-tags').hidden = cost;
  document.getElementById('stats-person').closest('.select-wrap').hidden = cost;
  let res, data;
  try {
    const query = cost
      ? { range: statsState.range, from: statsState.from, to: statsState.to, report: true }
      : { ...statsState, groupBy: view === 'person' ? 'person' : '' };
    res = await fetch(`/api/stats?${statsQuery(query)}`);
    data = await safeJson(res);
  } catch (err) {
    body.classList.remove('is-loading');
    body.replaceChildren(Object.assign(document.createElement('small'),
      { className: 'hint err', textContent: `Could not load statistics: ${err.message}` }));
    return;
  }
  body.classList.remove('is-loading');
  if (!res.ok) {
    body.replaceChildren(Object.assign(document.createElement('small'),
      { className: 'hint err', textContent: data.error || `HTTP ${res.status}` }));
    return;
  }
  statsState.last = data;
  paintStatsPeople(data.people);
  document.getElementById('stats-filter-note').hidden = cost || !data.filtered;
  if (cost) {
    const r = costReportFor();
    r.update({ data, dims, rangeLabel: statsRangeLabel(data), range: statsState.range });
    body.replaceChildren(r.el);
  } else {
    const fmt = { usd: fmtUsd, usd4: fmtUsd4, duration: fmtDuration, estTitle };
    body.replaceChildren(view && view !== 'overview' ? renderStatsView(data, view, { fmt, dims }) : renderStatsBody(data, { fmt }));
  }
  loadTmScopes().then((d) => { const a = document.getElementById('stats-tm-hint'); if (a) a.hidden = !d.anyEnabled; });
}

async function deleteGuardrailSetFlow(id) {
  const set = grvState.sets.find((s) => s.id === id);
  const ok = await confirmModal({
    title: 'Delete guardrail set',
    message: `Delete "${(set && set.name) || id}"? Runs that already recorded it keep their record; paused runs that pinned it block deletion until they finish.`,
    confirmLabel: 'Delete',
  });
  if (!ok) return;
  try {
    const res = await fetch(`/api/guardrails/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const data = await safeJson(res);
    if (res.status === 409) {
      const refs = data.references || [];
      const label = (set && set.name) || id;
      notify({ tone: 'err', title: `Cannot delete ${label}`, detail: String(data.error || '').split('\n')[0],
        action: { label: 'Details', run: () => pluginModal('Cannot delete guardrail set', renderGuardrailReferences409(refs)) } });
      return;
    }
    if (!res.ok) return setGuardrailsMsg(data.error || `HTTP ${res.status}`, 'err');
    setGuardrailsMsg('Deleted.', 'ok');
    loadGuardrailsView();
  } catch (e) {
    setGuardrailsMsg(failureText(e), 'err');
  }
}

if (el.guardrailsList) {
  el.guardrailsList.addEventListener('click', (e) => {
    const t = e.target;
    const edit = t.closest && t.closest('.grv-edit');
    if (edit) { location.hash = `settings/guardrails/${edit.dataset.id}`; return; }
    const del = t.closest && t.closest('.grv-delete');
    if (del) { deleteGuardrailSetFlow(del.dataset.id); return; }
  });
}

if (el.pluginModalBody) {
  el.pluginModalBody.addEventListener('click', (e) => {
    if (!grvState.wizard || grvState.wizard.saving) return;
    const t = e.target;
    if (t.closest('.grv-cancel')) { grvExitWizard(); return; }
    if (t.closest('.grv-next')) {
      const srcId = collectStartStep(el.pluginModalBody);
      const w = grvState.wizard;
      const src = srcId ? (grvState.sets.find((s) => s.id === srcId) || {}) : null;
      const seed = (src && src.settings) ? grvClone(src.settings) : emptyGuardrails();
      const restore = w.work && srcId === w.sourceId;
      const settings = restore ? w.work.settings : seed;
      const name = restore ? w.work.name : '';
      grvState.wizard = { mode: 'create', step: 2, sourceId: srcId };
      grvState.editing = { id: null, name, origin: null };
      grvState.saved = { name: '', settings: seed };
      grvRenderEditor(settings, {
        dirty: JSON.stringify({ name, settings }) !== JSON.stringify(grvState.saved),
        msg: '', msgErr: false,
      });
      el.pluginModalBody.querySelector('.grv-name-input')?.focus();
      return;
    }
    if (t.closest('.grv-back')) {
      const editorEl = el.pluginModalBody.querySelector('.grv-editor');
      grvState.wizard.work = editorEl ? collectGuardrailEditor(editorEl) : null;
      grvState.wizard.step = 1;
      grvRenderStep1();
      return;
    }
    const root = t.closest('.grv-editor');
    if (!root) return;
    const sw = t.closest('.switch');
    if (sw && !sw.classList.contains('disabled')) {
      return grvMutate(root, (s) => grvFlipSwitch(s, sw));
    }
    const rm = t.closest('.gr-rm');
    if (rm) {
      const listEl = rm.closest('.gr-list');
      const fld = listEl && GRV_LIST_FIELDS[[...listEl.classList].find((c) => GRV_LIST_FIELDS[c])];
      if (fld) grvMutate(root, (s) => { s[fld] = s[fld].filter((x) => x !== rm.dataset.value); });
      return;
    }
    const addBtn = t.closest('.gr-add-btn');
    if (addBtn) {
      const addRow = addBtn.closest('.gr-add');
      const fld = GRV_LIST_FIELDS[addRow && addRow.dataset.list];
      const input = addRow && addRow.querySelector('input');
      const v = ((input && input.value) || '').trim();
      if (!fld || !v) return;
      grvMutate(root, (s) => { if (!s[fld].includes(v)) s[fld] = [...s[fld], v]; });
      el.pluginModalBody.querySelector(`.gr-add[data-list="${addRow.dataset.list}"] input`)?.focus();
      return;
    }
    if (t.closest('.grv-discard')) {
      grvState.editing.name = grvState.saved.name;
      grvRenderEditor(grvClone(grvState.saved.settings), { dirty: false, msg: '', msgErr: false });
      return;
    }
    if (t.closest('.grv-save')) { grvSave(root); return; }
  });
  el.pluginModalBody.addEventListener('input', (e) => {
    if (!grvState.wizard || !e.target.classList || !e.target.classList.contains('grv-name-input')) return;
    const root = e.target.closest('.grv-editor');
    if (!root) return;
    const dirty = grvDirty(root);
    const save = root.querySelector('.grv-save');
    if (save) save.disabled = !dirty;
    const disc = root.querySelector('.grv-discard');
    if (disc) disc.disabled = !dirty;
  });
  el.pluginModalBody.addEventListener('keydown', (e) => {
    if (!grvState.wizard || grvState.wizard.saving) return;
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const root = e.target.closest && e.target.closest('.grv-editor');
    if (!root) return;
    if (e.target.classList?.contains('switch') && !e.target.classList.contains('disabled')) {
      e.preventDefault();
      return grvMutate(root, (s) => grvFlipSwitch(s, e.target));
    }
    if (e.key === 'Enter' && e.target.matches?.('.gr-add input')) {
      e.preventDefault();
      const addRow = e.target.closest('.gr-add');
      const fld = GRV_LIST_FIELDS[addRow && addRow.dataset.list];
      const v = (e.target.value || '').trim();
      if (!fld || !v) return;
      grvMutate(root, (s) => { if (!s[fld].includes(v)) s[fld] = [...s[fld], v]; });
      el.pluginModalBody.querySelector(`.gr-add[data-list="${addRow.dataset.list}"] input`)?.focus();
    }
  });
}

if (el.guardrailCreateBtn) el.guardrailCreateBtn.addEventListener('click', () => openGuardrailWizard('create'));

document.addEventListener('click', (e) => {
  if (e.target.closest && e.target.closest('.hd-resume-split, .rd-resume-split')) return;
  for (const menu of document.querySelectorAll('.hd-resume-menu, .rd-resume-menu')) {
    if (!menu.hidden) {
      menu.hidden = true;
      const more = menu.closest('.btn-split')?.querySelector('.btn-split-more');
      more?.setAttribute('aria-expanded', 'false');
    }
  }
});

el.statsRange.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-range]');
  if (!btn) return;
  statsState.range = btn.dataset.range;
  if (statsState.range === 'custom' && !statsState.from) {
    const now = new Date();
    statsState.from = ymd(new Date(now.getFullYear(), now.getMonth(), 1));
    statsState.to = ymd(now);
    document.getElementById('stats-from').value = statsState.from;
    document.getElementById('stats-to').value = statsState.to;
  }
  loadStatsView();
});
for (const id of ['stats-from', 'stats-to']) {
  document.getElementById(id)?.addEventListener('change', () => {
    statsState.from = document.getElementById('stats-from').value;
    statsState.to = document.getElementById('stats-to').value;
    if (statsState.from && statsState.to) loadStatsView();
  });
}
document.getElementById('stats-person')?.addEventListener('change', (e) => { statsState.person = e.target.value; loadStatsView(); });
document.getElementById('stats-view')?.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-stats-view]');
  if (!b || b.hidden) return;
  statsState.view = b.dataset.statsView;
  storeChoice(STATS_VIEW_KEY, statsState.view);
  loadStatsView();
});
function downloadStatsCsv(csv, name) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
el.statsBody.addEventListener('click', (e) => {
  if (!e.target.closest('.stats-export') || !statsState.last?.groups) return;
  downloadStatsCsv(groupsToCsv(statsState.last.groups),
    `statistics-${statsState.range}-${(statsState.last.groupBy || '').replace(':', '-')}.csv`);
});

const statsSection = document.querySelector('section[data-view="stats"]');
const statsTip = document.getElementById('stats-tip');
function bindChartTips(section, tipEl) {
  function showChartTip(target) {
    const tipText = target.dataset.tip || '';
    if (!tipText) return;
    tipEl.replaceChildren(...tipText.split('\n').map((line, i) =>
      Object.assign(document.createElement('div'),
        { className: i === 0 ? 'tip-head' : 'tip-val', textContent: line })));
    const r = target.getBoundingClientRect();
    tipEl.style.left = `${Math.round(r.left + r.width / 2)}px`;
    tipEl.style.top = `${Math.round(r.top - 8)}px`;
    tipEl.style.transform = 'translate(-50%, -100%)';
    tipEl.hidden = false;
  }
  section.addEventListener('pointerover', (e) => {
    const hit = e.target.closest('.ch-hit');
    if (hit) showChartTip(hit);
  });
  section.addEventListener('pointerout', (e) => {
    if (e.target.closest('.ch-hit')) tipEl.hidden = true;
  });
  section.addEventListener('focusin', (e) => {
    const hit = e.target.closest('.ch-hit');
    if (hit) showChartTip(hit);
  });
  section.addEventListener('focusout', (e) => {
    if (e.target.closest('.ch-hit')) tipEl.hidden = true;
  });
}
bindChartTips(statsSection, statsTip);

policyPage.wire();

requiredPlugins.wire();

metricsPage.wire();

function historyPeople() {
  if (!viewer.shared) return [];
  const byKey = new Map();
  for (const p of historyCache.historyAll || []) {
    const n = personShown(p && p.startedBy);
    if (!n) continue;
    const key = n.toLowerCase();
    const e = byKey.get(key) || { key, name: n, label: isViewer(n) ? 'you' : n, count: 0 };
    e.count += 1;
    byKey.set(key, e);
  }
  return [...byKey.values()].sort((a, b) => (isViewer(b.name) - isViewer(a.name)) || b.count - a.count || a.name.localeCompare(b.name));
}

function paintHistory() {
  if (runsUi.view.person && !historyPeople().some((pp) => pp.key === runsUi.view.person)) runsUi.view = { ...runsUi.view, person: '' };
  if (inRunsView()) paintRunsList();
  updateNavCounts();
  refreshHdFromRow();
  refreshProjOverview();
  rdHandOffOpen();
  scheduleGroupPagePaint();
}

costPopover.wire();

document.addEventListener('keydown', (e) => {
  if (pageEscapeYields(e)) return;
  if (currentView() !== 'history') return;
  if (!el.histShell || !el.histShell.classList.contains('detail-open')) return;
  if (runsListOwnsEscape()) return;
  if (e.target?.closest?.('.wf-log-drawer')) return;
  if (e.target && typeof e.target.closest === 'function' && e.target.closest('.hd-cmt-composer')) return;
  if (closeCostPop({ focusTrigger: true })) return;
  if (runsLayout() === 'slide') location.hash = 'runs';
}, true);

document.addEventListener('keydown', (e) => {
  if (pageEscapeYields(e)) return;
  if (currentView() !== 'running') return;
  if (!el.runShell || !el.runShell.classList.contains('detail-open')) return;
  if (runsListOwnsEscape()) return;
  if (e.target?.closest?.('.wf-log-drawer')) return;
  if (closeCostPop({ focusTrigger: true })) return;
  if (runsLayout() === 'slide') location.hash = 'runs';
}, true);

document.addEventListener('keydown', (e) => {
  if (pageEscapeYields(e)) return;
  if (document.querySelector('.wfv-menu, .group-picker, .label-picker')) return;
  if (currentView() !== 'projects') return;
  if (!el.projShell || !el.projShell.classList.contains('detail-open')) return;
  if (e.target && typeof e.target.closest === 'function' && e.target.closest('.memory-edit')) return;
  void leaveProjDetail();
}, true);

const reportState = {
  pipelineId: '', payload: null, issue: null, token: 0, debounce: 0,
  include: { paths: false, prompt: false }, filing: false,
};

function reportError(message) {
  const slot = el.reportModal.querySelector('.report-error');
  if (!slot) return;
  slot.hidden = !message;
  slot.textContent = message || '';
}

function reportPending() {
  reportState.payload = null;
  reportState.issue = null;
  el.reportPreview.textContent = previewText(null);
  el.reportIssue.removeAttribute('href');
  el.reportFiled.hidden = true;
  el.reportFiled.replaceChildren();
}

async function refreshReport() {
  clearTimeout(reportState.debounce);
  const token = (reportState.token += 1);
  reportError('');
  reportPending();
  try {
    const res = await fetch(`/api/pipelines/${encodeURIComponent(reportState.pipelineId)}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reason: el.reportReason.value,
        expectation: el.reportExpectation.value,
        include: reportState.include,
      }),
    });
    const data = await safeJson(res);
    if (token !== reportState.token) return;
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    reportState.payload = data.payload;
    reportState.issue = data.issue;
    el.reportPreview.textContent = previewText(data.payload);
    if (data.issue && data.issue.url) el.reportIssue.href = data.issue.url;
    el.reportIssue.title = data.issue && data.issue.truncated
      ? 'The prefilled text was trimmed to fit a URL. Paste the copied JSON into the issue'
      : 'Opens GitHub with the report prefilled';
  } catch (err) {
    if (token !== reportState.token) return;
    reportPending();
    reportError(`Could not build the report: ${lostAnswer(err) ? refusalText(0, null, 'GET') : err.message}`);
  }
}

function openReportModal(pipelineId) {
  if (!pipelineId) return;
  reportState.pipelineId = pipelineId;
  reportState.include = { paths: false, prompt: false };
  el.reportExpectation.value = '';
  el.reportClose.textContent = 'Cancel';
  el.reportIssue.hidden = true;
  el.reportReason.replaceChildren(...renderReasonOptions({ doc: document }));
  el.reportOptins.replaceChildren(renderOptIns({ doc: document, include: reportState.include }));
  el.reportModal.classList.remove('hidden');
  reportGuard.opened();
  el.reportReason.focus();
  refreshReport();
}

function closeReportModal() {
  if (!el.reportModal || el.reportModal.classList.contains('hidden')) return;
  clearTimeout(reportState.debounce);
  reportState.token += 1;
  el.reportModal.classList.add('hidden');
  reportState.payload = null;
}

const reportGuard = guardModal(el.reportModal, { kind: 'form', close: () => closeReportModal(), busy: () => reportState.filing });

function reportCopyText() {
  return writeClipboard(window, el.reportPreview.textContent);
}

el.reportClose.addEventListener('click', () => reportGuard.cancel());
el.reportReason.addEventListener('change', refreshReport);
el.reportExpectation.addEventListener('input', () => {
  clearTimeout(reportState.debounce);
  reportState.token += 1;
  reportPending();
  reportState.debounce = setTimeout(refreshReport, REPORT_PREVIEW_DEBOUNCE_MS);
});
el.reportOptins.addEventListener('change', (e) => {
  const key = e.target && e.target.dataset ? e.target.dataset.optin : '';
  if (!key || !(key in reportState.include)) return;
  reportState.include[key] = !!e.target.checked;
  refreshReport();
});

el.reportCopy.addEventListener('click', async (e) => {
  if (!reportState.payload) return flashLabel(e.currentTarget, 'Nothing to copy');
  flashLabel(e.currentTarget, (await reportCopyText()) ? 'Copied' : 'Copy failed');
});

el.reportIssue.addEventListener('click', () => {
  if (!reportState.payload) return;
  reportCopyText();
});

const GH_ISSUE_HINTS = {
  'no-gh': 'The GitHub CLI (gh) is not installed, so worca could not file the issue.',
  auth: 'gh is not logged in, so worca could not file the issue. Run `gh auth login`.',
  'no-repo': 'No GitHub repository is configured to report to.',
  failed: 'GitHub refused the issue.',
};

function showFiledIssue(url) {
  el.reportFiled.replaceChildren();
  if (!url) return;
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = url.replace(/^https?:\/\/(?:www\.)?github\.com\//, '');
  el.reportFiled.append(document.createTextNode('Issue filed: '), a);
  el.reportFiled.hidden = false;
  el.reportClose.textContent = 'Close';
  reportGuard.markClean();
}

el.reportCreate.addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  if (!reportState.payload) return flashLabel(btn, 'Not ready yet');

  let tab = null;
  try { tab = window.open('', '_blank'); } catch { tab = null; }

  const label = btn.dataset.label || btn.textContent;
  btn.dataset.label = label;
  clearTimeout(btn._copyTimer);
  btn.disabled = true;
  btn.textContent = 'Filing…';
  reportState.filing = true;
  el.reportClose.disabled = true;
  reportError('');
  try {
    const res = await fetch(`/api/pipelines/${encodeURIComponent(reportState.pipelineId)}/report-issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reason: el.reportReason.value,
        expectation: el.reportExpectation.value,
        include: reportState.include,
      }),
    });
    const data = await safeJson(res);
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    if (data.ok) {
      if (tab) tab.location = data.url;
      showFiledIssue(data.url);
      return;
    }
    if (tab) tab.close();
    reportError(`${GH_ISSUE_HINTS[data.kind] || GH_ISSUE_HINTS.failed} ${data.error || ''}`.trim());
    if (data.issue && data.issue.url) el.reportIssue.href = data.issue.url;
    el.reportIssue.hidden = false;
  } catch (err) {
    if (tab) tab.close();
    reportError(lostAnswer(err)
      ? "The issue may have been filed. Worca's server could not be reached. Once the connection is back, check GitHub before you try again."
      : `Could not file the issue: ${err.message}`);
  } finally {
    clearTimeout(btn._copyTimer);
    btn.disabled = false;
    btn.textContent = label;
    reportState.filing = false;
    el.reportClose.disabled = false;
  }
});

el.reportDownload.addEventListener('click', () => {
  if (!reportState.payload) return;
  const blob = new Blob(reportBlobParts(reportState.payload), { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = (reportState.issue && reportState.issue.filename)
    || `worca-run-report-${reportState.pipelineId}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
});

function showViewer(title, text) {
  setViewerFull(false);
  el.viewerFull.hidden = true;
  el.viewerTitle.textContent = title || 'Saved pipeline';
  el.viewer.classList.remove('holds-artifact');
  el.viewer.textContent = text;
  el.viewerCard.classList.remove('hidden');
  viewerGuard.opened();
  el.viewerCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function setViewerFull(on) {
  const card = el.viewerCard.querySelector('.card');
  const fsEl = document.fullscreenElement;
  if (on) {
    el.viewerCard.classList.add('is-full');
    if (card && typeof card.requestFullscreen === 'function' && !fsEl) card.requestFullscreen().catch(() => {});
  } else {
    el.viewerCard.classList.remove('is-full');
    if (fsEl && fsEl === card && typeof document.exitFullscreen === 'function') document.exitFullscreen().catch(() => {});
  }
  el.viewerFull.textContent = on ? 'Exit full screen' : 'Full screen';
  el.viewerFull.setAttribute('aria-pressed', on ? 'true' : 'false');
}
el.viewerFull.addEventListener('click', () => setViewerFull(!el.viewerCard.classList.contains('is-full')));
document.addEventListener('fullscreenchange', () => {
  const card = el.viewerCard.querySelector('.card');
  if (!document.fullscreenElement && el.viewerCard.classList.contains('is-full') && card && card.requestFullscreen) setViewerFull(false);
});
function hideViewer() {
  setViewerFull(false);
  el.viewerCard.classList.add('hidden');
  el.viewer.classList.remove('holds-artifact');
  el.viewer.replaceChildren();
}
const viewerGuard = guardModal(el.viewerCard, { kind: 'viewer', close: () => hideViewer() });
el.viewerClose.addEventListener('click', hideViewer);

document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('.log-artifact');
  if (!a || !a.dataset.path) return;
  e.preventDefault();
  let node = a, ctx = null;
  while (node) { if (node._artifactCtx) { ctx = node._artifactCtx; break; } node = node.parentElement; }
  if (ctx) openRunArtifact(ctx, a.dataset.path, a.dataset.kind || null);
});

function liveRuns() {
  return [...runs.values()].filter(isLive);
}

function isLingering(r) {
  return isPipelineRun(r) && !isLive(r) && lingering.has(r.runId) && !acknowledged.has(r.runId);
}

function pipelineTabRuns() {
  return [...runs.values()]
    .filter((r) => isPipelineRun(r) && (isLive(r) || isLingering(r) || isPaused(r)))
    .sort(cmpTabRuns);
}

function tabGroupRank(r) {
  if (openQuestion(r)) return 0;
  if (isLive(r)) return 1;
  return 2;
}
function cmpTabRuns(a, b) {
  const g = tabGroupRank(a) - tabGroupRank(b);
  if (g) return g;
  return (b.orderKey || 0) - (a.orderKey || 0);
}

newRunForm.mountAttachedRequirements();

const SCHEDULED_GROUP_WINDOW_MS = 24 * 3600 * 1000;
let schedulesPipelinesTimer = null;
function projectLabel(item) {
  if (!item) return '';
  if (item.workspaceId) {
    const ws = (state.workspaces || []).find((w) => w && w.id === item.workspaceId);
    return ws ? ws.name : item.workspaceId;
  }
  if (item.projectKey === NO_PROJECT_KEY) return 'No project';
  const proj = (state.projects || []).find((x) => x && x.path === item.projectDir);
  return proj ? proj.name : String(item.projectDir || '').split(/[\\/]/).filter(Boolean).pop() || 'project';
}
const schedulesView = createSchedulesView({
  host: $('#schedules-page'),
  headlineEl: $('#schedules-headline'),
  dayBtn: $('#schedules-day'),
  msgEl: $('#schedules-msg'),
  deps: {
    confirmModal: (opts) => confirmModal(opts),
    notify: (o) => notify(o),
    projectLabel: (item) => projectLabel(item),
    runGroups: () => state.runGroups || [],
    openExample: (ex) => openScheduleExample(ex),
    editSeries: (s) => editSeries(s),
    changeTicket: (t) => changeTicket(t),
    workflowLabel: (id) => {
      const opt = el.workflowSelect ? [...el.workflowSelect.options].find((o) => o.value === id) : null;
      if (opt) return opt.textContent.trim();
      return { [DEFAULT_WORKFLOW_ID]: DEFAULT_WORKFLOW_NAME, [LEAN_WORKFLOW_ID]: LEAN_WORKFLOW_NAME, [AUTO_WORKFLOW_ID]: AUTO_WORKFLOW_NAME, [HINDSIGHT_WORKFLOW_ID]: HINDSIGHT_NAME, ...GONE_WORKFLOW_NAMES }[id] || id;
    },
    onCounts: (c) => paintScheduleCounts(c),
    personLabel: (v) => personLabel(v),
    personShown: (v) => personShown(v),
    openRun: ({ runId, pipelineId, projectDir, projectKey }) => {
      const live = pipelineId ? latestPipelineRun(pipelineId, { currentBoot: true }) : null;
      if (live && !RD_TERMINAL.includes(live.status)) { location.hash = `running/${live.runId}`; return; }
      if (runId && runs.has(runId)) { location.hash = `running/${runId}`; return; }
      const proj = (state.projects || []).find((x) => x && x.path === projectDir);
      const key = proj ? proj.key : projectKey || null;
      if (key && pipelineId) location.hash = `history/${histDetailParam({ id: pipelineId, projectKey: key })}`;
      else goRunsList();
    },
    groupHrefOf: (n) => {
      const pid = n && n.pipelineId;
      const tid = n && n.ticketId;
      const g = (state.runGroups || []).find((x) => x && Array.isArray(x.members)
        && x.members.some((m) => m && ((pid && m.pipelineId === pid) || (tid && m.ticketId === tid))));
      return g ? `#group/${encodeURIComponent(g.id)}` : null;
    },
    gitOn: () => gitOn(),
  },
});

const requirementsView = createRequirementsView({
  host: $('#requirements-host'),
  subEl: $('#requirements-sub'),
  msgEl: $('#requirements-msg'),
  deps: { route: (p) => { location.hash = p ? `#requirements/${p}` : '#requirements'; }, who: () => viewer.name, openRun: (runId) => { location.hash = `#running/${runId}`; },
    confirm: (o) => confirmModal(o), engineRows: readyEngineRows },
});
onFlagChange('requirements', (on) => { if (!on && currentView() === 'requirements') showView('chat', ''); });

const designSendWs = (obj) => { const s = state.ws; if (s && state.wsReady) { try { s.send(JSON.stringify(obj)); } catch {} } };
const DESIGN_HASH_RE = /^#?design\/(d_[0-9a-f]{12})$/;
async function openDesignChat(designId) {
  let threadId = null;
  try {
    const r = await fetch(`/api/design/${encodeURIComponent(designId)}`);
    const j = r.ok ? await r.json() : null;
    threadId = j && j.design && typeof j.design.threadId === 'string' ? j.design.threadId : null;
    if (r.ok) {
      const t = await fetch('/api/ask/threads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'design', designId }) });
      const tj = await t.json().catch(() => null);
      threadId = (tj && tj.thread && tj.thread.id) || (tj && tj.threadId) || threadId;
    }
    if (threadId && j.design.threadId === threadId) {
      const sw = await fetch(`/api/ask/threads/${encodeURIComponent(threadId)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeDesignId: designId }) }).catch(() => null);
      if (sw && sw.ok) chatPage.askPanel?.refreshDesign(threadId);
    }
  } catch { threadId = null; }
  if (!threadId && location.hash === '#chat') { chatPage.chatHome?.showDesign({ designs: true }); return; }
  const target = threadId ? `chat/${threadId}` : 'design';
  if (DESIGN_HASH_RE.test(location.hash)) location.replace(`#${target}`);
  else location.hash = target;
}
const designNavigate = (hash) => {
  const m = DESIGN_HASH_RE.exec(String(hash));
  if (m) void openDesignChat(m[1]);
  else location.hash = String(hash).replace(/^#/, '');
};
const designView = mountDesignView({ win: window,
  route: (p) => {
    const target = p ? `#design/${p}` : '#design';
    if (!p && /^#design\/./.test(location.hash)) location.replace(target);
    else location.hash = target;
  },
  openDesign: (id) => openDesignChat(id) });
let designStudio = null;
let designKind = null;
window.__design = { view: designView, pushFrame: (f) => { designStudio?.studio.pushFrame(f); }, stage: () => designStudio?.studio.stage() || null };
const designMemory = createDesignMemory({ storage: localStorage });
const designTabs = createDesignTabs({ panel: () => toolPanel, model: () => toolModel, memory: designMemory });
const designTitleOf = (designId) => (designStudio?.designs || []).find((d) => d && d.id === designId)?.title || null;
function showDesignStage(threadId, designId) {
  return designTabs.show(threadId, designId, designTitleOf(designId));
}
const designChatHost = {
  enabled: () => flagOn('design'),
  mount(slot, { threadId, designId, designs = [], onSwitch = null, setTitle, headSlot, setComposer }) {
    designChatHost.unmount();
    const studio = createDesignStudio({ doc: document, win: window, host: slot, headSlot, designId, designs, onSwitch, fetch: (...a) => fetch(...a), sendWs: designSendWs,
      confirm: (o) => confirmModal(o), prompt: (o) => promptModal(o), navigate: designNavigate,
      createChat: createDesignChat, showStage: () => showDesignStage(threadId, designId), setTitle, setComposer,
      onCards: () => chatPage.designChatCards.repaint(), onDeleted: () => chatPage.askPanel?.refreshDesign(threadId), memory: designMemory });
    studio.title = (designs.find((d) => d && d.id === designId)?.title) || '';
    // Why: With the studio already up, a tab that comes forward would make its own design the active one.
    designTabs.sync(threadId, designs, { keep: designId });
    designStudio = { threadId, studio, designs };
    repaintChatNav();
    designKind?.ready(threadId);
    toolPanel?.onContextChange();
    void designTabs.remember(threadId, designId, designTitleOf(designId));
  },
  unmount() { const d = designStudio; designStudio = null; d?.studio.destroy(); if (d) { chatPage.designChatCards.repaint(); repaintChatNav(); } },
  setDesigns(list) {
    if (!designStudio) return;
    designStudio.studio.setDesigns?.(list);
    if (!designStudio.threadId) return;
    designStudio.designs = Array.isArray(list) ? list.slice() : [];
    designStudio.studio.title = designTitleOf(designStudio.studio.designId) || '';
    designTabs.sync(designStudio.threadId, list, { keep: designStudio.studio.designId });
  },
  syncTabs: (threadId, list, o) => designTabs.sync(threadId, list, o),
};
onFlagChange('design', (on) => {
  chatPage.askPanel?.refreshChatFlags();
  if (!on && currentView() === 'design') showView('chat', '');
  updateNavCounts();
});

function withWorkspaces() {
  return (state.workspaces || []).length ? Promise.resolve() : loadWorkspaces();
}

groupPane.wire();
if (typeof window !== 'undefined') {
  window.__np = Object.assign(window.__np || {}, { histItemBuilds: () => runItems.histItemBuilds, resetHistoryReload, openRunsSelected });
}

runsPage.wire();

installInputMode(document);

el.runDetail?.addEventListener('click', onRdDelegatedClick);

function renderPipelineTabs() {
  const needs = pipelineTabRuns().some((r) => openQuestion(r));
  const dot = $('#mbar-rollup'); if (dot) dot.hidden = !needs;
  $('#mbar-menu')?.setAttribute('aria-label', needs ? 'Menu: a pipeline needs your input' : 'Menu');
}

function runsNeedsInput() {
  return {
    live: pipelineTabRuns().map((r) => ({ runId: r.runId, pipelineId: r.pipelineId || '', status: r.status, ask: !!openQuestion(r), unread: isLingering(r),
      roundOf: runsRoundOf(r) })),
    history: Array.isArray(historyCache.historyAll) ? historyCache.historyAll : [],
    active: liveRuns().map((r) => ({ runId: r.runId })),
    designs: flagOn('design') ? designActivity.items() : [],
    groups: needsYouGroups(),
  };
}
function needsYouGroups() {
  const all = Array.isArray(state.runGroups) ? state.runGroups : [];
  return all.filter((g) => g && g.kind === 'sequence');
}
function runsNeedsCount() {
  return countNeedsYou(runsNeedsInput());
}
function updateNavCounts() {
  const live = liveRuns().length;
  const needs = runsNeedsCount();
  alerts.updateBadge({ waitingRuns: needs });
  const nc = $('#nav-needs-count');
  if (nc) {
    if (!nc.querySelector('.nav-count-n')) {
      const num = document.createElement('span');
      num.className = 'nav-count-n';
      nc.replaceChildren(num);
    }
    nc.querySelector('.nav-count-n').textContent = String(needs);
    nc.setAttribute('role', 'img');
    nc.setAttribute('aria-label', `${needs} need${needs === 1 ? 's' : ''} you`);
    nc.hidden = needs === 0;
  }
  const c = $('#nav-running-count');
  if (c) { c.textContent = String(live); c.hidden = live === 0 || needs > 0; }
  const rb = $('.nav button[data-nav="runs"]');
  if (rb) {
    const parts = [];
    if (needs) parts.push(`${needs} need${needs === 1 ? 's' : ''} you`);
    if (live) parts.push(`${live} live`);
    const t = parts.length ? `Runs: ${parts.join(', ')}` : 'Runs';
    const railed = !!rb.closest('.sidebar.collapsed');
    if (t !== 'Runs' || railed) rb.title = t; else rb.removeAttribute('title');
    rb.setAttribute('aria-label', t);
    const tab = $('#side-tab-runs');
    if (tab) { tab.title = t; tab.setAttribute('aria-label', t); }
  }
  activityMenu?.refresh();
  sideQuick().sync();
}

async function refreshAllCounts() {
  updateNavCounts();
  renderPipelineTabs();
  let data;
  try {
    const res = await fetch('/api/counts');
    data = await safeJson(res);
    if (!res.ok || !data) return;
  } catch {
    return;
  }
  if (Number.isFinite(data.archivedPipelines)) runsUi.archivedTotal = data.archivedPipelines;
  if (data.schedules) paintScheduleCounts(data.schedules);
}

let schedulesInUse = false;
function paintScheduleCounts(c) {
  if (!c) return;
  if (Number.isFinite(c.unread)) alerts.updateBadge({ unreadProblems: c.unread });
  const inUse = !!((c.scheduled || 0) + (c.missed || 0) + (c.recurring || 0) + (c.unread || 0));
  if (inUse !== schedulesInUse) { schedulesInUse = inUse; paintLevelBanner(); }
  if (el.navSchedulesCount && Number.isFinite(c.scheduled)) {
    const n = (c.scheduled || 0) + (c.missed || 0);
    el.navSchedulesCount.textContent = String(n);
    el.navSchedulesCount.hidden = n === 0;
  }
  if (el.navSchedulesUnread && Number.isFinite(c.unread)) {
    el.navSchedulesUnread.textContent = String(c.unread);
    el.navSchedulesUnread.hidden = !c.unread;
  }
  sideQuick().sync();
}

guides.wire();
if (typeof window !== 'undefined') window.__np = Object.assign(window.__np || {}, { gsRunPageHops, gsHops });

void loadOnboarding().finally(() => { gs.settled = true; });
void paintTeamNotice();
readyEngines(() => paintBootNotices(engineReady.current, { storage: localStorage, runEngine: engineReady.answer?.runEngine || mvState.runEngine, chatEngine: engineReady.answer?.chatEngine, projects: () => bootProjects.then(() => (state.projectsLoaded ? state.projects : null)) }));
async function postGuidePrefs(patch) {
  try {
    const res = await fetch('/api/onboarding', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    const data = await safeJson(res);
    if (!res.ok || !data || !data.steps) { console.error('how-it-works: the server refused the update', res.status); return null; }
    gs.status = data;
    paintOnboarding();
    return data;
  } catch (err) {
    console.error('how-it-works: the update did not reach the server', err);
    return null;
  }
}
const howItWorks = createHowItWorks({
  doc: document,
  getStatus: () => gs.status,
  setStatus: (status) => { gs.status = status; },
  postPrefs: postGuidePrefs,
  startTour: startGuide,
});
howItWorks.mount();
chatDeps.howtoButton = () => howItWorks.button('chat');

const levelCtl = createLevelController({
  save: async (level) => {
    const { ok, status, data } = await jsonResult('POST', '/api/settings', { uiLevel: level });
    return ok ? { ok, level: data.uiLevel } : { ok, error: status ? data.error || `HTTP ${status}` : refusalText(0) };
  },
  onError: (error) => notify({ tone: 'err', title: failedTitle(error, 'Could not save the mode', 'The mode may not have been saved'), detail: error, key: 'ui-level-save' }),
  onClose: () => searchUnlock.modeClosed(),
});
const VIEW_MIN_LEVEL = Object.freeze({
  stats: 'advanced', workspaces: 'advanced', 'workspace-create': 'advanced',
  'team-metrics': 'expert', 'team-policy': 'expert',
  schedules: 'advanced', marketplace: 'advanced', connectors: 'advanced', models: 'expert',
});
const SETTINGS_TAB_MIN_LEVEL = Object.freeze({ ask: 'advanced', guardrails: 'advanced', presets: 'advanced' });
const VIEW_TITLES = Object.freeze({
  chat: 'Chat', stats: 'Statistics', workflows: 'Workflows', workspaces: 'Workspaces', 'workspace-create': 'Workspaces',
  'team-metrics': 'Team metrics', 'team-policy': 'Team policy',
  guardrails: 'Guardrails', memory: 'Memory', ask: 'Chat', tags: 'Tags',
  marketplace: 'Marketplace', connectors: 'Connectors', models: 'Models',
  schedules: 'Schedules', presets: 'Presets',
  requirements: 'Requirements', design: 'Chat',
});
function pageMinLevel() {
  if (router.currentShownView === 'settings') return { key: router.currentSettingsTab, min: SETTINGS_TAB_MIN_LEVEL[router.currentSettingsTab] || 'simple' };
  return { key: router.currentShownView, min: VIEW_MIN_LEVEL[router.currentShownView] || 'simple' };
}
function paintAcctPagesNow() {
  paintAcctPages(document, { level: currentLevel(), flagOn: (k) => flagOn(k) });
}
function paintLevelBanner() {
  const banner = document.getElementById('level-banner');
  const { key, min } = pageMinLevel();
  const above = !levelAtLeast(min);
  for (const b of $$('.nav button[data-nav], .side-quick button[data-nav]')) {
    const nav = b.dataset.nav;
    keepVisible(b, (above && nav === router.currentShownView) || (nav === 'schedules' && schedulesInUse));
  }
  for (const b of $$('#acct-menu .mi-page[data-nav]')) {
    const on = above && b.dataset.nav === router.currentShownView;
    keepVisible(b, on);
    const group = b.closest('.msub');
    if (group) keepVisible(group, [...group.querySelectorAll('.mi-page[data-nav]')].some((x) => above && x.dataset.nav === router.currentShownView));
  }
  paintAcctPagesNow();
  const runsFilter = document.getElementById('settings-runs-filter');
  if (runsFilter && !runsFilter.dataset.bound) {
    runsFilter.dataset.bound = '1';
    runsFilter.addEventListener('input', () => {
      const q = runsFilter.value.trim().toLowerCase();
      for (const card of document.querySelectorAll('.settings-pane[data-tab="runs"] .settings-card')) card.classList.toggle('settings-filtered-out', !!q && !card.textContent.toLowerCase().includes(q));
    });
  }
  if (el.settingsTabs) {
    for (const b of el.settingsTabs.querySelectorAll('button[data-tab]')) {
      keepVisible(b, above && router.currentShownView === 'settings' && b.dataset.tab === router.currentSettingsTab);
    }
  }
  if (!banner) return;
  banner.hidden = !above;
  if (!above) return;
  const info = LEVEL_INFO[min];
  const pill = document.getElementById('level-banner-pill');
  pill.textContent = info.label; pill.dataset.lv = min;
  document.getElementById('level-banner-text').textContent =
    `${VIEW_TITLES[key] || 'This page'} is part of ${info.label} mode, so it is not in your menu.`;
  const sw = document.getElementById('level-banner-switch');
  sw.textContent = `Switch to ${info.label}`; sw.dataset.modeSet = min;
}
const levelListeners = [];
function onLevelChange(fn) { levelListeners.push(fn); }
document.addEventListener('worca:level', () => {
  paintLevelBanner();
  paintSideEdges();
  for (const fn of levelListeners) { try { fn(currentLevel()); } catch (e) { console.warn('[worca] level repaint failed', e); } }
});
if (typeof window !== 'undefined') window.__np = Object.assign(window.__np || {}, { showView });
if (typeof window !== 'undefined') window.__np.repaintProviders = repaintProviders;
if (typeof window !== 'undefined') {
  window.__np = Object.assign(window.__np || {}, {
    flags: { set: (key, on) => mcpApi('PATCH', '/api/flags', { [key]: on }) },
  });
}
function paintSearchPlaceholder() {
  const input = document.getElementById('tsearch-input');
  if (!input) return;
  const text = document.body.classList.contains('view-chat') ? 'Search chats or ask' : 'Search or ask';
  input.placeholder = text;
  input.setAttribute('aria-label', text);
}

settingsPage.wire();

async function showConnectors(param) {
  const away = wentOn(document);
  await mcpTab().show(param);
  const { server } = parseMcpParam(param);
  if (away() || !server || currentView() !== 'connectors' || parseHash()[1] !== param) return;
  markFound(() => [...document.querySelectorAll('.view[data-view="connectors"] .cx-row[data-server]')].find((n) => n.dataset.server === server), { field: (r) => r.querySelector('button') });
}
let mcpViewCtl = null;
let connectorLayers = null;
function mcpTab() {
  if (!mcpViewCtl) {
    connectorLayers = createConnectorLayers({ doc: document, win: window });
    mcpViewCtl = createMcpView({
      host: document.querySelector('[data-view="connectors"]'),
      api: mcpApi,
      navigate: (hash) => { if (location.hash.slice(1) !== hash) location.hash = hash; },
      confirm: connectorLayers.confirm,
      modal: connectorLayers.modal,
      sheet: connectorLayers.sheet,
      notify: (o) => notify(o),
      howto: howItWorks.button('connectors', { size: 'md' }),
    });
  }
  return mcpViewCtl;
}
levelCtl.paint();
decorateFlagChips(document);
paintAcctPagesNow();
void mcpApi('GET', '/api/flags').then((r) => {
  if (r.ok && r.data && Array.isArray(r.data.flags)) applyFlags(Object.fromEntries(r.data.flags.map((f) => [f.key, f.on])));
});
onLevelChange(() => { refreshNewPipelinePickers(); });
onLevelChange(() => paintHiddenSettings());
onLevelChange(() => repaintOpenRunGroupLine());
onLevelChange(() => scheduleGroupPagePaint());
onLevelChange(() => paintShelf());
document.addEventListener('worca:flags', () => paintAcctPagesNow());
onLevelChange(() => { reselectHiddenDetailTabs(); relayoutDetailTabs(); });
onLevelChange(() => {
  for (const host of $$('.run-flow.gv-host')) { const slot = GRAPH_MOUNTS.get(host); if (slot && slot.m.repaint) slot.m.repaint(); }
});
onGitFlip((on) => { paintFormWorkMode(); reselectHiddenDetailTabs(); relayoutDetailTabs(); refreshHdFromRow(); { const hs = historyDetail.histDetailState; if (hs && hs.screen && hs.data && hs.record) void paintHdPublish(hs.screen, hs.record, hs.data); } { const r = rdOpenRun(); if (r && livePage.runDetailState && livePage.runDetailState.screen) repaintRunDetail(r); } const v = currentView(); if (on && (v === 'projects' || v === 'workspaces')) void refreshSyncChips(); if (!on && v === 'workspaces') for (const item of document.querySelectorAll('.ws-item[data-workspace-id]')) paintWsSyncItem(item); if (on && v === 'new' && state.runTarget !== 'workspace') void refreshBranches(selectedProjectPath()); if (!on && addDialogs.projAddMode === 'clone' && !addDialogs.cloneFollow) setProjAddMode('folder'); if (!on && projectsPage.projFilter !== 'all') { projectsPage.projFilter = 'all'; paintProjFilters(); } });
for (const t of ['input', 'change', 'click']) {
  document.getElementById('run-form')?.addEventListener(t, () => setTimeout(paintHiddenSettings, 0));
}

function isDesignRoute(name, param) {
  if (name !== 'chat') return false;
  const p = String(param || '');
  const thread = p.split('/')[0];
  return Boolean(thread && (designStudio?.threadId === thread || chatPage.askPanel?.designChatLoading(thread)));
}

{
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn btn-sm btn-primary runs-new';
  b.id = 'runs-new';
  b.dataset.minLevel = 'simple';
  b.replaceChildren(runIcon(document), 'New');
  b.setAttribute('aria-label', 'New run');
  b.title = 'New run';
  $('#runs-new-slot')?.replaceChildren(b);
}
for (const id of ['runs-new', 'side-runs-new']) {
  document.getElementById(id)?.addEventListener('click', () => {
    if (location.hash.slice(1) === 'new') showView('new');
    else location.hash = 'new';
  });
}

function activityRuns() {
  return {
    live: pipelineTabRuns().map(runsLiveItem),
    history: runsHistItems(Array.isArray(historyCache.historyAll) ? historyCache.historyAll : []),
    active: liveRuns().sort(cmpTabRuns).map(runsLiveItem),
    designs: flagOn('design') ? designActivity.items() : [],
    groups: needsYouGroups(),
    placeOf: (x) => runsGroupFor({ projectDir: x.projectDir || '', workspaceId: x.workspaceId || '', projectKey: x.projectKey || '' }).name,
  };
}
activityMenu = $('#topnav-activity') ? createActivityMenu({
  button: $('#topnav-activity'), badge: $('#topnav-activity-n'), pop: $('#activity-pop'),
  getCounts: () => activityModel({ ...activityRuns(), now: Date.now(), seenAt: activityMenu.seenAt() }).counts,
  getRuns: activityRuns,
  storage: (() => { try { return window.localStorage; } catch { return null; } })(),
  navigate: (hash) => { if (hash === '#runs') goRunsList(); else location.hash = hash; },
}) : null;

awayScreensaver = createAwayScreensaver({
  doc: document, win: window,
  getState: () => {
    const live = liveRuns();
    const asking = live.filter((r) => r.pendingQuestion != null);
    const lingered = [...runs.values()].filter(isLingering);
    return {
      name: greetingName(),
      enabled: lookSettings.screensaverPref.enabled,
      idleMinutes: lookSettings.screensaverPref.idleMinutes,
      runs: {
        running: live.length - asking.length,
        questions: asking.length,
        askTitle: asking[0]?.title || '',
        paused: [...runs.values()].filter((r) => !r._finished && isPaused(r)).length,
        failed: lingered.filter((r) => r.status === 'error' || r.status === 'failed').length,
        done: lingered.filter((r) => r.status === 'done').length,
      },
      chatUnread: !!chatPage.askPanel?.unreadThreadId(),
    };
  },
});

el.settingsTabs?.addEventListener('click', (e) => {
  const link = e.target.closest && e.target.closest('.settings-sub a');
  const plain = !e.button && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
  if (link && plain && location.hash === link.getAttribute('href')) showView('settings', location.hash.slice('#settings/'.length));
  const btn = e.target.closest && e.target.closest('button[data-tab]');
  if (!btn) return;
  const param = settingsParamFor(btn.dataset.tab);
  const target = param ? `settings/${param}` : 'settings';
  if (location.hash.slice(1) === target) showView('settings', param);
  else location.hash = target;
});

router.listen();

function timerTick() {
  try { paintAwayMenuRow(); } catch {}
  try { awayScreensaver?.tick(); } catch {}
  try { const open = rdOpenRun(); if (open && livePage.runDetailState.screen) paintRdAwayPill(livePage.runDetailState.screen, open); } catch {}
  for (const r of runs.values()) {
    const active = r.status === 'running' || r.status === 'starting';
    const paused = r.pendingQuestion != null;
    if (!active || paused) continue;
    const hosts = rdTickHosts(r);
    if (!hosts.length) continue;
    const now = Date.now();
    const elapsed = fmtDuration(rdElapsedMs(r, now));
    const durs = durByNode(r.steps, now, true);
    for (const host of hosts) {
      for (const timeEl of host.querySelectorAll('.run-time')) timeEl.textContent = elapsed;
      for (const el of host.querySelectorAll('.rov-time')) setNumeral(el, elapsed || '0s');
      for (const el of host.querySelectorAll('[data-step-time]')) el.textContent = fmtDuration(stepRunMs(r.steps, el.dataset.stepTime, now, true));
      for (const el of host.querySelectorAll('.run-node[data-id]')) {
        const durEl = el.querySelector('.dur');
        if (!durEl) continue;
        const d = durs[el.dataset.id];
        durEl.textContent = d != null ? fmtDuration(d) : '';
      }
    }
  }
}
const _timerTick = setInterval(timerTick, 1000);
if (typeof window !== 'undefined') window.__np = Object.assign(window.__np || {}, { timerTick });
if (_timerTick && typeof _timerTick.unref === 'function') _timerTick.unref();

chatPage.wire();

async function openWorkflowFromAsk(workflowId, { reveal = false } = {}) {
  if (reveal) wfvRevealId = String(workflowId);
  location.hash = `workflows/${workflowId}`;
  return true;
}

presets.wire();

const automationsFail = (res, title, lost) => { if (!res.ok) notify({ tone: 'err', title: failedTitle(res.status, title, lost), detail: (res.data && res.data.error) || `HTTP ${res.status}` }); };
const automationsErr = (r) => Object.assign(document.createElement('p'), { className: 'hint err', textContent: (r.data && r.data.error) || `HTTP ${r.status}` });
async function approveAutomation(ev) {
  if (!(await confirmModal({ title: 'Approve', message: `Start the fix for #${ev.number} with the proposed plan? Worca opens a draft pull request when it is done.`, confirmLabel: 'Start the fix' }))) return;
  automationsFail(await mcpApi('POST', `/api/automations/events/${encodeURIComponent(ev.id)}/approve`, {}), 'The fix did not start', 'The fix may not have started');
}
async function startAutomationNow(ev) {
  if (!(await confirmModal({ title: 'Start now', message: `Start #${ev.number} now? It skips the line and its rule's limits; it still counts toward today's runs.`, confirmLabel: 'Start now' }))) return;
  automationsFail(await mcpApi('POST', `/api/automations/events/${encodeURIComponent(ev.id)}/start`, {}), 'It did not start', 'It may not have started');
}
async function removeAutomationQueued(ev) {
  if (!(await confirmModal({ title: 'Remove from the queue', message: `Remove #${ev.number} from the queue? It will not start; open a run by hand if it still needs one.`, confirmLabel: 'Remove', danger: true }))) return;
  automationsFail(await mcpApi('POST', `/api/automations/events/${encodeURIComponent(ev.id)}/remove`, {}), 'Could not remove it', 'It may not have been removed');
}
function openAutomationRun(ev, projectKey) {
  if (ev.runId && runs.has(ev.runId)) { location.hash = `running/${ev.runId}`; return; }
  location.hash = `history/${histDetailParam({ id: ev.pipelineId, projectKey })}`;
}

let pdAutomationsSeq = 0;
async function buildPdAutomations(sec, key) {
  sec.classList.add('pd-sec-automations');
  const proj = projectByKey(key);
  if (!proj) return;
  const seq = ++pdAutomationsSeq;
  await buildAutomationsTab(sec, { target: { projectDir: proj.path }, where: 'this project', stale: () => seq !== pdAutomationsSeq,
    reload: () => buildPdAutomations(sec, key), openRun: (ev) => openAutomationRun(ev, key) });
}
let wdAutomationsSeq = 0;
async function buildWdAutomations(sec, id) {
  sec.classList.add('pd-sec-automations');
  const seq = ++wdAutomationsSeq;
  await buildAutomationsTab(sec, { target: { workspaceId: id }, where: 'this workspace', stale: () => seq !== wdAutomationsSeq,
    reload: () => buildWdAutomations(sec, id),
    openRun: (ev, data) => openAutomationRun(ev, (ev.kind === 'pr' && (data.repos || []).find((m) => m.repo && m.repo.toLowerCase() === String(ev.repo || '').toLowerCase())?.projectKey)
      || `workspaces/${id}`) });
}
async function buildAutomationsTab(sec, { target, where, stale, reload, openRun }) {
  const q = new URLSearchParams(target).toString();
  const [r, wf] = await Promise.all([mcpApi('GET', `/api/automations?${q}`), mcpApi('GET', '/api/workflows')]);
  if (stale() || !sec.isConnected) return;
  if (!r.ok) { sec.replaceChildren(automationsErr(r)); return; }
  const workflows = (wf.ok && Array.isArray(wf.data?.workflows) ? wf.data.workflows : []).map((w) => ({ id: w.id, name: w.name || w.id, answersThreads: w.answersThreads === true }));
  const workflowNames = Object.fromEntries([[DEFAULT_WORKFLOW_ID, DEFAULT_WORKFLOW_NAME], ...workflows.map((w) => [w.id, w.name])]);
  const fail = automationsFail;
  const lim = r.data.defaultLimits || {};
  sec.replaceChildren(renderAutomations(document, r.data, {
    workflowNames,
    onSwitch: async (key, on) => { const res = await mcpApi('PUT', '/api/automations/auto-handle', { ...target, key, on }); fail(res, 'Could not change Auto-handle', 'Auto-handle may not have changed'); await reload(); },
    onCheckNow: async () => { fail(await mcpApi('POST', '/api/automations/poll', {}), 'Could not check GitHub', 'The check may still be running'); await reload(); },
    onToggleRule: async (rule, on) => { fail(await mcpApi('PATCH', `/api/automations/rules/${encodeURIComponent(rule.id)}`, { enabled: on }), 'Could not change the rule', 'The rule may not have changed'); await reload(); },
    onDeleteRule: async (rule) => {
      if (!(await confirmModal({ title: 'Delete rule', message: 'Delete this rule? Runs it started are not affected.', confirmLabel: 'Delete rule', danger: true }))) return;
      fail(await mcpApi('DELETE', `/api/automations/rules/${encodeURIComponent(rule.id)}`), 'Could not delete the rule', 'The rule may not have been deleted');
      await reload();
    },
    onEditLimits: async (rule) => {
      const l = rule.limits || lim;
      const v = await promptModal({ title: 'Edit limits', confirmLabel: 'Save limits', fields: [
        { id: 'dailyRuns', label: 'Runs per day', value: String(l.dailyRuns), hint: '1 to 200. Past it, new events wait in the queue and start the next day (the count resets at midnight UTC).' },
        { id: 'maxCostUsd', label: 'Cost cap per run (USD)', value: String(l.maxCostUsd), hint: '0.1 to 1000. A run that passes it is stopped.' },
        { id: 'maxConcurrent', label: `Runs at a time in ${where}`, value: String(l.maxConcurrent), hint: '1 to 10. Past it, new events wait and start when a run ends.' },
        ...budgetEditField(rule)] });
      if (!v) return;
      fail(await mcpApi('PATCH', `/api/automations/rules/${encodeURIComponent(rule.id)}`,
        { limits: { dailyRuns: v.dailyRuns, maxCostUsd: v.maxCostUsd, maxConcurrent: v.maxConcurrent, ...budgetLimits(rule.action, v, { keepEmpty: true }) } }), 'Could not change the limits', 'The limits may not have changed');
      await reload();
    },
    onApprove: async (ev) => { await approveAutomation(ev); await reload(); },
    onStartNow: async (ev) => { await startAutomationNow(ev); await reload(); },
    onRemoveQueued: async (ev) => { await removeAutomationQueued(ev); await reload(); },
    onOpenRun: (ev) => openRun(ev, r.data),
    onAddRule: async () => {
      const guardrailField = ruleGuardrailField((await mcpApi('GET', '/api/guardrails')).data?.guardrails);
      const replyField = replyWorkflowField(workflows);
      const v = await promptModal({ title: 'Add rule', confirmLabel: 'Add rule', fields: [
        { id: 'when', label: 'When', value: 'issue.opened:propose', options: [
          { value: 'issue.opened:propose', text: 'An issue is opened → triage, then propose a fix or a plan', group: 'Issues' },
          { value: 'issue.opened:fix', text: 'An issue is opened → full fix, draft PR', group: 'Issues' },
          { value: 'issue.opened:run', text: 'An issue is opened → run a workflow', group: 'Issues' },
          { value: 'issue.opened:triage', text: 'An issue is opened → run a workflow, post one comment and set labels', group: 'Issues' },
          { value: 'pr.opened:review', text: 'A PR is created or ready → review it', group: 'Pull requests' },
          { value: 'pr.opened:run', text: 'A PR is created or ready → run a workflow', group: 'Pull requests' }] },
        { id: 'workflowId', label: 'Workflow (for "run a workflow"; for the comment and labels rule, Default is the ready-made triage workflow; for "review it", Default is the ready-made review workflow)', value: DEFAULT_WORKFLOW_ID,
          options: [{ value: DEFAULT_WORKFLOW_ID, text: DEFAULT_WORKFLOW_NAME }, ...workflows.filter((w) => w.id !== DEFAULT_WORKFLOW_ID && !(target.workspaceId && w.id === HINDSIGHT_WORKFLOW_ID)).map((w) => ({ value: w.id, text: w.name }))] },
        ...(guardrailField ? [guardrailField] : []),
        { id: 'labels', label: 'Only with these labels', placeholder: 'bug, regression', hint: 'Comma separated; empty: any.' },
        { id: 'excludeLabels', label: 'Skip issues with these labels', placeholder: 'status: in progress, wontfix', hint: 'Comma separated. Any one of them stops the rule.' },
        { id: 'comments', label: 'Run again on new comments (issues: run a workflow; PRs: review again and answer review threads)', value: 'no', options: [{ value: 'no', text: 'No' }, { value: 'yes', text: 'Yes, a trusted author\'s new comment starts another round' }] },
        ...(replyField ? [replyField] : []),
        { id: 'debounceMinutes', label: 'Wait for quiet (minutes)', placeholder: '3 with comments, else 0', hint: 'A run starts only after this long without a new issue or trusted comment.' },
        { id: 'labelMap', label: 'Labels for the workflow\'s values (comment and labels rule)', placeholder: 'needs-info = status: needs clarification; S = size: S',
          hint: 'value = label name, separated by ; (size=M = size: M when a value means different things).' },
        { id: 'labelGroups', label: 'Label groups, one label each', placeholder: 'status:; size:', hint: 'Prefixes separated by ;. Setting a label of a group removes the others of that group.' },
        { id: 'triggerLabel', label: 'Trigger label', value: 'worca', hint: 'A maintainer adds it to let an outsider\'s issue start. Empty: outsiders never start one.' },
        { id: 'allowLogins', label: 'Also trust these logins', placeholder: 'octocat' },
        { id: 'untrustedLabels', label: 'Only with the trigger label when labelled', placeholder: 'source: end users',
          hint: 'Comma separated. An issue with one of them starts only once a maintainer adds the trigger label, whoever opened it.' },
        { id: 'dailyRuns', label: 'Runs per day', value: String(lim.dailyRuns ?? 10) },
        { id: 'maxCostUsd', label: 'Cost cap per run (USD)', value: String(lim.maxCostUsd ?? 5) },
        BUDGET_ADD_FIELD,
        { id: 'maxConcurrent', label: `Runs at a time in ${where}`, value: String(lim.maxConcurrent ?? 1) }] });
      if (!v) return;
      const [event, action] = v.when.split(':');
      const labelMap = Object.fromEntries(String(v.labelMap || '').split(/[;\n]/).map((x) => /^\s*([^=→]+?)\s*(?:=|→)\s*(.+?)\s*$/.exec(x))
        .filter(Boolean).map((m) => [m[1], m[2]]));
      const labelGroups = String(v.labelGroups || '').split(/[;\n]/).map((x) => x.trim()).filter(Boolean);
      const options = event === 'issue.opened' ? {
        ...(v.comments === 'yes' && (action === 'run' || action === 'triage') ? { comments: true } : {}),
        ...(String(v.debounceMinutes || '').trim() ? { debounceMinutes: v.debounceMinutes } : {}),
        ...(action === 'triage' ? { labelMap, labelGroups } : {}),
      } : event === 'pr.opened' && action === 'review' ? reviewOptions(v) : {};
      const gid = ruleGuardrailsId(v);
      const res = await mcpApi('POST', '/api/automations/rules', { ...target, event, action,
        ...(action === 'run' || ((action === 'triage' || action === 'review') && v.workflowId !== DEFAULT_WORKFLOW_ID) ? { workflowId: v.workflowId } : {}),
        ...(gid ? { guardrailsId: gid } : {}),
        options,
        filter: { labels: v.labels, excludeLabels: v.excludeLabels, triggerLabel: v.triggerLabel, allowLogins: v.allowLogins,
          untrustedLabels: v.untrustedLabels },
        limits: { dailyRuns: v.dailyRuns, maxCostUsd: v.maxCostUsd, maxConcurrent: v.maxConcurrent, ...budgetLimits(action, v) } });
      fail(res, 'Could not add the rule', 'The rule may not have been added');
      await reload();
    },
  }));
}

let automationsOverviewSeq = 0;
async function loadAutomationsView() {
  const host = document.getElementById('automations-body');
  if (!host) return;
  const seq = ++automationsOverviewSeq;
  if (!(state.projects || []).length) await loadProjects();
  const r = await mcpApi('GET', '/api/automations');
  if (seq !== automationsOverviewSeq) return;
  if (!r.ok) { host.replaceChildren(automationsErr(r)); return; }
  if (!(state.workspaces || []).length) { try { await loadWorkspaces(); } catch {} }
  if (seq !== automationsOverviewSeq) return;
  const owners = [...(state.projects || []).filter((p) => p && p.key),
    ...(state.workspaces || []).filter((w) => w && w.id).map((w) => ({ key: `workspaces/${w.id}`, name: w.name || w.id }))];
  host.replaceChildren(renderAutomationsOverview(document, r.data, owners, {
    onOpenProject: (key) => {
      location.hash = key.startsWith('workspaces/') ? `workspaces/${wsParamFor(key.slice('workspaces/'.length), 'automations')}` : `projects/${projParamFor(key, 'automations')}`;
    },
    onApprove: async (ev) => { await approveAutomation(ev); await loadAutomationsView(); },
    onStartNow: async (ev) => { await startAutomationNow(ev); await loadAutomationsView(); },
    onRemoveQueued: async (ev) => { await removeAutomationQueued(ev); await loadAutomationsView(); },
    onOpenRun: (ev) => openAutomationRun(ev, ev.projectKey),
  }));
}

void loadPresets();

newRunForm.mountSmartNaming();

if (el.smartNamingSwitch) {
  window.__np.offSmartNamingSwitch?.();
  window.__np.offSmartNamingSwitch = bindFlagSwitch(el.smartNamingSwitch, 'smartRunNaming', {
    api: (method, body) => mcpApi(method, '/api/flags', body), msgEl: $('#smartNamingMsg') });
}

function paintKeepAwakeRow(on) {
  const row = el.acctKeepAwake;
  if (!row) return;
  row.classList.toggle('on', on);
  row.setAttribute('aria-checked', String(on));
}
el.acctKeepAwake?.addEventListener('click', async () => {
  const want = el.acctKeepAwake.getAttribute('aria-checked') !== 'true';
  paintKeepAwakeRow(want);
  try {
    const res = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keepAwake: want }) });
    if (!res.ok) throw new Error((await safeJson(res)).error || `HTTP ${res.status}`);
  } catch (err) {
    paintKeepAwakeRow(!want);
    notify({ tone: 'err', title: failedTitle(err, 'Could not change Keep awake', 'Keep awake may not have changed'), detail: failureText(err), key: 'keep-awake' });
  }
});

let _awayRowSig = '';
let _awayRowBusy = false;
let _awayRowErr = '';
let _awayRowRead = false;
const awayRow = document.getElementById('acct-away');
function paintAwayMenuRow() {
  if (!awayRow || !_awayRowRead) return;
  const d0 = state.awayMode;
  const row = describeAwayRow({ config: d0 ? d0.config : null, toggle: d0 ? d0.toggle : 'auto', hereSince: d0 ? d0.hereSince : null, now: Date.now() });
  const sig = JSON.stringify([row, _awayRowBusy, _awayRowErr]);
  if (sig === _awayRowSig) return;
  _awayRowSig = sig;
  const wasAway = acctState.away?.state === 'away';
  acctState.away = row;
  paintAwayRow(awayRow, row, { busy: _awayRowBusy, err: _awayRowErr });
  if (wasAway !== (row.state === 'away')) paintAccount();
}
function onAwayHoursEdge(msg) {
  if (typeof msg.text === 'string' && msg.text) notify({ tone: 'info', title: 'Away mode', detail: msg.text, key: 'away-edge' });
  void refreshAwayBodies().catch(() => {});
}
awayRow?.addEventListener('click', async () => {
  if (_awayRowBusy) return;
  const d0 = state.awayMode;
  if (!d0 || !acctState.away || acctState.away.disabled) { location.hash = 'settings/runs'; return; }
  _awayRowBusy = true; _awayRowErr = ''; paintAwayMenuRow();
  try {
    const res = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nightModeToggle: acctState.away.state === 'away' ? 'here' : 'on' }) });
    if (!res.ok) _awayRowErr = (await safeJson(res)).error || `HTTP ${res.status}`;
  } catch (err) { _awayRowErr = failureText(err); }
  _awayRowBusy = false;
  await refreshAwayBodies().catch((e) => notify({ tone: 'err', title: 'Could not refresh Away mode', detail: e.message, key: 'away-refresh' }));
  paintAwayMenuRow();
});

syncSourceToggle();
const bootProjects = loadProjects();
void refreshAwayBodies().catch(() => {});
connectWS();
const storedTarget = localStorage.getItem(LAST_TARGET_KEY);
const bootTarget = storedTarget === 'workspace' || storedTarget === 'none' ? storedTarget : 'project';
if (bootTarget !== 'project') setRunTarget(bootTarget);
else if (!storedTarget) bootProjects.then(() => { if (state.projectsLoaded && !state.projects.length && !localStorage.getItem(LAST_TARGET_KEY)) setRunTarget('none', { persist: false }); });
chatPage.mount();

Promise.resolve().then(() => fetch('/api/settings')).then((r) => safeJson(r)).then((d) => {
  setChatSummariesPref(d && d.chat);
  paintKeepAwakeRow(!(d && d.keepAwake === false));
  setChatLinksPref(!(d && d.chatLinksInPanel === false));
  setPreviewPortGate(d);
  if (setWorcaBox(d && d.box)) paintRunExecEnv();
  paintScreensaver(d && d.screensaver);
  setSavedName(d && d.displayName);
  paintDisplayName(d && d.displayName);
}).catch(() => { setChatLinksPref(true); });
onFlagChange('commandSummaries', () => { chatPage.askPanel?.refreshCommandCards(); repaintJobs(); });
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('.log-view-seg button[data-log-view]');
  if (b) setLogView(b.dataset.logView);
});
onFlagChange('commandSummaries', () => applyLogView(document, logView()));
chatPage.mountHome();

router.start();
sideLists?.start();
refreshAllCounts();
refreshBudget();
startBudgetTick();
void loadWhoami();
void refreshVersionStatus();
window.addEventListener('focus', () => { void refreshVersionStatus(); });
{
  const repaintPickers = () => {
    if (currentView() === 'new') refreshNewPipelinePickers();
    if (currentView() === 'models') void loadModelsView().then(() => { if (!el.providersList?.firstElementChild) paintProvidersTab(); });
  };
  loadCredentials().then((d) => { if (d) repaintPickers(); });
  window.addEventListener('focus', () => { loadCredentials().then((d) => { if (d) repaintPickers(); }); });
}

terminalTool = createTerminalTool({
  doc: document,
  win: window,
  fetch: (...args) => fetch(...args),
  sendWs: (obj) => {
    const ws = state.ws;
    if (!ws || !state.wsReady) return false;
    try { ws.send(JSON.stringify(obj)); return true; } catch { return false; }
  },
  confirm: confirmModal,
  onSessions: (list) => toolPanel?.syncSessions(list),
});
const toolKinds = createToolRegistry();
toolKinds.register(terminalTool.kind);
designKind = createDesignKind({ doc: document, studioFor: (tid) => (designStudio && designStudio.threadId && designStudio.threadId === tid ? designStudio.studio : null),
  onFocus: (tid, id) => (chatPage.askPanel ? chatPage.askPanel.focusDesign(tid, id) : Promise.resolve({ ok: false, code: 'NOT_HERE' })) });
toolKinds.register(designKind);
if (typeof window !== 'undefined') window.__np = Object.assign(window.__np || {}, { toolKinds: () => toolKinds.list().map((k) => k.kind) });
toolKinds.register(createFilesKind({ doc: document, fetch: (...args) => fetch(...args),
  previewDeps: () => ({ ...artifactViewerDeps(), hljsLoader: diffHljsLoader }) }));
const frameVerdicts = createFrameVerdicts({ fetch: (...args) => fetch(...args), storage: (() => { try { return window.sessionStorage; } catch { return null; } })() });
toolKinds.register(createBrowserKind({ doc: document, win: window, fetch: (...args) => fetch(...args), storage: localStorage,
  services: () => state.actionsRunning || [],
  onServices: (fn) => { runningActionsListeners.add(fn); return () => runningActionsListeners.delete(fn); },
  onPick: (files, o) => toolPickToChat(files, o),
  frameCheck: (url, tab) => frameVerdicts.check(url, { threadId: tab?.scope?.type === 'chat' ? tab.scope.id : null }),
  frameRefused: (origin) => frameVerdicts.refused(origin) }));
const toolModel = createTabModel({ storage: localStorage, onChange: () => toolMirror?.schedule(), knownKind: (k) => !!toolKinds.get(k) });
toolMirror = createTabMirror({ win: window, fetch: (...args) => fetch(...args), model: toolModel });
const overviewDeps = {
  fetch: (...args) => fetch(...args),
  get askPanel() { return chatPage.askPanel; },
  runStore: askRunStore,
  projectOf: (key) => { const p = projectByKey(key); return p ? { name: p.name || projectName(p.path), path: p.path } : null; },
  workspaceOf: (id) => { const w = workspaceById(id); return w ? { name: w.name } : null; },
  actionsRunning: () => state.actionsRunning || [],
  onActions: (fn) => { runningActionsListeners.add(fn); return () => runningActionsListeners.delete(fn); },
  onRunPr: (fn) => { runPrListeners.add(fn); return () => runPrListeners.delete(fn); },
  stopAction: (s) => stopActionInstance(s),
  openService: (s) => openServiceInBrowser(s),
  showSession: (id) => toolPanel?.showSession(id),
  go: (hash) => { window.location.hash = hash; },
  openRun: (ref, opts) => chatDeps.openRun(ref, opts),
  openInPanel: (o) => chatDeps.openInPanel(o),
  openFiles: (o) => chatDeps.openFiles(o),
  openOutFile: (threadId, path) => openChatFile({ threadId, path, root: 'out' }),
  openDesign: (designId) => { location.hash = `#design/${encodeURIComponent(designId)}`; },
  openRunArtifact: (ref, artifact) => openRunArtifactPopup(ref, artifact),
  historyRows: (key) => projectHistoryRows(key),
  historyRow: (pipelineId) => (historyCache.historyAll || []).find((r) => r && r.id === pipelineId) || null,
  liveRunsOf: (key) => [...runs.values()].filter((r) => isLive(r) && historyKeyForRun(r) === key).map((r) => askRunStore.get(r.runId)).filter(Boolean),
  resolveRefs: (keys) => resolveRefKeys({ fetch: (...args) => fetch(...args), keys }),
  now: () => Date.now(),
};
const toolOverview = createOverview({ doc: document, win: window, source: (v) => overviewSourceFor(v, overviewDeps) });
toolPanel = createToolPanel({
  doc: document,
  win: window,
  registry: toolKinds,
  model: toolModel,
  mirror: toolMirror,
  getPageContext: toolPageContext,
  refreshSessions: () => terminalTool.refreshInfo(),
  suggest: (view) => toolSuggestions(view),
  overview: toolOverview,
});
toolMirror.schedule();
runningActionsListeners.add(() => toolPanel?.refreshNewPage());
document.body.appendChild(toolPanel.root);
document.addEventListener('click', (e) => { if (e.target.closest?.('.term-opener')) toolPanel?.toggleKind('terminal'); });
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a.act-open');
  if (!a || !toolPanel || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (a.closest('.viewer-modal, dialog[open], [aria-modal="true"]')) return;
  const url = a.getAttribute('href');
  if (classifyUrl(url).kind !== 'local') return;
  const s = (state.actionsRunning || []).find((x) => x.url === url);
  const v = toolPanel.view();
  if (!s && (v.blocked || (!v.side && !v.project))) return;
  e.preventDefault();
  openServiceInBrowser(s || { url });
});
chatPage.wireLinks();
toolPanel.syncIcons();

function actionScope(s) {
  if (!s || typeof s.runId !== 'string' || !s.runId) return null;
  return s.workspaceId ? { type: 'run', id: s.runId, workspaceId: s.workspaceId } : { type: 'run', id: s.runId, projectKey: s.member || undefined };
}
function openServiceInBrowser(s) {
  if (!s?.url) return;
  toolPanel?.openKind('browser', { url: s.url }, { scope: actionScope(s) });
}
function toolSuggestions(view) {
  const pk = view?.project || view?.side?.projectKey || null;
  const runId = view?.side?.type === 'run' ? view.side.id : null;
  const items = [];
  const mine = (state.actionsRunning || []).filter((s) => s && s.kind === 'service' && s.url && (s.runId === runId || (!!pk && s.member === pk)));
  for (const s of mine.slice(0, 5)) {
    items.push({ label: withPort(s.label || s.actionId, s), detail: s.runTitle || s.url, icon: 'globe', open: () => openServiceInBrowser(s) });
  }
  const shown = new Set(mine.slice(0, 5).map((s) => classifyUrl(s.url).url || s.url));
  for (const url of readRecentUrls(localStorage).filter((u) => !shown.has(u)).slice(0, 5)) {
    items.push({ label: url, detail: 'Recent', icon: 'globe', open: () => toolPanel?.openKind('browser', { url }) });
  }
  const remote = pk ? state.syncChips?.[pk]?.remoteLabel : null;
  if (typeof remote === 'string' && /^github\.com\/[\w.-]+\/[\w.-]+$/.test(remote)) {
    items.push({ label: `${remote.slice('github.com/'.length)} on GitHub`, detail: 'Opens in a new window', icon: 'external',
      open: () => window.open(`https://${remote}`, '_blank', 'noopener,noreferrer') });
  }
  return items;
}

exportModal.wire();

function gvConfirmScriptImport(list) {
  return new Promise((resolve) => {
    const body = document.createElement('div');
    body.className = 'gv-import-scripts';
    const p = document.createElement('p');
    p.textContent = "These commands run on this machine with worca's privileges when the workflow runs.";
    body.appendChild(p);
    for (const n of list) {
      for (const [id, value] of Object.entries(n.params || {})) {
        const head = document.createElement('div');
        head.className = 'gv-import-script-h';
        head.textContent = `${n.displayName || n.key} (${n.nodeId}, ${n.runtime}) · ${id}`;
        const pre = document.createElement('pre');
        pre.className = 'mono gv-import-script-v';
        pre.textContent = String(value);
        body.append(head, pre);
      }
    }
    let settled = false;
    let unhook = null;
    function done(ok) {
      if (settled) return;
      settled = true;
      if (unhook) unhook();
      closePluginModal();
      resolve(ok);
    }
    unhook = onPluginModalDismiss(() => done(false));
    pluginModal('Import this workflow?', body, [['Cancel', 'btn btn-sm', () => done(false)], ['Import', 'btn btn-primary btn-sm', () => done(true)]]);
  });
}

function gvImportError(r, lost = 'Not imported') {
  const issues = (r.issues || []).slice(0, 5).map((i) => `${i.code}: ${i.message}`).join(' · ');
  notify({ tone: 'err', title: failedTitle(r.status, 'Not imported', lost), detail: r.summary || (issues ? `${r.error}: ${issues}` : r.error) });
  return false;
}

async function gvImportWorkflowObject(obj) {
  const dry = await gvApi.importWorkflow(obj, { dryRun: true });
  if (!dry.ok) return gvImportError(dry);
  const confirmed = dry.scriptNodes.length > 0;
  if (confirmed && !(await gvConfirmScriptImport(dry.scriptNodes))) return false;
  const r = await gvApi.importWorkflow(obj, { acceptScripts: confirmed });
  if (!r.ok) return gvImportError(r, 'It may not have been imported');
  gvNewIds.add(r.workflow.id);
  notify({ tone: 'ok', title: r.renamed
    ? `Imported as "${r.workflow.name}" because "${r.requestedName}" was already taken.`
    : `Imported "${r.workflow.name}".` });
  await wfvRefreshWorkflows();
  wfvShellActions().openLibrary('workflows');
  wfvLibrary?.highlight('workflow', r.workflow.id);
  return true;
}
